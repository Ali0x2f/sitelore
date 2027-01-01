import { send, h, fill } from '../ui/api.js';
import { logo } from '../ui/logo.js';
import { riskScale } from '../ui/risk.js';
import { loadVulns, vulnOf, vulnTag } from '../ui/vuln.js';
import { categoryRank } from '../lib/techdb.js';
import { listOf } from '../lib/summary.js';
import { renderProtect } from './protect.js';

const $ = (id) => document.getElementById(id);
const PROBLEMS_SHOWN = 4;
const LIBRARIES = 'sketchy:vulnerable-library';

let origin = null;
let tab = null;
let enabled = false;
let verdict = null;    // what the background says about this site, once it is recorded
let vulnerable = [];   // technologies on this page with known vulnerabilities

const failed = (e) => flash('⚠ ' + e.message);
function flash(text) { $('msg').textContent = text; }

const siteOf = (t) => { try { const u = new URL(t.url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; } };
async function currentOrigin() {
  [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return siteOf(tab);
}
/** The page can move on to another site while the popup is open. Everything here is about one site, so start again. */
function startAgain() { if (!leaving) { leaving = true; location.reload(); } }
let leaving = false;
/** Ask before every action: it must never hit a site that is no longer the one on screen. */
async function stillHere() {
  const now = await browser.tabs.get(tab.id).catch(() => null);
  if (!leaving && now && siteOf(now) === origin) return true;
  startAgain();
  return false;
}

// ---------------------------------------------------------------- the answer: verdict, problems, one next step
let seq = 0;
let placed = false; // the order of the popup is settled
async function render() {
  const mine = ++seq;
  if (!origin) {
    $('recordLabel').hidden = true;
    say('Open a website', 'SiteLore shows what a site is built with and what it does while you browse it.');
    return;
  }
  $('origin').textContent = origin.replace(/^https?:\/\//, '');
  if (tab.incognito) { // never recorded, so there is nothing to switch on here
    $('recordLabel').hidden = true;
    protectFirst();
    say('Private window', 'SiteLore does not record private windows.');
    return;
  }
  const [st, sum] = await Promise.all([send('getStatus', { origin }), send('getVerdict', { origin })]);
  if (mine !== seq) return;
  if (st.saveError) flash(`⚠ New activity is not being saved: ${st.saveError}`);
  enabled = st.enabled;
  $('toggle').checked = enabled;
  $('toggle').disabled = !!st.captureAll;
  $('recordLabel').title = st.captureAll ? 'Recording every site is switched on in Settings' : 'Keep what this site does while you browse it, on this device only';
  verdict = st.site?.requestCount ? sum : null;
  if (verdict) {
    const v = verdict.verdict;
    say(v.title, v.score != null ? '' : v.text, v.score);
    if (verdict.needsCheck && v.score != null) $('meta').append('There is new activity. ', h('button', { class: 'link', id: 'check', title: 'Runs on this device and takes a few seconds', onclick: check }, 'Check again'));
    step(verdict.total > 1 ? `See all ${verdict.total} findings` : 'Open the summary', () => send('openDashboard', { origin }).then(() => window.close()));
  } else if (enabled) {
    say('Nothing recorded yet', 'Reload the page to record it from the start.');
    step('Reload the page', reload);
  } else {
    protectFirst(); // the one thing known about a page that is not recorded
    say('Not recorded yet', 'Record this site to see what it does while you browse it. Everything stays on this device.');
    step('Record and reload', reload);
  }
  renderProblems();
}

/** Once, before the first draw: nothing jumps when recording is switched on later. */
function protectFirst() {
  if (placed) return;
  $('protect').classList.add('first');
  $('verdict').before($('protect'));
  $('verdict').classList.add('second');
}

function say(title, text, score) {
  placed = true; $('verdict').textContent = title; $('meta').textContent = text; fill($('risk'), riskScale(score)); }

function step(label, run) {
  $('main').hidden = false;
  $('main').textContent = label;
  $('main').onclick = async () => {
    $('main').disabled = true;
    try { await run(); } catch (e) { failed(e); } finally { $('main').disabled = false; }
  };
}

/** Each problem once: vulnerable libraries of this page first, then what the recording shows. */
function renderProblems() {
  const libs = vulnerable.map((t) => h('li', {}, h('b', { class: 'bad' }, `${t.name} ${t.version} is vulnerable`),
    h('span', {}, `${t.v.severity[0].toUpperCase()}${t.v.severity.slice(1)}, ${t.v.fixed ? `fixed in ${t.v.fixed}` : 'no fix in this release line'}`)));
  const others = (verdict?.top || []).filter((f) => !(libs.length && f.type === LIBRARIES)).map((f) => h('li', {}, f.title));
  const more = libs.length > PROBLEMS_SHOWN ? h('li', { class: 'muted' }, `and ${libs.length - PROBLEMS_SHOWN} more vulnerable libraries`) : null;
  fill($('problems'), ...libs.slice(0, PROBLEMS_SHOWN), more, ...others.slice(0, Math.max(0, PROBLEMS_SHOWN - 1 - libs.length)));
  $('problems').hidden = !$('problems').children.length;
}

async function reload() {
  if (!(await stillHere())) return;
  if (!enabled) await send('toggleCapture', { origin, on: true });
  flash('Reloading…');
  await browser.tabs.reload(tab.id, { bypassCache: true }); // skip the cache so every response passes through SiteLore
  await render();
}

async function check() {
  $('check').disabled = true;
  flash('Checking…');
  try { flash((await send('fullCheck', { origin })).message); } catch (e) { failed(e); }
  render().catch(failed);
}

// ---------------------------------------------------------------- built with (works on any page, recorded or not)
function note(text) { $('built').hidden = true; $('builtNote').hidden = false; $('builtNote').textContent = text; }

function renderTech(r) {
  if (r.off) { note('Technology detection is off in Settings.'); return; }
  if (r.pending || (!r.items.length && r.message)) { note(r.message || 'Loading the technology rules…'); return; }
  if (!r.items.length) { note(r.probeBlocked ? 'Firefox does not let extensions read this page.' : 'No known technology recognised on this page.'); return; }
  $('built').hidden = false; $('builtNote').hidden = true;
  const groups = new Map();
  for (const t of r.items) {
    const c = t.cats[0] || 'Other';
    groups.set(c, [...(groups.get(c) || []), t]);
  }
  const rows = [...groups].sort((a, b) => categoryRank(a[0]) - categoryRank(b[0]) || b[1].length - a[1].length);
  $('builtLine').textContent = listOf(rows.flatMap(([, list]) => list.map((t) => t.name)), 4);
  fill($('tech'), ...rows.flatMap(([cat, list]) => [h('h2', {}, cat), h('ul', {}, ...list.map((t) => h('li', {
    title: [t.description, t.evidence && `Evidence: ${t.evidence}`, t.confidence < 100 && `Confidence ${t.confidence}%`].filter(Boolean).join('\n'),
  }, logo(t.name), t.name, t.version ? h('span', { class: 'muted' }, ` ${t.version}`) : null, vulnTag(t.name, t.version))))]));
}

let glanceTry = 0;
async function glance() {
  if (!origin) { $('built').hidden = true; return; }
  const r = await send('techGlance', { tabId: tab.id });
  renderTech(r);
  if (r.pending && glanceTry++ < 30) setTimeout(() => glance().catch(failed), 2000);
  if (!r.items.length) return;
  if (await loadVulns(r.items)) renderTech(r);
  vulnerable = r.items.map((t) => ({ ...t, v: vulnOf(t.name, t.version) })).filter((t) => t.v);
  renderProblems();
}

// ---------------------------------------------------------------- vulnerability alerts for this site
async function renderMute() {
  if (!origin || tab.incognito) return; // muting saves the address, and private windows leave no trace
  const s = await send('getSettings');
  const muted = s.vulnMuted.includes(origin);
  $('mute').hidden = !muted && (!s.techDetect || s.vulnCheck === 'off' || (s.vulnBadge === 'never' && s.vulnNotify === 'never'));
  $('mute').textContent = muted ? 'Unmute this site' : 'Mute this site';
  $('mute').title = muted ? 'Show vulnerability alerts for this site again' : 'No more vulnerability alerts for this site';
  $('mute').onclick = async () => {
    if (!(await stillHere())) return;
    try { await send('muteVulns', { origin, on: !muted, tabId: tab.id }); await renderMute(); } catch (e) { failed(e); }
  };
}

$('toggle').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (!(await stillHere())) return;
  try { await send('toggleCapture', { origin, on }); flash(on ? '' : 'Recording is off. What was recorded is kept.'); } catch (err) { failed(err); }
  render().catch(failed);
});
$('all').addEventListener('click', () => send('openDashboard', {}).then(() => window.close()).catch(failed));
$('opts').addEventListener('click', () => browser.runtime.openOptionsPage().then(() => window.close()).catch(failed));
browser.tabs.onUpdated.addListener((id, info, now) => {
  if (id === tab?.id && siteOf(now) !== origin) { startAgain(); return; }
  if (id === tab?.id && info.status === 'complete') { flash(''); render().catch(failed); setTimeout(() => glance().catch(failed), 800); }
});
browser.runtime.onMessage.addListener((m) => {
  if (!origin || m.origin !== origin) return;
  if (m.type === 'kbUpdated') render().catch(failed);
  if (m.type === 'progress') flash(m.label);
});

origin = await currentOrigin();
render().catch(failed);
renderMute().catch(failed);
glance().catch(failed);
if (origin) renderProtect($('protect'), { origin, tab, flash, failed, stillHere }).catch(failed);
