import { send, h, timeAgo } from '../ui/api.js';
import { LEVEL_LABEL } from '../lib/sketchy.js';

const $ = (id) => document.getElementById(id);
let origin = null;
let aiOn = false;

async function currentOrigin() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  try { const u = new URL(tab.url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
}

const fmt = (n) => Number(n || 0).toLocaleString();
function stat(label, value) { return h('div', { class: 'stat' }, h('span', { class: 'l' }, label), h('span', { class: 'dots' }), h('b', {}, fmt(value))); }

async function render() {
  aiOn = (await send('aiStatus')).enabled;
  $('ai').replaceChildren(aiOn ? h('span', { class: 'ok' }, 'On (optional layer)') : h('span', { class: 'muted' }, 'Off: local mode'));
  $('analyze').textContent = aiOn ? 'AI explain' : 'AI off';
  if (!origin) {
    $('origin').textContent = 'not a web page';
    $('state').textContent = '—';
    for (const id of ['toggle', 'scan', 'hunt', 'analyze']) $(id).disabled = true;
    return;
  }
  const st = await send('getStatus', { origin });
  $('origin').textContent = origin.replace(/^https?:\/\//, '');
  $('toggle').checked = st.enabled;
  $('state').replaceChildren(st.enabled ? h('span', { class: 'ok' }, '● Recording') : h('span', { class: 'muted' }, '○ Off: switch on, then reload'));
  const hs = st.history;
  $('hist').replaceChildren(hs?.last ? h('span', { class: `sev-${hs.last.severity}` }, `changed ${timeAgo(hs.last.ts)}: ${hs.last.title}`)
    : h('span', { class: 'muted' }, hs?.revisions ? `baseline ${timeAgo(hs.since)}, no changes since` : 'no snapshot yet'));
  const site = st.site || {};
  const hosts = Object.values(site.hosts || {});
  $('stats').replaceChildren(
    stat('requests', site.requestCount ?? st.live?.total),
    stat('endpoints', st.endpointCount),
    stat('hosts', hosts.length),
    stat('third-party hosts', hosts.filter((x) => x.thirdParty).length),
    stat('findings', st.findingCount),
  );
  const sk = site.sketchyScore;
  $('sketchy').hidden = !sk;
  if (sk) {
    $('sketchy').className = `sketchy ${sk.level}`;
    $('sketchy').replaceChildren(h('span', {}, `Risk: ${LEVEL_LABEL[sk.level]}`), h('b', {}, `${sk.score}/100`));
  }
  const cats = site.categories || st.live?.byCategory || {};
  $('cats').replaceChildren(...Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([c, n]) => h('span', { class: `pill ${c}` }, `${c} ${n}`)));
}

function flash(text) { const t = text.replace(/^› /, ''); $('msg').textContent = t.charAt(0).toUpperCase() + t.slice(1); }

async function act(label, type, done) {
  flash(`› ${label}…`);
  try { const r = await send(type, { origin }); flash('› ' + (r.message || done(r))); render(); }
  catch (e) { flash('⚠ ' + e.message); }
}

$('toggle').addEventListener('change', async (e) => { await send('toggleCapture', { origin, on: e.target.checked }); render(); });
$('sketchy').addEventListener('click', () => send('openDashboard', { origin }).then(() => window.close()));
$('dash').addEventListener('click', () => send('openDashboard', { origin }).then(() => window.close()));
$('opts').addEventListener('click', (e) => { e.preventDefault(); browser.runtime.openOptionsPage(); });
$('scan').addEventListener('click', () => act('scanning js bundles', 'scanJS', (r) => `${r.newEndpoints} new endpoints`));
$('hunt').addEventListener('click', () => act('searching for hidden things', 'findHidden', (r) => `${r.findings} findings`));
$('analyze').addEventListener('click', () => {
  if (!aiOn) { flash('› AI is optional and off. Enable it in settings if you want explanations.'); return; }
  act('asking the AI', 'analyze', (r) => `${r.analyzed} endpoints explained`);
});
browser.runtime.onMessage.addListener((m) => { if (m.type === 'kbUpdated' && m.origin === origin) render(); });

origin = await currentOrigin();
render();
