const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const sourceDir = process.env.EASY_SOURCE || path.resolve(__dirname, '..');

class Element {
  constructor(tag = 'div') { this.tagName = tag.toUpperCase(); this.nodeType = 1; this.style = {}; this.attrs = {}; this.listeners = {}; this.children = []; this.value = ''; this.classList = { add() {}, remove() {}, toggle() {} }; }
  setAttribute(k,v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(el) { el.parent = this; this.children.push(el); return el; }
  append(el) { this.appendChild(el); }
  remove() { this.removed = true; if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this); }
  contains(el) { return this === el || this.children.some(x => x.contains?.(el)); }
  closest(selector) { return selector === '[data-easy-ui]' && 'data-easy-ui' in this.attrs ? this : this.parent?.closest?.(selector); }
  attachShadow() { return this.shadowRoot = new Element('shadow'); }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  removeEventListener() {}
  emit(name, e = {}) { return Promise.all((this.listeners[name] || []).map(fn => fn({ target: this, preventDefault() {}, stopImmediatePropagation() {}, ...e }))); }
  set innerHTML(html) { this.html = html; this.elements = {}; for (const name of ['button', '.t', '.x']) if (html.includes(name === 'button' ? '<button' : `class="${name.slice(1)}"`)) this.elements[name] = new Element(name === 'button' ? 'button' : 'div'); }
  querySelector(s) { return this.elements?.[s] || null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { left: 40, right: 160, top: 40, bottom: 60, width: 120, height: 20 }; }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  select() { this.selectionStart = 0; this.selectionEnd = this.value.length; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  setSelectionRange(s,e) { this.selectionStart = s; this.selectionEnd = e; }
  dispatchEvent() {}
}
function content({ settings, delayed = false, clipboardFails = false, fallbackWorks = true, hostname = 'example.com', pathname = '/', index = [] } = {}) {
  const document = new Element('document'); document.documentElement = new Element('html'); document.body = new Element('body'); document.title = 'Example';
  document.createElement = tag => { const el = new Element(tag); el.ownerDocument = document; return el; };
  document.createTextNode = text => ({ textContent: text });
  const selection = { text: 'hello', rangeCount: 1, toString() { return this.text; }, getRangeAt() { return { getBoundingClientRect: () => new Element().getBoundingClientRect(), cloneRange() { return this; } }; }, removeAllRanges() {}, addRange() {} };
  const window = new Element('window'); window.getSelection = () => selection; window.innerWidth = 1024; window.innerHeight = 800;
  const messages = [], writes = [], fallbackTexts = [], timers = []; let storageListener, resolveLoad;
  const store = { index, ...(settings === undefined ? {} : { settings }) };
  const chrome = { runtime: { id: 'easy', sendMessage: async msg => { messages.push(msg); return { ok: true }; }, onMessage: { addListener() {} } }, storage: { local: { get: () => delayed ? new Promise(r => { resolveLoad = r; }) : Promise.resolve(store) }, onChanged: { addListener(fn) { storageListener = fn; } } } };
  document.execCommand = (command, _ui, text) => { if (command === 'insertText') { document.activeElement.value = text; return true; } if (command === 'copy') { fallbackTexts.push(document.activeElement?.value ?? selection.text); return fallbackWorks; } return false; };
  const context = vm.createContext({ window, document, chrome, navigator: { clipboard: { writeText: async text => { if (clipboardFails) throw Error('denied'); writes.push(text); } } }, location: { hostname, pathname, href: `https://${hostname}${pathname}` }, console, Date, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {}, requestAnimationFrame: fn => fn(), Event: class {}, InputEvent: class {}, HTMLInputElement: class {}, HTMLTextAreaElement: class {} });
  vm.runInContext(fs.readFileSync(path.join(sourceDir, 'content.js'), 'utf8'), context);
  const tick = async () => { await Promise.resolve(); while (timers.length) { await timers.shift()(); await Promise.resolve(); } await new Promise(r => setImmediate(r)); };
  const select = async text => { selection.text = text; await document.emit('selectionchange'); await document.emit('mouseup', { button: 0 }); await tick(); };
  const assist = () => document.documentElement.children.find(el => !el.removed && el.shadowRoot?.querySelector('button'));
  return { document, window, selection, messages, writes, fallbackTexts, tick, select, assist, load: async () => { resolveLoad(store); await tick(); }, settings: async value => { store.settings = value; storageListener({ settings: { newValue: value } }, 'local'); await tick(); } };
}
function background(store = {}) {
  const chrome = { storage: { local: { get: async key => typeof key === 'string' ? { [key]: store[key] } : store, set: async data => Object.assign(store, data), remove: async () => {} } }, runtime: { onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener() {} } }, alarms: { onAlarm: { addListener() {} } }, commands: { onCommand: { addListener() {} } } };
  const context = vm.createContext({ chrome, console, Date, Math }); vm.runInContext(fs.readFileSync(path.join(sourceDir, 'background.js'), 'utf8'), context);
  return { store, call: (expr) => vm.runInContext(expr, context) };
}

// Catches selection side effects caused by optimistic defaults before storage resolves.
test('capture waits for settings to load', async () => { const h = content({ delayed: true }); await h.select('before'); await h.document.emit('copy'); await h.tick(); assert.equal(h.writes.length, 0); assert.equal(h.messages.length, 0); assert.equal(h.assist(), undefined); await h.load(); });
// Catches accidental select-to-copy and trimming at either clipboard/storage boundary.
test('new installs ask before copying and preserve exact whitespace', async () => { const h = content(); await h.tick(); await h.select('  hello\n '); assert.equal(h.writes.length, 0); assert.equal(h.messages.length, 0); const ui = h.assist(); assert.ok(ui, 'selection offers Copy'); await ui.shadowRoot.querySelector('button').emit('click'); await h.tick(); assert.deepEqual(h.writes, ['  hello\n ']); assert.equal(h.messages[0].text, '  hello\n '); });
// Catches a legacy opt-out being overwritten by Ask or Auto defaults.
test('legacy manual selection has no action but native copy saves exact text', async () => { const h = content({ settings: { autoCopy: false, toasts: false } }); await h.tick(); await h.select('\n manual '); assert.equal(h.assist(), undefined); assert.equal(h.messages.length, 0); await h.document.emit('copy'); await h.tick(); assert.equal(h.messages[0].text, '\n manual '); });
// Catches accidental automatic clipboard replacement while editing.
test('legacy auto mode skips editor selections but captures page selections', async () => { const h = content({ settings: { autoCopy: true, toasts: false } }); await h.tick(); const field = h.document.createElement('textarea'); field.value = 'draft'; field.selectionStart = 0; field.selectionEnd = 5; h.document.activeElement = field; await h.select('draft'); assert.equal(h.writes.length, 0); h.document.activeElement = null; await h.select('page'); assert.deepEqual(h.writes, ['page']); });
// Catches stale prompts surviving a changed capture policy.
test('Ask action dismisses on pause, collapse, Escape, scroll and outside click', async () => { const h = content({ settings: { selectionMode: 'ask', toasts: false } }); await h.tick(); for (const action of [async () => h.settings({ selectionMode: 'ask', capturePaused: true }), async () => h.select(''), async () => h.window.emit('keydown', { key: 'Escape' }), async () => h.window.emit('scroll'), async () => h.document.emit('mousedown', { target: h.document.body })]) { await h.settings({ selectionMode: 'ask', capturePaused: false }); await h.select('prompt'); assert.ok(h.assist()); await action(); await h.tick(); assert.equal(h.assist(), undefined); } });
// Catches clipboard fallback copying the page's live selection rather than the requested string.
test('clipboard fallback copies supplied text and restores focused selection', async () => { const h = content({ settings: { selectionMode: 'ask', toasts: false }, clipboardFails: true }); await h.tick(); await h.select('  selected\n'); const ui = h.assist(); h.selection.text = 'unrelated changed selection'; await ui.shadowRoot.querySelector('button').emit('click'); await h.tick(); assert.deepEqual(h.fallbackTexts, ['  selected\n']); assert.equal(h.messages[0].text, '  selected\n'); });
// Catches false success feedback and recording a failed automatic copy as the latest capture.
test('failed automatic clipboard write does not save or claim Copied', async () => { const h = content({ settings: { selectionMode: 'auto' }, clipboardFails: true, fallbackWorks: false }); await h.tick(); await h.select('unable'); assert.equal(h.messages.length, 0); const texts = h.document.documentElement.children.map(el => el.shadowRoot?.querySelector('.x')?.textContent || ''); assert.ok(texts.some(text => /couldn.t copy|copy failed/i.test(text))); });
// Catches captures from disabled/blocked/sensitive contexts.
test('paused, blocked and password copy events never enter history', async () => { for (const settings of [{ capturePaused: true }, { blocklist: ['example.com'] }, {}]) { const h = content({ settings }); await h.tick(); if (!settings.capturePaused && !settings.blocklist) { const el = h.document.createElement('input'); el.type = 'password'; h.document.activeElement = el; } await h.document.emit('copy'); await h.tick(); assert.equal(h.messages.length, 0); } });
// Catches intercepting normal Enter before opt-in or in custom/readonly editors.
test('normal Enter and unsupported Enter targets keep native behavior', async () => { for (const options of [{}, { settings: { enterPaste: true }, hostname: 'docs.google.com', pathname: '/document/d/123/edit' }, { settings: { enterPaste: true }, readonly: true }, { settings: { enterPaste: true }, disabled: true }, { settings: { enterPaste: true }, repeat: true }, { settings: { enterPaste: true }, composing: true }]) { const h = content({ ...options, index: [{ id: 'latest', type: 'text', text: 'paste', expiresAt: 9999999999999, touchedAt: 1 }] }); await h.tick(); const field = h.document.createElement('textarea'); field.readOnly = !!options.readonly; field.disabled = !!options.disabled; let prevented = false; await h.window.emit('keydown', { target: field, key: 'Enter', repeat: options.repeat, isComposing: options.composing, preventDefault() { prevented = true; } }); assert.equal(prevented, false); } });
// Catches old item usage changing which clip Enter/paste considers latest.
test('usage timestamps do not reorder latest copy and explicit copies do', async () => { const b = background({ settings: {}, index: [{ id: 'old', type: 'text', text: 'old', createdAt: 1, touchedAt: 1, copiedAt: 1, expiresAt: 9999999999999 }, { id: 'new', type: 'text', text: 'new', createdAt: 2, touchedAt: 2, copiedAt: 2, expiresAt: 9999999999999 }] }); await b.call(`updateItem('old', {touch:true})`); assert.equal(b.call('latestText(' + JSON.stringify(b.store.index) + ').text'), 'new'); assert.ok(b.store.index[0].lastUsedAt > 2); await b.call(`updateItem('old', {copied:true})`); assert.equal(b.call('latestText(' + JSON.stringify(b.store.index) + ').text'), 'old'); });
// Catches missing copy timestamps on new capture or duplicate captures.
test('saved text records copy time including duplicate capture', async () => { const b = background({ index: [] }); await b.call(`saveText({text:'  exact ', url:'u', title:'t'})`); assert.equal(b.store.index[0].text, '  exact '); assert.ok(b.store.index[0].copiedAt); b.store.index[0].copiedAt = 1; await b.call(`saveText({text:'  exact ', url:'u', title:'t'})`); assert.equal(b.store.index.length, 1); assert.ok(b.store.index[0].copiedAt > 1); });
// Catches changed defaults altering fresh installs and legacy modes.
test('new default settings use Ask and normal Enter with legacy mode mapping', async () => { const b = background(); const fresh = await b.call('getSettings()'); assert.equal(fresh.selectionMode, 'ask'); assert.equal(fresh.enterPaste, false); assert.equal(fresh.capturePaused, false); b.store.settings = { autoCopy: true }; assert.equal((await b.call('getSettings()')).selectionMode, 'auto'); b.store.settings = { autoCopy: false }; assert.equal((await b.call('getSettings()')).selectionMode, 'manual'); });

// Catches an already scheduled selection callback reopening a dismissed action.
test('scroll and Escape cancel pending selection prompts', async () => { for (const type of ['scroll', 'keydown']) { const h = content({ settings: { selectionMode: 'ask' } }); await h.tick(); await h.document.emit('selectionchange'); await h.window.emit(type, { key: 'Escape' }); await h.tick(); assert.equal(h.assist(), undefined); } });
// Catches the custom-editor paste exclusion accidentally enabling auto capture there.
test('automatic mode skips Google Docs editable selection', async () => { const h = content({ settings: { selectionMode: 'auto', toasts: false }, hostname: 'docs.google.com', pathname: '/document/d/123/edit' }); await h.tick(); const field = h.document.createElement('div'); field.isContentEditable = true; h.document.activeElement = field; await h.select('document draft'); assert.equal(h.writes.length, 0); });
// Catches use of touchedAt in content ordering, and verifies the opted-in insertion path.
test('opted-in Enter inserts latest actual copy and records usage', async () => { const h = content({ settings: { enterPaste: true }, index: [{ id: 'old', type: 'text', text: 'old', touchedAt: 99, copiedAt: 1, expiresAt: 9999999999999 }, { id: 'new', type: 'text', text: '  new\n', touchedAt: 2, copiedAt: 2, expiresAt: 9999999999999 }] }); await h.tick(); const field = h.document.createElement('textarea'); h.document.activeElement = field; let prevented = false; await h.window.emit('keydown', { target: field, key: 'Enter', preventDefault() { prevented = true; } }); assert.equal(prevented, true); assert.equal(field.value, '  new\n'); assert.equal(h.messages[0].id, 'new'); assert.equal(h.messages[0].patch.touch, true); });
// Catches legacy clips jumping to latest after usage before they receive copiedAt.
test('using a legacy item freezes historical copy order', async () => { const b = background({ index: [{ id: 'old', type: 'text', text: 'old', touchedAt: 10, createdAt: 1, expiresAt: 9999999999999 }, { id: 'new', type: 'text', text: 'new', touchedAt: 20, createdAt: 2, expiresAt: 9999999999999 }] }); await b.call("updateItem('old', {touch:true})"); assert.equal(b.store.index[0].copiedAt, 10); assert.equal(b.call('latestText(' + JSON.stringify(b.store.index) + ').text'), 'new'); });
// Catches fallback disrupting an editor's active selection.
test('fallback preserves editor focus and selected offsets', async () => { const h = content({ settings: { selectionMode: 'ask', toasts: false }, clipboardFails: true }); await h.tick(); const field = h.document.createElement('textarea'); field.value = '  draft content'; field.selectionStart = 2; field.selectionEnd = 7; h.document.activeElement = field; await h.select(''); assert.ok(h.assist()); await h.assist().shadowRoot.querySelector('button').emit('click'); await h.tick(); assert.equal(h.document.activeElement, field); assert.equal(field.selectionStart, 2); assert.equal(field.selectionEnd, 7); assert.deepEqual(h.fallbackTexts, ['draft']); });
// Catches content running before first-install setup has persisted the default exclusions.
test('fresh capture settings protect default excluded domains', async () => { const h = content({ hostname: 'accounts.google.com' }); await h.tick(); await h.select('account text'); assert.equal(h.assist(), undefined); await h.document.emit('copy'); await h.tick(); assert.equal(h.messages.length, 0); });
// Catches deleted/reset settings retaining a prior opt-in to Enter interception.
test('reset settings restore normal Enter instead of retaining old opt-ins', async () => { const h = content({ settings: { enterPaste: true }, index: [{ id: 'latest', type: 'text', text: 'paste', expiresAt: 9999999999999, touchedAt: 1 }] }); await h.tick(); await h.settings(undefined); const field = h.document.createElement('textarea'); h.document.activeElement = field; let prevented = false; await h.window.emit('keydown', { target: field, key: 'Enter', preventDefault() { prevented = true; } }); assert.equal(prevented, false); });
// Catches automatic capture inside an editor when focus remains on its outer page.
test('automatic mode skips selections anchored inside contenteditable descendants', async () => { const h = content({ settings: { selectionMode: 'auto', toasts: false } }); await h.tick(); const node = h.document.createElement('span'); node.isContentEditable = true; h.selection.anchorNode = { nodeType: 3, parentElement: node }; h.document.activeElement = h.document.body; await h.select('editing selection'); assert.equal(h.writes.length, 0); });
// Catches clipboard writes/prompts for intermediate text while a mouse drag is still active.
for (const selectionMode of ['ask', 'auto']) {
  test(`${selectionMode} waits for primary mouse release before processing a selection`, async () => {
    const h = content({ settings: { selectionMode, toasts: false } });
    await h.tick();
    await h.document.emit('mousedown', { target: h.document.body, button: 0 });
    for (const text of ['partial', 'final selection']) {
      h.selection.text = text;
      await h.document.emit('selectionchange');
      await h.tick();
      assert.equal(h.writes.length, 0, `${selectionMode} leaves clipboard unchanged during drag`);
      assert.equal(h.messages.length, 0, `${selectionMode} leaves history unchanged during drag`);
      assert.equal(h.assist(), undefined, `${selectionMode} does not show a button during drag`);
    }
    await h.document.emit('mouseup', { button: 0 });
    await h.tick();
    if (selectionMode === 'auto') {
      assert.deepEqual(h.writes, ['final selection']);
      assert.equal(h.messages[0].text, 'final selection');
    } else {
      assert.ok(h.assist());
      assert.equal(h.writes.length, 0);
    }
  });
}
// Catches pointer tracking accidentally requiring mouseup for keyboard/screen-reader selections.
test('keyboard and accessible selection updates still offer the Ask action', async () => {
  const h = content({ settings: { selectionMode: 'ask', toasts: false } });
  await h.tick();
  h.selection.text = 'keyboard selection';
  await h.document.emit('selectionchange');
  await h.document.emit('keyup', { key: 'ArrowRight', shiftKey: true });
  await h.tick();
  assert.ok(h.assist());
  assert.equal(h.writes.length, 0);
});
