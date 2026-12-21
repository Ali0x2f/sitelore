import { send, h } from '../ui/api.js';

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
        status.className = 'status ' + (r.ok ? 'ok' : 'bad');
        status.textContent = r.ok ? `✓ Connected (${r.usage.in}+${r.usage.out} tokens)` : '✗ Unexpected reply';
      } catch (e) { status.className = 'status bad'; status.textContent = '✗ ' + e.message; }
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

async function load() {
  [settings, providers] = await Promise.all([send('getSettings'), send('listProviders')]);
  const opts = (sel, withNone) => [
    ...(withNone ? [h('option', { value: '' }, 'Same as bulk tier')] : [h('option', { value: 'none', selected: !sel || sel === 'none' }, 'None: 100% local, no AI')]),
    ...Object.entries(providers).map(([k, v]) => h('option', { value: k, selected: sel === k }, v.label)),
  ];
  $('bulkProvider').replaceChildren(...opts(settings.llm.bulkProvider));
  $('synthProvider').replaceChildren(...opts(settings.llm.synthProvider, true));
  $('providers').replaceChildren(...Object.entries(providers).map(([k, v]) => providerRow(k, v, settings.llm.providers[k] || {})));
  $('maxTokensPerRun').value = settings.llm.maxTokensPerRun;
  $('batchTokens').value = settings.llm.batchTokens;
  for (const k of ['captureAll', 'storeThirdPartyBodies', 'redactForLLM', 'activeProbing', 'exportStorageValues', 'deepWatch', 'techDetect', 'wsCapture']) $(k).checked = !!settings[k];
  $('techDbUrl').value = settings.techDbUrl || '';
  techStatus();
  $('bodyCapKB').value = Math.round(settings.bodyCapBytes / 1024);
  $('probeDelayMs').value = settings.probeDelayMs;
  $('sitesBox').replaceChildren(
    h('div', { class: 'muted', style: 'margin-top:10px' }, 'Sites with capture on:'),
    h('div', { class: 'sitelist' }, ...(settings.enabledSites.length ? settings.enabledSites.map((o) => h('span', { class: 'pill mono' }, o,
      h('a', { href: '#', style: 'margin-left:6px', onclick: async (e) => { e.preventDefault(); await send('toggleCapture', { origin: o, on: false }); load(); } }, '✕'))) : [h('span', { class: 'muted' }, 'none')])));
}

$('save').onclick = async () => {
  // Firefox requires consent before website content can go to an AI provider. Ask first, inside the click.
  let consent = true;
  if ($('bulkProvider').value !== 'none') {
    try { consent = await browser.permissions.request({ data_collection: ['websiteContent'] }); } catch { consent = true; }
    if (!consent) $('bulkProvider').value = 'none';
  }
  const provs = {};
  document.querySelectorAll('.prov').forEach((row) => { provs[row.dataset.name] = readRow(row); });
  await send('saveSettings', { patch: {
    captureAll: $('captureAll').checked,
    storeThirdPartyBodies: $('storeThirdPartyBodies').checked,
    redactForLLM: $('redactForLLM').checked,
    activeProbing: $('activeProbing').checked,
    exportStorageValues: $('exportStorageValues').checked,
    deepWatch: $('deepWatch').checked,
    wsCapture: $('wsCapture').checked,
    techDetect: $('techDetect').checked,
    techDbUrl: $('techDbUrl').value.trim() || 'https://raw.githubusercontent.com/enthec/webappanalyzer/main/src',
    bodyCapBytes: Math.max(16, Number($('bodyCapKB').value) || 2048) * 1024,
    probeDelayMs: Math.max(200, Number($('probeDelayMs').value) || 800),
    llm: {
      bulkProvider: $('bulkProvider').value,
      synthProvider: $('synthProvider').value,
      maxTokensPerRun: Math.max(1000, Number($('maxTokensPerRun').value) || 60000),
      batchTokens: Math.max(500, Number($('batchTokens').value) || 3500),
      providers: provs,
    },
  } });
  $('saved').textContent = consent ? '✓ Saved' : '✓ Saved. AI stays off because the data-sharing permission was declined.';
  setTimeout(() => { $('saved').textContent = ''; }, 2500);
};
async function techStatus() {
  const s = await send('techDbStatus').catch((e) => ({ error: e.message }));
  $('techStatus').textContent = s.error ? `✗ ${s.error}` : s.downloading ? 'Downloading rules…'
    : s.count ? `✓ ${s.count.toLocaleString()} technologies · updated ${new Date(s.fetchedAt).toLocaleString()}` : s.enabled ? 'Rules not downloaded yet' : 'Off';
  if (s.downloading) setTimeout(techStatus, 1500);
}
$('techUpdate').onclick = async (e) => {
  e.target.disabled = true;
  $('techStatus').textContent = 'Downloading rules…';
  try { await send('updateTechDb'); } catch (err) { $('techStatus').textContent = '✗ ' + err.message; e.target.disabled = false; return; }
  e.target.disabled = false;
  techStatus();
};
$('clearCache').onclick = async () => { await send('clearLLMCache'); $('saved').textContent = '✓ AI cache cleared'; };

load();
