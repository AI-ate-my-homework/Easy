// EASy background service worker
// Owns every write to the vault index so writes never race.

const HOUR = 60 * 60 * 1000;
const OTP_TTL = 5 * 60 * 1000;
const MAX_ITEMS = 500;

const DEFAULT_SETTINGS = {
  selectionMode: "ask",
  autoCopy: false,
  capturePaused: false,
  enterPaste: false,
  toasts: true,
  ttlHours: 24,
  blocklist: [
    "accounts.google.com",
    "paypal.com",
    "onlinesbi.sbi",
    "hdfcbank.com",
    "icicibank.com",
    "axisbank.com",
    "kotak.com"
  ]
};

// ---------- settings ----------
async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  const saved = settings || {};
  const selectionMode = ["ask", "manual", "auto"].includes(saved.selectionMode)
    ? saved.selectionMode
    : Object.prototype.hasOwnProperty.call(saved, "autoCopy") ? (saved.autoCopy ? "auto" : "manual") : "ask";
  return { ...DEFAULT_SETTINGS, ...saved, selectionMode, autoCopy: selectionMode === "auto" };
}

// ---------- serialized index mutations ----------
let chain = Promise.resolve();
function withIndex(fn) {
  const run = chain.then(async () => {
    const { index = [] } = await chrome.storage.local.get("index");
    const next = await fn(index);
    await chrome.storage.local.set({ index: next || index });
    return next || index;
  });
  chain = run.catch((e) => console.error("[EASy]", e));
  return run;
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function latestText(index) {
  const now = Date.now();
  return index
    .filter((i) => i.type === "text" && (i.starred || i.expiresAt > now))
    .sort((a, b) => (b.copiedAt ?? b.touchedAt ?? b.createdAt ?? 0) - (a.copiedAt ?? a.touchedAt ?? a.createdAt ?? 0))[0];
}

async function prune(index) {
  const now = Date.now();
  let keep = index.filter((i) => i.starred || i.expiresAt > now);
  // Cap the vault: drop the oldest unstarred items beyond MAX_ITEMS.
  if (keep.length > MAX_ITEMS) {
    const sorted = [...keep].sort((a, b) => b.createdAt - a.createdAt);
    const overflow = sorted.filter((i) => !i.starred).slice(MAX_ITEMS - sorted.filter((i) => i.starred).length);
    const drop = new Set(overflow.map((i) => i.id));
    keep = keep.filter((i) => !drop.has(i.id));
  }
  const keptIds = new Set(keep.map((i) => i.id));
  const removedImages = index
    .filter((i) => i.type === "image" && !keptIds.has(i.id))
    .map((i) => "img:" + i.id);
  if (removedImages.length) await chrome.storage.local.remove(removedImages);
  return keep;
}

// ---------- saving ----------
async function saveText({ text, url, title, kind }) {
  const s = await getSettings();
  const ttl = s.ttlHours * HOUR;
  return withIndex(async (index) => {
    const now = Date.now();
    const latest = latestText(index);
    if (latest && latest.text === text) {
      latest.copiedAt = now;
      latest.touchedAt = now;
      if (!latest.starred && kind !== "otp") latest.expiresAt = Math.max(latest.expiresAt, now + ttl);
      return index;
    }
    index.unshift({
      id: newId(),
      type: "text",
      text,
      copiedAt: now,
      kind: kind || null,
      url,
      title,
      createdAt: now,
      touchedAt: now,
      starred: false,
      name: "",
      expiresAt: now + (kind === "otp" ? OTP_TTL : ttl)
    });
    return prune(index);
  });
}

async function saveImage({ dataUrl, width, height, url, title }) {
  const s = await getSettings();
  const id = newId();
  await chrome.storage.local.set({ ["img:" + id]: dataUrl });
  return withIndex(async (index) => {
    const now = Date.now();
    index.unshift({
      id,
      type: "image",
      width,
      height,
      url,
      title,
      createdAt: now,
      touchedAt: now,
      starred: false,
      name: "",
      expiresAt: now + s.ttlHours * HOUR
    });
    return prune(index);
  });
}

// ---------- screenshots ----------
async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return `data:${blob.type};base64,${btoa(bin)}`;
}

async function notifyTab(tabId, message) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    /* page without content script (chrome://, Web Store) */
  }
}

async function captureVisible(tab) {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 90 });
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    await saveImage({ dataUrl, width: bmp.width, height: bmp.height, url: tab.url, title: tab.title });
    notifyTab(tab.id, { type: "toast", text: "Screenshot saved" });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: "This page can't be captured. Try a regular website tab." };
  }
}

async function captureRegion(tab, rect, viewportWidth) {
  try {
    const full = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const bmp = await createImageBitmap(await (await fetch(full)).blob());
    const scale = bmp.width / viewportWidth;
    const sx = Math.max(0, Math.round(rect.x * scale));
    const sy = Math.max(0, Math.round(rect.y * scale));
    const sw = Math.min(bmp.width - sx, Math.round(rect.width * scale));
    const sh = Math.min(bmp.height - sy, Math.round(rect.height * scale));
    if (sw < 4 || sh < 4) return { ok: false, error: "Selection too small" };
    const canvas = new OffscreenCanvas(sw, sh);
    canvas.getContext("2d").drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
    const out = await canvas.convertToBlob({ type: "image/png" });
    await saveImage({ dataUrl: await blobToDataUrl(out), width: sw, height: sh, url: tab.url, title: tab.title });
    notifyTab(tab.id, { type: "toast", text: "Region saved" });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: "This page can't be captured. Try a regular website tab." };
  }
}

async function startRegion(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "start-region" });
    return { ok: true };
  } catch (_) {
    // Tab was open before install: inject the content script, then retry.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tabId, { type: "start-region" });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: "Region capture isn't available on this page." };
    }
  }
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

// ---------- item edits ----------
async function updateItem(id, patch) {
  const s = await getSettings();
  return withIndex((index) => {
    const item = index.find((i) => i.id === id);
    if (!item) return index;
    if ("starred" in patch) {
      item.starred = !!patch.starred;
      if (!item.starred) item.expiresAt = Date.now() + s.ttlHours * HOUR;
    }
    if ("name" in patch) item.name = String(patch.name).slice(0, 80);
    if (patch.touch || patch.copied) {
      const now = Date.now();
      // Freeze the legacy copy time before a usage touch updates touchedAt.
      item.copiedAt ??= item.touchedAt ?? item.createdAt ?? now;
      item.touchedAt = now;
      if (patch.touch) item.lastUsedAt = now;
      if (patch.copied) item.copiedAt = now;
    }
    return index;
  });
}

async function deleteItem(id) {
  await chrome.storage.local.remove("img:" + id);
  return withIndex((index) => index.filter((i) => i.id !== id));
}

async function clearUnstarred() {
  return withIndex(async (index) => {
    const drop = index.filter((i) => !i.starred);
    await chrome.storage.local.remove(drop.filter((i) => i.type === "image").map((i) => "img:" + i.id));
    return index.filter((i) => i.starred);
  });
}

// ---------- lifecycle ----------
async function setup() {
  chrome.alarms.create("cleanup", { periodInMinutes: 15 });
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await withIndex(prune);
}

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "cleanup") withIndex(prune);
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  tab = tab || (await activeTab());
  if (!tab) return;
  if (command === "capture-visible") captureVisible(tab);
  if (command === "capture-region") startRegion(tab.id);
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg.type) {
      case "save-text":
        await saveText(msg);
        return { ok: true };
      case "region-selected":
        return captureRegion(sender.tab, msg.rect, msg.viewportWidth);
      case "capture-visible": {
        const tab = msg.tabId ? await chrome.tabs.get(msg.tabId) : await activeTab();
        return captureVisible(tab);
      }
      case "start-region": {
        const tab = msg.tabId ? { id: msg.tabId } : await activeTab();
        return startRegion(tab.id);
      }
      case "update":
        await updateItem(msg.id, msg.patch);
        return { ok: true };
      case "delete":
        await deleteItem(msg.id);
        return { ok: true };
      case "clear-unstarred":
        await clearUnstarred();
        return { ok: true };
      case "cleanup":
        await withIndex(prune);
        return { ok: true };
      default:
        return { ok: false };
    }
  })().then(reply);
  return true;
});
