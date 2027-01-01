import { send, h, fill } from '../ui/api.js';

const $ = (id) => document.getElementById(id);
let settings;
let providers;

function providerRow(name, info, cfg) {
  const status = h('div', { class: 'status muted' });
  const base = h('input', { value: cfg.baseUrl || '', 'data-k': 'baseUrl', placeholder: 'Base URL' });
  const model = h('input', { value: cfg.model || '', 'data-k': 'model', placeholder: 'Model' });
  const key = h('input', { type: 'password', value: cfg.apiKey || '', 'data-k': 'apiKey', placeholder: info.needsKey ? 'API key (required)' : 'API key (optional)', autocomplete: 'off' });
  const price = h('input', { type: 'number', step: '0.01', min: '0', value: cfg.pricePer1M ?? '', 'data-k': 'pricePer1M', placeholder: '$ / 1M in', title: 'Optional: input price per 1M tokens, used for cost estimates' });
  const row = h('div', { class: 'prov', 'data-name': name },
    h('b', {}, info.label),
    h('label', {}, 'Base URL', base),
    h('label', {}, 'Model', model),
    h('label', {}, 'API key', key),
    h('label', {}, '$/1M in', price),
    h('button', { onclick: async () => {
      status.className = 'status muted'; status.textContent = 'Testing…';
      try {
        const r = await send('testProvider', { name, cfg: readRow(row) });
        status.className = 'status ' + (r.ok ? '' : 'bad');
        status.textContent = r.ok ? `Connected (${r.usage.in}+${r.usage.out} tokens)` : 'Unexpected reply';
      } catch (e) { status.className = 'status bad'; status.textContent = '⚠ ' + e.message; }
    } }, 'Test'),
    status);
  return row;
}

function readRow(row) {
  const out = {};
  row.querySelectorAll('[data-k]').forEach((el) => {
    out[el.dataset.k] = el.dataset.k === 'pricePer1M' ? (el.value === '' ? '' : Number(el.value)) : el.value.trim();
  });
  return out;
}

const CHECKS = ['blockAll', 'captureAll', 'storeThirdPartyBodies', 'redactForLLM', 'activeProbing', 'exportStorageValues', 'deepWatch', 'techDetect', 'techLogosAll', 'wsCapture'];
const SELECTS = ['vulnCheck', 'vulnBadge', 'vulnNotify', 'vulnRepeat', 'vulnRecheck'];
const rows = {}; // provider name -> its form row, kept while you switch between providers

async function load() {
  [settings, providers] = await Promise.all([send('getSettings'), send('listProviders')]);
  const opts = (sel, first) => [h('option', { value: first[0], selected: !sel || sel === first[0] }, first[1]), ...Object.entries(providers).map(([k, v]) => h('option', { value: k, selected: sel === k }, v.label))];
  fill($('bulkProvider'), ...opts(settings.llm.bulkProvider, ['none', 'None: everything stays on this device']));
  fill($('synthProvider'), ...opts(settings.llm.synthProvider, ['', 'No, use the same one']));
  for (const [k, v] of Object.entries(providers)) rows[k] = providerRow(k, v, settings.llm.providers[k] || {});
  showProviders();
  show(Object.keys(FIELDS));
  showLists();
  techStatus();
}

// ---- every field, with how to read it from the settings, show it, and read it from the page
const TECH_DB = 'https://raw.githubusercontent.com/enthec/webappanalyzer/main/src';
const number = (id, min, max, fallback, unit = 1) => ({
  from: (s) => Math.round((id === 'bodyCapKB' ? s.bodyCapBytes : s[id] ?? s.llm[id]) / unit),
  set: (v) => { $(id).value = v; },
  get: () => Math.min(max, Math.max(min, Math.round(Number($(id).value)) || fallback)),
});
const FIELDS = {
  ...Object.fromEntries(CHECKS.map((k) => [k, { from: (s) => !!s[k], set: (v) => { $(k).checked = v; }, get: () => $(k).checked }])),
  ...Object.fromEntries(SELECTS.map((k) => [k, { from: (s) => String(s[k]), set: (v) => { $(k).value = v; }, get: () => $(k).value }])),
  techDbUrl: { from: (s) => s.techDbUrl || TECH_DB, set: (v) => { $('techDbUrl').value = v; }, get: () => $('techDbUrl').value.trim() || TECH_DB },
  bodyCapKB: number('bodyCapKB', 16, 20480, 2048, 1024),
  probeDelayMs: number('probeDelayMs', 200, 60000, 800),
  maxTokensPerRun: number('maxTokensPerRun', 1000, 10000000, 60000),
  batchTokens: number('batchTokens', 500, 200000, 3500),
  bulkProvider: { from: (s) => s.llm.bulkProvider, set: (v) => { $('bulkProvider').value = v; }, get: () => $('bulkProvider').value },
  synthProvider: { from: (s) => s.llm.synthProvider, set: (v) => { $('synthProvider').value = v; }, get: () => $('synthProvider').value },
};
const shown = {}; // what the page showed before you changed it

function show(keys) { for (const k of keys) { shown[k] = FIELDS[k].from(settings); FIELDS[k].set(shown[k]); } }
function showLists() { showMuted(settings.vulnMuted); showBlocked(); showSites(settings.enabledSites); }

/** Only what you changed here. The popup, the welcome page or a second Settings tab may have saved something else. */
function changes() {
  const patch = {};
  const llm = {};
  for (const [k, field] of Object.entries(FIELDS)) {
    const v = field.get();
    if (v === shown[k]) continue;
    if (k === 'bodyCapKB') patch.bodyCapBytes = v * 1024;
    else if (k === 'vulnRecheck') patch.vulnRecheck = Number(v);
    else if (Object.hasOwn(settings.llm, k)) llm[k] = v;
    else patch[k] = v;
  }
  const forms = Object.entries(rows).map(([k, row]) => [k, readRow(row)]).filter(([k, v]) => Object.entries(v).some(([f, x]) => x !== (settings.llm.providers[k]?.[f] ?? '')));
  if (forms.length) llm.providers = Object.fromEntries(forms);
  return Object.keys(llm).length ? { ...patch, llm } : patch;
}

// saved somewhere else while this page is open: show it, except where you are in the middle of changing it
browser.storage.onChanged.addListener(async (c, area) => {
  if (area !== 'local' || !c.settings || !settings) return;
  const untouched = Object.keys(FIELDS).filter((k) => FIELDS[k].get() === shown[k]);
  settings = await send('getSettings');
  show(untouched);
  showProviders();
  const box = ['blockBox', 'mutedBox', 'sitesBox'].find((id) => $(id).contains(document.activeElement));
  showLists();
  if (box) focusIn(box);
});

/** Only the providers in use are shown. */
function showProviders() {
  const main = $('bulkProvider').value;
  const other = $('synthProvider').value;
  $('aiMore').hidden = main === 'none';
  fill($('mainProvider'), rows[main]);
  fill($('otherProvider'), other && other !== main ? rows[other] : null);
}
$('bulkProvider').addEventListener('change', showProviders);
$('synthProvider').addEventListener('change', showProviders);

function showSites(list) {
  fill($('sitesBox'), ...(list.length ? list.map((o) => h('span', { class: 'pill mono' }, o.replace(/^https?:\/\//, ''),
    h('button', { class: 'link', 'aria-label': `Stop recording ${o}`, onclick: async () => { await send('toggleCapture', { origin: o, on: false }); showSites((await send('getSettings')).enabledSites); focusIn('sitesBox'); } }, 'Stop recording'))) : [h('span', { class: 'muted' }, 'None yet. Use the SiteLore button in the toolbar.')]));
}

/** The button that was pressed is gone after a list is drawn again: go on with the next one. */
function focusIn(id) { const el = $(id).querySelector('button') || $(id); if (el === $(id)) el.tabIndex = -1; el.focus(); }

/** The exceptions to the switch above it: allowed sites while it is on, blocked ones while it is off. */
function showBlocked() {
  const all = $('blockAll').checked;
  const list = all ? settings.blockExcept : settings.blockSites;
  $('blockTitle').textContent = all ? 'Sites where nothing is blocked' : 'Sites where trackers are blocked';
  fill($('blockBox'), ...(list.length ? list.map((o) => h('span', { class: 'pill mono' }, o.replace(/^https?:\/\//, ''),
    h('button', { class: 'link', 'aria-label': `Remove ${o}`, onclick: async () => {
      const key = all ? 'blockExcept' : 'blockSites';
      const now = await send('getSettings'); // the list may have grown since this page was opened
      settings = await send('saveSettings', { patch: { [key]: now[key].filter((x) => x !== o) } });
      showBlocked();
      focusIn('blockBox');
    } }, 'Remove'))) : [h('span', { class: 'muted' }, all ? 'None.' : 'None yet. Use the switch in the toolbar popup.')]));
}
$('blockAll').addEventListener('change', showBlocked);

function showMuted(list) {
  fill($('mutedBox'), ...(list.length ? list.map((o) => h('span', { class: 'pill mono' }, o.replace(/^https?:\/\//, ''),
    h('button', { class: 'link', 'aria-label': `Turn alerts on for ${o}`, onclick: async () => { await send('muteVulns', { origin: o, on: false }); showMuted((await send('getSettings')).vulnMuted); focusIn('mutedBox'); } }, 'Unmute'))) : [h('span', { class: 'muted' }, 'None. Mute a site from the toolbar popup.')]));
}

// ---- unsaved changes are visible, and leaving asks first
let dirty = false;
function setDirty(on) { dirty = on; $('save').disabled = !on; if (on) $('saved').textContent = 'Not saved yet'; }
document.addEventListener('input', () => setDirty(true));
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

$('save').onclick = async () => {
  // Firefox requires consent before website content can go to an AI provider. Ask first, inside the click.
  let consent = true;
  if ($('bulkProvider').value !== 'none') {
    try { consent = await browser.permissions.request({ data_collection: ['websiteContent'] }); } catch { consent = true; }
    if (!consent) { $('bulkProvider').value = 'none'; showProviders(); }
  }
  const address = FIELDS.techDbUrl.get();
  if (!/^https?:\/\/[^\s/]+/.test(address) || !URL.canParse(address)) { $('saved').textContent = '⚠ Not saved: the address of the technology rules is not a web address.'; $('techDbUrl').focus(); return; }
  try {
    settings = await send('saveSettings', { patch: changes() });
    show(Object.keys(FIELDS)); // a number outside its limits was moved to the nearest allowed one
    showProviders();
    setDirty(false);
    $('saved').textContent = consent ? 'Saved' : 'Saved. AI stays off because sharing website content was declined.';
  } catch (e) { $('saved').textContent = '⚠ Not saved: ' + e.message; }
};
async function techStatus() {
  const s = await send('techDbStatus').catch((e) => ({ error: e.message }));
  $('techStatus').textContent = s.error ? `⚠ ${s.error}` : s.downloading ? 'Downloading rules…'
    : s.count ? `${s.count.toLocaleString()} technologies · updated ${new Date(s.fetchedAt).toLocaleString()}` : s.enabled ? 'Rules not downloaded yet' : 'Off';
  if (s.downloading) setTimeout(techStatus, 1500);
}
$('techUpdate').onclick = async (e) => {
  e.target.disabled = true;
  $('techStatus').textContent = 'Downloading rules…';
  try { await send('updateTechDb'); } catch (err) { $('techStatus').textContent = '⚠ ' + err.message; e.target.disabled = false; return; }
  e.target.disabled = false;
  techStatus();
};
$('clearCache').onclick = async () => { await send('clearLLMCache'); $('saved').textContent = 'AI cache cleared'; };

load();
