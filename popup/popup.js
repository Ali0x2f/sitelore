import { send, h, timeAgo, fill } from '../ui/api.js';
import { logo } from '../ui/logo.js';
import { loadVulns, vulnOf, vulnTag } from '../ui/vuln.js';
import { categoryRank } from '../lib/techdb.js';

const $ = (id) => document.getElementById(id);
let origin = null;
let tab = null;
let enabled = false;

async function currentOrigin() {
  [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  try { const u = new URL(tab.url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
}

// ---- "Built with": technologies at a glance (works on any page, captured or not)
const catRank = categoryRank;

function renderTech(r) {
  const box = $('tech');
  if (r.off) { fill(box, h('span', { class: 'muted' }, 'Technology detection is off in Settings.')); $('techNote').textContent = ''; return; }
  if (r.pending || (!r.items.length && r.message)) { fill(box, h('span', { class: 'muted' }, r.message || 'Loading fingerprints…')); return; }
  if (!r.items.length) {
    fill(box, h('span', { class: 'muted' }, r.probeBlocked ? 'Firefox does not let extensions read this page.' : 'Nothing recognised yet. Try Capture & reload.'));
    return;
  }
  const groups = new Map();
  for (const t of r.items) {
    const c = t.cats[0] || 'Other';
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(t);
  }
  const rows = [...groups].sort((a, b) => catRank(a[0]) - catRank(b[0]) || b[1].length - a[1].length);
  // a vulnerable version is never hidden behind "+n"
  const bad = (t) => !!vulnOf(t.name, t.version);
  for (const [, list] of rows) list.sort((a, b) => bad(b) - bad(a));
  const visible = ([, list], i) => i < 7 || list.some(bad);
  const shown = rows.filter(visible);
  const hiddenCount = rows.filter((r, i) => !visible(r, i)).reduce((n, [, l]) => n + l.length, 0);
  const chip = (t) => h('span', {
    class: 'chip',
    title: [t.description, t.evidence && `Evidence: ${t.evidence}`, t.confidence < 100 && `Confidence ${t.confidence}%`].filter(Boolean).join('\n'),
  }, logo(t.name), t.name, t.version ? h('i', {}, ' ' + t.version) : null, vulnTag(t.name, t.version));
  const row = ([cat, list]) => h('div', { class: 'tech-row' },
    h('span', { class: 'tech-cat', title: cat }, cat),
    h('span', { class: 'tech-list' }, ...list.slice(0, 4).map(chip), list.length > 4 ? h('span', { class: 'dim' }, `+${list.length - 4}`) : null));
  const more = hiddenCount ? h('a', { href: '#', class: 'more', onclick: (e) => { e.preventDefault(); openDashboard('overview'); } }, `+${hiddenCount} more`) : null;
  fill(box, ...shown.map(row), ...(more ? [more] : []));
  fill($('techNote'), h('a', { href: r.source.repo, target: '_blank', title: `Open-source fingerprints: ${r.source.name} (${r.source.license})` }, r.source.name));
}

/** Why the toolbar icon is marked, and the switch to stop alerts for this site. */
async function renderVulns(items) {
  const bad = items.map((t) => ({ ...t, v: vulnOf(t.name, t.version) })).filter((t) => t.v);
  const box = $('vulns');
  box.hidden = !bad.length;
  if (!bad.length) return;
  const s = await send('getSettings');
  const muted = s.vulnMuted.includes(origin);
  const alerts = s.vulnCheck !== 'off' && (s.vulnBadge !== 'never' || s.vulnNotify !== 'never');
  const toggle = h('a', { href: '#', id: 'mute', onclick: async (e) => {
    e.preventDefault();
    try { await send('muteVulns', { origin, on: !muted, tabId: tab.id }); await renderVulns(items); } catch (err) { flash('⚠ ' + err.message); }
  } }, muted ? 'Turn alerts on for this site' : 'Mute alerts for this site');
  fill(box, h('b', {}, 'Known vulnerabilities'),
    ...bad.slice(0, 5).map((t) => h('span', { class: 'vline' }, h('i', { class: `sev-dot sev-${t.v.severity}` }),
      `${t.name} ${t.version}: ${t.v.severity}${t.v.fixed ? `, fixed in ${t.v.fixed}` : ', no fix in this release line'}`)),
    bad.length > 5 ? h('span', { class: 'dim' }, `and ${bad.length - 5} more`) : null,
    alerts && !tab.incognito ? toggle : null); // muting saves the address, and private windows leave no trace
}

let glanceTry = 0;
async function glance() {
  if (!origin || !tab) { fill($('tech'), h('span', { class: 'muted' }, 'Open a website to see what it is built with.')); return; }
  try {
    const r = await send('techGlance', { tabId: tab.id });
    renderTech(r);
    if (r.items.length) loadVulns(r.items).then((news) => { if (news) renderTech(r); return renderVulns(r.items); }).catch((e) => flash('⚠ ' + e.message));
    if (r.pending && glanceTry++ < 30) setTimeout(glance, 2000);
  } catch (e) { fill($('tech'), h('span', { class: 'muted' }, '⚠ ' + e.message)); }
}

// ---- capture state, verdict and actions
const openDashboard = (tab) => send('openDashboard', { origin, tab }).then(() => window.close()).catch((e) => flash('⚠ ' + e.message));
function flash(text) { $('msg').textContent = text; }

let seq = 0;
async function render() {
  const mine = ++seq;
  const ai = await send('aiStatus');
  $('ai').textContent = ai.enabled ? '● AI on (optional)' : '● No AI needed';
  if (!origin) {
    $('origin').textContent = 'Not a website';
    $('meta').textContent = 'Open a website to capture it.';
    for (const id of ['toggle', 'reload']) $(id).disabled = true;
    $('reload').hidden = true;
    return;
  }
  const [st, sum] = await Promise.all([send('getStatus', { origin }), send('getVerdict', { origin })]);
  if (mine !== seq) return;
  const { site } = st;
  if (st.saveError) flash(`⚠ New activity is not being saved: ${st.saveError}`);
  const known = !!site?.requestCount;
  enabled = st.enabled;
  $('origin').textContent = origin.replace(/^https?:\/\//, '');
  $('toggle').checked = enabled;
  $('toggle').disabled = !!st.captureAll;
  $('state').textContent = enabled ? 'Capturing' : 'Capture off';
  $('state').className = enabled ? 'ok' : 'muted';
  const others = Object.values(site?.hosts || {}).filter((x) => x.thirdParty).length;
  $('meta').textContent = known ? `${site.requestCount.toLocaleString()} requests · ${st.endpointCount} endpoints · ${others} other host${others === 1 ? '' : 's'}`
    : enabled ? 'Capture is on. Reload the page to fill the summary.' : 'Not captured yet. Capture records what this site does while you browse it, on this device only.';

  if (tab.incognito) { // never recorded, so there is nothing to switch on here
    $('state').textContent = 'Private window'; $('state').className = 'muted';
    $('meta').textContent = 'SiteLore does not record private windows.';
    $('toggle').checked = false; $('toggle').disabled = true;
    for (const id of ['dash', 'check', 'reload', 'verdict']) $(id).hidden = true;
    return;
  }

  // one clear next step: capture first, the summary once there is one
  $('dash').hidden = !known;
  $('check').hidden = !known;
  $('reload').textContent = enabled && known ? 'Reload & capture' : 'Capture & reload';
  $('reload').classList.toggle('primary', !known);
  $('verdict').hidden = !known || !sum;
  if (known && sum) {
    const v = sum.verdict;
    $('verdict').className = `verdict v-${v.level}`;
    fill($('verdict'), 
      h('span', { class: 'vhead' }, h('b', {}, v.title), v.score != null ? h('span', { class: 'vscore' }, `${v.score}/100`) : null),
      ...sum.top.map((f) => h('span', { class: 'vline' }, h('i', { class: `sev-dot sev-${f.severity}` }), f.title)),
      sum.total > sum.top.length ? h('span', { class: 'vmore' }, `and ${sum.total - sum.top.length} more`) : null,
      sum.needsCheck ? h('span', { class: 'vmore' }, sum.lastCheck ? 'New activity since the last full check' : 'Run a full check to look deeper') : null,
      st.history?.last ? h('span', { class: 'vmore' }, `Changed ${timeAgo(st.history.last.ts)}: ${st.history.last.title}`) : null);
  }
}

$('toggle').addEventListener('change', async (e) => {
  try { await send('toggleCapture', { origin, on: e.target.checked }); flash(e.target.checked ? 'Capture is on. Reload the page to record it from the start.' : 'Capture is off. What was recorded is kept.'); }
  catch (err) { flash('⚠ ' + err.message); }
  render();
});
$('reload').addEventListener('click', async () => {
  if (!origin || !tab) return;
  $('reload').disabled = true;
  try {
    if (!enabled) await send('toggleCapture', { origin, on: true });
    flash('Reloading with capture on…');
    await browser.tabs.reload(tab.id, { bypassCache: true }); // skip the cache so every response passes through SiteLore
    await render();
  } catch (e) { flash('⚠ ' + e.message); }
  finally { $('reload').disabled = false; }
});
$('check').addEventListener('click', async () => {
  $('check').disabled = true;
  flash('Checking…');
  try { flash((await send('fullCheck', { origin })).message); } catch (e) { flash('⚠ ' + e.message); }
  $('check').disabled = false;
  render();
});
browser.tabs.onUpdated.addListener((id, info) => {
  if (id === tab?.id && info.status === 'complete') { flash(''); render(); setTimeout(glance, 800); }
});
$('verdict').addEventListener('click', () => openDashboard());
$('dash').addEventListener('click', () => openDashboard());
$('expert').addEventListener('click', (e) => { e.preventDefault(); openDashboard('overview'); });
$('opts').addEventListener('click', (e) => { e.preventDefault(); browser.runtime.openOptionsPage(); });
browser.runtime.onMessage.addListener((m) => {
  if (m.origin !== origin) return;
  if (m.type === 'kbUpdated') render();
  if (m.type === 'progress') flash(m.label);
});

origin = await currentOrigin();
render().catch((e) => flash('⚠ ' + e.message));
glance();
