// Your sites: every recorded site at a glance, and the companies that meet you on several of them.
// What is said and how it is counted comes from lib/overview.js; this file draws it.
import { h, timeAgo } from '../ui/api.js';
import { formatBytes } from '../lib/util.js';
import { listOf } from '../lib/summary.js';
import { SEVERITY_LABEL } from '../lib/findings.js';
import { headline, sortRows, oldSites, compareSites, OLD_DAYS } from '../lib/overview.js';

const ROWS = 25;      // of the table, before "Show the others"
const COMPANIES = 5;  // that follow you, before the rest
const GROUPS = 10;    // sites with matches
const FEW = 5; const MANY = 50; // matches per site and kind

// kept while you look into a site and come back
const view = { filter: '', sort: 'lastSeen', dir: 'desc', a: '', b: '' };
const deep = { q: '', limit: FEW, asked: '', result: null, error: '' };
let ui = null;
let overview = null;  // promise of { rows, followers, captureAll }, until something changes

const n = (count, one, many = `${one}s`) => `${Number(count).toLocaleString()} ${count === 1 ? one : many}`;
const link = (label, run, attrs = {}) => h('button', { class: 'link', ...attrs, onclick: run }, label);
const muted = (...text) => h('span', { class: 'muted' }, ...text);
const toggle = (key) => { if (!ui.state.open.delete(key)) ui.state.open.add(key); ui.redraw(); };
const page = () => document.querySelector('#view > .home'); // null when another section is shown
const atHome = () => !!page();

function getOverview() {
  overview ||= ui.send('getOverview').catch((e) => { overview = null; throw e; });
  return overview;
}

/** @param u  see `ui` in dashboard.js */
export async function homeView(u) {
  ui = u;
  if (!atHome()) overview = null; // coming back from a site: it may have changed
  const { rows, followers, captureAll, blockAll } = await getOverview();
  const compared = await comparison(rows);
  return h('div', { class: 'home' },
    h('h1', {}, headline(followers, rows.length)),
    ...follow(followers, rows.length, blockAll),
    h('h2', {}, rows.length === 1 ? 'Your site' : `Your ${rows.length.toLocaleString()} sites`), ...table(rows, captureAll),
    h('h2', {}, rows.length === 1 ? 'Search inside this site' : 'Search inside every site'), ...searchEverywhere(rows.length),
    ...compared);
}

// ---------------------------------------------------------------- who follows you
function follow({ total, trackers, others }, recorded, blockAll) {
  if (recorded === 1) return [h('p', {}, 'Record another site to see which companies meet you on both.')];
  const row = (c, noun) => h('details', { 'data-k': `co:${c.name}` },
    h('summary', {}, h('span', { class: 'line' }, h('span', {}, c.name, ' ', muted(c.purpose)), h('span', {}, `${c.count} of ${n(total, 'site')}`))),
    h('div', { class: 'body' }, h('ul', {}, ...c.sites.map((s) => h('li', {}, link(ui.nameOf(s.origin), () => ui.routeTo(s.origin), { 'data-k': `co:${c.name}:${s.origin}` }), ' ', muted(s.purpose || noun)))),
      c.also.length ? h('p', { class: 'muted' }, `Also seen on ${listOf(c.also.map(ui.nameOf), 5)}, but not for tracking.`) : null));
  const open = ui.state.open.has('followers');
  const out = [];
  if (trackers.length) {
    out.push(h('p', {}, 'A company that is present on several sites can recognise your browser on each of them. ',
      ...(blockAll ? ['SiteLore now blocks known trackers on every site, so new visits tell them less.'] : ['SiteLore can stop known trackers: for one site in the toolbar popup, or for ', link('every site in Settings', () => browser.runtime.openOptionsPage()), '.'])),
      h('h2', {}, 'Who follows you'),
      h('div', { class: 'rows' }, ...(open ? trackers : trackers.slice(0, COMPANIES)).map((c) => row(c, 'tracking'))),
      trackers.length > COMPANIES ? h('p', {}, link(open ? 'Show fewer' : `Show ${n(trackers.length - COMPANIES, 'more company', 'more companies')}`, () => toggle('followers'), { 'data-k': 'followers' })) : null);
  } else if (total > 1) out.push(h('p', {}, 'The companies that track were each seen on one site at most.'));
  if (others.length) {
    out.push(h('div', { class: 'rows other' }, h('details', { 'data-k': 'co-others' },
      h('summary', {}, h('span', { class: 'line' }, h('span', {}, 'Companies that only deliver files or services to several of your sites'), muted(others.length))),
      h('div', { class: 'body' }, h('p', { class: 'muted' }, 'They were not seen tracking. They still learn that your browser asked for something.'),
        h('ul', {}, ...others.map((c) => h('li', {}, c.name, ' ', muted(`${c.purpose}, on ${listOf(c.sites.map((s) => ui.nameOf(s.origin)), 6)}`))))))));
  }
  if (trackers.length || others.length) out.push(h('p', { class: 'muted small' }, 'Counted among the sites you recorded, from what was seen while you browsed. It shows who could link your visits, not that they did. A company’s own sites are left out.'));
  return out;
}

// ---------------------------------------------------------------- the table
const COLUMNS = [
  ['name', 'Site', 'asc'], ['risk', 'Risk', 'desc'], ['trackers', 'Companies that track', 'desc'], ['vulnerable', 'Vulnerable libraries', 'desc'],
  ['requests', 'Requests', 'desc'], ['bytes', 'Space used', 'desc'], ['lastSeen', 'Last visit', 'desc'], ['recording', 'Recording', 'desc'],
];
// On a narrow screen the rows are stacked with CSS, which would cost them their meaning as a table without the roles.
const cell = (name, ...content) => h('td', { role: 'cell', 'data-label': name }, h('div', {}, ...content));
const heads = (...names) => h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ...names.map((t) => h('th', { scope: 'col', role: 'columnheader' }, t))));
const rowHead = (...content) => h('th', { scope: 'row', role: 'rowheader' }, ...content);
const listed = (names, max) => [names.length.toLocaleString(), h('div', { class: 'muted small' }, listOf(names, max))];
const LEVEL = { sketchy: 'sev-medium', hostile: 'sev-high' };
const riskText = (r) => (r.score == null ? muted(r.text) : [h('span', { class: LEVEL[r.level] || '' }, r.text), h('div', { class: 'muted small' }, `${r.score} of 100`)]);
const trackerText = (names) => (names == null ? '' : names.length ? listed(names, 2) : 'None');
const vulnText = (names) => (names == null ? muted('Not checked yet') : names.length ? listed(names, 2) : 'None');

function table(rows, captureAll) {
  const q = view.filter.trim().toLowerCase();
  const list = sortRows(rows.filter((r) => !q || r.origin.toLowerCase().includes(q)), view.sort, view.dir);
  const all = !!q || ui.state.open.has('sites');
  const sortBy = (key, first) => { view.dir = view.sort === key ? (view.dir === 'asc' ? 'desc' : 'asc') : first; view.sort = key; ui.redraw(); };
  const head = COLUMNS.map(([key, text, first]) => h('th', { scope: 'col', role: 'columnheader', 'aria-sort': view.sort === key ? `${view.dir}ending` : null },
    link(text, () => sortBy(key, first), { 'data-k': `sort:${key}` })));
  const old = oldSites(rows);
  const row = (r) => h('tr', { role: 'row' },
    h('th', { scope: 'row', role: 'rowheader' }, link(r.name, () => ui.routeTo(r.origin), { 'data-k': `site:${r.origin}` })),
    cell('Risk', riskText(r.risk)), cell('Companies that track', trackerText(r.trackers)), cell('Vulnerable libraries', vulnText(r.vulnerable)),
    cell('Requests', r.requests.toLocaleString()), cell('Space used', r.bytes == null ? '' : formatBytes(r.bytes)), cell('Last visit', r.lastSeen ? timeAgo(r.lastSeen) : 'Not known'),
    cell('Recording', r.recording ? 'On' : 'Off', captureAll ? null : [' ', link(r.recording ? 'Stop' : 'Start', (e) => record(r, e.currentTarget), { 'data-k': `rec:${r.origin}`, 'aria-label': `${r.recording ? 'Stop' : 'Start'} recording ${r.name}` })]),
    cell('Data', link('Delete', (e) => remove([r], e.currentTarget), { 'data-k': `del:${r.origin}`, 'aria-label': `Delete the data of ${r.name}` })));
  return [
    rows.length > 1 ? h('div', { class: 'toolbar' }, ui.search('sites', 'Find a site by name', view.filter, (v) => { view.filter = v; })) : null,
    list.length ? h('table', { class: 'stack sites', role: 'table' },
      h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ...head, h('th', { scope: 'col', role: 'columnheader' }, 'Data'))),
      h('tbody', { role: 'rowgroup' }, ...(all ? list : list.slice(0, ROWS)).map(row))) : h('p', { class: 'muted' }, 'No site has that in its name.'),
    !all && list.length > ROWS ? h('p', {}, link(`Show the other ${list.length - ROWS} sites`, () => toggle('sites'), { 'data-k': 'sites' })) : null,
    old.length ? h('p', {}, `${n(old.length, 'site was', 'sites were')} not visited for ${OLD_DAYS} days or more. `, link(old.length === 1 ? 'Delete its data' : 'Delete their data', (e) => remove(old, e.currentTarget), { 'data-k': 'old' })) : null,
    h('p', { class: 'muted small' }, 'Space used is an estimate.', captureAll ? ' Every site you visit is recorded, as chosen in Settings.' : ''),
  ];
}

/** Something was changed from here: read everything again, the list of sites in the header too. */
async function changed(message) {
  overview = null;
  await ui.reloadSites().catch(() => {});
  if (atHome()) await ui.redraw();
  ui.say(message);
}

/** Not `disabled`, which would drop the keyboard's place in the page. */
const busy = (button, on = true) => { if (on && button.ariaDisabled) return true; button.ariaDisabled = on ? 'true' : null; return false; };

async function record(r, button) {
  if (busy(button)) return;
  try {
    await ui.send('toggleCapture', { origin: r.origin, on: !r.recording });
    await changed(r.recording ? `${r.name} is no longer recorded. What was recorded stays here.` : `Recording ${r.name}. Reload its tab to record everything from the start.`);
  } catch (e) { busy(button, false); ui.say(`⚠ ${e.message}`); }
}

async function remove(sites, button) {
  const one = sites.length === 1;
  const names = one ? sites[0].name : `these ${sites.length} sites`;
  if (!confirm(`Delete everything stored for ${names} and stop recording ${one ? 'it' : 'them'}?${one ? '' : `\n\n${listOf(sites.map((s) => s.name), 15)}\n`}\nThis cannot be undone. Export first if you want to keep a copy.`)) return;
  if (busy(button)) return;
  let done = 0;
  try {
    let last;
    let kept = false;
    for (const s of sites) { last = await ui.send('wipeSite', { origin: s.origin }); kept ||= last.message.includes('Settings'); done++; }
    for (const key of ['a', 'b']) if (sites.some((s) => s.origin === view[key])) view[key] = '';
    deep.asked = ''; // its matches are gone too
    await changed(one ? last.message : `Deleted everything recorded for ${sites.length} sites.${kept ? ' Muted alerts and choices about trackers are kept, see Settings.' : ''}`);
  } catch (e) {
    busy(button, false);
    if (done) await changed(''); // some are gone already
    ui.say(`⚠ ${e.message}`);
  }
}

// ---------------------------------------------------------------- search in everything
/** Ask in the background and draw again when an answer comes; long searches answer in parts. */
async function ask() {
  const key = `${deep.limit} ${deep.q}`;
  if (deep.asked === key) return;
  Object.assign(deep, { asked: key, error: '' });
  try {
    let r;
    let budget = 300; // the first answer soon, the rest in fewer steps
    do {
      r = await ui.send('searchAll', { q: deep.q, limit: deep.limit, budget });
      budget = 1000;
      if (deep.asked !== key || r.cancelled) return;
      deep.result = r;
      if (atHome()) ui.redraw();
    } while (r.searched < r.of);
  } catch (e) {
    if (deep.asked !== key) return;
    deep.error = e.message;
    if (atHome()) ui.redraw();
  }
}

/** Open a site and a section of it, then something in there once it has loaded. */
async function openIn(origin, tab, then) {
  await ui.routeTo(origin, tab);
  for (let i = 0; i < 100 && !(ui.state.origin === origin && ui.state.site); i++) await new Promise((r) => setTimeout(r, 50));
  if (ui.state.origin === origin && ui.state.site) then(ui.state);
}

function searchEverywhere(recorded) {
  const box = h('div', { class: 'toolbar' }, ui.search('deep', 'A domain, part of an address, a technology or a field name', deep.q, (v) => { deep.q = v; deep.limit = FEW; }));
  const intro = h('p', { class: 'muted' }, 'Looks through the addresses, field names, technologies, companies and findings of everything you recorded.');
  if (deep.q.trim().length < 2) { Object.assign(deep, { asked: '', result: null, error: '' }); return [intro, box]; }
  ask();
  if (deep.error) return [intro, box, h('p', { class: 'bad' }, `The search did not work: ${deep.error}`)];
  const r = deep.result;
  if (!r) return [intro, box, h('p', { class: 'muted', role: 'status' }, 'Searching…')];
  const busy = r.q !== deep.q || r.searched < r.of;
  const all = ui.state.open.has('matches');
  const shown = all ? r.sites : r.sites.slice(0, GROUPS);
  const more = r.sites.some((s) => Object.entries(s.counts).some(([kind, count]) => count > s[kind].length));
  const state = busy ? `Searching…${r.q === deep.q ? ` ${r.searched} of ${r.of} sites so far, ${n(r.total, 'match', 'matches')}.` : ''}`
    : r.sites.length ? `${n(r.total, 'match', 'matches')} in ${n(r.sites.length, 'site')}.` : `Nothing found in ${recorded === 1 ? 'this site' : `your ${recorded} sites`}.`;
  return [intro, box, h('p', { role: 'status' }, state), ...shown.map(matches),
    !all && r.sites.length > GROUPS ? h('p', {}, link(`Show the other ${r.sites.length - GROUPS} sites`, () => toggle('matches'), { 'data-k': 'matches' })) : null,
    more ? h('p', {}, deep.limit === FEW ? link(`Show up to ${MANY} matches of each kind`, () => { deep.limit = MANY; ui.redraw(); }, { 'data-k': 'deep-more' }) : muted(`Only the first ${MANY} of each kind are listed. Type more to narrow it down.`)) : null];
}

function matches(s) {
  const key = (kind, i) => ({ 'data-k': `m:${s.origin}:${kind}:${i}` });
  const kind = (id, title, item) => (s[id].length ? [h('dt', {}, title, s.counts[id] > s[id].length ? ` (${s.counts[id].toLocaleString()})` : ''), h('dd', {}, h('ul', {}, ...s[id].map((x, i) => h('li', {}, ...item(x, key(id, i))))))] : []);
  return h('section', { class: 'match' }, h('h3', {}, link(ui.nameOf(s.origin), () => ui.routeTo(s.origin), key('site', 0))),
    s.total ? h('dl', {},
      ...kind('addresses', 'Addresses', (x, k) => [link(x.address, () => openIn(s.origin, 'traffic', (st) => { const e = st.endpoints.find((y) => y.id === x.id); if (e) ui.openEndpoint(e); }), { ...k, class: 'link mono' }),
        x.fields.length ? h('div', { class: 'muted small' }, `${x.fields.length + x.moreFields === 1 ? 'Field' : 'Fields'}: `, h('span', { class: 'mono' }, x.fields.join(', ')), x.moreFields ? ` and ${x.moreFields} more` : '') : null]),
      ...kind('technologies', 'Technologies', (x, k) => [link(x.text, () => openIn(s.origin, 'summary', (st) => { if (Object.hasOwn(st.site.tech || {}, x.name)) ui.openTech(x.name, st.site.tech[x.name]); }), k)]),
      ...kind('companies', 'Companies', (x) => [x.name, ' ', h('span', { class: 'muted mono' }, x.hosts.filter((host) => host !== x.name).join(', '))]),
      ...kind('findings', 'Findings', (x) => [x.title, ' ', h('span', { class: `sev-${x.severity}` }, SEVERITY_LABEL[x.severity] || '')]))
      : h('p', { class: 'muted' }, 'The name of the site matches.'));
}

// ---------------------------------------------------------------- comparison
async function comparison(rows) {
  if (rows.length < 2) return [];
  for (const key of ['a', 'b']) if (!rows.some((r) => r.origin === view[key])) view[key] = '';
  const byName = sortRows(rows, 'name', 'asc');
  const pick = (key, label, other) => h('label', {}, label, ' ', h('select', { 'data-k': `cmp:${key}`, onchange: (e) => { view[key] = e.target.value; ui.redraw(); } },
    h('option', { value: '' }, 'Choose a site'), ...byName.map((r) => h('option', { value: r.origin, selected: r.origin === view[key], disabled: !!r.origin && r.origin === view[other] }, r.name))));
  const out = [h('h2', {}, 'Compare two sites'), h('div', { class: 'toolbar pick' }, pick('a', 'First', 'b'), pick('b', 'Second', 'a'))];
  if (!view.a || !view.b) return out;
  const [siteA, siteB] = await Promise.all([view.a, view.b].map((origin) => ui.send('getSite', { origin })));
  if (!siteA || !siteB) return out;
  const c = compareSites(siteA, siteB);
  const libs = (origin) => vulnText(rows.find((r) => r.origin === origin).vulnerable);
  const row = (name, cellOf, note) => h('tr', { role: 'row' }, rowHead(name, note ? h('div', { class: 'muted small mono' }, note) : null), ...[c.a, c.b].map((s, i) => cell(s.name, cellOf(s, i))));
  const unknown = () => muted('Not known');
  const words = (list) => (list.length ? list.join(', ') : muted('None'));
  const parts = (name, x) => h('tr', { role: 'row' }, rowHead(name), cell('On both', words(x.both)), cell(`Only on ${c.a.name}`, words(x.a)), cell(`Only on ${c.b.name}`, words(x.b)));
  return [...out, h('p', {}, c.difference),
    h('table', { class: 'stack sides', role: 'table' }, heads('', c.a.name, c.b.name), h('tbody', { role: 'rowgroup' },
      row('Risk', (s) => riskText(s.risk)),
      row('Companies that track', (s) => (s.requests ? trackerText(s.trackers) : unknown())),
      row('Vulnerable libraries', (s) => libs(s.origin)),
      row('Requests per page opened', (s) => (s.perPage ? `about ${s.perPage.requests.toLocaleString()}` : unknown())),
      row('Transferred per page opened', (s) => (s.perPage?.bytes ? `about ${formatBytes(s.perPage.bytes)}` : unknown())),
      ...c.protection.map((p, i) => row(p.text, (s) => (s.protection ? (s.protection[i] ? 'Yes' : 'No') : unknown()), p.header)))),
    h('table', { class: 'stack sides shared', role: 'table' }, heads('', 'On both', `Only on ${c.a.name}`, `Only on ${c.b.name}`), h('tbody', { role: 'rowgroup' }, parts('Other companies', c.companies), parts('Technologies', c.tech))),
    h('p', { class: 'muted small' }, `From ${n(c.a.requests, 'request')} to ${c.a.name} and ${n(c.b.requests, 'request')} to ${c.b.name}. The more you use a site, the more is seen, so compare sites you used about equally.`)];
}

// ---------------------------------------------------------------- live updates
let timer = null;
let stale = false;
function soon() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (!atHome()) return;
    if (document.hidden) { stale = true; return; }
    const sel = getSelection();
    // a list that is open would close, and marked text would be lost
    const choosing = document.activeElement?.localName === 'select' && page().contains(document.activeElement);
    if (choosing || (sel && !sel.isCollapsed && page().contains(sel.anchorNode))) { soon(); return; }
    overview = null;
    ui.redraw();
  }, 2000);
}
browser.runtime.onMessage.addListener((m) => { if (m.type === 'kbUpdated' && atHome()) soon(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && stale) { stale = false; soon(); } });
