// EASy side panel
const $ = (s) => document.querySelector(s);
const HOUR = 3600 * 1000;
const copyTime = (item) => item.copiedAt ?? item.touchedAt ?? item.createdAt;

const ICONS = {
  copy: '<svg viewBox="0 0 20 20"><rect x="6.5" y="6.5" width="10" height="10" rx="2"/><path d="M13.5 6.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v7A1.5 1.5 0 0 0 5 13.5h1.5"/></svg>',
  check: '<svg viewBox="0 0 20 20"><path d="M4 10.5l4 4 8-9"/></svg>',
  star: '<svg viewBox="0 0 20 20"><path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z"/></svg>',
  text: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4h12M10 4v12M7 16h6"/></svg>',
  image: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="14" height="14" rx="2"/><circle cx="7" cy="7" r="1"/><path d="m3 14 4-4 3 3 3-5 4 6"/></svg>',
  trash: '<svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M5.5 6l.8 10h7.4l.8-10"/></svg>',
  download: '<svg viewBox="0 0 20 20"><path d="M10 3v10M6 9l4 4 4-4M4 16.5h12"/></svg>'
};

let index = [];
let settings = {};
let filter = "all";
let query = "";
let loaded = false;
let errorTimer;
let focusNameFor = null;
const imageCache = new Map();
// Measure real wrapped content, including short clips in narrow panels.
const clipResize = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const button = target.nextElementSibling;
    if (!button?.classList.contains("expand-button")) continue;
    button.hidden = button.getAttribute("aria-expanded") !== "true" && target.scrollHeight <= target.clientHeight + 1;
  }
});

// ---------- helpers ----------
function send(msg) {
  return chrome.runtime.sendMessage(msg).catch(() => ({ ok: false }));
}

function alive(i, now = Date.now()) {
  return i.starred || i.expiresAt > now;
}

function timeLeft(ms) {
  if (ms <= 0) return "vanishing";
  const m = Math.ceil(ms / 60000);
  if (m < 60) return `${m}m left`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h ${rm}m left` : `${h}h left`;
}

function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch (_) {
    return "";
  }
}

function looksLikeCode(t) {
  return /[{};]\s*$/m.test(t) && /\n\s{2,}\S/.test(t) || /^\s*(const|let|def|import|SELECT|function|class)\b/m.test(t);
}

function showError(text) {
  const el = $("#error");
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(errorTimer);
  if (text) errorTimer = setTimeout(() => (el.hidden = true), 8000);
}

function flash(btn) {
  btn.innerHTML = ICONS.check + "<span>Copied</span>";
  $("#status").textContent = "Copied. Return to your document and press Ctrl or Cmd plus V.";
  btn.classList.add("done");
  setTimeout(() => {
    btn.innerHTML = ICONS.copy + "<span>Copy</span>";
    btn.classList.remove("done");
  }, 1200);
}

async function getImage(id) {
  if (imageCache.has(id)) return imageCache.get(id);
  const r = await chrome.storage.local.get("img:" + id);
  const url = r["img:" + id] || "";
  imageCache.set(id, url);
  return url;
}

async function toPngBlob(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  if (blob.type === "image/png") return blob;
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext("2d").drawImage(bmp, 0, 0);
  return c.convertToBlob({ type: "image/png" });
}

function iconButton(cls, icon, label) {
  const b = document.createElement("button");
  b.className = "act " + cls;
  b.innerHTML = ICONS[icon];
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}

// ---------- rendering ----------
function visibleItems() {
  const now = Date.now();
  const q = query.toLowerCase();
  return index
    .filter((i) => alive(i, now))
    .filter((i) => (filter === "all" ? true : filter === "starred" ? i.starred : i.type === filter))
    .filter((i) => {
      if (!q) return true;
      return [i.text, i.name, i.title, i.url].some((v) => v && v.toLowerCase().includes(q));
    })
    .sort((a, b) => copyTime(b) - copyTime(a));
}

function render() {
  const list = $("#list");
  const now = Date.now();
  const all = index.filter((i) => alive(i, now));
  const starred = all.filter((i) => i.starred).length;
  $("#count").textContent = `${all.length} ${all.length === 1 ? "clip" : "clips"}${starred ? `, ${starred} starred` : ""}`;
  list.setAttribute("aria-busy", "false");

  const nextPaste = all.filter((i) => i.type === "text").sort((a, b) => copyTime(b) - copyTime(a))[0];
  const items = visibleItems();

  clipResize.disconnect();
  list.replaceChildren();
  $("#empty").hidden = !(all.length === 0);
  if (all.length && !items.length) {
    const p = document.createElement("div");
    p.className = "no-results";
    const message = document.createElement("p");
    message.textContent = query ? `No clips match “${query}”.` : "No clips in this view yet.";
    const reset = document.createElement("button");
    reset.className = "reset-button";
    reset.textContent = "Show all clips";
    reset.addEventListener("click", () => {
      query = "";
      filter = "all";
      $("#search").value = "";
      updateFilters();
      render();
      $("#search").focus();
    });
    p.append(message, reset);
    list.appendChild(p);
  }

  for (const item of items) list.appendChild(card(item, nextPaste && item.id === nextPaste.id));
  tick();

  if (focusNameFor) {
    const input = list.querySelector(`.item[data-id="${focusNameFor}"] .name`);
    if (input) input.focus();
    focusNameFor = null;
  }
}

function card(item, isNext) {
  const el = document.createElement("article");
  el.className = "item" + (item.starred ? " starred" : "") + (isNext ? " next" : "");
  el.dataset.id = item.id;
  const heading = document.createElement("div");
  heading.className = "item-header";
  const kind = document.createElement("span");
  kind.className = "item-type";
  kind.innerHTML = ICONS[item.type === "image" ? "image" : "text"];
  kind.appendChild(document.createTextNode(item.type === "image" ? "Screenshot" : looksLikeCode(item.text || "") ? "Code snippet" : "Text clip"));
  heading.appendChild(kind);
  if (isNext) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "Latest copy";
    badge.title = settings.enterPaste ? "Enter can paste this into an empty supported field" : "Most recently copied text";
    heading.appendChild(badge);
  }
  el.appendChild(heading);

  if (item.starred) {
    const name = document.createElement("input");
    name.className = "name";
    name.placeholder = "Name it";
    name.value = item.name || "";
    name.setAttribute("aria-label", "Name");
    name.addEventListener("keydown", (e) => e.key === "Enter" && name.blur());
    name.addEventListener("change", () => send({ type: "update", id: item.id, patch: { name: name.value.trim() } }));
    el.appendChild(name);
  }

  if (item.type === "text") {
    const p = document.createElement("p");
    p.className = "text" + (looksLikeCode(item.text) ? " code" : "");
    p.textContent = item.text;
    el.appendChild(p);
    {
      const expand = document.createElement("button");
      expand.className = "expand-button";
      expand.hidden = true;
      expand.textContent = "Show full clip";
      expand.setAttribute("aria-expanded", "false");
      expand.addEventListener("click", () => {
        const expanded = el.classList.toggle("expanded");
        expand.setAttribute("aria-expanded", String(expanded));
        expand.textContent = expanded ? "Show less" : "Show full clip";
      });
      el.appendChild(expand);
      clipResize.observe(p);
    }
  } else {
    const img = document.createElement("img");
    img.className = "shot";
    img.alt = item.title ? `Screenshot of ${item.title}` : "Screenshot";
    img.loading = "lazy";
    const preview = document.createElement("button");
    preview.className = "shot-button";
    preview.setAttribute("aria-label", "Preview screenshot");
    getImage(item.id).then((src) => {
      if (!src) throw new Error("Missing image");
      img.src = src;
    }).catch(() => {
      preview.textContent = "Screenshot unavailable";
      preview.disabled = true;
    });
    preview.addEventListener("click", async () => {
      try {
        const image = document.createElement("img");
        image.src = await getImage(item.id);
        image.alt = img.alt;
        $("#previewImage").replaceChildren(image);
        $("#lightbox").showModal();
      } catch (_) { showError("Could not open this screenshot. Try reopening EASy."); }
    });
    preview.appendChild(img);
    el.appendChild(preview);
  }

  const meta = document.createElement("div");
  meta.className = "source-row";

  const src = document.createElement("a");
  src.className = "src";
  const sourceUrl = /^https?:\/\//i.test(item.url || "") ? item.url : "";
  src.href = sourceUrl || "#";
  src.textContent = host(item.url) || "unknown page";
  src.title = item.title || item.url || "";
  src.addEventListener("click", (e) => {
    e.preventDefault();
    if (sourceUrl) chrome.tabs.create({ url: sourceUrl });
  });
  meta.appendChild(src);

  const left = document.createElement("span");
  left.className = "left";
  meta.appendChild(left);

  el.appendChild(meta);
  const actions = document.createElement("div");
  actions.className = "actions";

  const copy = iconButton("copy", "copy", item.type === "text" ? "Copy text" : "Copy image");
  copy.innerHTML += "<span>Copy</span>";
  copy.addEventListener("click", async () => {
    copy.disabled = true;
    try {
      if (item.type === "text") {
        await navigator.clipboard.writeText(item.text);
        send({ type: "update", id: item.id, patch: { copied: true } });
      } else {
        const blob = await toPngBlob(await getImage(item.id));
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        send({ type: "update", id: item.id, patch: { copied: true } });
      }
      flash(copy);
    } catch (_) {
      showError("Copy failed. Click inside the panel and try again.");
    } finally {
      copy.disabled = false;
    }
  });
  actions.appendChild(copy);

  if (item.type === "image") {
    const dl = iconButton("dl", "download", "Download");
    dl.addEventListener("click", async () => {
      try {
        const url = await getImage(item.id);
        if (!url) throw new Error("Missing image");
        const a = document.createElement("a");
        a.href = url;
        a.download = `easy-${item.id}.${url.startsWith("data:image/png") ? "png" : "jpg"}`;
        a.click();
      } catch (_) { showError("Download failed. Try reopening EASy."); }
    });
    actions.appendChild(dl);
  }

  const star = iconButton("star" + (item.starred ? " on" : ""), "star", item.starred ? "Unstar (will vanish)" : "Star to keep");
  star.setAttribute("aria-pressed", String(!!item.starred));
  star.addEventListener("click", () => {
    if (!item.starred) focusNameFor = item.id;
    send({ type: "update", id: item.id, patch: { starred: !item.starred } });
  });
  actions.appendChild(star);

  const del = iconButton("del", "trash", "Delete now");
  del.addEventListener("click", () => {
    imageCache.delete(item.id);
    send({ type: "delete", id: item.id });
  });
  actions.appendChild(del);

  el.appendChild(actions);

  const life = document.createElement("div");
  life.className = "life";
  el.appendChild(life);
  return el;
}

// Updates countdowns and decay lines without rebuilding the list.
function tick() {
  const now = Date.now();
  let expired = false;
  document.querySelectorAll(".item").forEach((el) => {
    const item = index.find((i) => i.id === el.dataset.id);
    if (!item) return;
    const left = el.querySelector(".left");
    const life = el.querySelector(".life");
    if (item.starred) {
      left.textContent = "kept";
      left.classList.remove("low");
      return;
    }
    const remain = item.expiresAt - now;
    if (remain <= 0) expired = true;
    const total = Math.max(1, item.expiresAt - item.createdAt);
    const pct = Math.max(0, Math.min(100, (remain / total) * 100));
    const low = remain < HOUR && total > HOUR || remain < total * 0.2;
    left.textContent = timeLeft(remain);
    left.classList.toggle("low", low);
    life.style.transform = `scaleX(${pct / 100})`;
    life.classList.toggle("low", low);
  });
  if (expired) send({ type: "cleanup" });
}

// ---------- settings ----------
function bindSettings() {
  const mode = settings.selectionMode || (settings.autoCopy === true ? "auto" : settings.autoCopy === false ? "manual" : "ask");
  $("#sSelectionMode").value = mode;
  $("#sEnterPaste").checked = settings.enterPaste === true;
  $("#sToasts").checked = settings.toasts !== false;
  $("#sTtl").value = String(settings.ttlHours || 24);
  if (document.activeElement !== $("#sBlock")) $("#sBlock").value = (settings.blocklist || []).join("\n");
  const paused = !!settings.capturePaused;
  $("#btnPause").setAttribute("aria-pressed", String(paused));
  $("#btnPause span").textContent = paused ? "Resume" : "Pause";
  $("#btnPause").title = paused ? "Resume saving new clips" : "Pause saving new clips";
  $("#modeHint").textContent = paused ? "Capture paused. Your saved clips are still here." : mode === "ask" ? "Select freely. Copy only when you choose." : mode === "manual" ? "Highlight freely. Ctrl/Cmd+C saves a clip." : "Selections copy instantly outside text editors.";
  $("#emptyHint").textContent = paused ? "Resume capture to save text, or save a screenshot manually." : mode === "ask" ? "Select text, then choose Copy. You can also use Ctrl/Cmd+C or save a screenshot." : mode === "manual" ? "Copy text with Ctrl/Cmd+C. Your clips and screenshots will appear here." : "Select text on a page to copy it, or save a screenshot.";
  $("#retentionNote").textContent = `New unstarred clips clear after ${settings.ttlHours === 1 ? "1 hour" : settings.ttlHours === 72 ? "3 days" : "24 hours"}.`;
}

let settingsWrites = Promise.resolve();
function saveSettings(patch) {
  settingsWrites = settingsWrites.catch(() => {}).then(async () => {
    try {
      const stored = await chrome.storage.local.get("settings");
      settings = { ...settings, ...(stored.settings || {}), ...patch };
      await chrome.storage.local.set({ settings });
      bindSettings();
      $("#status").textContent = "Settings saved.";
    } catch (_) {
      showError("Settings could not be saved. Reopen EASy and try again.");
    }
  });
  return settingsWrites;
}

$("#sSelectionMode").addEventListener("change", (e) => saveSettings({ selectionMode: e.target.value, autoCopy: e.target.value === "auto" }));
$("#btnPause").addEventListener("click", () => saveSettings({ capturePaused: !settings.capturePaused }));
$("#sEnterPaste").addEventListener("change", (e) => saveSettings({ enterPaste: e.target.checked }));
$("#sToasts").addEventListener("change", (e) => saveSettings({ toasts: e.target.checked }));
$("#sTtl").addEventListener("change", (e) => saveSettings({ ttlHours: +e.target.value }));
$("#sBlock").addEventListener("change", (e) =>
  saveSettings({
    blocklist: e.target.value
      .split(/\s+/)
      .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
      .filter(Boolean)
  })
);
$("#btnClear").addEventListener("click", () => {
  if (confirm("Delete every unstarred copy and screenshot now?")) send({ type: "clear-unstarred" });
});

// ---------- capture ----------
async function currentTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && tab.id;
}

$("#btnVisible").addEventListener("click", async () => {
  const r = await send({ type: "capture-visible", tabId: await currentTabId() });
  if (!r || !r.ok) showError((r && r.error) || "Capture failed.");
});

$("#btnRegion").addEventListener("click", async () => {
  const r = await send({ type: "start-region", tabId: await currentTabId() });
  if (!r || !r.ok) showError((r && r.error) || "Region capture failed.");
});

// ---------- search & filters ----------
$("#search").addEventListener("input", (e) => {
  query = e.target.value.trim();
  render();
});

function updateFilters() {
  document.querySelectorAll(".f").forEach((b) => {
    b.classList.toggle("on", b.dataset.f === filter);
    b.setAttribute("aria-pressed", String(b.dataset.f === filter));
  });
}

document.querySelectorAll(".f").forEach((b) =>
  b.addEventListener("click", () => {
    filter = b.dataset.f;
    updateFilters();
    render();
  })
);

$("#closeLightbox").addEventListener("click", () => $("#lightbox").close());
$("#lightbox").addEventListener("click", (e) => {
  if (e.target === $("#lightbox")) $("#lightbox").close();
});
function openSettings(open) {
  $("#vaultView").hidden = open;
  $("#settingsView").hidden = !open;
  $("#btnSettings").setAttribute("aria-expanded", String(open));
  $("#btnSettings").setAttribute("aria-label", open ? "Close settings" : "Open settings");
  window.scrollTo(0, 0);
  if (open) $("#settingsTitle").focus();
  else $("#btnSettings").focus();
}
$("#btnSettings").addEventListener("click", () => openSettings($("#settingsView").hidden));
$("#backToVault").addEventListener("click", () => openSettings(false));
$("#brandHome").addEventListener("click", (e) => { e.preventDefault(); openSettings(false); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#settingsView").hidden) openSettings(false);
});

// ---------- data ----------
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.settings) {
    settings = changes.settings.newValue || {};
    bindSettings();
  }
  if (changes.index && loaded) {
    index = changes.index.newValue || [];
    // Don't rebuild while the user is typing a name; refresh after they finish.
    const active = document.activeElement;
    if (active && active.classList.contains("name")) {
      active.addEventListener("blur", render, { once: true });
    } else {
      render();
    }
  }
});

(async function init() {
  try {
    await send({ type: "cleanup" });
    const r = await chrome.storage.local.get(["index", "settings"]);
    index = r.index || [];
    settings = r.settings || {};
    loaded = true;
    bindSettings();
    render();
    setInterval(tick, 30000);
  } catch (_) {
    $("#count").textContent = "Clipboard unavailable";
    $("#list").replaceChildren();
    $("#list").setAttribute("aria-busy", "false");
    showError("Your clipboard could not load. Close and reopen EASy to try again.");
  }
})();
