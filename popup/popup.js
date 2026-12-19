import { send, h } from '../ui/api.js';
import { LEVEL_LABEL } from '../lib/sketchy.js';

const $ = (id) => document.getElementById(id);
let origin = null;

async function currentOrigin() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  try { const u = new URL(tab.url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
}

function stat(label, value) { return h('div', { class: 'stat' }, h('b', {}, value ?? 0), h('span', {}, label)); }

async function render() {
  if (!origin) {
    $('origin').textContent = 'Not a web page';
    $('toggle').disabled = true;
    for (const id of ['scan', 'analyze']) $(id).disabled = true;
    return;
  }
  const st = await send('getStatus', { origin });
  $('origin').textContent = origin;
  $('toggle').checked = st.enabled;
  $('state').textContent = st.enabled ? '● Capturing: reload the page to catch everything' : 'Capture is off for this site';
  const live = st.live || { total: 0, byCategory: {} };
  $('stats').replaceChildren(
    stat('requests', st.site?.requestCount ?? live.total),
    stat('endpoints', st.endpointCount),
    stat('findings', st.findingCount),
  );
  const sk = st.site?.sketchyScore;
  $('sketchy').hidden = !sk;
  if (sk) {
    $('sketchy').className = `sketchy ${sk.level}`;
    $('sketchy').replaceChildren(h('span', {}, `🛡 ${LEVEL_LABEL[sk.level]}`), h('b', {}, `${sk.score}/100 · ${sk.count} signals`));
  }
  const cats = st.site?.categories || live.byCategory || {};
  $('cats').replaceChildren(...Object.entries(cats).sort((a, b) => b[1] - a[1])
    .map(([c, n]) => h('span', { class: `pill ${c}` }, `${c} ${n}`)));
}

function flash(text) { $('msg').textContent = text; }

$('toggle').addEventListener('change', async (e) => {
  await send('toggleCapture', { origin, on: e.target.checked });
  render();
});
$('sketchy').addEventListener('click', () => send('openDashboard', { origin }).then(() => window.close()));
$('dash').addEventListener('click', () => send('openDashboard', { origin }).then(() => window.close()));
$('opts').addEventListener('click', (e) => { e.preventDefault(); browser.runtime.openOptionsPage(); });
$('scan').addEventListener('click', async () => {
  flash('Scanning JS bundles…');
  try { const r = await send('scanJS', { origin }); flash(`Found ${r.found} endpoint strings (${r.newEndpoints} new) in ${r.scripts} scripts`); render(); }
  catch (e) { flash('⚠ ' + e.message); }
});
$('analyze').addEventListener('click', async () => {
  flash('Analyzing… (watch the dashboard for progress)');
  try { const r = await send('analyze', { origin }); flash(`Analyzed ${r.analyzed} endpoints · ~${r.tokens} tokens`); }
  catch (e) { flash('⚠ ' + e.message); }
});
browser.runtime.onMessage.addListener((m) => { if (m.type === 'kbUpdated' && m.origin === origin) render(); });

origin = await currentOrigin();
render();
