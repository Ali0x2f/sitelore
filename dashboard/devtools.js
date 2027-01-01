// Tools for developers: copy a request as code, TypeScript types, more export formats, the quick
// search (Ctrl+K) and the other keyboard shortcuts.
import { h, fill } from '../ui/api.js';
import { LANGUAGES, requestOf, snippet } from '../lib/snippets.js';
import { endpointTypes, apiTypes } from '../lib/typescript.js';
import { toHAR } from '../lib/har.js';
import { rank } from '../lib/quicksearch.js';
import { groupFindings } from '../lib/summary.js';
import { safeUrl, truncate } from '../lib/util.js';

const LANGUAGE = 'sitelore:copyAs'; // the choice, kept in this browser for all sites
const remembered = () => { try { return localStorage.getItem(LANGUAGE); } catch { return null; } };

// ---------------------------------------------------------------- details panel
/** What goes above the samples in an endpoint's details. */
export function copyAs(endpoint, samples, ui) {
  const request = requestOf(endpoint, samples);
  const types = endpointTypes(endpoint);
  if (!request && !types) return null;
  return h('div', { class: 'dev' }, request ? codeOf(request, ui) : null, types ? typesOf(types, ui) : null);
}

function codeOf(request, ui) {
  const pre = h('pre', { tabindex: '0', 'aria-label': 'Code' });
  const notes = h('div', { class: 'muted small' });
  let code = '';
  const draw = (language) => {
    const s = snippet(language, request);
    code = s.code;
    fill(pre, code);
    fill(notes, ...s.notes.map((n) => h('p', {}, n)));
  };
  const select = h('select', { 'aria-label': 'Language', 'data-k': 'dev:language', onchange: () => { try { localStorage.setItem(LANGUAGE, select.value); } catch { /* works, only not remembered */ } draw(select.value); } },
    ...Object.entries(LANGUAGES).map(([id, name]) => h('option', { value: id }, name)));
  select.value = Object.hasOwn(LANGUAGES, remembered() || '') ? remembered() : 'curl';
  draw(select.value);
  return h('div', {}, h('div', { class: 'dev-bar' }, h('h3', {}, 'Copy as code'), select,
    h('button', { onclick: () => ui.copy(code, `Copied as ${LANGUAGES[select.value]}`) }, 'Copy')), pre, notes);
}

function typesOf(text, ui) {
  const open = ui.state.open.has('dev:types'); // stays as you left it for the next address
  return h('details', { open, 'data-k': 'dev:types', ontoggle: (e) => { if (e.target.open) ui.state.open.add('dev:types'); else ui.state.open.delete('dev:types'); } },
    h('summary', {}, 'TypeScript types'),
    h('div', { class: 'dev-bar' }, h('p', { class: 'muted small' }, 'Worked out from the answers seen so far. A field is optional (?) when it was missing at least once.'),
      h('button', { onclick: () => ui.copy(text, 'TypeScript types copied') }, 'Copy')),
    h('pre', { tabindex: '0', 'aria-label': 'TypeScript types' }, text));
}

// ---------------------------------------------------------------- exports
/** Extra exports: id → { label, note, run(ui) }. They are listed in the Export menu. */
export const EXPORTS = {
  types: { label: 'TypeScript types', note: 'What the site sends and receives (.d.ts)', async run(ui) {
    const { text, count } = apiTypes(await ui.send('exportSite', { origin: ui.state.origin }));
    if (!count) { ui.say('No fields recorded yet. Use the site while recording, then export again.'); return; }
    ui.save('.d.ts', text, 'text/plain');
    ui.say(`Types of ${count} ${count === 1 ? 'address' : 'addresses'} saved to your downloads. They are worked out from traffic.`);
  } },
  har: { label: 'HAR file', note: 'For the browser’s network tools and other analysers (.har)', async run(ui) {
    const data = await ui.send('exportSite', { origin: ui.state.origin });
    const har = toHAR(data, { version: browser.runtime.getManifest?.().version });
    const n = har.log.entries.length;
    if (!n) { ui.say('No requests recorded yet. Use the site while recording, then export again.'); return; }
    ui.save('.har', JSON.stringify(har, null, 1), 'application/json');
    ui.say(`${n === 1 ? 'The last request' : `The last ${n.toLocaleString()} requests`} saved to your downloads. Cookies are left out, passwords, tokens and personal fields are masked.`);
  } },
};

// ---------------------------------------------------------------- where you can go
const MAC = /mac/i.test(globalThis.navigator?.platform || '');
const SEARCH_KEY = MAC ? 'Cmd+K' : 'Ctrl+K';
const GO = { s: 'summary', t: 'traffic', d: 'storage', p: 'speed', e: 'security', c: 'changes' };
// other words for a section
const WORDS = { summary: 'overview findings risk verdict technologies companies', traffic: 'addresses endpoints requests network', storage: 'cookies local storage session', speed: 'performance loading size', security: 'headers protection', changes: 'history', ask: 'chat' };
const TRAFFIC = [['api', 'API', 'endpoints data'], ['graphql', 'GraphQL', 'queries schema'], ['live', 'Live messages', 'websocket'], ['pages', 'Pages', 'visited'], ['trackers', 'Trackers', 'tracking'], ['requests', 'Every request', 'log network']];
const SETTINGS = [['protection', 'Tracker protection', 'block trackers ads privacy'], ['recording', 'Recording', 'capture sites'], ['looking', 'What to look for', 'technologies logos live messages deep watch'], ['alerts', 'Vulnerability alerts', 'notifications muted'], ['privacy', 'Privacy', 'exports values secrets'], ['ai', 'AI', 'provider model key tokens'], ['advanced', 'Advanced', 'probing rules limits']];

let ui = null;
const $ = (id) => document.getElementById(id);
const nav = () => [...document.querySelectorAll('#tabs a[data-tab]')].filter((a) => !a.hidden);

/** Leave for another section. The keyboard continues there, not where the search was opened. */
function goTo(tab) {
  if (!ui.state.origin) return;
  ui.closeDrawer();
  ui.go(tab);
  $('view')?.focus({ preventScroll: true });
}

/** A menu entry of the page: found with its label and note, and run by pressing the real button. */
function fromMenu(button, prefix = '') {
  const note = button.querySelector('small');
  const label = [...button.childNodes].filter((n) => n !== note).map((n) => n.textContent).join('').trim();
  return { kind: 'Action', label: prefix + label, hint: note?.textContent || '', run: () => button.click() };
}

/** Everything that is known without asking the database. */
function itemsNow() {
  const { state } = ui;
  const items = [];
  const sites = state.sites.map((s) => ({ kind: 'Site', label: ui.nameOf(s.origin), hint: s.origin === state.origin ? 'open now' : '', start: s.origin !== state.origin, run: () => { ui.routeTo(s.origin, 'summary'); $('view')?.focus({ preventScroll: true }); } }));
  if (state.origin) {
    for (const a of nav()) items.push({ kind: 'Section', label: a.textContent.trim(), words: WORDS[a.dataset.tab], start: true, run: () => goTo(a.dataset.tab) });
    for (const [id, label, words] of TRAFFIC) items.push({ kind: 'Section', label, hint: 'Traffic', words, run: () => goTo(`traffic/${id}`) });
    const check = $('checkBtn');
    if (check && !check.disabled) items.push({ kind: 'Action', label: 'Check this site', hint: state.site?.lastCheck ? 'Again' : '', words: 'scan', start: true, run: () => check.click() });
    const record = $('captureToggle');
    if (record && !record.disabled) items.push({ kind: 'Action', label: record.checked ? 'Stop recording this site' : 'Record this site', words: 'capture', run: () => record.click() });
    for (const b of document.querySelectorAll('#exportMenu [data-export]')) if (!b.disabled) items.push(fromMenu(b, 'Export: '));
  }
  // the one that deletes stays where it is, behind the menu
  for (const b of document.querySelectorAll('#moreMenu button:not(.danger)')) if (!b.disabled) items.push(fromMenu(b));
  items.push(...sites);
  items.push({ kind: 'Action', label: 'Open the settings', words: 'options preferences', start: true, run: () => browser.runtime.openOptionsPage() });
  for (const [id, label, words] of SETTINGS) items.push({ kind: 'Settings', label, words: `settings ${words}`, start: !state.origin, run: () => browser.tabs.create({ url: browser.runtime.getURL(`options/options.html#${id}`) }) });
  items.push({ kind: 'Action', label: 'Keyboard shortcuts', words: 'keys help', start: true, run: showShortcuts });
  if (state.origin) {
    for (const [name, t] of Object.entries(state.site?.tech || {})) items.push({ kind: 'Technology', label: name, hint: t.version || '', run: () => ui.openTech(name, t) });
    for (const e of [...state.endpoints].sort((a, b) => (b.hits || 0) - (a.hits || 0))) items.push({ kind: 'Address', label: `${e.method === 'INLINE' ? '' : `${e.method} `}${e.template}`, hint: truncate(e.ai?.purpose || '', 80), words: e.category, mono: true, run: () => ui.openEndpoint(e) });
  }
  return items;
}

/** Findings, pages and the names of cookies and stored data. */
async function itemsLater() {
  if (!ui.state.origin) return [];
  const { state } = ui;
  const [findings, storage, pages] = await Promise.all(['getFindings', 'getStorage', 'getPages'].map((type) => ui.load(type).catch(() => null)));
  const seen = new Set();
  return [
    ...groupFindings(findings || []).map((g) => ({ kind: 'Finding', label: g.title, hint: g.label, words: g.items.slice(0, 50).map((f) => f.title).join(' '), run: () => openFinding(g) })),
    ...(pages || []).map((p) => ({ kind: 'Page', label: p.title || safeUrl(p.url)?.pathname || p.url, hint: ui.nameOf(p.url), run: () => { state.filter = p.url; goTo('traffic/pages'); } })),
    ...(storage?.entries || []).filter((e) => !seen.has(e.key) && seen.add(e.key)).map((e) => ({ kind: e.area === 'cookie' ? 'Cookie' : 'Stored data', label: e.key, hint: String(e.kind || '').replace(/-/g, ' '), mono: true, run: () => { Object.assign(state, { stFilter: e.key, stArea: 'all' }); goTo('storage'); } })),
  ];
}

/** Unfold a finding on the Summary, wherever it is listed there. */
function openFinding(group) {
  const { open } = ui.state;
  open.add('findings'); // all of them, not only the first five
  goTo('summary');
  const reveal = () => {
    const info = document.querySelector('#view details[data-k="more:info"]');
    const d = [...document.querySelectorAll('#view details[data-k]')].find((x) => x.dataset.k === `find:${group.key}`) || (group.severity === 'info' ? info : null);
    if (!d) return false;
    d.open = true;
    d.querySelector('summary').focus({ preventScroll: true });
    d.scrollIntoView({ block: 'center' });
    return true;
  };
  // drawn a moment later, and once more when a redraw was already on its way
  const until = Date.now() + 3000;
  const wait = () => { if (ui.state.tab === 'summary' && !reveal() && Date.now() < until) setTimeout(wait, 50); };
  setTimeout(wait, 50);
}

// ---------------------------------------------------------------- the search box
const SHOWN = 50;
let dialog = null; // the one that is open

/** A native dialog: it keeps the keyboard inside, and gives the focus back when it closes. */
function openDialog(attrs, ...children) {
  dialog?.close();
  const own = h('dialog', attrs, ...children);
  own.addEventListener('close', () => { if (dialog === own) dialog = null; own.remove(); });
  own.addEventListener('click', (e) => { if (e.target === own) own.close(); }); // beside the box
  own.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Escape closes this, not also the panel behind it
    if (e.key === 'Escape' || isSearchKey(e)) { e.preventDefault(); own.close(); }
  });
  document.body.append(own);
  dialog = own;
  own.showModal();
  return own;
}

/** Opens the quick search. For a button in the header, too. */
export function openPalette() {
  if (!ui) return;
  let items = itemsNow();
  let found = [];
  let at = 0;
  let moved = false;
  const input = h('input', { type: 'text', role: 'combobox', 'aria-label': 'Search SiteLore', 'aria-expanded': 'true', 'aria-controls': 'quickList', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false', maxlength: '200',
    placeholder: ui.state.origin ? 'Go to a section, address, cookie, page…' : 'Go to a site or setting' });
  const list = h('ul', { id: 'quickList', role: 'listbox', 'aria-label': 'Results' });
  const status = h('p', { class: 'muted small', role: 'status' });
  const choose = (item) => { if (!item) return; dialog?.close(); item.run(); };

  const mark = () => {
    [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === at)));
    const li = list.children[at];
    if (li) input.setAttribute('aria-activedescendant', li.id); else input.removeAttribute('aria-activedescendant');
    li?.scrollIntoView({ block: 'nearest' });
  };
  const draw = () => {
    const all = rank(items, input.value);
    const before = found[at];
    found = all.slice(0, SHOWN);
    at = moved && found.includes(before) ? found.indexOf(before) : 0; // findings and pages arrive later: stay on what was picked
    fill(list, ...found.map((x, i) => h('li', { id: `quick${i}`, role: 'option', 'aria-selected': 'false', onclick: () => choose(x) },
      h('span', { class: x.mono ? 'mono what' : 'what' }, x.label, x.hint ? h('span', { class: 'muted' }, ` ${truncate(x.hint, 120)}`) : null),
      h('span', { class: 'muted kind' }, x.kind))));
    status.textContent = !found.length ? 'Nothing found.' : all.length > SHOWN ? `The best ${SHOWN} of ${all.length.toLocaleString()}. Type more to narrow it down.` : input.value.trim() ? `${all.length} ${all.length === 1 ? 'result' : 'results'}` : 'Arrow keys to choose, Enter to open.';
    mark();
  };
  input.addEventListener('input', () => { moved = false; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step && found.length) {
      e.preventDefault();
      moved = true;
      at = Math.abs(step) === 1 ? (at + step + found.length) % found.length : Math.min(found.length - 1, Math.max(0, at + step));
      mark();
    } else if (e.key === 'Enter') { e.preventDefault(); choose(found[at]); }
  });
  const own = openDialog({ class: 'quick', 'aria-label': 'Quick search' }, h('div', { class: 'quick-top' }, input, h('button', { onclick: () => own.close() }, 'Close')), list, status);
  input.focus();
  draw();
  itemsLater().then((more) => { if (more.length && dialog === own) { items = [...items, ...more]; draw(); } }).catch((e) => console.error(e));
}

function showShortcuts() {
  const row = (keys, text) => h('tr', {}, h('th', { scope: 'row' }, ...keys.flatMap((k, i) => [i ? ' ' : null, h('kbd', {}, k)])), h('td', {}, text));
  const label = (tab) => nav().find((a) => a.dataset.tab === tab)?.textContent.trim();
  const own = openDialog({ class: 'quick keys', 'aria-label': 'Keyboard shortcuts' },
    h('div', { class: 'quick-top' }, h('h2', {}, 'Keyboard shortcuts'), h('button', { onclick: () => own.close() }, 'Close')),
    h('table', {}, h('tbody', {}, row([SEARCH_KEY], 'Quick search'), row(['/'], 'Quick search, when you are not typing'),
      ...Object.entries(GO).filter(([, tab]) => label(tab)).map(([k, tab]) => row(['g', k], `Go to ${label(tab)}`)),
      row(['Esc'], 'Close what is open'), row(['?'], 'This list'))),
    ui.state.origin ? null : h('p', { class: 'muted small' }, 'The keys that start with g work once a site is open.'));
}

// ---------------------------------------------------------------- shortcuts
const isSearchKey = (e) => e.key.toLowerCase() === 'k' && !e.altKey && !e.shiftKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
// a select jumps to the letter you type; a checkbox or button does nothing with one
const isTyping = (el) => !!el && (el.isContentEditable || /^(textarea|select)$/.test(el.localName) || (el.localName === 'input' && !/^(checkbox|radio|button|submit|reset|file|range|color)$/.test(el.type)));

/** Listens for the shortcuts. Called once when the dashboard starts. */
export function startPalette(from) {
  ui = from;
  let afterG = 0;
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.repeat || !e.key) return;
    const el = document.activeElement;
    // in a text you are writing, Ctrl+K may mean something else. In a search box it does not
    if (isSearchKey(e)) {
      if (el?.localName === 'textarea' || el?.isContentEditable) return;
      e.preventDefault();
      openPalette();
      return;
    }
    const second = Date.now() - afterG < 1500;
    if (e.key !== 'Shift') afterG = 0;
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(el)) return;
    if (e.key === '/') { e.preventDefault(); openPalette(); } // Firefox would open its own quick find
    else if (e.key === '?') { e.preventDefault(); showShortcuts(); }
    else if (e.key === 'g' && !second) afterG = Date.now();
    else if (second && Object.hasOwn(GO, e.key) && nav().some((a) => a.dataset.tab === GO[e.key])) { e.preventDefault(); goTo(GO[e.key]); }
  });
}
