import { send, h, timeAgo, fill } from '../ui/api.js';
import { logo } from '../ui/logo.js';
import { loadVulns, vulnDetails } from '../ui/vuln.js';
import { groupKey } from '../lib/compact.js';
import { sketch, keyPaths } from '../lib/schema.js';
import { formatBytes, truncate, shellQuote, originOf } from '../lib/util.js';
import { markdownReport } from '../lib/report.js';
import { toOpenAPI, toPostman } from '../lib/openapi.js';
import { maskValue } from '../lib/storage.js';
import { redactString } from '../lib/redact.js';
import { toSDL, buildQuery, baseType, INTERESTING_FIELD } from '../lib/graphql.js';
import { summarize, summaryMarkdown } from '../lib/summary.js';
import { SEVERITY_LABEL } from '../lib/findings.js';
import { summaryView } from './summary.js';
import { homeView } from './home.js';
import { speedView } from './speed.js';
import { securityView } from './security.js';
import { copyAs, EXPORTS, openPalette, startPalette } from './devtools.js';

const $ = (id) => document.getElementById(id);
// Everything typed or selected for one site. Reset when another site is opened, so filters,
// queries and above all typed request headers never carry over.
const freshSite = () => ({
  site: null, endpoints: [], hist: null, captureOn: false, captureAll: false,
  filter: '', stFilter: '', stArea: 'all', showValues: false, histFilter: 'all', open: new Set(),
  wsSel: null, wsDir: 'all', wsType: '', wsFilter: '',
  gql: { sel: null, filter: '', unused: false, url: '', headers: '', builder: null, result: null },
});
const state = { origin: null, tab: 'summary', kind: 'all', sites: [], aiOn: false, ...freshSite() };

/** Site data, fetched once and reused until the next refresh, so filtering doesn't hit the database. */
const cache = new Map();
function load(type, payload = {}) {
  const msg = { origin: state.origin, ...payload };
  const key = type + JSON.stringify(msg);
  if (!cache.has(key)) cache.set(key, send(type, msg).catch((e) => { cache.delete(key); throw e; }));
  return cache.get(key);
}
function reload() { cache.clear(); return renderView(); }

// ---------------------------------------------------------------- where we are: #<origin>[/<section>]
const TABS = [...document.querySelectorAll('#tabs a')].map((a) => a.dataset.tab);

// the parts of Traffic, and where links from before 0.5.0 lead (overview, findings and sketchy: the Summary)
const KINDS = { all: 'All', api: 'API', graphql: 'GraphQL', live: 'Live messages', pages: 'Pages', trackers: 'Trackers', requests: 'Every request' };
const MOVED = { endpoints: 'traffic', requests: 'traffic/requests', graphql: 'traffic/graphql', sockets: 'traffic/live', pages: 'traffic/pages', history: 'changes' };

function parseRoute() {
  const [o, ...rest] = location.hash.slice(1).split('/');
  let origin = null;
  try { origin = originOf(decodeURIComponent(o)); } catch { /* malformed link */ }
  const [tab, kind] = (Object.hasOwn(MOVED, rest[0]) ? MOVED[rest[0]] : rest.join('/')).split('/');
  return { origin, tab: TABS.includes(tab) ? tab : 'summary', kind: Object.hasOwn(KINDS, kind) ? kind : 'all' };
}
/** `tab` can name a part of Traffic too: traffic/graphql. */
const routeOf = (origin, tab) => (origin ? `#${encodeURIComponent(origin)}${tab && tab !== 'summary' ? `/${tab.replace(/\/all$/, '')}` : ''}` : '');
const here = () => (state.tab === 'traffic' ? `traffic/${state.kind}` : state.tab);

/** Go to a site and section. Back returns to where you were. */
function routeTo(origin, tab) {
  const hash = routeOf(origin, tab);
  if (location.hash === hash) return applyRoute();
  if (hash) location.hash = hash; // applied by the hashchange listener
  else { history.pushState(null, '', location.pathname + location.search); return applyRoute(); }
  return undefined;
}
async function applyRoute() {
  const { origin, tab, kind } = parseRoute();
  Object.assign(state, { tab, kind });
  if (origin !== state.origin) await selectSite(origin);
  else await renderView();
}
const go = (tab) => routeTo(state.origin, tab);

// ---------------------------------------------------------------- sites
async function loadSites() {
  state.sites = await send('listSites');
  renderSites();
}

const nameOf = (origin) => origin.replace(/^https?:\/\//, '');

let listed = '';
function renderSites() {
  const origins = state.sites.map((s) => s.origin);
  if (state.origin && !origins.includes(state.origin)) origins.unshift(state.origin);
  const now = origins.join(' ');
  if (now !== listed) { // a list that is open would close when it is redrawn
    listed = now;
    fill($('site'), ...(origins.length ? [] : [h('option', { value: '' }, 'No sites yet')]), origins.length ? h('option', { value: '' }, 'All sites') : null,
      ...origins.map((o) => h('option', { value: o }, nameOf(o))));
  }
  $('site').value = state.origin || '';
  $('site').disabled = !origins.length;
}

async function selectSite(origin) {
  state.origin = origin;
  Object.assign(state, freshSite());
  cache.clear();
  closeDrawer();
  $('progress').hidden = true;
  renderSites();
  if (!origin) { renderHeader(); await renderView(); return; }
  await refresh();
}

let refreshSeq = 0;
async function refresh({ render = true } = {}) {
  if (!state.origin) return;
  const { origin } = state;
  const seq = ++refreshSeq;
  cache.clear();
  try {
    const [status, endpoints] = await Promise.all([load('getStatus'), load('getEndpoints')]);
    if (seq !== refreshSeq || origin !== state.origin) return; // a newer refresh or another site took over
    Object.assign(state, { site: status.site || null, endpoints: endpoints || [], hist: status.history, captureOn: status.enabled, captureAll: status.captureAll });
    renderHeader();
  } catch (e) { showProgress(1, 1, '⚠ ' + e.message); }
  if (render) await renderView();
}

function renderHeader() {
  const { site, origin } = state;
  document.body.classList.toggle('start', !origin);
  document.title = origin ? `${nameOf(origin)} · SiteLore` : 'SiteLore';
  $('siteMeta').textContent = !origin ? '' : site ? `${(site.requestCount || 0).toLocaleString()} requests, last seen ${timeAgo(site.lastSeen)}` : 'Nothing recorded yet';
  $('captureToggle').checked = state.captureOn;
  $('captureToggle').disabled = !origin || state.captureAll;
  $('recordLabel').title = state.captureAll ? 'Recording every site is switched on in Settings' : 'Keep what this site does while you browse it, on this device only';
  $('checkBtn').textContent = site?.lastCheck ? 'Check again' : 'Check';
  for (const id of ['checkBtn', 'scanBtn', 'huntBtn', 'sketchBtn', 'wipeBtn', 'analyzeBtn']) $(id).disabled = !site;
  $('probeBtn').disabled = !site || !state.probing;
  $('probeNote').textContent = state.probing ? 'Sends GET requests to the site, after you confirm' : 'Off. Switch it on in Settings, for sites you may test';
  $('analyzeNote').textContent = state.aiOn ? 'Plain-English notes on new or changed endpoints' : 'Off. Optional: choose a provider in Settings';
  document.querySelectorAll('#exportMenu [data-export]').forEach((b) => { b.disabled = !site; });
  for (const a of document.querySelectorAll('#tabs a')) {
    a.href = routeOf(origin, a.dataset.tab) || '#';
    if (a.dataset.tab === 'ask') a.hidden = !state.aiOn;
  }
}

function emptyState() {
  if (state.sites.length && !state.origin) return homeView(ui);
  return h('div', { class: 'empty' }, h('h1', {}, 'Record your first site'),
    h('ol', {}, h('li', {}, 'Open the website you are curious about.'), h('li', {}, 'Click the SiteLore button in the toolbar, then ', h('b', {}, 'Record and reload'), '.'), h('li', {}, 'Use the site for a moment. The summary appears here.')),
    h('p', { class: 'muted' }, 'Everything stays on this device, and nothing here needs AI.'));
}

/** What the sections in files of their own get to work with. */
const ui = {
  state,                                   // { origin, site, endpoints, sites, open: Set (survives redraws), … }
  load, send, refresh,                     // load() caches until the next refresh and adds the origin
  redraw: () => renderView(),
  reloadSites: () => loadSites(),          // after sites were added or deleted: the list in the header
  go: (tab) => go(tab), routeTo: (origin, tab) => routeTo(origin, tab),
  search: (...a) => search(...a), group: (...a) => group(...a),
  openEndpoint: (e) => openEndpoint(e), openTech: (name, t) => openTech(name, t),
  drawer: (...nodes) => { fill($('drawerBody'), ...nodes); showDrawer(); }, closeDrawer: () => closeDrawer(),
  run: (button, type, extra) => runAction(button, type, extra),  // a background action with progress, then refresh
  say: (text) => showProgress(1, 1, text),                       // a short message at the top; start failures with ⚠
  copy: (text, what = 'Copied') => navigator.clipboard.writeText(text).then(() => showProgress(1, 1, what), (e) => showProgress(1, 1, `⚠ ${e.message}`)),
  save: (suffix, text, type) => download(`sitelore-${slug(state.origin || 'all-sites')}${suffix}`, text, type),
  exportAs: (kind) => exportAs(kind), nameOf,
};

// ---------------------------------------------------------------- views
const views = {
  speed: () => speedView(ui),
  security: () => securityView(ui),

  async summary() {
    const s = state.site;
    const [findings, storage, revs, settings] = await Promise.all([load('getFindings'), load('getStorage'), load('getHistory'), load('getSettings')]);
    loadVulns(Object.entries(s?.tech || {}).map(([name, t]) => ({ name, version: t.version }))).then((news) => { if (news && state.tab === 'summary') renderView(); });
    return summaryView(summarize({ site: s, endpoints: state.endpoints, findings, storage, history: revs }), {
      site: s || {}, endpoints: state.endpoints, captureOn: state.captureOn, deepWatch: settings.deepWatch,
      open: state.open, toggle: (key) => { if (!state.open.delete(key)) state.open.add(key); renderView(); },
      openTab: go, openTech, openEndpoint: (id) => openEndpoint(state.endpoints.find((x) => x.id === id)),
      action: (name, btn) => ({ check: () => runAction(btn, 'fullCheck'), detectTech: () => runAction(btn, 'detectTech'), open: () => openSite(), captureOpen: () => setCapture(true).then((ok) => ok && openSite()) })[name](),
    });
  },

  traffic() {
    return { graphql: graphqlView, live: liveView, pages: pagesView, requests: requestsView }[state.kind]?.() ?? addressesView();
  },

  async storage() {
    const { entries, idb } = await load('getStorage');
    const q = state.stFilter.toLowerCase();
    const list = entries
      .filter((e) => state.stArea === 'all' || e.area === state.stArea)
      .filter((e) => !q || `${e.key} ${e.scope} ${e.kind} ${state.showValues ? e.value : ''}`.toLowerCase().includes(q))
      .sort((a, b) => (a.present === false) - (b.present === false) || (b.sensitive - a.sensitive) || a.key.localeCompare(b.key));
    const live = entries.filter((e) => e.present !== false);
    const readable = (e) => ['session-id', 'auth-token'].includes(e.kind) && (e.area !== 'cookie' || !e.httpOnly); // login data any script on the page can take
    const cookies = live.filter((e) => e.area === 'cookie').length;
    const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
    const databases = Object.values(idb).flat().map((d) => d?.name).filter(Boolean);
    const facts = [
      live.some(readable) ? h('span', { class: 'bad' }, `Scripts on the page can read ${n(live.filter(readable).length, 'login token')}. `) : null,
      live.some((e) => e.kind === 'tracking-id') ? `${n(live.filter((e) => e.kind === 'tracking-id').length, 'item recognises', 'items recognise')} you. ` : null,
      live.some((e) => e.pii) ? `${n(live.filter((e) => e.pii).length, 'item contains', 'items contain')} personal data. ` : null,
      entries.length > live.length ? `${n(entries.length - live.length, 'item is', 'items are')} no longer there. ` : null,
      databases.length ? `Databases: ${databases.join(', ')}.` : null];
    const notes = (e) => [readable(e) ? h('span', { class: 'bad' }, 'scripts can read it') : null,
      ...[e.present === false && 'gone', e.jwt && (e.jwt.expired ? 'expired JWT' : 'JWT'), e.pii && `contains ${e.pii}`, e.thirdParty && 'other company', e.area === 'cookie' && !e.secure && 'not Secure', e.partition && 'partitioned'].filter(Boolean)];
    const AREA = { cookie: 'Cookie', local: 'Local storage', session: 'Session storage' };
    const row = (e) => h('tr', { class: `click ${e.present === false ? 'gone' : ''}`, onclick: () => openStorageEntry(e) },
      h('td', { class: 'url' }, e.key), h('td', {}, e.kind.replace(/-/g, ' ')), h('td', {}, AREA[e.area] || e.area, h('div', { class: 'muted url' }, e.scope.replace(/^https?:\/\//, ''))),
      h('td', {}, ...notes(e).flatMap((x, i) => (x ? [i && notes(e)[i - 1] ? ', ' : null, x] : []))),
      h('td', {}, e.area !== 'cookie' ? (e.area === 'session' ? 'with the tab' : 'never') : e.session ? 'with the browser' : e.expires ? new Date(e.expires).toLocaleDateString() : ''),
      h('td', { class: 'url' }, state.showValues ? truncate(String(e.value ?? ''), 140) : maskValue(e.value)));
    return h('div', {},
      h('h1', {}, live.length ? [cookies && n(cookies, 'cookie'), live.length - cookies && n(live.length - cookies, 'other item')].filter(Boolean).join(' and ') : 'Nothing kept in your browser yet'),
      facts.some(Boolean) ? h('p', {}, ...facts) : null,
      h('div', { class: 'toolbar' },
        search('st', 'Search names, sites and kinds', state.stFilter, (v) => { state.stFilter = v; }),
        group('Where', { all: 'All', cookie: 'Cookies', local: 'Local storage', session: 'Session storage' }, state.stArea, (a) => { state.stArea = a; renderView(); }),
        h('button', { onclick: () => { state.showValues = !state.showValues; renderView(); } }, state.showValues ? 'Hide values' : 'Show values'),
        h('button', { onclick: (e) => runAction(e.currentTarget, 'refreshStorage').then(() => setTimeout(reload, 1500)) }, 'Read again')),
      list.length ? h('table', {}, h('thead', {}, h('tr', {}, ...['Name', 'What it is', 'Kept in', 'Notes', 'Goes away', 'Value'].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, ...list.map(row)))
        : h('p', { class: 'muted' }, entries.length ? 'Nothing here matches.' : state.site?.storageStats?.web ? 'This site has stored nothing in your browser.' : 'Reload the page while recording to see its cookies and stored data.'),
      h('p', { class: 'muted small' }, 'Values stay on this device. They are masked in exports unless you change that in Settings, and never sent to an AI.'));
  },

  async changes() {
    const revs = await load('getHistory');
    const now = h('button', { onclick: (e) => runAction(e.currentTarget, 'checkpoint') }, 'Compare now');
    if (!revs.length) return h('div', {}, h('h1', {}, 'Nothing to compare yet'),
      h('p', {}, 'SiteLore notes how this site looks once it has been quiet for 45 seconds, and compares that with the time before. Later visits then show what changed.'), now);
    const all = revs.flatMap((r) => (r.baseline ? [] : r.changes));
    const changed = all.filter((c) => c.type === 'change').length;
    const since = new Date(revs[revs.length - 1].ts).toLocaleDateString();
    const AREA = { schema: 'fields', deploy: 'new version', scripts: 'scripts', tech: 'technologies', 'third-party': 'other companies', headers: 'headers', endpoints: '' };
    const item = (c) => h('li', {}, c.title, c.area === 'baseline' ? null : h('span', { class: 'muted' }, ` ${AREA[c.area] ?? c.area}`), ['high', 'medium'].includes(c.severity) ? h('span', { class: `sev-${c.severity}` }, ` ${SEVERITY_LABEL[c.severity]}`) : null,
      c.detail ? h('div', { class: 'muted' }, c.detail) : null,
      c.items?.length > 1 ? h('details', { 'data-k': `chg:${c.title}` }, h('summary', {}, `All ${c.items.length}`), h('pre', {}, c.items.join('\n'))) : null);
    return h('div', {},
      h('h1', {}, all.length ? `${changed} ${changed === 1 ? 'change' : 'changes'} since ${since}` : `No changes since ${since}`),
      all.length > changed ? h('p', {}, `Also ${all.length - changed} seen for the first time. They may have been there before.`) : null,
      h('div', { class: 'toolbar' }, group('Show', { all: 'All', change: 'Changes', discovery: 'Seen for the first time' }, state.histFilter, (k) => { state.histFilter = k; renderView(); }), now),
      ...revs.flatMap((r) => {
        const list = r.changes.filter((c) => state.histFilter === 'all' || c.type === state.histFilter || c.area === 'baseline');
        return list.length ? [h('h2', {}, new Date(r.ts).toLocaleString(), h('span', { class: 'muted when' }, r.baseline ? ' first visit' : ` ${timeAgo(r.ts)}`)), h('ul', { class: 'changes' }, ...list.map(item))] : [];
      }));
  },

  async ask() {
    if (!state.aiOn) return h('div', { class: 'empty' }, h('h2', {}, 'AI is off'),
      h('p', {}, 'Chatting with the knowledge base is the one feature that needs an AI model. Everything else in SiteLore works without one.'),
      h('button', { class: 'primary', onclick: () => browser.runtime.openOptionsPage() }, 'Enable AI in settings'));
    const chat = (await send('getChat', { origin: state.origin }).catch(() => null)) || { messages: [] };
    const box = h('div', { class: 'chat', id: 'chatLog' }, ...chat.messages.map((m) => h('div', { class: `msg ${m.role}` }, m.content)));
    if (!chat.messages.length) box.append(h('div', { class: 'muted' }, 'Ask anything about this site: "Which endpoint returns user profiles?", "Is there an admin API?", "Where are the RSS feeds?", "What data does the search endpoint leak?". Only the most relevant KB lines are sent.'));
    const ta = h('textarea', { placeholder: 'Ask the knowledge base…' });
    const go = async () => {
      const q = ta.value.trim();
      if (!q) return;
      ta.value = '';
      box.append(h('div', { class: 'msg user' }, q));
      const pending = h('div', { class: 'msg assistant muted' }, 'Thinking…');
      box.append(pending);
      try { const r = await send('chat', { origin: state.origin, question: q }); pending.className = 'msg assistant'; pending.textContent = r.answer + (r.tokens ? `\n\n— ~${r.tokens} tokens` : ''); }
      catch (e) { pending.textContent = '⚠ ' + e.message; }
    };
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go(); });
    return h('div', {}, box, h('div', { class: 'chatbox' }, ta, h('button', { class: 'primary', onclick: go }, 'Ask')),
      h('div', { class: 'muted', style: 'margin-top:6px' }, 'Ctrl+Enter to send · ', h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await send('clearChat', { origin: state.origin }); renderView(); } }, 'clear chat')));
  },
};

// ---------------------------------------------------------------- traffic
/** A row of buttons of which one is on. */
function group(label, options, current, pick) {
  return h('div', { class: 'group', role: 'group', 'aria-label': label }, ...Object.entries(options).map(([k, text]) => h('button', { 'aria-pressed': String(k === current), 'data-k': `${label}:${k}`, onclick: () => pick(k) }, text)));
}
function toolbar(searchBox) {
  return h('div', { class: 'toolbar' }, searchBox, group('Kind of traffic', KINDS, state.kind, (k) => go(`traffic/${k}`)));
}
const trafficSearch = (label) => search('ep', label, state.filter, (v) => { state.filter = v; });

const OF_KIND = { api: new Set(['api', 'auth', 'feed', 'inline', 'structured-data']), trackers: new Set(['tracker', 'beacon']) };
const GROUPS = 25;

/** What came back, in a few words. Problems are the only thing in colour. */
function outcome(endpoints) {
  let failed = 0; let errors = 0; let answers = 0;
  for (const e of endpoints) for (const [code, n] of Object.entries(e.statuses || {})) { answers += n; if (!/^\d/.test(code)) failed += n; else if (Number(code) >= 400) errors += n; }
  if (failed || errors) return h('span', { class: 'bad' }, [failed && `${failed} failed`, errors && `${errors} ${errors === 1 ? 'error' : 'errors'}`].filter(Boolean).join(', '));
  const messages = endpoints.reduce((n, e) => n + (e.ws ? e.ws.in + e.ws.out : 0), 0);
  if (messages) return `${messages.toLocaleString()} ${messages === 1 ? 'message' : 'messages'}`;
  return answers ? 'OK' : h('span', { class: 'muted' }, endpoints.some((e) => e.hits || e.sources.includes('websocket')) ? '' : 'never used');
}

/** Every address the site talks to, grouped by the start of its path. */
function addressesView() {
  const q = state.filter.toLowerCase();
  const list = state.endpoints
    .filter((e) => !OF_KIND[state.kind] || OF_KIND[state.kind].has(e.category))
    .filter((e) => !q || `${e.method} ${e.template} ${e.category} ${e.ai?.purpose || ''} ${e.schema ? keyPaths(e.schema).join(' ') : ''}`.toLowerCase().includes(q));
  const groups = new Map();
  for (const e of list) { const k = groupKey(e); groups.set(k, [...(groups.get(k) || []), e]); }
  const hits = (eps) => eps.reduce((n, e) => n + e.hits, 0);
  const sorted = [...groups].map(([key, eps]) => ({ key, eps: eps.sort((a, b) => b.hits - a.hits), hits: hits(eps) })).sort((a, b) => b.hits - a.hits || a.key.localeCompare(b.key));
  const all = state.open.has('groups') || !!q;
  const link = (e, label) => h('button', { class: 'link mono', onclick: () => openEndpoint(e) }, label);
  const single = (e) => h('tr', {}, h('td', {}, link(e, e.template), e.ai?.purpose ? h('div', { class: 'muted' }, truncate(e.ai.purpose, 140)) : null), h('td', {}, e.method), h('td', {}, 1), h('td', {}, e.hits.toLocaleString()), h('td', {}, outcome([e])));
  const several = ({ key, eps, hits: n }) => {
    const id = `grp:${key}`;
    const open = q ? !state.open.has(`closed:${id}`) : state.open.has(id);
    const toggle = () => { const k = q ? `closed:${id}` : id; if (!state.open.delete(k)) state.open.add(k); renderView(); };
    return [h('tr', {}, h('td', {}, h('button', { class: 'link mono', 'aria-expanded': String(open), 'data-k': id, onclick: toggle }, key)), h('td', {}, [...new Set(eps.map((e) => e.method))].join(', ')), h('td', {}, eps.length), h('td', {}, n.toLocaleString()), h('td', {}, outcome(eps))),
      ...(open ? eps.map((e) => h('tr', { class: 'sub' }, h('td', {}, link(e, e.template), e.ai?.purpose ? h('div', { class: 'muted' }, truncate(e.ai.purpose, 140)) : null), h('td', {}, e.method), h('td', { class: 'muted' }, e.category), h('td', {}, e.hits.toLocaleString()), h('td', {}, outcome([e])))) : [])];
  };
  const what = { api: 'data ', trackers: 'tracking ' }[state.kind] || '';
  const total = state.endpoints.length;
  return h('div', {}, h('h1', {}, `${list.length.toLocaleString()} ${what}${list.length === 1 ? 'address' : 'addresses'}${q ? ` of ${total.toLocaleString()} match` : ' this site talks to'}`),
    toolbar(trafficSearch('Search addresses, fields and notes')),
    list.length ? h('table', { class: 'traffic' }, h('thead', {}, h('tr', {}, ...['Address', 'Method', 'Endpoints', 'Requests', 'Result'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, ...(all ? sorted : sorted.slice(0, GROUPS)).flatMap((g) => (g.eps.length === 1 ? [single(g.eps[0])] : several(g)))))
      : h('p', { class: 'muted' }, total ? 'Nothing here matches.' : 'Nothing recorded yet. Reload the site while recording.'),
    !all && sorted.length > GROUPS ? h('p', {}, h('button', { class: 'link', onclick: () => { state.open.add('groups'); renderView(); } }, `Show the other ${sorted.length - GROUPS} addresses`)) : null);
}

async function requestsView() {
  const reqs = await load('getRequests', { limit: 2000 });
  const q = state.filter.toLowerCase();
  const list = reqs.filter((r) => !q || `${r.method} ${r.url} ${r.category} ${r.status} ${r.error || ''} ${r.host}`.toLowerCase().includes(q));
  const shown = list.slice(0, 1500);
  return h('div', {}, h('h1', {}, q ? `${list.length.toLocaleString()} of the last ${reqs.length.toLocaleString()} requests match` : `The last ${reqs.length.toLocaleString()} requests`),
    toolbar(trafficSearch('Search address, kind or status')),
    h('p', { class: 'muted' }, shown.length < list.length ? 'The newest 1,500 are listed. ' : '', 'This list stays still while you read it. ', h('button', { class: 'link', onclick: () => refresh() }, 'Show new requests')),
    h('table', {}, h('thead', {}, h('tr', {}, ...['Time', 'Method', 'Address', 'Kind', 'Result', 'Size', 'Took'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, ...shown.map((r) => {
        const ep = r.endpointId && state.endpoints.find((x) => x.id === r.endpointId);
        const bad = r.error || r.status >= 400;
        return h('tr', { class: ep ? 'click' : '', onclick: ep ? () => openEndpoint(ep) : null },
          h('td', { class: 'muted' }, new Date(r.ts).toLocaleTimeString()), h('td', {}, r.method),
          h('td', { class: 'url' }, truncate(r.url, 160), r.redirects ? h('span', { class: 'muted' }, ` after ${r.redirects.length} ${r.redirects.length === 1 ? 'redirect' : 'redirects'}`) : null),
          h('td', { class: 'muted' }, r.category), h('td', { class: bad ? 'bad' : '' }, r.error || r.status || ''),
          h('td', {}, r.fromCache ? 'cached' : formatBytes(r.size)), h('td', {}, r.duration == null ? '' : `${r.duration} ms`));
      }))));
}

async function pagesView() {
  const q = state.filter.toLowerCase();
  const pages = (await load('getPages')).filter((p) => !q || `${p.title} ${p.url}`.toLowerCase().includes(q)).sort((a, b) => b.ts - a.ts);
  const lines = (list) => (list || []).join('\n');
  const facts = (p) => [
    ['Scripts', (p.scripts || []).length || ''], ['Data in the page', (p.inlineKinds || []).join(', ')], ['Feeds', lines((p.feeds || []).map((f) => f.href))],
    ['Forms', lines((p.forms || []).map((f) => `${f.method} ${f.action} (${f.fields.map((x) => x.name + (x.hidden ? ', hidden' : '')).join('; ')})`))],
    ['Hidden links', lines((p.hiddenLinks || []).map((l) => l.href))], ['Comments in the code', lines(p.comments)], ['Meta', lines(Object.entries(p.meta || {}).map(([k, v]) => `${k}: ${v}`))],
  ].filter(([, v]) => v !== '');
  return h('div', {}, h('h1', {}, pages.length || q ? `${pages.length} ${pages.length === 1 ? 'page' : 'pages'} you opened` : 'No pages yet'), toolbar(trafficSearch('Search titles and addresses')),
    pages.length ? h('div', { class: 'rows' }, ...pages.map((p) => h('details', { 'data-k': `page:${p.url}` },
      h('summary', {}, p.title || 'No title', ' ', h('span', { class: 'mono muted' }, p.url)),
      h('div', { class: 'body' }, h('dl', {}, ...facts(p).flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: 'pre' }, v)]))))))
      : h('p', { class: 'muted' }, q ? 'Nothing here matches.' : 'Pages appear here when you browse the site while recording.'));
}

async function graphqlView() {
  const g = await load('getGraphql');
  const G = state.gql;
  if (!g.endpoints.length && !g.schema) {
    return h('div', {}, h('h1', {}, 'No GraphQL seen yet'), toolbar(null),
      h('p', {}, 'When the site talks to a GraphQL API, its operations show up here: names, variables and the fields each one reads. SiteLore rebuilds the part of the schema the site uses from that traffic, and can ask the server for its full schema (introspection) when you click.'));
  }
  const firstParty = g.endpoints.filter((e) => e.firstParty);
  if (!G.url || !g.endpoints.some((e) => e.url === G.url)) G.url = (firstParty[0] || g.endpoints[0])?.url || g.introspection?.url || '';
  const schema = g.schema;
  const by = new Map((schema?.types || []).map((t) => [t.name, t]));
  const used = new Set(g.used);
  const observed = schema?.source === 'observed';
  const isUsed = (type, f) => observed || used.has(`${type}.${f}`);
  const roots = [['Queries', schema?.queryType], ['Mutations', schema?.mutationType], ['Subscriptions', schema?.subscriptionType]].filter(([, n]) => n && by.get(n));
  const rootNames = new Set(roots.map(([, n]) => n));
  const select = (sel) => { G.sel = sel; G.builder = null; G.result = null; renderView(); };
  const typeLink = (t) => { const b = baseType(t); return by.has(b) && !['SCALAR'].includes(by.get(b).kind) ? h('a', { href: '#', class: 'mono', onclick: (e) => { e.preventDefault(); select({ kind: 'type', name: b }); } }, t) : h('span', { class: 'mono muted' }, t); };
  const flag = (name) => (INTERESTING_FIELD.test(name) ? h('span', { class: 'gql-flag', title: 'The name suggests sensitive or privileged data' }, 'sensitive?') : null);

  // --- toolbar strip
  const fetchBtn = h('button', { class: g.introspection?.ok ? '' : 'primary', disabled: !G.url, onclick: async (e) => {
    if (!confirm(`Send one introspection query to ${G.url}?\nIt asks the server for its full schema, with your cookies for that site. Only do this on sites you own or are allowed to test.`)) return;
    const btn = e.currentTarget; btn.disabled = true;
    try { const r = await send('gqlIntrospect', { origin: state.origin, url: G.url, headers: G.headers }); showProgress(1, 1, r.message); }
    catch (err) { showProgress(1, 1, '⚠ ' + err.message); }
    btn.disabled = false; reload();
  } }, g.introspection?.ok ? 'Fetch schema again' : 'Fetch full schema (introspection)');
  const stats = g.stats || { types: 0, queries: 0, mutations: 0, subscriptions: 0 };
  const usedRoot = roots.reduce((n, [, r]) => n + (by.get(r).fields || []).filter((f) => isUsed(r, f.name)).length, 0);
  const totalRoot = roots.reduce((n, [, r]) => n + (by.get(r).fields || []).length, 0);
  const line = [
    !schema ? 'No schema yet.' : observed ? `The schema is rebuilt from traffic: ${stats.types} types.` : `The server gave its full schema ${timeAgo(g.introspection.fetchedAt)}: ${stats.types} types, ${stats.queries} queries and ${stats.mutations} mutations. The site uses ${usedRoot} of its ${totalRoot} operations.`,
    g.introspection && !g.introspection.ok ? 'It refused to give its full schema.' : ''].filter(Boolean).join(' ');
  const actions = h('div', { class: 'toolbar' },
    g.endpoints.length > 1 ? h('select', { onchange: (e) => { G.url = e.target.value; renderView(); } }, ...g.endpoints.map((e) => h('option', { value: e.url, selected: e.url === G.url }, `${e.url}${e.firstParty ? '' : ' (third-party)'}`))) : null,
    fetchBtn,
    schema ? h('button', { onclick: () => download(`${slug(state.origin)}.graphql`, `# ${observed ? 'Partial schema rebuilt by SiteLore from observed traffic (not authoritative)' : `Introspected by SiteLore from ${g.introspection.url}`}\n\n${toSDL(schema)}`, 'text/plain') }, 'Download schema') : null,
    g.introspection?.ok ? h('button', { onclick: async () => { await send('gqlForget', { origin: state.origin }); reload(); } }, 'Forget fetched schema') : null,
    !observed && schema ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: G.unused, onchange: (e) => { G.unused = e.target.checked; renderView(); } }), 'Only those the site never used') : null);
  const notes = [];
  if (observed) notes.push(h('p', { class: 'muted' }, g.introspection?.lastError ? `Introspection was refused (${g.introspection.lastError}). ` : '', 'This schema is rebuilt from the queries the site sent and the shapes of the answers, so it only covers what the site uses. Type names come from __typename when the client asks for it; otherwise they are guessed and marked with “?”.'));
  const headersBox = h('details', { class: 'gql-headers' }, h('summary', { class: 'muted' }, G.headers.trim() ? 'Extra request headers (set)' : 'Extra request headers (for APIs that need a token)'),
    h('textarea', { rows: 3, placeholder: 'Authorization: Bearer …\nx-api-key: …', oninput: (e) => { G.headers = e.target.value; } }, G.headers),
    h('div', { class: 'muted' }, 'Used for introspection and Run only. Kept in this tab, never stored or exported.'));

  // --- left: root fields and types
  const q = G.filter.toLowerCase();
  const matches = (s) => !q || s.toLowerCase().includes(q);
  const fieldItem = (rootName, f) => h('a', { href: '#', class: `gql-item${G.sel?.kind === 'field' && G.sel.type === rootName && G.sel.name === f.name ? ' on' : ''}`, onclick: (e) => { e.preventDefault(); select({ kind: 'field', type: rootName, name: f.name }); } },
    h('span', { class: `gql-dot ${isUsed(rootName, f.name) ? 'used' : 'unused'}`, title: isUsed(rootName, f.name) ? 'Used by the site' : 'Never used by the site' }), f.name, flag(f.name), f.deprecated ? h('span', { class: 'muted' }, ' (deprecated)') : null);
  const left = h('div', { class: 'gql-left' },
    ...roots.map(([label, rootName]) => {
      const fields = (by.get(rootName).fields || []).filter((f) => matches(f.name) && (!G.unused || !isUsed(rootName, f.name))).sort((a, b) => a.name.localeCompare(b.name));
      return fields.length ? h('div', {}, h('h4', {}, `${label} (${fields.length})`), ...fields.map((f) => fieldItem(rootName, f))) : null;
    }),
    (() => {
      const types = (schema?.types || []).filter((t) => !rootNames.has(t.name) && t.kind !== 'SCALAR' && matches(t.name)).sort((a, b) => a.name.localeCompare(b.name));
      return types.length ? h('div', {}, h('h4', {}, `Types (${types.length})`), ...types.slice(0, 400).map((t) => h('a', { href: '#', class: `gql-item${G.sel?.kind === 'type' && G.sel.name === t.name ? ' on' : ''}`, onclick: (e) => { e.preventDefault(); select({ kind: 'type', name: t.name }); } },
        h('span', { class: 'gql-kind' }, ({ INPUT_OBJECT: 'input', OBJECT: 'type', INTERFACE: 'interface' })[t.kind] || t.kind.toLowerCase()), t.name, t.inferred ? h('span', { class: 'muted' }, ' ?') : null, flag(t.name)))) : null;
    })());

  // --- right: detail / overview
  let right;
  const argsTable = (args) => (args?.length ? h('table', {}, h('tr', {}, h('th', {}, 'Argument'), h('th', {}, 'Type'), h('th', {}, 'Default')), ...args.map((a) => h('tr', {}, h('td', { class: 'mono' }, a.name), h('td', {}, typeLink(a.type)), h('td', { class: 'mono muted' }, a.defaultValue ?? '')))) : null);
  if (G.sel?.kind === 'field' && by.get(G.sel.type)?.fields?.some((f) => f.name === G.sel.name)) {
    const f = by.get(G.sel.type).fields.find((x) => x.name === G.sel.name);
    const opType = G.sel.type === schema.mutationType ? 'mutation' : G.sel.type === schema.subscriptionType ? 'subscription' : 'query';
    const usedBy = g.operations.filter((o) => o.rootFields.includes(f.name) && o.type === opType);
    right = h('div', {},
      h('h3', { class: 'mono' }, `${f.name}${f.args?.length ? `(${f.args.map((a) => `${a.name}: ${a.type}`).join(', ')})` : ''}: `, typeLink(f.type)),
      h('div', { class: 'chips' }, h('span', { class: 'pill' }, opType), h('span', { class: 'pill' }, isUsed(G.sel.type, f.name) ? 'used by the site' : 'never used by the site'), f.deprecated ? h('span', { class: 'pill' }, `deprecated${f.deprecated === true ? '' : ': ' + f.deprecated}`) : null),
      f.description ? h('p', {}, f.description) : null,
      argsTable(f.args),
      usedBy.length ? h('p', { class: 'muted' }, 'Sent by: ', usedBy.map((o) => o.name).join(', ')) : null,
      h('div', { class: 'toolbar' }, h('button', { class: 'primary', onclick: () => { try { G.builder = buildQuery(schema, G.sel.type, f.name, { depth: 2 }); G.builder.variables = JSON.stringify(G.builder.variables, null, 2); G.result = null; renderView(); } catch (err) { showProgress(1, 1, '⚠ ' + err.message); } } }, 'Build query')),
      G.builder ? gqlBuilder(G, opType) : null);
  } else if (G.sel?.kind === 'type' && by.get(G.sel.name)) {
    const t = by.get(G.sel.name);
    right = h('div', {},
      h('h3', { class: 'mono' }, `${t.kind === 'INPUT_OBJECT' ? 'input' : t.kind.toLowerCase()} ${t.name}`, t.interfaces?.length ? h('span', { class: 'muted' }, ` implements ${t.interfaces.join(' & ')}`) : null),
      t.inferred ? h('p', { class: 'muted' }, 'Name guessed from the field name (the client did not ask for __typename).') : null,
      t.description ? h('p', {}, t.description) : null,
      t.fields?.length ? h('table', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Field'), h('th', {}, 'Type'), h('th', {}, 'Notes')),
        ...t.fields.filter((f) => matches(f.name) || matches(t.name)).map((f) => h('tr', {},
          h('td', {}, h('span', { class: `gql-dot ${isUsed(t.name, f.name) ? 'used' : 'unused'}`, title: isUsed(t.name, f.name) ? 'Used by the site' : 'Never used by the site' })),
          h('td', { class: 'mono' }, f.name, f.args?.length ? h('span', { class: 'muted' }, `(${f.args.map((a) => `${a.name}: ${a.type}`).join(', ')})`) : null, flag(f.name)),
          h('td', {}, typeLink(f.type)),
          h('td', { class: 'muted' }, [f.deprecated ? `deprecated${f.deprecated === true ? '' : ': ' + f.deprecated}` : '', f.description || ''].filter(Boolean).join(' · '))))) : null,
      t.inputFields?.length ? h('table', {}, h('tr', {}, h('th', {}, 'Input field'), h('th', {}, 'Type'), h('th', {}, 'Default')), ...t.inputFields.map((f) => h('tr', {}, h('td', { class: 'mono' }, f.name), h('td', {}, typeLink(f.type)), h('td', { class: 'mono muted' }, f.defaultValue ?? '')))) : null,
      t.enumValues?.length ? h('div', { class: 'chips' }, ...t.enumValues.map((v) => h('span', { class: 'pill mono', title: v.description || '' }, v.name + (v.deprecated ? ' (deprecated)' : '')))) : null,
      t.possibleTypes?.length ? h('p', {}, 'One of: ', ...t.possibleTypes.flatMap((n, i) => [i ? ', ' : '', typeLink(n)])) : null);
  } else {
    const unused = observed ? [] : roots.flatMap(([, r]) => (by.get(r).fields || []).filter((f) => !isUsed(r, f.name)).map((f) => ({ r, f })));
    const juicy = unused.filter(({ f }) => INTERESTING_FIELD.test(f.name));
    right = h('div', {},
      h('h3', {}, `Operations the site sends (${g.operations.length})`),
      g.operations.length ? h('table', {}, h('tr', {}, ...['Type', 'Name', 'Root fields', 'Variables', 'Hits'].map((x) => h('th', {}, x))),
        ...g.operations.map((o) => h('tr', {},
          h('td', {}, h('span', { class: 'pill' }, o.type)),
          h('td', { class: 'mono' }, o.name, o.persisted ? h('span', { class: 'muted', title: `sha256 ${o.hash}` }, ' (persisted)') : null),
          h('td', { class: 'mono' }, ...o.rootFields.flatMap((f, i) => [i ? ', ' : '', schema && by.get(roots.find(([, r]) => r === (o.type === 'mutation' ? schema.mutationType : o.type === 'subscription' ? schema.subscriptionType : schema.queryType))?.[1])?.fields?.some((x) => x.name === f)
            ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); select({ kind: 'field', type: o.type === 'mutation' ? schema.mutationType : o.type === 'subscription' ? schema.subscriptionType : schema.queryType, name: f }); } }, f) : f])),
          h('td', { class: 'mono muted' }, Object.entries(o.variables || {}).map(([k, v]) => `$${k}: ${v}`).join(', ')),
          h('td', {}, o.hits)))) : h('p', { class: 'muted' }, 'No operations recorded yet. Use the site while recording.'),
      !observed && schema ? h('div', {},
        h('h3', {}, `Never used by the site (${unused.length} of ${totalRoot} root fields)`),
        h('p', { class: 'muted' }, 'These operations exist on the server but the site’s UI never called them while you browsed: admin tools, old features, or things only some users see.'),
        juicy.length ? h('p', {}, h('b', {}, 'Names worth a look: '), ...juicy.slice(0, 30).flatMap(({ r, f }, i) => [i ? ', ' : '', h('a', { href: '#', class: 'mono', onclick: (e) => { e.preventDefault(); select({ kind: 'field', type: r, name: f.name }); } }, f.name)])) : null,
        h('div', { class: 'chips' }, ...unused.slice(0, 200).map(({ r, f }) => h('a', { href: '#', class: 'pill mono', onclick: (e) => { e.preventDefault(); select({ kind: 'field', type: r, name: f.name }); } }, `${r === schema.mutationType ? 'mutation ' : r === schema.subscriptionType ? 'subscription ' : ''}${f.name}`)))) : null);
  }
  return h('div', {}, h('h1', {}, `${g.operations.length} GraphQL ${g.operations.length === 1 ? 'operation' : 'operations'}`),
    toolbar(search('gql', 'Search fields and types', G.filter, (v) => { G.filter = v; })),
    h('p', { class: 'mono' }, G.url), h('p', {}, line), actions, headersBox, ...notes, schema ? h('div', { class: 'gql-wrap' }, left, h('div', { class: 'gql-right' }, right)) : right);
}

async function liveView() {
  const socks = state.endpoints.filter((e) => e.category === 'websocket').sort((a, b) => ((b.ws?.in || 0) + (b.ws?.out || 0)) - ((a.ws?.in || 0) + (a.ws?.out || 0)) || b.hits - a.hits);
  const settings = await send('getSettings');
  const enableBtn = h('button', { class: 'primary', onclick: async (e) => {
    e.currentTarget.disabled = true;
    await send('saveSettings', { patch: { wsCapture: true } });
    showProgress(1, 1, 'Live messages are recorded from now on. Reload the site’s tabs so it starts before the page connects.');
    renderView();
  } }, 'Record live messages');
  const explain = h('p', { class: 'muted' }, 'Chats, live prices and notifications use WebSockets. Firefox shows extensions only that a connection opened, so reading the messages needs a read-only script inside the recorded pages. It is off by default and never changes or delays a message. Connections opened by web workers cannot be seen.');
  const top = h('h1', {}, socks.length ? `${socks.length} live ${socks.length === 1 ? 'connection' : 'connections'}` : 'No live connections yet');
  if (!socks.length) return h('div', {}, top, toolbar(null), explain, settings.wsCapture ? h('p', {}, 'Reload the page and use the live parts of the site (chat, prices, notifications).') : enableBtn);
  const sel = socks.find((e) => e.id === state.wsSel) || socks[0];
  state.wsSel = sel.id;
  const w = sel.ws;
  const list = h('div', { class: 'ws-list' }, ...socks.map((e) => h('button', { class: `ws-item${e.id === sel.id ? ' on' : ''}`, onclick: () => { state.wsSel = e.id; state.wsType = ''; renderView(); } },
    h('div', { class: 'mono' }, truncate(e.template, 70)),
    h('small', { class: 'muted' }, e.ws ? `${e.ws.in} received, ${e.ws.out} sent` : `opened ${e.hits} ${e.hits === 1 ? 'time' : 'times'}, no messages recorded`))));
  if (!w) {
    return h('div', {}, top, toolbar(null), h('div', { class: 'ws-wrap' }, list, h('div', {}, h('h3', {}, sel.template), explain, settings.wsCapture ? h('p', {}, 'Reload the page to record its messages.') : enableBtn)));
  }
  const msgs = Object.values(w.messages).sort((a, b) => b.count - a.count);
  const frames = await load('getWsFrames', { endpointId: sel.id, limit: 400 });
  const q = state.wsFilter.toLowerCase();
  const shown = frames.filter((f) => (state.wsDir === 'all' || f.dir === state.wsDir) && (!state.wsType || f.type === state.wsType) && (!q || (f.data || '').toLowerCase().includes(q) || (f.type || '').toLowerCase().includes(q)));
  const closes = Object.entries(sel.wsInfo?.closes || {}).map(([c, n]) => `${c} (${n}×)`).join(', ');
  const facts = [`${w.in.toLocaleString()} received (${formatBytes(w.bytesIn)}), ${w.out.toLocaleString()} sent (${formatBytes(w.bytesOut)}), last one ${timeAgo(w.lastFrame)}.`,
    w.protos?.length ? `Protocol: ${[...w.protos, ...(sel.wsInfo?.protocols || [])].join(', ')}.` : '', closes ? `Closed with code ${closes}.` : '', w.dropped ? `${w.dropped} more were only counted, because the connection was busy.` : ''].filter(Boolean).join(' ');
  return h('div', {}, top, toolbar(search('ws', 'Search messages', state.wsFilter, (v) => { state.wsFilter = v; })), h('div', { class: 'ws-wrap' }, list, h('div', {},
    h('p', {}, facts),
    h('h2', {}, `${msgs.length} ${msgs.length === 1 ? 'kind' : 'kinds'} of message`),
    h('table', { class: 'ws-types' }, h('tr', {}, ...['Direction', 'Type', 'Count', 'Fields'].map((t) => h('th', {}, t))),
      ...msgs.map((m) => h('tr', { class: `click${state.wsType === m.type ? ' on' : ''}`, onclick: () => { state.wsType = state.wsType === m.type ? '' : m.type; renderView(); }, title: 'Show only messages of this type' },
        h('td', { class: 'muted' }, m.dir === 'in' ? 'received' : 'sent'),
        h('td', { class: 'mono' }, m.type),
        h('td', {}, m.count),
        h('td', { class: 'mono muted' }, m.schema ? truncate(sketch(m.schema, { maxDepth: 3, maxKeys: 14 }), 160) : '')))),
    h('h2', {}, 'Messages'),
    h('div', { class: 'toolbar' },
      group('Direction', { all: 'All', in: 'Received', out: 'Sent' }, state.wsDir, (k) => { state.wsDir = k; renderView(); }),
      state.wsType ? h('button', { onclick: () => { state.wsType = ''; renderView(); } }, `All types, not only ${truncate(state.wsType, 30)}`) : null,
      h('span', { class: 'muted' }, `${shown.length} of the last ${frames.length}`)),
    h('div', { class: 'ws-frames' }, ...shown.slice(0, 300).map((f) => h('div', { class: 'ws-frame', onclick: () => openFrame(f, sel) },
      h('span', { class: 'muted' }, f.dir === 'in' ? 'received' : 'sent'),
      h('span', { class: 'muted' }, new Date(f.ts).toLocaleTimeString()),
      h('span', { class: 'mono ws-type' }, truncate(f.type || '', 40)),
      h('span', { class: 'mono ws-data' }, f.data == null ? `(${f.binary || 'binary'}, ${formatBytes(f.size)})` : truncate(f.data, 220)),
      h('span', { class: 'muted' }, formatBytes(f.size))))))));
}

function openTech(name, t) {
  fill($('drawerBody'), 
    h('h2', {}, logo(name), ` ${name}${t.version ? ' ' + t.version : ''}`),
    h('div', { class: 'chips' }, ...(t.cats || [t.kind]).map((c) => h('span', { class: 'pill' }, c)), t.oss ? h('span', { class: 'pill' }, 'open source') : null,
      h('span', { class: 'pill' }, t.source === 'webappanalyzer' ? 'webappanalyzer rule' : 'built-in rule')),
    t.description ? h('p', {}, t.description) : null,
    h('dl', { class: 'kv' },
      h('dt', {}, 'Confidence'), h('dd', {}, `${t.confidence ?? 100}%`),
      h('dt', {}, 'Evidence'), h('dd', { class: 'mono' }, (t.evidence || '—').split(' · ').join('\n')),
      h('dt', {}, 'Website'), h('dd', {}, t.website ? h('a', { href: t.website, target: '_blank', rel: 'noopener' }, t.website) : '—'),
      h('dt', {}, 'First / last seen'), h('dd', {}, `${timeAgo(t.first)} / ${timeAgo(t.last || t.first)}`)),
    vulnDetails(name, t.version));
  showDrawer();
}

let typing;
/** Search box: re-renders shortly after you stop typing and keeps focus and cursor. */
function search(key, placeholder, value, set) {
  return h('input', { type: 'search', placeholder, 'aria-label': placeholder, value, 'data-k': `q:${key}`, oninput: (e) => { set(e.target.value); clearTimeout(typing); typing = setTimeout(renderView, 160); } });
}

/** What the user has open, scrolled to or typed, so a re-render doesn't disturb them. */
function remember(view) {
  const el = view.contains(document.activeElement) ? document.activeElement : null;
  return {
    top: document.scrollingElement.scrollTop,
    open: new Map([...view.querySelectorAll('details[data-k]')].map((d) => [d.dataset.k, d.open])),
    focus: el && { key: el.dataset.k, tag: el.localName, text: el.dataset.k ? '' : el.textContent, value: el.value, from: el.selectionStart, to: el.selectionEnd },
  };
}
function restore(view, was) {
  for (const d of view.querySelectorAll('details[data-k]')) if (was.open.has(d.dataset.k)) d.open = was.open.get(d.dataset.k);
  document.scrollingElement.scrollTop = was.top;
  const f = was.focus;
  if (!f) return;
  const el = [...view.querySelectorAll(f.tag)].find((x) => (f.key ? x.dataset.k === f.key : x.textContent === f.text));
  if (!el) { view.focus({ preventScroll: true }); return; } // its line is gone
  el.focus({ preventScroll: true });
  if (f.key?.startsWith('q:')) { el.value = f.value; el.setSelectionRange(f.from, f.to); } // typed while we were rendering
}

let renderSeq = 0;
let shown = '';
async function renderView() {
  const seq = ++renderSeq;
  const name = here();
  document.querySelectorAll('#tabs a').forEach((a) => { if (a.dataset.tab === state.tab) { a.setAttribute('aria-current', 'page'); a.parentElement.scrollLeft = Math.max(0, a.offsetLeft + a.offsetWidth - a.parentElement.clientWidth); } else a.removeAttribute('aria-current'); });
  let node;
  try { node = state.origin ? await views[state.tab]() : await emptyState(); }
  catch (e) {
    console.error(e);
    node = h('div', { class: 'empty' }, h('p', {}, h('b', { class: 'bad' }, 'This view could not be shown. '), e.message), h('button', { onclick: () => refresh() }, 'Try again'));
  }
  if (seq !== renderSeq) return; // a newer render is on its way
  const view = $('view');
  const key = `${state.origin}|${name}`;
  const was = key === shown ? remember(view) : null;
  view.replaceChildren(node);
  if (was) restore(view, was); else document.scrollingElement.scrollTop = 0;
  shown = key;
}

// ---------------------------------------------------------------- endpoint drawer
async function openEndpoint(e) {
  const { origin } = state;
  const samples = await send('getSamples', { endpointId: e.id });
  if (origin !== state.origin) return;
  const body = $('drawerBody');
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  fill(body, 
    h('h2', {}, `${e.method} ${e.template}`),
    h('div', { class: 'chips' }, h('span', { class: 'pill' }, e.category), ...e.sources.map((s) => h('span', { class: 'pill' }, s)), ...(e.auth || []).map((a) => h('span', { class: 'pill' }, 'auth: ' + a))),
    e.ai ? h('div', { class: 'ai' },
      h('b', {}, 'AI: '), e.ai.purpose || '',
      e.ai.ui_feature ? h('div', {}, h('b', {}, 'UI feature: '), e.ai.ui_feature) : null,
      e.ai.entities?.length ? h('div', {}, h('b', {}, 'Entities: '), e.ai.entities.join(', ')) : null,
      e.ai.sensitive_fields?.length ? h('div', { class: 'sev-medium' }, h('b', {}, 'Sensitive: '), e.ai.sensitive_fields.join(', ')) : null,
      e.ai.hidden_or_unused_fields?.length ? h('div', { class: 'sev-info' }, h('b', {}, 'Probably not shown in the UI: '), e.ai.hidden_or_unused_fields.join(', ')) : null,
      e.ai.notes ? h('div', { class: 'muted' }, e.ai.notes) : null) : null,
    h('dl', { class: 'kv' },
      h('dt', {}, 'Hits'), h('dd', {}, e.hits),
      h('dt', {}, 'Statuses'), h('dd', {}, Object.entries(e.statuses || {}).map(([k, v]) => `${k}×${v}`).join(' ') || '—'),
      h('dt', {}, 'Content types'), h('dd', {}, e.contentTypes.join(', ') || '—'),
      h('dt', {}, 'Host'), h('dd', {}, `${e.host || ''}${e.thirdParty ? ' (third-party)' : ''}`),
      h('dt', {}, 'Custom headers'), h('dd', {}, e.reqHeaderNames?.join(', ') || '—'),
      h('dt', {}, 'Seen on pages'), h('dd', {}, (e.pages || []).join('\n') || '—'),
      h('dt', {}, 'Examples'), h('dd', { class: 'mono' }, e.examples.join('\n') || '—'),
      h('dt', {}, 'First / last'), h('dd', {}, `${timeAgo(e.firstSeen)} / ${timeAgo(e.lastSeen)}`)),
    e.reqSchema ? h('div', {}, h('h3', {}, 'Fields sent'), h('pre', {}, sketch(e.reqSchema, { examples: true }))) : null,
    e.schema ? h('div', {}, h('h3', {}, 'Fields in the answer'), h('pre', {}, sketch(e.schema, { examples: true }))) : null,
    copyAs(e, samples, ui),
    ...samples.sort((a, b) => b.ts - a.ts).map((s, i) => h('details', { open: i === 0 },
      h('summary', {}, `Sample · ${s.status ?? ''} · ${new Date(s.ts).toLocaleString()}${s.truncated ? ' · truncated' : ''}`),
      s.requestBody ? h('div', {}, h('div', { class: 'muted' }, 'Request body'), h('pre', {}, pretty(s.requestBody))) : null,
      h('div', { class: 'muted mono' }, s.url),
      h('pre', {}, pretty(s.body || '')))),
  );
  showDrawer();
}

function gqlBuilder(G, opType) {
  const run = h('button', { class: 'primary', disabled: opType !== 'query', title: opType === 'query' ? '' : 'Only queries can be run from SiteLore. Copy mutations into your own tool.', onclick: async (e) => {
    if (!confirm(`Send this query to ${G.url} with your cookies for that site?`)) return;
    const btn = e.currentTarget; btn.disabled = true;
    try { G.result = await send('gqlRun', { origin: state.origin, url: G.url, query: G.builder.query, variables: G.builder.variables, headers: G.headers }); }
    catch (err) { G.result = { status: '—', ms: 0, body: '⚠ ' + err.message }; }
    renderView();
  } }, 'Run query');
  return h('div', { class: 'gql-builder' },
    h('div', { class: 'gql-cols' },
      h('div', {}, h('div', { class: 'muted' }, 'Operation'), h('textarea', { class: 'mono', rows: 14, spellcheck: 'false', oninput: (e) => { G.builder.query = e.target.value; } }, G.builder.query)),
      h('div', {}, h('div', { class: 'muted' }, 'Variables (JSON)'), h('textarea', { class: 'mono', rows: 14, spellcheck: 'false', oninput: (e) => { G.builder.variables = e.target.value; } }, G.builder.variables))),
    h('div', { class: 'toolbar' },
      h('button', { onclick: () => navigator.clipboard.writeText(G.builder.query).then(() => showProgress(1, 1, 'Operation copied')) }, 'Copy operation'),
      h('button', { onclick: () => navigator.clipboard.writeText(`curl ${shellQuote(G.url)} -H 'content-type: application/json' --data ${shellQuote(JSON.stringify({ query: G.builder.query, variables: (() => { try { return JSON.parse(G.builder.variables || '{}'); } catch { return {}; } })() }))}`).then(() => showProgress(1, 1, 'curl command copied (no cookies)')) }, 'Copy as curl'),
      run,
      opType !== 'query' ? h('span', { class: 'muted' }, `${opType}s are never sent from SiteLore`) : null),
    G.result ? h('div', {}, h('div', { class: 'muted' }, `HTTP ${G.result.status} · ${G.result.ms} ms`), h('pre', {}, G.result.body)) : null);
}

function openFrame(f, sock) {
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  // socket.io frames carry a numeric prefix before the JSON
  const body = f.data == null ? `(${f.binary || 'binary'} frame, ${formatBytes(f.size)}: content not decoded)` : pretty(f.data.replace(/^\d+(\/[^,[{]*,)?\d*(?=[[{])/, ''));
  fill($('drawerBody'), 
    h('h2', {}, `${f.dir === 'in' ? 'Received' : 'Sent'}: ${f.type}`),
    h('dl', { class: 'kv' },
      h('dt', {}, 'Socket'), h('dd', { class: 'mono' }, sock.template),
      h('dt', {}, 'Protocol'), h('dd', {}, f.proto || '—'),
      h('dt', {}, 'Time'), h('dd', {}, new Date(f.ts).toLocaleString()),
      h('dt', {}, 'Size'), h('dd', {}, `${formatBytes(f.size)}${f.data && f.size > f.data.length ? ' (shown truncated)' : ''}`)),
    h('pre', {}, body));
  showDrawer();
}

function openStorageEntry(e) {
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  fill($('drawerBody'), 
    h('h2', {}, `${e.area} › ${e.key}`),
    h('div', { class: 'chips' }, h('span', { class: `pill ${e.sensitive ? 'sev-medium' : ''}` }, e.kind), e.jwt ? h('span', { class: 'pill' }, 'jwt') : null, e.pii ? h('span', { class: 'pill sev-medium' }, `contains ${e.pii}`) : null, e.present === false ? h('span', { class: 'pill' }, 'gone') : null),
    h('dl', { class: 'kv' },
      h('dt', {}, 'scope'), h('dd', {}, e.scope),
      ...(e.area === 'cookie' ? [
        h('dt', {}, 'domain / path'), h('dd', {}, `${e.domain} ${e.path || ''}${e.hostOnly ? ' (host-only)' : ''}`),
        h('dt', {}, 'flags'), h('dd', {}, [e.httpOnly ? 'HttpOnly' : 'readable by JS', e.secure ? 'Secure' : 'not Secure', `SameSite=${e.sameSite}`, e.thirdParty ? 'third-party' : 'first-party', e.partition ? 'partitioned' : ''].filter(Boolean).join(' · ')),
        h('dt', {}, 'expires'), h('dd', {}, e.session ? 'end of session' : e.expires ? new Date(e.expires).toLocaleString() : '—')] : [
        h('dt', {}, 'size'), h('dd', {}, `${e.size} bytes${e.truncated ? ' (value truncated at 16 KB)' : ''}`)]),
      h('dt', {}, 'first / last seen'), h('dd', {}, `${timeAgo(e.firstSeen)} / ${timeAgo(e.lastSeen)}`),
      h('dt', {}, 'value changes'), h('dd', {}, String(e.changes || 0))),
    e.jwt ? h('div', {}, h('h3', {}, 'decoded JWT (not verified)'), h('pre', {}, JSON.stringify({ header: e.jwt.header, claims: state.showValues ? e.jwt.claims : Object.fromEntries(Object.keys(e.jwt.claims || {}).map((k) => [k, '•••'])), expires: e.jwt.exp ? new Date(e.jwt.exp).toISOString() : 'never', expired: e.jwt.expired }, null, 2))) : null,
    e.schema ? h('div', {}, h('h3', {}, 'json shape'), h('pre', {}, e.schema)) : null,
    h('h3', {}, state.showValues ? 'value' : 'value (masked, use Show values)'),
    h('pre', {}, state.showValues ? pretty(e.value) : maskValue(e.value)));
  showDrawer();
}

// ---------------------------------------------------------------- actions
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function slug(origin) { return origin.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_'); }

/** Run a background action. Resolves to its result, or undefined when it failed (the error is shown). */
async function runAction(btn, type, extra = {}) {
  if (!state.origin) return undefined;
  const { origin } = state;
  btn.disabled = true;
  try {
    const r = await send(type, { origin, ...extra });
    if (origin !== state.origin) return undefined;
    showProgress(1, 1, r?.message || 'Done');
    await refresh();
    return r;
  } catch (e) {
    showProgress(1, 1, '⚠ ' + e.message);
    return undefined;
  } finally {
    btn.disabled = false;
  }
}

function showProgress(done, total, label) {
  $('progress').hidden = false;
  $('progress').querySelector('progress').value = Math.round((done / Math.max(total, 1)) * 100);
  $('progress').querySelector('progress').hidden = done >= total;
  $('progress').querySelector('span').textContent = label;
  $('progress').classList.toggle('failed', String(label).startsWith('⚠'));
  clearTimeout(showProgress.t);
  if (done >= total) showProgress.t = setTimeout(() => { $('progress').hidden = true; }, String(label).startsWith('⚠') ? 12000 : 6000);
}

let backTo = null;
function showDrawer() {
  if ($('drawer').hidden) backTo = { el: document.activeElement, text: document.activeElement?.textContent };
  $('drawer').hidden = false;
  $('drawer').scrollTop = 0;
  $('drawer').focus();
}
function closeDrawer() {
  if ($('drawer').hidden) return;
  $('drawer').hidden = true;
  if (!backTo) return;
  // the list may have been drawn again meanwhile: go back to the same line of the new one
  const { el, text } = backTo;
  const same = el?.isConnected ? el : [...$('view').querySelectorAll(el?.localName || 'button')].find((x) => x.textContent === text);
  (same || $('view')).focus();
}

async function setCapture(on) {
  if (!state.origin) return false;
  try {
    await send('toggleCapture', { origin: state.origin, on });
    showProgress(1, 1, on ? 'Recording. Reload the site’s tab to record everything from the start.' : 'Recording is off. What was recorded stays here.');
    await loadSites();
    await refresh();
    return true;
  } catch (e) { showProgress(1, 1, '⚠ ' + e.message); await refresh(); return false; }
}

/** Show the site: reload its tab without the browser cache, or open one. */
async function openSite() {
  const open = (await browser.tabs.query({})).find((t) => !t.incognito && originOf(t.url) === state.origin);
  if (!open) { await browser.tabs.create({ url: state.origin }); return; }
  await browser.tabs.update(open.id, { active: true });
  await browser.tabs.reload(open.id, { bypassCache: true });
}

async function exportAs(kind) {
  if (!state.origin) return;
  const name = `sitelore-${slug(state.origin)}`;
  try {
    if (Object.hasOwn(EXPORTS, kind)) { await EXPORTS[kind].run(ui); return; }
    if (kind === 'summary') {
      const [findings, storage, revs] = await Promise.all([load('getFindings'), load('getStorage'), load('getHistory')]);
      download(`${name}-summary.md`, redactString(summaryMarkdown(summarize({ site: state.site, endpoints: state.endpoints, findings, storage, history: revs }))), 'text/markdown');
      showProgress(1, 1, 'Summary saved to your downloads');
      return;
    }
    const data = await send('exportSite', { origin: state.origin });
    if (kind === 'json') download(`${name}.json`, JSON.stringify(data, null, 2), 'application/json');
    else if (kind === 'md') download(`${name}.md`, markdownReport(data), 'text/markdown');
    else {
      const spec = toOpenAPI(data);
      const ops = spec['x-sitelore'].operations;
      if (!ops) { showProgress(1, 1, 'No API endpoints recorded yet: use the site while recording, then export again.'); return; }
      if (kind === 'openapi') download(`${name}.openapi.json`, JSON.stringify(spec, null, 2), 'application/json');
      else download(`${name}.postman_collection.json`, JSON.stringify(toPostman(spec), null, 2), 'application/json');
      const sk = spec['x-sitelore'].skipped;
      showProgress(1, 1, `Exported ${ops} operations${sk.thirdParty ? `, left out ${sk.thirdParty} third-party endpoints` : ''}. Paths and schemas are inferred from traffic.`);
      return;
    }
    const left = kind === 'json' && data.requests.length < (state.site?.requestCount || 0) && data.requests.length >= 5000 ? data.requests.length.toLocaleString() : '';
    showProgress(1, 1, `Saved to your downloads. Passwords, tokens and personal fields are masked${data.storageValuesMasked ? '' : ', but cookie and storage values are included (see Settings)'}.${left ? ` It holds the newest ${left} requests, not all of them.` : ''}`);
  } catch (e) { showProgress(1, 1, '⚠ Export failed: ' + e.message); }
}

// ---------------------------------------------------------------- wiring
$('site').onchange = (e) => routeTo(e.target.value || null, here());
$('home').onclick = (e) => { e.preventDefault(); routeTo(null); };
$('findBtn').onclick = () => openPalette(ui);
if (/Mac/.test(navigator.platform)) $('findBtn').querySelector('kbd').textContent = '⌘ K';
$('captureToggle').onchange = (e) => setCapture(e.target.checked);
$('checkBtn').onclick = (e) => runAction(e.currentTarget, 'fullCheck');
$('scanBtn').onclick = (e) => runAction(e.currentTarget, 'scanJS').then((r) => r && go('summary'));
$('huntBtn').onclick = (e) => runAction(e.currentTarget, 'findHidden').then((r) => r && go('summary'));
$('sketchBtn').onclick = (e) => runAction(e.currentTarget, 'detectSketchy').then((r) => r && go('summary'));
$('probeBtn').onclick = (e) => {
  if (!confirm('Probe sends GET requests to addresses found in the site’s code but never seen in traffic (same site, one at a time).\nOnly do this on sites you own or are authorised to test. Continue?')) return;
  runAction(e.currentTarget, 'probe').then((r) => r && go('summary'));
};
$('analyzeBtn').onclick = async (e) => {
  const btn = e.currentTarget;
  if (!state.origin) return;
  if (!state.aiOn) { browser.runtime.openOptionsPage(); return; }
  try {
    const est = await send('estimate', { origin: state.origin });
    if (!est.pending) { if (!confirm('Every endpoint is already explained. Re-run the site summary only?')) return; }
    else if (!confirm(`Explain ${est.pending} new or changed endpoints in about ${est.batches} calls.\nEstimated ${est.tokens.toLocaleString()} input tokens with ${est.provider}${est.cost ? ` (~$${est.cost})` : ''}.\nLimit per run: ${est.cap.toLocaleString()} tokens. Continue?`)) return;
  } catch (err) { showProgress(1, 1, '⚠ ' + err.message); return; }
  runAction(btn, 'analyze');
};
$('exportMenu').addEventListener('click', (e) => { const kind = e.target.closest('[data-export]')?.dataset.export; if (kind) exportAs(kind); });
$('wipeBtn').onclick = async () => {
  if (!state.origin || !confirm(`Delete everything stored for ${state.origin} and stop recording it?\nThis cannot be undone. Export first if you want to keep a copy.`)) return;
  try {
    const r = await send('wipeSite', { origin: state.origin });
    await loadSites();
    await routeTo(null);
    showProgress(1, 1, r.message);
  } catch (e) { showProgress(1, 1, '⚠ ' + e.message); }
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // so the same file can be chosen again
  if (!file) return;
  try {
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('this is not a JSON file'); }
    const known = state.sites.find((s) => s.origin === data?.site?.origin);
    if (known && !confirm(`${known.origin} is already stored here. Replace it with the file’s content?\nA file holds at most the newest 5,000 requests and 1,000 live messages, and no passwords or cookie values.`)) return;
    const { origin } = await send('importSite', { data });
    await loadSites();
    if (origin === state.origin) await refresh(); else routeTo(origin);
    showProgress(1, 1, `Imported ${origin}`);
  } catch (err) { showProgress(1, 1, '⚠ Import failed: ' + err.message); }
};
$('optsLink').onclick = (e) => { e.preventDefault(); browser.runtime.openOptionsPage(); };
$('drawerClose').onclick = closeDrawer;
const menus = [...document.querySelectorAll('details.menu')];
for (const m of menus) {
  const panel = m.querySelector(':scope > div');
  m.addEventListener('toggle', () => { // where the button ends up depends on the width and the longest name: keep the list inside the window
    if (!m.open) return;
    panel.style.translate = '';
    const { left, right } = panel.getBoundingClientRect();
    const by = left < 8 ? 8 - left : Math.min(0, document.documentElement.clientWidth - 8 - right);
    if (by) panel.style.translate = `${Math.round(by)}px`;
  });
  m.addEventListener('focusout', (e) => { if (e.relatedTarget && !m.contains(e.relatedTarget)) m.open = false; });
}
document.addEventListener('click', (e) => { for (const m of menus) if (m.open && (!m.contains(e.target) || e.target.closest('button'))) m.open = false; });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = menus.find((m) => m.open);
  if (open) { open.open = false; open.querySelector('summary').focus(); } else closeDrawer();
});
window.addEventListener('hashchange', applyRoute);
window.addEventListener('popstate', () => { if (!location.hash && state.origin) applyRoute(); });

// ---------------------------------------------------------------- live updates
// Views that redraw by themselves. The others hold things you are reading or typing: only the header follows.
const LIVE = new Set(['summary', 'traffic/all', 'traffic/api', 'traffic/trackers', 'traffic/live', 'storage', 'security', 'changes']);
let refreshTimer = null;
let stale = false;
function refreshSoon() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (document.hidden) { stale = true; return; }
    const sel = getSelection();
    if (sel && !sel.isCollapsed && $('view').contains(sel.anchorNode)) { refreshSoon(); return; } // text is being selected
    loadSites().catch(() => {});
    refresh({ render: LIVE.has(here()) });
  }, 2000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && stale) { stale = false; refreshSoon(); } });
browser.runtime.onMessage.addListener((m) => {
  if (m.type === 'progress' && m.origin === state.origin) showProgress(m.done, m.total, m.label);
  if ((m.type === 'kbUpdated' || m.type === 'historyUpdated') && m.origin === state.origin) refreshSoon();
  // deleted in another window or tab; the one that asked for it is on its way to the start page already
  if (m.type === 'siteWiped') setTimeout(async () => {
    if (document.hidden) stale = true;
    await loadSites().catch(() => {});
    if (m.origin !== state.origin || state.sites.some((s) => s.origin === m.origin)) return;
    await routeTo(null);
    showProgress(1, 1, `${m.origin} was deleted in another window.`);
  }, 500);
  if (m.type === 'kbUpdated' && !state.sites.some((s) => s.origin === m.origin)) {
    const first = !state.sites.length;
    loadSites().then(() => { if (first && state.sites.length && !state.origin) return renderView(); }).catch(() => {}); // "Record your first site" is done
  }
});

async function readSettings() {
  const [ai, settings] = await Promise.all([send('aiStatus'), send('getSettings')]);
  state.aiOn = ai.enabled;
  state.probing = !!settings.activeProbing;
  $('tabs').querySelector('[data-tab=ask]').hidden = !state.aiOn;
}
// settings live on another page: read them again when you come back
window.addEventListener('focus', () => readSettings().then(() => { if (state.origin) refreshSoon(); }).catch(() => {}));

for (const [id, x] of Object.entries(EXPORTS)) $('exportMenu').lastElementChild.append(h('button', { 'data-export': id }, x.label, h('small', {}, x.note)));
startPalette(ui);
await readSettings();
await loadSites();
state.origin = undefined; // nothing drawn yet: the first route always loads
await applyRoute();
