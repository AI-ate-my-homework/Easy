// EASy content script
(() => {
  if (window.__easyLoaded) return;
  window.__easyLoaded = true;

  // ---------- state ----------
  const DEFAULT_SETTINGS = {
    selectionMode: "ask", autoCopy: false, capturePaused: false, enterPaste: false, toasts: true,
    blocklist: ["accounts.google.com", "paypal.com", "onlinesbi.sbi", "hdfcbank.com", "icicibank.com", "axisbank.com", "kotak.com"]
  };
  let settings = { ...DEFAULT_SETTINGS };
  let settingsLoaded = false;
  let assist = null;
  let fallbackCopy = false;
  let index = [];
  let lastCaptured = "";
  let lastCapturedAt = 0;
  let selectionDirty = false;
  let pointerSelecting = false;
  let picker = null; // { host, items, selected, target }
  let alive = true;

  const SAFE_INPUT_TYPES = new Set(["", "text", "search", "url", "email", "tel"]);

  function contextOk() {
    try {
      return alive && !!chrome.runtime?.id;
    } catch (_) {
      alive = false;
      return false;
    }
  }

  function send(msg) {
    if (!contextOk()) return Promise.resolve(null);
    return chrome.runtime.sendMessage(msg).catch(() => null);
  }

  function applySettings(value) {
    const saved = value || {};
    const selectionMode = ["ask", "manual", "auto"].includes(saved.selectionMode)
      ? saved.selectionMode
      : Object.prototype.hasOwnProperty.call(saved, "autoCopy") ? (saved.autoCopy ? "auto" : "manual") : "ask";
    settings = { ...DEFAULT_SETTINGS, ...saved, selectionMode, autoCopy: selectionMode === "auto", capturePaused: !!saved.capturePaused };
    settingsLoaded = true;
    selectionDirty = false;
    removeAssist();
  }

  function load() {
    if (!contextOk()) return;
    chrome.storage.local.get(["index", "settings"]).then((r) => {
      index = r.index || [];
      applySettings(r.settings);
    }).catch(() => { /* Capture stays disabled when settings cannot be loaded. */ });
  }
  load();

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.index) index = changes.index.newValue || [];
      if (changes.settings) applySettings(changes.settings.newValue);
    });
  } catch (_) {}

  function blocked() {
    const host = location.hostname;
    return (settings.blocklist || []).some((d) => {
      d = d.trim().toLowerCase();
      return d && (host === d || host.endsWith("." + d));
    });
  }

  function recentTexts() {
    const now = Date.now();
    return index
      .filter((i) => i.type === "text" && (i.starred || i.expiresAt > now))
      .sort((a, b) => (b.copiedAt ?? b.touchedAt ?? b.createdAt ?? 0) - (a.copiedAt ?? a.touchedAt ?? a.createdAt ?? 0));
  }

  // ---------- sensitivity checks ----------
  function isSensitiveField(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === "INPUT") {
      const t = (el.type || "").toLowerCase();
      if (t === "password") return true;
      const ac = (el.autocomplete || el.getAttribute("autocomplete") || "").toLowerCase();
      if (ac.includes("one-time-code") || ac.startsWith("cc-") || ac.includes("current-password") || ac.includes("new-password")) return true;
    }
    return false;
  }

  function luhn(digits) {
    let sum = 0;
    let dbl = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let d = +digits[i];
      if (dbl) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
      dbl = !dbl;
    }
    return sum % 10 === 0;
  }

  // Returns "skip-card", "otp", or null
  function classify(text) {
    const t = text.trim();
    if (/^(?:\d[ -]?){13,19}$/.test(t)) {
      const digits = t.replace(/\D/g, "");
      if (digits.length >= 13 && luhn(digits)) return "skip-card";
    }
    if (/^\d{4,8}$/.test(t)) return "otp";
    return null;
  }

  // ---------- selection → copy ----------
  function selectedText() {
    const el = document.activeElement;
    if (el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && SAFE_INPUT_TYPES.has((el.type || "").toLowerCase())))) {
      try {
        const { selectionStart: s, selectionEnd: e } = el;
        if (s != null && e != null && e > s) return { text: el.value.slice(s, e), field: el };
      } catch (_) {}
    }
    const sel = window.getSelection();
    const anchor = sel?.anchorNode;
    const selectionElement = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
    return { text: sel ? sel.toString() : "", field: selectionElement?.isContentEditable ? selectionElement : el };
  }

  async function writeClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      // execCommand copies its active selection, so select the requested text in
      // a temporary field rather than copying an unrelated selection on the page.
      const active = document.activeElement;
      const selection = window.getSelection();
      const ranges = [];
      for (let i = 0; selection && i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange());
      let start, end, direction;
      try { start = active?.selectionStart; end = active?.selectionEnd; direction = active?.selectionDirection; } catch (_) {}
      const field = document.createElement("textarea");
      field.value = text;
      field.setAttribute("data-easy-ui", "");
      field.style.cssText = "position:fixed;left:-10000px;top:0;opacity:0;";
      document.documentElement.appendChild(field);
      let copied = false;
      try {
        fallbackCopy = true;
        field.focus({ preventScroll: true });
        field.select();
        copied = document.execCommand("copy");
      } catch (_) {} finally {
        field.remove();
        if (active?.isConnected !== false) active?.focus?.({ preventScroll: true });
        try {
          if (start != null && end != null) active.setSelectionRange(start, end, direction);
          else if (selection) { selection.removeAllRanges(); ranges.forEach((range) => selection.addRange(range)); }
        } catch (_) {}
        fallbackCopy = false;
      }
      return copied;
    }
  }

  function captureAllowed() {
    return settingsLoaded && contextOk() && !settings.capturePaused && !blocked();
  }

  async function capture({ fromCopyEvent = false, explicit = false, snapshot = null } = {}) {
    if (!captureAllowed()) return;
    if (!fromCopyEvent && !explicit && (settings.selectionMode !== "auto" || !selectionDirty)) return;
    selectionDirty = false;
    const sel = snapshot || selectedText();
    const field = sel.field;
    const text = sel.text || "";
    if (!text.trim() || isSensitiveField(field) || insideEasyUi(field)) return;
    if (!fromCopyEvent && !explicit && (field?.isContentEditable || field?.tagName === "INPUT" || field?.tagName === "TEXTAREA")) return;
    const kind = classify(text);
    if (kind === "skip-card") { toast("Card number not saved"); return; }
    const now = Date.now();
    if (!explicit && text === lastCaptured && now - lastCapturedAt < 1500) return;
    if (!fromCopyEvent && !(await writeClipboard(text))) { toast("Couldn't copy. Use Ctrl/Cmd+C."); return; }
    if (!captureAllowed()) return;
    removeAssist();
    const result = await send({ type: "save-text", text, url: location.href, title: document.title, kind });
    if (result?.ok) {
      lastCaptured = text;
      lastCapturedAt = now;
      toast(fromCopyEvent ? "Saved to EASy" : kind === "otp" ? "Code copied · clears in 5 min" : "Copied");
    } else {
      toast(fromCopyEvent ? "Couldn't save to EASy" : "Copied · couldn't save to EASy");
    }
  }

  function removeAssist() {
    assist?.host.remove();
    assist = null;
  }

  function showAssist(snapshot) {
    removeAssist();
    const { host, root } = makeHost();
    let rect = snapshot.field?.getBoundingClientRect();
    try {
      const selection = window.getSelection();
      if (!editableTarget(snapshot.field) && selection?.rangeCount) rect = selection.getRangeAt(0).getBoundingClientRect();
    } catch (_) {}
    if (!rect) { host.remove(); return; }
    host.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 88)) + "px";
    host.style.top = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 48)) + "px";
    root.innerHTML = `<style>${BASE_CSS}
      button { background:#2459d3; color:white; border:1px solid #1743a7; border-radius:8px;
        font-size:13px; font-weight:600; padding:8px 13px; cursor:pointer; box-shadow:0 3px 12px #0003; }
      button:focus-visible { outline:3px solid #8ab7ff; outline-offset:3px; }
      button:hover { background:#1848b7; }
    </style><button type="button" aria-label="Copy selected text with EASy">Copy</button>`;
    const button = root.querySelector("button");
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => capture({ explicit: true, snapshot }));
    assist = { host, snapshot };
  }

  function handleSelection() {
    if (pointerSelecting || !captureAllowed() || !selectionDirty) return;
    const snapshot = selectedText();
    if (!snapshot.text.trim() || isSensitiveField(snapshot.field) || insideEasyUi(snapshot.field)) { removeAssist(); return; }
    if (settings.selectionMode === "ask") {
      selectionDirty = false;
      if (classify(snapshot.text) !== "skip-card") showAssist(snapshot);
    } else if (settings.selectionMode === "auto") capture();
  }

  document.addEventListener("selectionchange", () => {
    // Focusing the keyboard-accessible action must not discard its snapshot.
    if (assist && insideEasyUi(document.activeElement)) return;
    selectionDirty = true;
    removeAssist();
    if (!pointerSelecting) setTimeout(handleSelection, 10);
  }, true);
  document.addEventListener("mouseup", (e) => {
    if (e.button !== 0) return;
    pointerSelecting = false;
    setTimeout(handleSelection, 10);
  }, true);
  document.addEventListener("keyup", (e) => { if (e.shiftKey && /^(Arrow|Home$|End$)/.test(e.key)) setTimeout(handleSelection, 10); }, true);
  function dismissAssist() { selectionDirty = false; removeAssist(); }
  document.addEventListener("mousedown", (e) => {
    if (assist && assist.host.contains(e.target)) return;
    if (e.button === 0) pointerSelecting = true;
    dismissAssist();
  }, true);
  window.addEventListener("blur", () => { pointerSelecting = false; dismissAssist(); }, true);
  window.addEventListener("scroll", dismissAssist, true);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") dismissAssist(); }, true);

  // Observe native copy without replacing it. The browser owns clipboard success.
  document.addEventListener("copy", (event) => {
    if (fallbackCopy || insideEasyUi(document.activeElement) || !captureAllowed()) return;
    const snapshot = selectedText();
    setTimeout(() => { if (!event.defaultPrevented) capture({ fromCopyEvent: true, snapshot }); }, 0);
  }, true);

  // ---------- editable helpers ----------
  function editableTarget(el) {
    if (!el || el.nodeType !== 1 || el.readOnly || el.disabled || insideEasyUi(el)) return null;
    // Google Docs' custom canvas editor requires native paste.
    if (location.hostname === "docs.google.com" && location.pathname.startsWith("/document/")) return null;
    if (el.tagName === "TEXTAREA") return el;
    if (el.tagName === "INPUT") return SAFE_INPUT_TYPES.has((el.type || "").toLowerCase()) ? el : null;
    if (el.isContentEditable) return el;
    return null;
  }

  function isEmpty(el) {
    if (el.isContentEditable) return el.innerText.replace(/[\u200b\n\s]/g, "") === "";
    return el.value === "";
  }

  function insertText(el, text) {
    el.focus();
    let ok = false;
    try {
      ok = document.execCommand("insertText", false, text);
    } catch (_) {}
    if (ok) return;
    if (el.isContentEditable) {
      const sel = window.getSelection();
      if (sel.rangeCount) {
        const r = sel.getRangeAt(0);
        r.deleteContents();
        r.insertNode(document.createTextNode(text));
        r.collapse(false);
      } else {
        el.append(text);
      }
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      return;
    }
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    let start = el.value.length;
    let end = start;
    try {
      start = el.selectionStart ?? start;
      end = el.selectionEnd ?? end;
    } catch (_) {}
    setter.call(el, el.value.slice(0, start) + text + el.value.slice(end));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // ---------- Enter → paste, Alt+V → picker ----------
  window.addEventListener(
    "keydown",
    (e) => {
      if (!settingsLoaded || !contextOk()) return;
      if (e.repeat || e.isComposing) return;

      if (picker) {
        handlePickerKey(e);
        return;
      }

      if (blocked()) return;
      const target = editableTarget(e.target);

      // Alt+V opens the picker (e.code works on macOS where Alt+V types √).
      if (target && e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyV" && !isSensitiveField(target)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openPicker(target);
        return;
      }

      // Enter in an EMPTY field pastes the latest copy. Non-empty fields keep normal Enter.
      if (
        settings.enterPaste &&
        target &&
        e.key === "Enter" &&
        !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey &&
        !e.isComposing &&
        !isSensitiveField(target) &&
        isEmpty(target)
      ) {
        const latest = recentTexts()[0];
        if (!latest) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        insertText(target, latest.text);
        send({ type: "update", id: latest.id, patch: { touch: true } });
      }
    },
    true
  );

  // ---------- shadow-DOM UI ----------
  const UI_ATTR = "data-easy-ui";
  function insideEasyUi(el) {
    return !!(el && el.closest && el.closest(`[${UI_ATTR}]`));
  }

  function makeHost() {
    const host = document.createElement("div");
    host.setAttribute(UI_ATTR, "");
    host.style.cssText = "all: initial; position: fixed; z-index: 2147483647;";
    const root = host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);
    return { host, root };
  }

  const BASE_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  `;

  // Toast
  let toastEl = null;
  let toastTimer = null;
  function toast(text) {
    if (!settings.toasts) return;
    if (!toastEl) {
      const { host, root } = makeHost();
      host.style.right = "18px";
      host.style.bottom = "18px";
      root.innerHTML = `<style>${BASE_CSS}
        .t { background:#1d2733; color:#eef3f8; font-size:13px; padding:8px 12px 8px 10px; border-radius:9px;
             display:flex; gap:8px; align-items:center; box-shadow:0 6px 24px rgba(10,20,30,.28);
             opacity:0; transform:translateY(6px); transition:opacity .16s, transform .16s; }
        .t.on { opacity:1; transform:none; }
        .d { width:8px; height:8px; border-radius:50%; background:#5fd3a6; }
        @media (prefers-reduced-motion: reduce) { .t { transition:none; } }
      </style><div class="t" role="status"><span class="d"></span><span class="x"></span></div>`;
      toastEl = root;
    }
    const t = toastEl.querySelector(".t");
    toastEl.querySelector(".x").textContent = text;
    requestAnimationFrame(() => t.classList.add("on"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("on"), 1400);
  }

  // Picker
  function openPicker(target) {
    const items = recentTexts().slice(0, 8);
    if (!items.length) {
      toast("Nothing copied yet");
      return;
    }
    const { host, root } = makeHost();
    const r = target.getBoundingClientRect();
    const width = 340;
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
    const below = r.bottom + 6;
    const fitsBelow = below + 320 < window.innerHeight;
    host.style.left = left + "px";
    if (fitsBelow) host.style.top = below + "px";
    else host.style.bottom = window.innerHeight - r.top + 6 + "px";

    root.innerHTML = `<style>${BASE_CSS}
      .p { width:${width}px; background:#fff; color:#1b2430; border:1px solid #d5dbe3; border-radius:12px;
           box-shadow:0 12px 40px rgba(20,32,48,.22); padding:6px; }
      .h { font-size:11.5px; color:#637083; padding:6px 8px 4px; display:flex; justify-content:space-between; }
      .i { display:flex; gap:10px; align-items:flex-start; padding:7px 8px; border-radius:8px; cursor:pointer; }
      .i.sel { background:#e7eefc; }
      .k { flex:none; width:18px; height:18px; border-radius:5px; background:#eef1f4; color:#637083;
           font-size:11px; display:grid; place-items:center; margin-top:1px; }
      .i.sel .k { background:#2f5bea; color:#fff; }
      .tx { font-size:13px; line-height:1.35; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2;
            -webkit-box-orient:vertical; word-break:break-word; }
      .n { font-weight:600; }
      @media (prefers-color-scheme: dark) {
        .p { background:#1b2129; color:#e6eaf0; border-color:#2c3540; }
        .i.sel { background:#24324f; }
        .k { background:#2a323d; color:#9aa6b6; }
        .h { color:#9aa6b6; }
      }
    </style>
    <div class="p" role="listbox" aria-label="EASy clipboard">
      <div class="h"><span>Paste from EASy</span><span>\u2191\u2193 Enter \u00b7 Esc</span></div>
      ${items
        .map(
          (it, i) => `<div class="i${i === 0 ? " sel" : ""}" data-i="${i}" role="option">
            <span class="k">${i + 1}</span><span class="tx"></span></div>`
        )
        .join("")}
    </div>`;
    root.querySelectorAll(".tx").forEach((el, i) => {
      const it = items[i];
      if (it.name) {
        const b = document.createElement("span");
        b.className = "n";
        b.textContent = it.name + " \u2014 ";
        el.appendChild(b);
      }
      el.appendChild(document.createTextNode(it.text.replace(/\s+/g, " ").slice(0, 300)));
    });
    root.querySelectorAll(".i").forEach((row) => {
      row.addEventListener("mousedown", (e) => {
        e.preventDefault(); // keep focus in the field
        choose(+row.dataset.i);
      });
    });

    picker = { host, root, items, selected: 0, target };
    setTimeout(() => document.addEventListener("mousedown", outsideClose, true), 0);
  }

  function outsideClose(e) {
    if (picker && !picker.host.contains(e.target)) closePicker();
  }

  function closePicker() {
    if (!picker) return;
    picker.host.remove();
    picker = null;
    document.removeEventListener("mousedown", outsideClose, true);
  }

  function highlight(i) {
    picker.selected = (i + picker.items.length) % picker.items.length;
    picker.root.querySelectorAll(".i").forEach((row, j) => row.classList.toggle("sel", j === picker.selected));
  }

  function choose(i) {
    const item = picker.items[i];
    const target = picker.target;
    closePicker();
    if (!item || !editableTarget(target) || isSensitiveField(target) || blocked()) return;
    insertText(target, item.text);
    send({ type: "update", id: item.id, patch: { touch: true } });
  }

  function handlePickerKey(e) {
    const stop = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === "Escape") return stop(), closePicker();
    if (e.key === "ArrowDown") return stop(), highlight(picker.selected + 1);
    if (e.key === "ArrowUp") return stop(), highlight(picker.selected - 1);
    if (e.key === "Enter") return stop(), choose(picker.selected);
    if (/^[1-8]$/.test(e.key) && +e.key <= picker.items.length) return stop(), choose(+e.key - 1);
    closePicker();
  }

  // ---------- region capture overlay ----------
  function startRegion() {
    const { host, root } = makeHost();
    host.style.inset = "0";
    root.innerHTML = `<style>${BASE_CSS}
      .o { position:fixed; inset:0; cursor:crosshair; background:rgba(15,25,40,.32); }
      .o.drag { background:transparent; }
      .r { position:fixed; border:1.5px solid #fff; outline:1px solid #2f5bea;
           box-shadow:0 0 0 9999px rgba(15,25,40,.32); display:none; }
      .hint { position:fixed; top:16px; left:50%; transform:translateX(-50%); background:#1d2733; color:#eef3f8;
              font-size:13px; padding:7px 12px; border-radius:8px; pointer-events:none; }
    </style><div class="o"></div><div class="r"></div><div class="hint">Drag to capture \u00b7 Esc to cancel</div>`;
    const overlay = root.querySelector(".o");
    const box = root.querySelector(".r");
    const hint = root.querySelector(".hint");
    let start = null;
    let rect = null;

    const cleanup = () => {
      host.remove();
      window.removeEventListener("keydown", onKey, true);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cleanup();
      }
    };
    window.addEventListener("keydown", onKey, true);

    overlay.addEventListener("mousedown", (e) => {
      e.preventDefault();
      start = { x: e.clientX, y: e.clientY };
      overlay.classList.add("drag");
      box.style.display = "block";
      hint.style.display = "none";
    });
    overlay.addEventListener("mousemove", (e) => {
      if (!start) return;
      const x = Math.min(start.x, e.clientX);
      const y = Math.min(start.y, e.clientY);
      rect = { x, y, width: Math.abs(e.clientX - start.x), height: Math.abs(e.clientY - start.y) };
      Object.assign(box.style, { left: x + "px", top: y + "px", width: rect.width + "px", height: rect.height + "px" });
    });
    overlay.addEventListener("mouseup", () => {
      const r = rect;
      cleanup();
      if (!r || r.width < 8 || r.height < 8) return;
      // Wait for the overlay to leave the screen before capturing.
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          setTimeout(() => send({ type: "region-selected", rect: r, viewportWidth: window.innerWidth }), 30)
        )
      );
    });
  }

  // ---------- messages ----------
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "start-region") startRegion();
      if (msg.type === "toast") toast(msg.text);
    });
  } catch (_) {}
})();
