import { send, h, timeAgo } from '../ui/api.js';
import { LEVEL_LABEL } from '../lib/sketchy.js';

const $ = (id) => document.getElementById(id);
let origin = null;
let tab = null;
let aiOn = false;
let enabled = false;

async function currentOrigin() {
  [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  try { const u = new URL(tab.url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
}

// ---- "Built with": technologies at a glance (works on any page, captured or not)
const CAT_ORDER = ['CMS', 'Ecommerce', 'Blogs', 'Wikis', 'JavaScript frameworks', 'Web frameworks', 'Static site generator', 'UI frameworks', 'JavaScript libraries', 'Programming languages', 'Databases', 'Web servers', 'Reverse proxies', 'PaaS', 'IaaS', 'CDN', 'Hosting', 'Authentication', 'Payment processors', 'Analytics', 'Tag managers', 'Advertising', 'Security'];
const catRank = (c) => { const i = CAT_ORDER.indexOf(c); return i < 0 ? CAT_ORDER.length : i; };

function renderTech(r) {
  const box = $('tech');
  if (r.off) { box.replaceChildren(h('span', { class: 'muted' }, 'Technology detection is off in Settings.')); $('techNote').textContent = ''; return; }
  if (r.pending || (!r.items.length && r.message)) { box.replaceChildren(h('span', { class: 'muted' }, r.message || 'Loading fingerprints…')); return; }
  if (!r.items.length) {
    box.replaceChildren(h('span', { class: 'muted' }, r.probeBlocked ? 'Firefox does not let extensions read this page.' : 'Nothing recognised yet. Try Capture & reload.'));
    return;
  }
  const groups = new Map();
  for (const t of r.items) {
    const c = t.cats[0] || 'Other';
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(t);
  }
  const rows = [...groups].sort((a, b) => catRank(a[0]) - catRank(b[0]) || b[1].length - a[1].length);
  const shown = rows.slice(0, 7);
  const hiddenCount = rows.slice(7).reduce((n, [, l]) => n + l.length, 0);
  const chip = (t) => h('span', {
    class: 'chip',
    title: [t.description, t.evidence && `Evidence: ${t.evidence}`, t.confidence < 100 && `Confidence ${t.confidence}%`].filter(Boolean).join('\n'),
  }, t.name, t.version ? h('i', {}, ' ' + t.version) : null);
  const row = ([cat, list]) => h('div', { class: 'tech-row' },
    h('span', { class: 'tech-cat', title: cat }, cat),
    h('span', { class: 'tech-list' }, ...list.slice(0, 4).map(chip), list.length > 4 ? h('span', { class: 'dim' }, `+${list.length - 4}`) : null));
  const more = hiddenCount ? h('a', { href: '#', class: 'more', onclick: (e) => { e.preventDefault(); send('openDashboard', { origin }).then(() => window.close()); } }, `+${hiddenCount} more in the dashboard`) : null;
  box.replaceChildren(...shown.map(row), ...(more ? [more] : []));
  $('techNote').replaceChildren(h('a', { href: r.source.repo, target: '_blank', title: `Open-source fingerprints: ${r.source.name} (${r.source.license})` }, r.source.name));
}

let glanceTry = 0;
async function glance() {
  if (!origin || !tab) { $('tech').replaceChildren(h('span', { class: 'muted' }, 'Open a website to see what it is built with.')); return; }
  try {
    const r = await send('techGlance', { tabId: tab.id });
    renderTech(r);
    if (r.pending && glanceTry++ < 30) setTimeout(glance, 2000);
  } catch (e) { $('tech').replaceChildren(h('span', { class: 'muted' }, '⚠ ' + e.message)); }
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
    for (const id of ['toggle', 'scan', 'hunt', 'analyze', 'reload']) $(id).disabled = true;
    return;
  }
  const st = await send('getStatus', { origin });
  $('origin').textContent = origin.replace(/^https?:\/\//, '');
  $('toggle').checked = st.enabled;
  enabled = st.enabled;
  $('reload').textContent = st.enabled ? 'Reload & capture again' : 'Capture & reload';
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
$('reload').addEventListener('click', async () => {
  if (!origin || !tab) return;
  $('reload').disabled = true;
  try {
    if (!enabled) await send('toggleCapture', { origin, on: true });
    flash('› Reloading with capture on. Requests appear as the page loads.');
    await browser.tabs.reload(tab.id, { bypassCache: true }); // skip the cache so every response passes through SiteLore
    await render();
  } catch (e) { flash('⚠ ' + e.message); }
  finally { $('reload').disabled = false; }
});
browser.tabs.onUpdated.addListener((id, info) => {
  if (id === tab?.id && info.status === 'complete') { render(); setTimeout(glance, 800); }
});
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
glance();
