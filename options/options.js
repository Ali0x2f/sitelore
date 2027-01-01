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
  $('maxTokensPerRun').value = settings.llm.maxTokensPerRun;
  $('batchTokens').value = settings.llm.batchTokens;
  for (const k of CHECKS) $(k).checked = !!settings[k];
  for (const k of SELECTS) $(k).value = settings[k];
  showMuted(settings.vulnMuted);
  showBlocked();
  $('techDbUrl').value = settings.techDbUrl || '';
  $('bodyCapKB').value = Math.round(settings.bodyCapBytes / 1024);
  $('probeDelayMs').value = settings.probeDelayMs;
  showSites(settings.enabledSites);
  techStatus();
}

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
    h('button', { class: 'link', 'aria-label': `Stop recording ${o}`, onclick: async () => { await send('toggleCapture', { origin: o, on: false }); showSites((await send('getSettings')).enabledSites); } }, 'Stop recording'))) : [h('span', { class: 'muted' }, 'None yet. Use the SiteLore button in the toolbar.')]));
}

/** The exceptions to the switch above it: allowed sites while it is on, blocked ones while it is off. */
function showBlocked() {
  const all = $('blockAll').checked;
  const list = all ? settings.blockExcept : settings.blockSites;
  $('blockTitle').textContent = all ? 'Sites where trackers are allowed' : 'Sites where trackers are blocked';
  fill($('blockBox'), ...(list.length ? list.map((o) => h('span', { class: 'pill mono' }, o.replace(/^https?:\/\//, ''),
    h('button', { class: 'link', 'aria-label': `Remove ${o}`, onclick: async () => {
      const key = all ? 'blockExcept' : 'blockSites';
      settings = await send('saveSettings', { patch: { [key]: settings[key].filter((x) => x !== o) } });
      showBlocked();
    } }, 'Remove'))) : [h('span', { class: 'muted' }, all ? 'None.' : 'None yet. Use the switch in the toolbar popup.')]));
}
$('blockAll').addEventListener('change', showBlocked);

function showMuted(list) {
  fill($('mutedBox'), ...(list.length ? list.map((o) => h('span', { class: 'pill mono' }, o.replace(/^https?:\/\//, ''),
    h('button', { class: 'link', 'aria-label': `Turn alerts on for ${o}`, onclick: async () => { await send('muteVulns', { origin: o, on: false }); showMuted((await send('getSettings')).vulnMuted); } }, 'Unmute'))) : [h('span', { class: 'muted' }, 'None. Mute a site from the toolbar popup.')]));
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
  const num = (id, min, fallback) => Math.max(min, Number($(id).value) || fallback);
  try {
    await send('saveSettings', { patch: {
      ...Object.fromEntries(CHECKS.map((k) => [k, $(k).checked])),
      ...Object.fromEntries(SELECTS.map((k) => [k, $(k).value])),
      vulnRecheck: Number($('vulnRecheck').value),
      techDbUrl: $('techDbUrl').value.trim() || 'https://raw.githubusercontent.com/enthec/webappanalyzer/main/src',
      bodyCapBytes: num('bodyCapKB', 16, 2048) * 1024,
      probeDelayMs: num('probeDelayMs', 200, 800),
      llm: {
        bulkProvider: $('bulkProvider').value,
        synthProvider: $('synthProvider').value,
        maxTokensPerRun: num('maxTokensPerRun', 1000, 60000),
        batchTokens: num('batchTokens', 500, 3500),
        providers: Object.fromEntries(Object.entries(rows).map(([k, row]) => [k, readRow(row)])),
      },
    } });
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
