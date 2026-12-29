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
import { summaryView } from './summary.js';

const $ = (id) => document.getElementById(id);
// Everything typed or selected for one site. Reset when another site is opened, so filters,
// queries and above all typed request headers never carry over.
const freshSite = () => ({
  site: null, endpoints: [], hist: null, captureOn: false, captureAll: false,
  filter: '', reqFilter: '', catFilter: '', stFilter: '', stArea: 'all', showValues: false, histFilter: 'all', open: new Set(),
  wsSel: null, wsDir: 'all', wsType: '', wsFilter: '',
  gql: { sel: null, filter: '', unused: false, url: '', headers: '', builder: null, result: null },
});
const state = { origin: null, tab: 'summary', sites: [], epView: 'tree', aiOn: false, ...freshSite() };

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

function parseRoute() {
  const [o, tab] = location.hash.slice(1).split('/');
  let origin = null;
  try { origin = originOf(decodeURIComponent(o)); } catch { /* malformed link */ }
  return { origin, tab: TABS.includes(tab) ? tab : 'summary' }; // links from before 0.5.0 (overview, findings, sketchy) end up here too
}
const routeOf = (origin, tab) => (origin ? `#${encodeURIComponent(origin)}${tab && tab !== 'summary' ? `/${tab}` : ''}` : '');

/** Go to a site and section. Back returns to where you were. */
function routeTo(origin, tab) {
  const hash = routeOf(origin, tab);
  if (location.hash === hash) return applyRoute();
  if (hash) location.hash = hash; // applied by the hashchange listener
  else { history.pushState(null, '', location.pathname + location.search); return applyRoute(); }
  return undefined;
}
async function applyRoute() {
  const { origin, tab } = parseRoute();
  state.tab = tab;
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
    fill($('site'), ...(origins.length ? [] : [h('option', { value: '' }, 'No sites yet')]), state.origin || !origins.length ? null : h('option', { value: '' }, 'Pick a site'),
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
  if (state.sites.length && !state.origin) return h('div', { class: 'empty' }, h('h1', {}, 'Pick a site'), h('p', {}, 'Choose one of your recorded sites at the top.'));
  return h('div', { class: 'empty' }, h('h1', {}, 'Record your first site'),
    h('ol', {}, h('li', {}, 'Open the website you are curious about.'), h('li', {}, 'Click the SiteLore button in the toolbar, then ', h('b', {}, 'Record and reload'), '.'), h('li', {}, 'Use the site for a moment. The summary appears here.')),
    h('p', { class: 'muted' }, 'Everything stays on this device, and nothing here needs AI.'));
}

// ---------------------------------------------------------------- views
const views = {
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

  endpoints() {
    const q = state.filter.toLowerCase();
    const cats = [...new Set(state.endpoints.map((e) => e.category))].sort();
    const list = state.endpoints
      .filter((e) => !state.catFilter || e.category === state.catFilter)
      .filter((e) => !q || `${e.method} ${e.template} ${e.ai?.purpose || ''} ${e.schema ? keyPaths(e.schema).join(' ') : ''}`.toLowerCase().includes(q))
      .sort((a, b) => b.hits - a.hits);
    const row = (e) => h('tr', { class: 'click', onclick: () => openEndpoint(e) },
      h('td', { class: 'mono' }, e.method),
      h('td', { class: 'url' }, e.template, e.thirdParty ? h('span', { class: 'dim' }, ' (3rd)') : null),
      h('td', {}, h('span', { class: `pill ${e.category}` }, e.category)),
      h('td', {}, e.hits),
      h('td', {}, ...Object.keys(e.statuses || {}).map((st) => h('span', { class: `st${String(st)[0]}` }, st + ' '))),
      h('td', { class: 'muted' }, e.sources.join(', ')),
      h('td', {}, e.schema ? h('span', { class: 'ok', title: 'JSON schema captured' }, '{…}') : h('span', { class: 'dim' }, '—')),
      h('td', {}, truncate(e.ai?.purpose || '', 110)));
    const head = h('tr', {}, ...['method', 'endpoint', 'cat', 'hits', 'status', 'source', 'json', 'ai note (optional)'].map((t) => h('th', {}, t)));
    let body;
    if (state.epView === 'tree') {
      const groups = {};
      for (const e of list) (groups[groupKey(e)] ||= []).push(e);
      const entries = Object.entries(groups).map(([k, eps]) => [k, eps, eps.reduce((n, e) => n + e.hits, 0)]).sort((a, b) => b[2] - a[2]);
      body = h('div', {}, ...entries.map(([key, eps, hits]) => {
        const st = {};
        for (const e of eps) for (const [code, n] of Object.entries(e.statuses || {})) { const c = /^\d/.test(code) ? code[0] + 'xx' : 'err'; st[c] = (st[c] || 0) + n; }
        const catSet = [...new Set(eps.map((e) => e.category))];
        return h('details', { class: 'group', open: entries.length <= 6 || !!q, 'data-k': `grp:${q}:${key}` },
          h('summary', {},
            h('span', { class: 'path' }, key),
            h('span', { class: 'chips' }, ...catSet.slice(0, 4).map((c) => h('span', { class: `pill ${c}` }, c))),
            h('span', {}, ...Object.entries(st).map(([c, n]) => h('span', { class: `st${c[0] === 'e' ? 'err' : c[0]}` }, `${c}·${n} `))),
            h('span', { class: 'muted' }, `${eps.length} ep · ${hits} hits`)),
          h('table', {}, head.cloneNode(true), ...eps.map(row)));
      }));
    } else {
      body = h('table', {}, head, ...list.map(row));
    }
    return h('div', {},
      endpointStats(list),
      h('div', { class: 'toolbar' },
        search('ep', 'Search addresses, JSON fields, notes', state.filter, (v) => { state.filter = v; }),
        h('select', { onchange: (e) => { state.catFilter = e.target.value; renderView(); } },
          h('option', { value: '' }, 'all categories'), ...cats.map((c) => h('option', { value: c, selected: c === state.catFilter }, c))),
        h('span', { class: 'seg' },
          h('button', { class: state.epView === 'tree' ? 'on' : '', onclick: () => { state.epView = 'tree'; renderView(); } }, 'tree'),
          h('button', { class: state.epView === 'list' ? 'on' : '', onclick: () => { state.epView = 'list'; renderView(); } }, 'list')),
        h('span', { class: 'muted' }, `${list.length} endpoints`)),
      body);
  },

  async requests() {
    const reqs = await load('getRequests', { limit: 2000 });
    const q = state.reqFilter.toLowerCase();
    const list = reqs.filter((r) => !q || `${r.method} ${r.url} ${r.category} ${r.status} ${r.host}`.toLowerCase().includes(q));
    return h('div', {},
      h('div', { class: 'toolbar' },
        search('req', 'Filter by URL, host, category, status', state.reqFilter, (v) => { state.reqFilter = v; }),
        h('button', { onclick: () => refresh() }, 'Refresh'),
        h('span', { class: 'muted' }, `${list.length > 1500 ? 'first 1,500 of ' : ''}${list.length.toLocaleString()} of the ${reqs.length.toLocaleString()} most recent`)),
      h('table', {},
        h('tr', {}, ...['Time', 'Method', 'URL', 'Cat', 'Status', 'Size', 'ms'].map((t) => h('th', {}, t))),
        ...list.slice(0, 1500).map((r) => h('tr', { class: r.endpointId ? 'click' : '', onclick: r.endpointId ? () => { const e = state.endpoints.find((x) => x.id === r.endpointId); if (e) openEndpoint(e); } : null },
          h('td', { class: 'muted' }, new Date(r.ts).toLocaleTimeString()),
          h('td', { class: 'mono' }, r.method),
          h('td', { class: 'url' }, truncate(r.url, 160), r.redirects ? h('span', { class: 'muted' }, ` ↪ ${r.redirects.length}`) : null),
          h('td', {}, h('span', { class: `pill ${r.category}` }, r.category)),
          h('td', { class: r.error ? 'sterr' : `st${String(r.status)[0]}` }, r.error || r.status || ''),
          h('td', {}, r.fromCache ? 'cache' : formatBytes(r.size)),
          h('td', {}, r.duration ?? '')))));
  },

  async storage() {
    const { entries, idb, stats } = await load('getStorage');
    const q = state.stFilter.toLowerCase();
    const show = (v) => (state.showValues ? truncate(String(v ?? ''), 140) : maskValue(v));
    const list = entries
      .filter((e) => state.stArea === 'all' || e.area === state.stArea)
      .filter((e) => !q || `${e.key} ${e.scope} ${e.kind} ${state.showValues ? e.value : ''}`.toLowerCase().includes(q))
      .sort((a, b) => (a.present === false) - (b.present === false) || (b.sensitive - a.sensitive) || a.key.localeCompare(b.key));
    const live = entries.filter((e) => e.present !== false);
    const kinds = {};
    for (const e of live) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
    const cookies = live.filter((e) => e.area === 'cookie');
    const cell = (title, rows) => h('div', { class: 'cell' }, h('h4', {}, title), ...rows.map(([k, v]) => h('div', { class: 'kv2' }, h('span', {}, k), h('b', {}, v))));
    const flagPills = (e) => e.area !== 'cookie' ? [] : [
      e.httpOnly ? h('span', { class: 'pill ok' }, 'httpOnly') : h('span', { class: 'pill sev-medium' }, 'js-readable'),
      e.secure ? h('span', { class: 'pill' }, 'secure') : null,
      e.sameSite ? h('span', { class: 'pill' }, `sameSite:${e.sameSite === 'no_restriction' ? 'none' : e.sameSite}`) : null,
      e.thirdParty ? h('span', { class: 'pill tracker' }, '3rd') : null,
      e.partition ? h('span', { class: 'pill' }, 'partitioned') : null];
    const row = (e) => h('tr', { class: `click ${e.present === false ? 'gone' : ''}`, onclick: () => openStorageEntry(e) },
      h('td', {}, h('span', { class: `pill ${e.area === 'cookie' ? 'auth' : e.area === 'local' ? 'api' : 'websocket'}` }, e.area)),
      h('td', { class: 'url' }, e.key, e.present === false ? h('span', { class: 'dim' }, ' (gone)') : null),
      h('td', { class: 'url muted' }, e.scope),
      h('td', {}, h('span', { class: `pill ${e.sensitive ? 'sev-medium' : ''}` }, e.kind), e.jwt ? h('span', { class: 'pill graphql' }, 'jwt') : null),
      h('td', {}, h('span', { class: 'chips' }, ...flagPills(e))),
      h('td', { class: 'muted' }, e.area === 'cookie' ? (e.session ? 'session' : e.expires ? new Date(e.expires).toISOString().slice(0, 10) : '—') : `${e.size} B${e.changes ? ` · ${e.changes}×` : ''}`),
      h('td', { class: 'url' }, show(e.value)));
    return h('div', {},
      h('div', { class: 'strip' },
        cell('stored', [['cookies', cookies.length], ['localStorage', live.filter((e) => e.area === 'local').length], ['sessionStorage', live.filter((e) => e.area === 'session').length], ['total size', formatBytes(live.reduce((n, e) => n + e.size, 0))], ['gone', entries.length - live.length]]),
        cell('by kind', Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 6)),
        cell('cookie flags', [['httpOnly', cookies.filter((e) => e.httpOnly).length], ['js-readable', cookies.filter((e) => !e.httpOnly).length], ['secure', cookies.filter((e) => e.secure).length], ['third-party', cookies.filter((e) => e.thirdParty).length], ['partitioned', cookies.filter((e) => e.partition).length]]),
        cell('secrets', [['tokens / session ids', live.filter((e) => e.sensitive).length], ['JWTs', live.filter((e) => e.jwt).length], ['expired JWTs', live.filter((e) => e.jwt?.expired).length], ['with personal data', live.filter((e) => e.pii).length]]),
        cell('indexeddb', Object.entries(idb).flatMap(([scope, dbs]) => dbs.map((d) => [d.name, `v${d.version ?? '?'}`])).slice(0, 6).concat(Object.keys(idb).length ? [] : [['none seen', '']]))),
      h('div', { class: 'toolbar' },
        search('st', 'Search keys, domains, kinds', state.stFilter, (v) => { state.stFilter = v; }),
        h('span', { class: 'seg' }, ...['all', 'cookie', 'local', 'session'].map((a) => h('button', { class: state.stArea === a ? 'on' : '', onclick: () => { state.stArea = a; renderView(); } }, a))),
        h('button', { onclick: () => { state.showValues = !state.showValues; renderView(); } }, state.showValues ? 'Hide values' : 'Show values'),
        h('button', { onclick: (e) => runAction(e.currentTarget, 'refreshStorage').then(() => setTimeout(reload, 1500)) }, 'Refresh'),
        h('span', { class: 'muted' }, `${list.length} entries`)),
      entries.length ? h('table', {}, h('tr', {}, ...['area', 'name', 'domain / scope', 'kind', 'flags', 'expires / size', 'value'].map((t) => h('th', {}, t))), ...list.map(row))
        : h('div', { class: 'empty' }, h('h2', {}, 'No storage yet'), h('p', {}, 'Reload the page while recording. Cookies (including HttpOnly ones) come from the cookies API; localStorage and sessionStorage come from the page.')),
      h('p', { class: 'offline-note', style: 'margin-top:12px' }, h('b', {}, 'Values stay on this machine. '), 'They are masked on screen until you click show, masked in exports unless you allow it in settings, and never sent to an AI (only key names and kinds are).'));
  },

  async history() {
    const revs = await load('getHistory');
    const checkBtn = h('button', { onclick: (e) => runAction(e.currentTarget, 'checkpoint') }, 'Checkpoint now');
    if (!revs.length) return h('div', { class: 'empty' }, h('h2', {}, 'No history yet'),
      h('p', {}, 'SiteLore snapshots this site once it goes quiet (45 s without new traffic, at most every 10 minutes) and compares each snapshot with the previous one. The first snapshot is the baseline; later ones list what changed.'), checkBtn);
    const all = revs.flatMap((r) => r.baseline ? [] : r.changes);
    const nChange = all.filter((c) => c.type === 'change').length;
    const last = revs.find((r) => !r.baseline && r.counts.change);
    const cell = (title, rows) => h('div', { class: 'cell' }, h('h4', {}, title), ...rows.map(([k, v]) => h('div', { class: 'kv2' }, h('span', {}, k), h('b', {}, v))));
    const byArea = {};
    for (const c of all) byArea[c.area] = (byArea[c.area] || 0) + 1;
    const keep = (c) => state.histFilter === 'all' || c.type === state.histFilter || c.area === 'baseline';
    const AREA = { baseline: 'baseline', endpoints: 'endpoints', schema: 'fields', status: 'status', deploy: 'deploy', scripts: 'bundles', tech: 'tech', 'third-party': 'third party', headers: 'headers', storage: 'storage', findings: 'findings', risk: 'risk' };
    return h('div', {},
      h('div', { class: 'strip' },
        cell('tracking', [['since', new Date(revs[revs.length - 1].ts).toLocaleDateString()], ['snapshots with changes', revs.length], ['last snapshot', timeAgo(revs[0].ts)]]),
        cell('totals', [['changes', nChange], ['discoveries', all.length - nChange], ['last real change', last ? timeAgo(last.ts) : '—']]),
        cell('by area', Object.entries(byArea).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, n]) => [AREA[a] || a, n]))),
      h('div', { class: 'toolbar' },
        h('span', { class: 'seg' }, ...[['all', 'All'], ['change', 'Changes'], ['discovery', 'Discoveries']].map(([k, t]) =>
          h('button', { class: state.histFilter === k ? 'on' : '', onclick: () => { state.histFilter = k; renderView(); } }, t))),
        checkBtn,
        h('span', { class: 'muted' }, '"Change" = something already known is now different. "Discovery" = seen for the first time (it may have existed before).')),
      h('div', { class: 'timeline' }, ...revs.map((r) => {
        const list = r.changes.filter(keep);
        if (!list.length) return null;
        return h('div', { class: `rev sev-line-${r.severity}` },
          h('div', { class: 'rev-head' },
            h('b', {}, new Date(r.ts).toLocaleString()), h('span', { class: 'muted' }, ` · ${timeAgo(r.ts)}`),
            r.baseline ? h('span', { class: 'pill' }, 'baseline') : [
              r.counts.change ? h('span', { class: 'pill auth' }, `${r.counts.change} change${r.counts.change > 1 ? 's' : ''}`) : null,
              r.counts.discovery ? h('span', { class: 'pill' }, `${r.counts.discovery} discover${r.counts.discovery > 1 ? 'ies' : 'y'}`) : null]),
          ...list.map((c) => h('div', { class: 'chg' },
            h('span', { class: `sev-dot sev-${c.severity}`, title: c.severity }),
            h('span', { class: 'pill' }, AREA[c.area] || c.area),
            h('div', {}, h('b', {}, c.title), c.detail ? h('div', { class: 'muted' }, c.detail) : null,
              c.items?.length > 1 ? h('details', {}, h('summary', { class: 'muted' }, `${c.items.length} items`), h('pre', {}, c.items.join('\n'))) : null))));
      })));
  },

  async graphql() {
    const g = await load('getGraphql');
    const G = state.gql;
    if (!g.endpoints.length && !g.schema) {
      return h('div', { class: 'empty' }, h('h2', {}, 'No GraphQL seen yet'),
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
    const flag = (name) => (INTERESTING_FIELD.test(name) ? h('span', { class: 'gql-flag', title: 'Name suggests sensitive or privileged data' }, '◆') : null);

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
    const cell = (title, rows) => h('div', { class: 'cell' }, h('h4', {}, title), ...rows.map(([k, v]) => h('div', { class: 'kv2' }, h('span', {}, k), h('b', {}, v))));
    const strip = h('div', { class: 'strip' },
      cell('schema', [['source', !schema ? 'none yet' : observed ? 'rebuilt from traffic' : `introspection, ${timeAgo(g.introspection.fetchedAt)}`], ['types', stats.types], ['queries / mutations', `${stats.queries} / ${stats.mutations}`]]),
      cell('the site uses', [['operations seen', g.operations.length], ['persisted (hash only)', g.operations.filter((o) => o.persisted).length], ...(observed ? [] : [['root fields used', `${usedRoot} of ${totalRoot}`]])]),
      cell('endpoint', [['url', truncate(G.url.replace(/^https?:\/\//, ''), 38)], ['operations', g.endpoints.find((e) => e.url === G.url)?.operations ?? '—'], ['introspection', g.introspection ? (g.introspection.ok ? 'open' : 'refused') : 'not tried']]));
    const toolbar = h('div', { class: 'toolbar' },
      g.endpoints.length > 1 ? h('select', { onchange: (e) => { G.url = e.target.value; renderView(); } }, ...g.endpoints.map((e) => h('option', { value: e.url, selected: e.url === G.url }, `${e.url}${e.firstParty ? '' : ' (third-party)'}`))) : null,
      fetchBtn,
      schema ? h('button', { onclick: () => download(`${slug(state.origin)}.graphql`, `# ${observed ? 'Partial schema rebuilt by SiteLore from observed traffic (not authoritative)' : `Introspected by SiteLore from ${g.introspection.url}`}\n\n${toSDL(schema)}`, 'text/plain') }, 'Download SDL') : null,
      g.introspection?.ok ? h('button', { onclick: async () => { await send('gqlForget', { origin: state.origin }); reload(); } }, 'Forget fetched schema') : null,
      search('gql', 'Search fields and types', G.filter, (v) => { G.filter = v; }),
      !observed && schema ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: G.unused, onchange: (e) => { G.unused = e.target.checked; renderView(); } }), ' unused only') : null);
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
          h('span', { class: 'gql-kind' }, t.kind === 'INPUT_OBJECT' ? 'input' : t.kind.toLowerCase().slice(0, 5)), t.name, t.inferred ? h('span', { class: 'muted' }, ' ?') : null, flag(t.name)))) : null;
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
        h('div', { class: 'chips' }, h('span', { class: 'pill' }, opType), h('span', { class: `pill ${isUsed(G.sel.type, f.name) ? 'feed' : 'tracker'}` }, isUsed(G.sel.type, f.name) ? 'used by the site' : 'never used by the site'), f.deprecated ? h('span', { class: 'pill' }, `deprecated${f.deprecated === true ? '' : ': ' + f.deprecated}`) : null),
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
    return h('div', {}, strip, toolbar, headersBox, ...notes, schema ? h('div', { class: 'gql-wrap' }, left, h('div', { class: 'gql-right' }, right)) : right);
  },

  async sockets() {
    const socks = state.endpoints.filter((e) => e.category === 'websocket').sort((a, b) => ((b.ws?.in || 0) + (b.ws?.out || 0)) - ((a.ws?.in || 0) + (a.ws?.out || 0)) || b.hits - a.hits);
    const settings = await send('getSettings');
    const enableBtn = h('button', { class: 'primary', onclick: async (e) => {
      e.currentTarget.disabled = true;
      await send('saveSettings', { patch: { wsCapture: true } });
      showProgress(1, 1, 'WebSocket capture is on. Reload the site’s tabs (popup: Capture & reload) so it starts before the page opens its sockets.');
      renderView();
    } }, 'Turn on WebSocket capture');
    const explain = h('p', { class: 'muted' }, 'Firefox lets extensions see only the WebSocket handshake, not the messages. WebSocket capture hooks WebSocket.prototype in captured pages (send, onmessage, addEventListener) and adds a read-only listener to each socket. It never changes or delays messages. It is off by default because it runs inside the page. Sockets opened inside web workers can’t be seen.');
    if (!socks.length) return h('div', { class: 'empty' }, h('h2', {}, 'No sockets yet'), explain, settings.wsCapture ? h('p', {}, 'Reload the page and use the live parts of the site (chat, prices, notifications).') : enableBtn);
    const sel = socks.find((e) => e.id === state.wsSel) || socks[0];
    state.wsSel = sel.id;
    const w = sel.ws;
    const list = h('div', { class: 'ws-list' }, ...socks.map((e) => h('button', { class: `ws-item${e.id === sel.id ? ' on' : ''}`, onclick: () => { state.wsSel = e.id; state.wsType = ''; renderView(); } },
      h('div', { class: 'mono' }, truncate(e.template, 70)),
      h('small', { class: 'muted' }, e.ws ? `${e.ws.in}⬇ ${e.ws.out}⬆ · ${Object.keys(e.ws.messages).length} message types · ${(e.ws.protos || []).join(', ')}` : `${e.hits} handshake${e.hits === 1 ? '' : 's'} · no messages captured`))));
    if (!w) {
      return h('div', { class: 'ws-wrap' }, list, h('div', {}, h('h3', {}, sel.template), explain, settings.wsCapture ? h('p', {}, 'Reload the page to record this socket’s messages.') : enableBtn));
    }
    const msgs = Object.values(w.messages).sort((a, b) => b.count - a.count);
    const frames = await load('getWsFrames', { endpointId: sel.id, limit: 400 });
    const q = state.wsFilter.toLowerCase();
    const shown = frames.filter((f) => (state.wsDir === 'all' || f.dir === state.wsDir) && (!state.wsType || f.type === state.wsType) && (!q || (f.data || '').toLowerCase().includes(q) || (f.type || '').toLowerCase().includes(q)));
    const cell = (title, rows) => h('div', { class: 'cell' }, h('h4', {}, title), ...rows.map(([k, v]) => h('div', { class: 'kv2' }, h('span', {}, k), h('b', {}, v))));
    return h('div', { class: 'ws-wrap' }, list, h('div', {},
      h('div', { class: 'strip' },
        cell('traffic', [['received', `${w.in} (${formatBytes(w.bytesIn)})`], ['sent', `${w.out} (${formatBytes(w.bytesOut)})`], ...(w.dropped ? [['counted only (busy)', w.dropped]] : [])]),
        cell('socket', [['protocol', (w.protos || []).join(', ') || '—'], ['opened', sel.wsInfo?.opened ?? '—'], ['subprotocol', (sel.wsInfo?.protocols || []).join(', ') || '—']]),
        cell('activity', [['first frame', timeAgo(w.firstFrame)], ['last frame', timeAgo(w.lastFrame)], ['closes', Object.entries(sel.wsInfo?.closes || {}).map(([c, n]) => `${c}×${n}`).join(' ') || '—']])),
      h('h3', {}, `Message types (${msgs.length})`),
      h('table', { class: 'ws-types' }, h('tr', {}, ...['', 'Type', 'Count', 'Shape'].map((t) => h('th', {}, t))),
        ...msgs.map((m) => h('tr', { class: `clickable${state.wsType === m.type ? ' on' : ''}`, onclick: () => { state.wsType = state.wsType === m.type ? '' : m.type; renderView(); }, title: 'Filter the frame log by this type' },
          h('td', { class: m.dir === 'in' ? 'ws-in' : 'ws-out' }, m.dir === 'in' ? '⬇' : '⬆'),
          h('td', { class: 'mono' }, m.type),
          h('td', {}, m.count),
          h('td', { class: 'mono muted' }, m.schema ? truncate(sketch(m.schema, { maxDepth: 3, maxKeys: 14 }), 160) : '')))),
      h('h3', {}, 'Frames'),
      h('div', { class: 'toolbar' },
        h('span', { class: 'seg' }, ...[['all', 'All'], ['in', '⬇ Received'], ['out', '⬆ Sent']].map(([k, t]) => h('button', { class: state.wsDir === k ? 'on' : '', onclick: () => { state.wsDir = k; renderView(); } }, t))),
        search('ws', 'Search frame content', state.wsFilter, (v) => { state.wsFilter = v; }),
        state.wsType ? h('button', { onclick: () => { state.wsType = ''; renderView(); } }, `Type: ${truncate(state.wsType, 30)} ✕`) : null,
        h('span', { class: 'muted' }, `${shown.length} of the last ${frames.length}`)),
      h('div', { class: 'ws-frames' }, ...shown.slice(0, 300).map((f) => h('div', { class: 'ws-frame', onclick: () => openFrame(f, sel) },
        h('span', { class: f.dir === 'in' ? 'ws-in' : 'ws-out' }, f.dir === 'in' ? '⬇' : '⬆'),
        h('span', { class: 'muted' }, new Date(f.ts).toLocaleTimeString()),
        h('span', { class: 'mono ws-type' }, truncate(f.type || '', 40)),
        h('span', { class: 'mono ws-data' }, f.data == null ? `(${f.binary || 'binary'}, ${formatBytes(f.size)})` : truncate(f.data, 220)),
        h('span', { class: 'muted' }, formatBytes(f.size)))))));
  },

  async pages() {
    const pages = await load('getPages');
    if (!pages.length) return h('div', { class: 'empty' }, h('h2', {}, 'No pages yet'), h('p', {}, 'Pages appear here when you browse the site while recording.'));
    return h('div', {}, ...pages.sort((a, b) => b.ts - a.ts).map((p) => h('details', { class: 'card', style: 'margin-bottom:8px', 'data-k': `page:${p.url}` },
      h('summary', {}, h('b', {}, p.title || '(untitled)'), ' ', h('span', { class: 'mono muted' }, p.url)),
      h('dl', { class: 'kv' },
        h('dt', {}, 'Scripts'), h('dd', {}, (p.scripts || []).length),
        h('dt', {}, 'Inline data'), h('dd', {}, (p.inlineKinds || []).join(', ') || '—'),
        h('dt', {}, 'Feeds'), h('dd', {}, (p.feeds || []).map((f) => f.href).join('\n') || '—'),
        h('dt', {}, 'Forms'), h('dd', {}, (p.forms || []).map((f) => `${f.method} ${f.action} [${f.fields.map((x) => x.name + (x.hidden ? '(hidden)' : '')).join(', ')}]`).join('\n') || '—'),
        h('dt', {}, 'Hidden links'), h('dd', {}, (p.hiddenLinks || []).map((l) => l.href).join('\n') || '—'),
        h('dt', {}, 'HTML comments'), h('dd', {}, (p.comments || []).join('\n---\n') || '—'),
        h('dt', {}, 'Meta'), h('dd', {}, Object.entries(p.meta || {}).map(([k, v]) => `${k}: ${v}`).join('\n') || '—')))));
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

/** Stats strip over the (filtered) endpoint list: built locally, no AI. */
function endpointStats(list) {
  const count = (fn) => { const m = {}; for (const e of list) for (const k of [].concat(fn(e))) m[k] = (m[k] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const statusCls = {};
  let hits = 0;
  for (const e of list) {
    hits += e.hits || 0;
    for (const [code, n] of Object.entries(e.statuses || {})) { const c = /^\d/.test(code) ? code[0] + 'xx' : 'errors'; statusCls[c] = (statusCls[c] || 0) + n; }
  }
  const cell = (title, rows) => h('div', { class: 'cell' }, h('h4', {}, title), ...rows.slice(0, 6).map(([k, v]) => h('div', { class: 'kv2' }, h('span', {}, k), h('b', {}, v))));
  return h('div', { class: 'strip' },
    cell('totals', [['endpoints', list.length], ['total hits', hits], ['with json schema', list.filter((e) => e.schema).length], ['third-party', list.filter((e) => e.thirdParty).length], ['ai-explained', list.filter((e) => e.ai).length]]),
    cell('by category', count((e) => e.category)),
    cell('by method', count((e) => e.method)),
    cell('by source', count((e) => e.sources)),
    cell('responses', Object.entries(statusCls).sort()),
    cell('auth seen', count((e) => (e.auth?.length ? e.auth : ['none']))));
}

function openTech(name, t) {
  fill($('drawerBody'), 
    h('h2', {}, logo(name), ` ${name}${t.version ? ' ' + t.version : ''}`),
    h('div', { class: 'chips' }, ...(t.cats || [t.kind]).map((c) => h('span', { class: 'pill' }, c)), t.oss ? h('span', { class: 'pill ok' }, 'open source') : null,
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
  if (!el) return;
  el.focus({ preventScroll: true });
  if (f.key?.startsWith('q:')) { el.value = f.value; el.setSelectionRange(f.from, f.to); } // typed while we were rendering
}

let renderSeq = 0;
let shown = '';
async function renderView() {
  const seq = ++renderSeq;
  const name = state.tab;
  document.querySelectorAll('#tabs a').forEach((a) => { if (a.dataset.tab === state.tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  let node;
  try { node = state.origin ? await views[name]() : emptyState(); }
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
    h('div', { class: 'chips' }, h('span', { class: `pill ${e.category}` }, e.category), ...e.sources.map((s) => h('span', { class: 'pill' }, s)), ...(e.auth || []).map((a) => h('span', { class: 'pill auth' }, 'auth: ' + a))),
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
    e.reqSchema ? h('div', {}, h('h3', {}, 'Request schema'), h('pre', {}, sketch(e.reqSchema, { examples: true }))) : null,
    e.schema ? h('div', {}, h('h3', {}, 'Response schema (compact, as sent to the AI)'), h('pre', {}, sketch(e.schema, { examples: true }))) : null,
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
    h('h2', {}, `${f.dir === 'in' ? '⬇ Received' : '⬆ Sent'}: ${f.type}`),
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
    h('div', { class: 'chips' }, h('span', { class: `pill ${e.sensitive ? 'sev-medium' : ''}` }, e.kind), e.jwt ? h('span', { class: 'pill graphql' }, 'jwt') : null, e.pii ? h('span', { class: 'pill sev-medium' }, `contains ${e.pii}`) : null, e.present === false ? h('span', { class: 'pill dim' }, 'gone') : null),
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
  if ($('drawer').hidden) backTo = document.activeElement;
  $('drawer').hidden = false;
  $('drawer').scrollTop = 0;
  $('drawer').focus();
}
function closeDrawer() {
  if ($('drawer').hidden) return;
  $('drawer').hidden = true;
  if (backTo?.isConnected) backTo.focus();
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
    showProgress(1, 1, `Saved to your downloads. Passwords, tokens and personal fields are masked${data.storageValuesMasked ? '' : ', but cookie and storage values are included (see Settings)'}.`);
  } catch (e) { showProgress(1, 1, '⚠ Export failed: ' + e.message); }
}

// ---------------------------------------------------------------- wiring
$('site').onchange = (e) => { if (e.target.value) routeTo(e.target.value, state.tab); };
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
    if (known && !confirm(`${known.origin} is already stored here. Replace it with the file’s content?`)) return;
    const { origin } = await send('importSite', { data });
    await loadSites();
    if (origin === state.origin) await refresh(); else routeTo(origin);
    showProgress(1, 1, `Imported ${origin}`);
  } catch (err) { showProgress(1, 1, '⚠ Import failed: ' + err.message); }
};
$('optsLink').onclick = (e) => { e.preventDefault(); browser.runtime.openOptionsPage(); };
$('drawerClose').onclick = closeDrawer;
const menus = [...document.querySelectorAll('details.menu')];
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
const LIVE = new Set(['summary', 'endpoints', 'storage', 'history', 'sockets']);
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
    refresh({ render: LIVE.has(state.tab) });
  }, 2000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && stale) { stale = false; refreshSoon(); } });
browser.runtime.onMessage.addListener((m) => {
  if (m.type === 'progress' && m.origin === state.origin) showProgress(m.done, m.total, m.label);
  if ((m.type === 'kbUpdated' || m.type === 'historyUpdated') && m.origin === state.origin) refreshSoon();
  if (m.type === 'kbUpdated' && !state.sites.some((s) => s.origin === m.origin)) loadSites().catch(() => {});
});

async function readSettings() {
  const [ai, settings] = await Promise.all([send('aiStatus'), send('getSettings')]);
  state.aiOn = ai.enabled;
  state.probing = !!settings.activeProbing;
  $('tabs').querySelector('[data-tab=ask]').hidden = !state.aiOn;
}
// settings live on another page: read them again when you come back
window.addEventListener('focus', () => readSettings().then(() => { if (state.origin) refreshSoon(); }).catch(() => {}));

await readSettings();
await loadSites();
if (!parseRoute().origin && state.sites[0]) history.replaceState(null, '', location.pathname + location.search + routeOf(state.sites[0].origin));
state.origin = undefined; // nothing drawn yet: the first route always loads
await applyRoute();
