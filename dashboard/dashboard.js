import { send, h, timeAgo, loreBanner } from '../ui/api.js';
import { groupKey } from '../lib/compact.js';
import { sketch, keyPaths } from '../lib/schema.js';
import { formatBytes, truncate } from '../lib/util.js';
import { markdownReport } from '../lib/report.js';
import { toOpenAPI, toPostman } from '../lib/openapi.js';
import { CATEGORIES, LEVEL_LABEL } from '../lib/sketchy.js';
import { maskValue } from '../lib/storage.js';
import { toSDL, buildQuery, baseType, INTERESTING_FIELD } from '../lib/graphql.js';
import { techCategory } from '../lib/techdb.js';

const $ = (id) => document.getElementById(id);
const COLORS = { api: '#a78bfa', graphql: '#f472b6', auth: '#fbbf24', feed: '#34d399', websocket: '#22d3ee', document: '#60a5fa', script: '#facc15', style: '#94a3b8', image: '#64748b', font: '#475569', media: '#334155', tracker: '#f87171', beacon: '#fb923c', inline: '#c084fc', 'structured-data': '#2dd4bf', other: '#9ca3af' };
const state = { gql: { sel: null, filter: '', unused: false, url: '', headers: '', builder: null, result: null }, wsSel: null, wsDir: 'all', wsType: '', wsFilter: '', origin: null, tab: 'overview', sites: [], site: null, endpoints: [], filter: '', reqFilter: '', catFilter: '', epView: 'tree', aiOn: false, stFilter: '', stArea: 'all', showValues: false, histFilter: 'all', hist: null };

// ---------------------------------------------------------------- sites
async function loadSites() {
  state.sites = await send('listSites');
  renderSites();
}

function renderSites() {
  const q = $('siteFilter').value.toLowerCase();
  $('sites').replaceChildren(...state.sites.filter((s) => s.origin.toLowerCase().includes(q)).map((s) =>
    h('a', { href: '#' + encodeURIComponent(s.origin), class: s.origin === state.origin ? 'on' : '' },
      s.origin.replace(/^https?:\/\//, ''),
      h('small', {}, `${s.requestCount} req · ${timeAgo(s.lastSeen)}${s.analyzed ? ' · AI' : ''}`))));
  if (!state.sites.length) $('sites').append(h('div', { class: 'muted' }, 'No sites yet. Open the popup on a site and switch capture on.'));
}

async function selectSite(origin) {
  state.origin = origin;
  renderSites();
  if (!origin) { $('siteTitle').textContent = 'Pick a site'; $('view').replaceChildren(emptyState()); return; }
  await refresh();
}

async function refresh() {
  if (!state.origin) return;
  const [site, endpoints, hist] = await Promise.all([send('getSite', { origin: state.origin }), send('getEndpoints', { origin: state.origin }), send('historySummary', { origin: state.origin }).catch(() => null)]);
  state.site = site; state.endpoints = endpoints || []; state.hist = hist;
  $('siteTitle').textContent = state.origin;
  const tech = Object.keys(site?.tech || {});
  $('siteMeta').textContent = site ? `${site.requestCount} requests · ${state.endpoints.length} endpoints · seen ${timeAgo(site.lastSeen)}${tech.length ? ' · ' + tech.slice(0, 6).join(', ') : ''}` : 'No data yet';
  await renderView();
}

function emptyState() {
  return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'Seek the lore'),
    h('p', {}, 'Open the toolbar popup on any site, switch capture on and browse. Every request, endpoint and JSON payload is mapped into a local knowledge base.'),
    h('div', { class: 'ornament' }, h('i')),
    h('p', { class: 'offline-note' }, h('b', {}, '● No AI needed. '), 'Capture, classification, the endpoint map, stats, the hidden finder, the sketchy detector and exports all run locally in your browser. AI is an optional layer that adds explanations.'));
}

// ---------------------------------------------------------------- views
const views = {
  overview() {
    const s = state.site;
    if (!s) return emptyState();
    const cats = Object.entries(s.categories || {}).sort((a, b) => b[1] - a[1]);
    const total = cats.reduce((n, [, c]) => n + c, 0) || 1;
    const hosts = Object.entries(s.hosts || {}).sort((a, b) => b[1].count - a[1].count);
    const third = hosts.filter(([, v]) => v.thirdParty);
    const interesting = state.endpoints.filter((e) => ['api', 'graphql', 'auth', 'feed', 'websocket'].includes(e.category));
    const sum = s.summary;
    return h('div', { class: 'grid' },
      card('Requests', h('div', { class: 'big' }, s.requestCount)),
      card('Endpoints', h('div', { class: 'big' }, state.endpoints.length), h('div', { class: 'muted' }, `${interesting.length} API-like`)),
      card('Hosts', h('div', { class: 'big' }, hosts.length), h('div', { class: 'muted' }, `${third.length} third-party`)),
      h('div', { class: 'card click', onclick: () => { state.tab = 'sketchy'; renderView(); } }, h('h3', {}, 'Risk score'),
        s.sketchyScore ? [h('div', { class: `big lvl-${s.sketchyScore.level}` }, `${s.sketchyScore.score}/100`), h('div', { class: 'muted' }, `${LEVEL_LABEL[s.sketchyScore.level]} · ${s.sketchyScore.count} signals`)]
          : h('div', { class: 'muted' }, 'Not checked yet')),
      h('div', { class: 'card click', onclick: () => { state.tab = 'history'; renderView(); } }, h('h3', {}, 'Last change'),
        state.hist?.last ? [h('div', { class: `big sev-${state.hist.last.severity}` }, timeAgo(state.hist.last.ts)), h('div', { class: 'muted' }, truncate(state.hist.last.title || '', 60))]
          : h('div', { class: 'muted' }, state.hist?.revisions ? `Baseline ${timeAgo(state.hist.since)} · no changes since` : 'No snapshot yet')),
      card('AI tokens used', h('div', { class: 'big' }, ((s.usage?.tokensIn || 0) + (s.usage?.tokensOut || 0)).toLocaleString()), h('div', { class: 'muted' }, `${s.usage?.calls || 0} calls`)),
      sum ? h('div', { class: 'card wide' }, h('h3', {}, 'AI site summary'), h('div', { class: 'ai' }, sum.overview || ''),
        sum.auth ? h('p', {}, h('b', {}, 'Auth: '), sum.auth) : null,
        sum.features?.length ? h('table', {}, h('tr', {}, h('th', {}, 'Feature'), h('th', {}, 'Endpoints')),
          ...sum.features.map((f) => h('tr', {}, h('td', {}, f.name), h('td', { class: 'url' }, (f.endpoints || []).join('\n'))))) : null)
        : h('div', { class: 'card wide local-banner' }, h('span', { class: 'lore-title', style: 'font-size:15px' }, 'Local lore'),
            h('span', {}, h('b', {}, '● Built 100% locally, no AI used. '), 'Everything on this page comes from your own traffic and local analysis. ',
              state.aiOn ? 'Click AI explain to add plain-English explanations (only new or changed endpoints are sent, as compact sketches).' : 'AI is off. That is fine: it only adds explanations, and you can enable it in settings.')),
      h('div', { class: 'card wide' }, h('h3', {}, 'Request mix'),
        h('div', { class: 'bar' }, ...cats.map(([c, n]) => h('i', { style: `width:${(n / total) * 100}%;background:${COLORS[c] || '#888'}`, title: `${c}: ${n}` }))),
        h('div', { class: 'legend' }, ...cats.map(([c, n]) => h('span', { style: `--c:${COLORS[c] || '#888'}` }, `${c} ${n}`)))),
      techCard(s),
      h('div', { class: 'card' }, h('h3', {}, 'Static assets (rolled up)'),
        ...Object.entries(s.assets || {}).map(([c, a]) => h('div', {}, h('b', {}, c), ` ${a.count} files · ${formatBytes(a.bytes)} · ${Object.keys(a.hosts).length} hosts`))),
      h('div', { class: 'card' }, h('h3', {}, 'Security headers'),
        h('dl', { class: 'kv' }, ...Object.entries(s.securityHeaders || {}).flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: v ? '' : 'sev-medium' }, v || 'missing')]))),
      h('div', { class: 'card wide' }, h('h3', {}, 'Hosts'),
        h('table', {}, h('tr', {}, ...['Host', 'Requests', 'Bytes', 'Party', 'Categories'].map((t) => h('th', {}, t))),
          ...hosts.slice(0, 60).map(([host, v]) => h('tr', {}, h('td', { class: 'url' }, host), h('td', {}, v.count), h('td', {}, formatBytes(v.bytes)),
            h('td', {}, v.thirdParty ? '3rd' : '1st'), h('td', {}, Object.entries(v.categories).map(([c, n]) => `${c} ${n}`).join(', ')))))),
      s.cookies?.length ? h('div', { class: 'card wide' }, h('h3', {}, 'First-party cookie names'), h('div', { class: 'chips' }, ...s.cookies.map((c) => h('span', { class: 'pill mono' }, c)))) : null,
    );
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
        return h('details', { class: 'group', open: entries.length <= 6 || !!q },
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
        h('input', { placeholder: 'Search templates, JSON keys, notes', value: state.filter, oninput: (e) => { state.filter = e.target.value; rerenderKeepFocus(e.target); } }),
        h('select', { onchange: (e) => { state.catFilter = e.target.value; renderView(); } },
          h('option', { value: '' }, 'all categories'), ...cats.map((c) => h('option', { value: c, selected: c === state.catFilter }, c))),
        h('span', { class: 'seg' },
          h('button', { class: state.epView === 'tree' ? 'on' : '', onclick: () => { state.epView = 'tree'; renderView(); } }, 'tree'),
          h('button', { class: state.epView === 'list' ? 'on' : '', onclick: () => { state.epView = 'list'; renderView(); } }, 'list')),
        h('span', { class: 'muted' }, `${list.length} endpoints`)),
      body);
  },

  async requests() {
    const reqs = await send('getRequests', { origin: state.origin, limit: 2000 });
    const q = state.reqFilter.toLowerCase();
    const list = reqs.filter((r) => !q || `${r.method} ${r.url} ${r.category} ${r.status} ${r.host}`.toLowerCase().includes(q));
    return h('div', {},
      h('div', { class: 'toolbar' },
        h('input', { placeholder: 'Filter by URL, host, category, status…', value: state.reqFilter, oninput: (e) => { state.reqFilter = e.target.value; rerenderKeepFocus(e.target); } }),
        h('span', { class: 'muted' }, `${list.length} of ${reqs.length} most recent`)),
      h('table', {},
        h('tr', {}, ...['Time', 'Method', 'URL', 'Cat', 'Status', 'Size', 'ms'].map((t) => h('th', {}, t))),
        ...list.slice(0, 1500).map((r) => h('tr', { class: r.endpointId ? 'click' : '', onclick: () => { const e = state.endpoints.find((x) => x.id === r.endpointId); if (e) openEndpoint(e); } },
          h('td', { class: 'muted' }, new Date(r.ts).toLocaleTimeString()),
          h('td', { class: 'mono' }, r.method),
          h('td', { class: 'url' }, truncate(r.url, 160), r.redirects ? h('span', { class: 'muted' }, ` ↪ ${r.redirects.length}`) : null),
          h('td', {}, h('span', { class: `pill ${r.category}` }, r.category)),
          h('td', { class: r.error ? 'sterr' : `st${String(r.status)[0]}` }, r.error || r.status || ''),
          h('td', {}, r.fromCache ? 'cache' : formatBytes(r.size)),
          h('td', {}, r.duration ?? '')))));
  },

  async findings() {
    const findings = (await send('getFindings', { origin: state.origin })).filter((f) => f.source !== 'sketchy');
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    findings.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
    if (!findings.length) return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'Nothing unveiled yet'), h('p', {}, 'Click Scan JS, then Find hidden. AI explain (optional) adds more leads.'));
    const byType = {};
    for (const f of findings) (byType[f.type] ||= []).push(f);
    return h('div', {}, ...Object.entries(byType).map(([type, list]) => h('div', { class: 'card', style: 'margin-bottom:12px' },
      h('h3', {}, `${type} (${list.length})`),
      h('table', {}, ...list.map((f) => h('tr', {},
        h('td', { class: `sev-${f.severity}`, style: 'width:70px' }, f.severity),
        h('td', {}, h('b', {}, f.title), h('div', { class: 'muted' }, f.detail || ''), f.evidence ? h('code', {}, truncate(String(f.evidence), 300)) : null)))))));
  },

  async storage() {
    const { entries, idb, stats } = await send('getStorage', { origin: state.origin });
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
        h('input', { placeholder: 'Search keys, domains, kinds', value: state.stFilter, oninput: (e) => { state.stFilter = e.target.value; rerenderKeepFocus(e.target); } }),
        h('span', { class: 'seg' }, ...['all', 'cookie', 'local', 'session'].map((a) => h('button', { class: state.stArea === a ? 'on' : '', onclick: () => { state.stArea = a; renderView(); } }, a))),
        h('button', { onclick: () => { state.showValues = !state.showValues; renderView(); } }, state.showValues ? 'Hide values' : 'Show values'),
        h('button', { onclick: (e) => runAction(e.currentTarget, 'refreshStorage').then(() => setTimeout(renderView, 1500)) }, 'Refresh'),
        h('span', { class: 'muted' }, `${list.length} entries`)),
      entries.length ? h('table', {}, h('tr', {}, ...['area', 'name', 'domain / scope', 'kind', 'flags', 'expires / size', 'value'].map((t) => h('th', {}, t))), ...list.map(row))
        : h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'No storage yet'), h('p', {}, 'With capture on, reload the page. Cookies (including HttpOnly ones) come from the cookies API; localStorage and sessionStorage come from the page.')),
      h('p', { class: 'offline-note', style: 'margin-top:12px' }, h('b', {}, '● Values stay on this machine. '), 'They are masked on screen until you click show, masked in exports unless you allow it in settings, and never sent to an AI (only key names and kinds are).'));
  },

  async sketchy() {
    const [{ score, findings, signals }, settings] = await Promise.all([send('getSketchy', { origin: state.origin }), send('getSettings')]);
    const deepNote = settings.deepWatch ? null : h('p', { class: 'offline-note', style: 'margin-bottom:12px' }, h('b', {}, '● Deep runtime watch is off. '),
      'Network, DOM, cookie and code checks still run. Turn it on in settings to also catch canvas/WebGL/audio fingerprinting, clipboard tricks and pop-ups (it hooks page APIs, which a few anti-bot systems notice).');
    const recheck = h('button', { class: 'primary', onclick: async (e) => { e.target.disabled = true; await send('detectSketchy', { origin: state.origin }); await refresh(); } }, 'Re-check now');
    if (!score) return h('div', {}, deepNote, h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'No omens read yet'),
      h('p', {}, 'Watches what the site does in your browser: fingerprinting (canvas, WebGL, audio, fonts, navigator probing), session replay and keystroke listeners, third-party scripts reading password/email fields, personal data sent to third parties, local-network probing, crypto-mining, hidden autofill traps, pop-ups without a click, back-button hijacking, clipboard tricks and obfuscated or anti-debugging code.'),
      h('p', {}, 'It runs automatically while capture is on. Reload the page so the watcher starts before the site\'s scripts.'), recheck));
    const sevOrder = { high: 0, medium: 1, low: 2, info: 3 };
    const byCat = {};
    for (const f of findings) (byCat[f.category] ||= []).push(f);
    return h('div', {}, deepNote,
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h3', {}, 'Risk score'),
          h('div', { class: `gauge lvl-${score.level}`, style: `--p:${score.score}` }, h('span', {}, score.score)),
          h('div', { style: 'text-align:center;margin-top:6px' }, h('b', {}, LEVEL_LABEL[score.level])),
          h('div', { class: 'muted', style: 'text-align:center' }, `checked ${timeAgo(score.ts)} · ${signals.net} network + ${signals.rt} runtime signals`)),
        h('div', { class: 'card', style: 'grid-column: span 2' }, h('h3', {}, 'Breakdown'),
          ...Object.entries(CATEGORIES).map(([k, label]) => h('div', { class: 'brk' }, h('span', {}, label),
            h('div', { class: 'bar' }, h('i', { style: `width:${((score.breakdown[k] || 0) / 45) * 100}%;background:${(score.breakdown[k] || 0) >= 25 ? 'var(--bad)' : (score.breakdown[k] || 0) >= 10 ? 'var(--warn)' : 'var(--ok)'}` })),
            h('b', {}, score.breakdown[k] || 0))),
          h('div', { style: 'margin-top:10px' }, recheck))),
      ...Object.entries(CATEGORIES).filter(([k]) => byCat[k]).map(([k, label]) => h('div', { class: 'card', style: 'margin-top:12px' },
        h('h3', {}, `${label} (${byCat[k].length})`),
        h('table', {}, ...byCat[k].sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]).map((f) => h('tr', {},
          h('td', { class: `sev-${f.severity}`, style: 'width:70px' }, f.severity),
          h('td', {}, h('b', {}, f.title), h('div', { class: 'muted' }, f.detail || ''), f.evidence ? h('code', {}, truncate(String(f.evidence), 300)) : null)))))),
      findings.length ? null : h('div', { class: 'empty' }, h('b', { class: 'ok' }, 'Nothing sketchy detected so far. '), 'Keep browsing with capture on; signals accumulate.'));
  },

  async history() {
    const revs = await send('getHistory', { origin: state.origin });
    const checkBtn = h('button', { onclick: (e) => runAction(e.currentTarget, 'checkpoint').then(() => renderView()) }, 'Checkpoint now');
    if (!revs.length) return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'No history yet'),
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
    const g = await send('getGraphql', { origin: state.origin });
    const G = state.gql;
    if (!g.endpoints.length && !g.schema) {
      return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'No GraphQL seen yet'),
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
      try { const r = await send('gqlIntrospect', { origin: state.origin, url: G.url, headers: G.headers }); showProgress(1, 1, r.message); if (r.ok) loreBanner('SCHEMA REVEALED', r.message); }
      catch (err) { showProgress(1, 1, '⚠ ' + err.message); }
      btn.disabled = false; renderView();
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
      g.introspection?.ok ? h('button', { onclick: async () => { await send('gqlForget', { origin: state.origin }); renderView(); } }, 'Forget fetched schema') : null,
      h('input', { type: 'search', placeholder: 'Search fields and types', value: G.filter, oninput: (e) => { G.filter = e.target.value; rerenderKeepFocus(e.target); } }),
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
            h('td', {}, o.hits)))) : h('p', { class: 'muted' }, 'No operations recorded yet. Browse the site with capture on.'),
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
    if (!socks.length) return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'No sockets yet'), explain, settings.wsCapture ? h('p', {}, 'Capture is on. Reload the page and use the live parts of the site (chat, prices, notifications).') : enableBtn);
    const sel = socks.find((e) => e.id === state.wsSel) || socks[0];
    state.wsSel = sel.id;
    const w = sel.ws;
    const list = h('div', { class: 'ws-list' }, ...socks.map((e) => h('button', { class: `ws-item${e.id === sel.id ? ' on' : ''}`, onclick: () => { state.wsSel = e.id; state.wsType = ''; renderView(); } },
      h('div', { class: 'mono' }, truncate(e.template, 70)),
      h('small', { class: 'muted' }, e.ws ? `${e.ws.in}⬇ ${e.ws.out}⬆ · ${Object.keys(e.ws.messages).length} message types · ${(e.ws.protos || []).join(', ')}` : `${e.hits} handshake${e.hits === 1 ? '' : 's'} · no messages captured`))));
    if (!w) {
      return h('div', { class: 'ws-wrap' }, list, h('div', {}, h('h3', {}, sel.template), explain, settings.wsCapture ? h('p', {}, 'Capture is on: reload the page to record this socket’s messages.') : enableBtn));
    }
    const msgs = Object.values(w.messages).sort((a, b) => b.count - a.count);
    const frames = await send('getWsFrames', { endpointId: sel.id, limit: 400 });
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
        h('input', { type: 'search', placeholder: 'Search frame content', value: state.wsFilter, oninput: (e) => { state.wsFilter = e.target.value; rerenderKeepFocus(e.target); } }),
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
    const pages = await send('getPages', { origin: state.origin });
    if (!pages.length) return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'No pages yet'), h('p', {}, 'Pages are recorded when you browse with capture on.'));
    return h('div', {}, ...pages.sort((a, b) => b.ts - a.ts).map((p) => h('details', { class: 'card', style: 'margin-bottom:8px' },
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
    if (!state.aiOn) return h('div', { class: 'empty' }, h('span', { class: 'lore-title' }, 'The oracle sleeps'),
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

/** Technologies grouped by category (webappanalyzer categories, or SiteLore's built-in kinds). */
function techCard(s) {
  const groups = {};
  for (const [name, t] of Object.entries(s.tech || {})) (groups[techCategory(t)] ||= []).push([name, t]);
  const src = s.techSource;
  const redetect = h('button', { onclick: (e) => runAction(e.currentTarget, 'detectTech') }, 'Re-detect');
  return h('div', { class: 'card wide' }, h('h3', {}, 'Technologies'),
    Object.keys(groups).length ? h('div', { class: 'techgrid' }, ...Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0])).map(([kind, list]) =>
      h('div', { class: 'techgroup' }, h('div', { class: 'techcat' }, kind),
        ...list.sort((a, b) => a[0].localeCompare(b[0])).map(([name, t]) => h('div', { class: 'tech click', onclick: () => openTech(name, t), title: t.description || t.evidence || '' },
          h('span', {}, name), t.version ? h('span', { class: 'ver' }, t.version) : null,
          t.confidence && t.confidence < 100 ? h('span', { class: 'dim' }, ` ${t.confidence}%`) : null)))))
      : h('div', { class: 'muted' }, 'Nothing detected yet. Reload a page with capture on.'),
    h('div', { class: 'techsrc muted' },
      src ? ['Fingerprints: ', h('a', { href: src.repo, target: '_blank', rel: 'noopener' }, src.name), ` (open source, ${src.license})`, src.count ? ` · ${src.count.toLocaleString()} rules` : '', src.fetchedAt ? ` · updated ${timeAgo(src.fetchedAt)}` : '']
        : 'Built-in rules only so far. The open-source webappanalyzer rules load on the next page view (toggle in settings).',
      ' ', redetect));
}

function openTech(name, t) {
  $('drawerBody').replaceChildren(
    h('h2', {}, `${name}${t.version ? ' ' + t.version : ''}`),
    h('div', { class: 'chips' }, ...(t.cats || [t.kind]).map((c) => h('span', { class: 'pill' }, c)), t.oss ? h('span', { class: 'pill ok' }, 'open source') : null,
      h('span', { class: 'pill' }, t.source === 'webappanalyzer' ? 'webappanalyzer rule' : 'built-in rule')),
    t.description ? h('p', {}, t.description) : null,
    h('dl', { class: 'kv' },
      h('dt', {}, 'Confidence'), h('dd', {}, `${t.confidence ?? 100}%`),
      h('dt', {}, 'Evidence'), h('dd', { class: 'mono' }, (t.evidence || '—').split(' · ').join('\n')),
      h('dt', {}, 'Website'), h('dd', {}, t.website ? h('a', { href: t.website, target: '_blank', rel: 'noopener' }, t.website) : '—'),
      h('dt', {}, 'First / last seen'), h('dd', {}, `${timeAgo(t.first)} / ${timeAgo(t.last || t.first)}`)));
  $('drawer').hidden = false;
}

function card(title, ...body) { return h('div', { class: 'card' }, h('h3', {}, title), ...body); }

function rerenderKeepFocus(input) {
  const pos = input.selectionStart;
  renderView().then(() => {
    const el = $('view').querySelector('input');
    if (el) { el.focus(); el.setSelectionRange(pos, pos); }
  });
}

async function renderView() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  if (!state.origin) { $('view').replaceChildren(emptyState()); return; }
  try {
    const node = await views[state.tab]();
    $('view').replaceChildren(node);
  } catch (e) {
    $('view').replaceChildren(h('div', { class: 'empty' }, h('b', { class: 'bad' }, 'Error: '), e.message));
  }
}

// ---------------------------------------------------------------- endpoint drawer
async function openEndpoint(e) {
  const samples = await send('getSamples', { endpointId: e.id });
  const body = $('drawerBody');
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  body.replaceChildren(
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
  $('drawer').hidden = false;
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
      h('button', { onclick: () => navigator.clipboard.writeText(`curl ${JSON.stringify(G.url)} -H 'content-type: application/json' --data ${JSON.stringify(JSON.stringify({ query: G.builder.query, variables: (() => { try { return JSON.parse(G.builder.variables || '{}'); } catch { return {}; } })() }))}`).then(() => showProgress(1, 1, 'curl command copied (no cookies)')) }, 'Copy as curl'),
      run,
      opType !== 'query' ? h('span', { class: 'muted' }, `${opType}s are never sent from SiteLore`) : null),
    G.result ? h('div', {}, h('div', { class: 'muted' }, `HTTP ${G.result.status} · ${G.result.ms} ms`), h('pre', {}, G.result.body)) : null);
}

function openFrame(f, sock) {
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  // socket.io frames carry a numeric prefix before the JSON
  const body = f.data == null ? `(${f.binary || 'binary'} frame, ${formatBytes(f.size)}: content not decoded)` : pretty(f.data.replace(/^\d+(\/[^,[{]*,)?\d*(?=[[{])/, ''));
  $('drawerBody').replaceChildren(
    h('h2', {}, `${f.dir === 'in' ? '⬇ Received' : '⬆ Sent'}: ${f.type}`),
    h('dl', { class: 'kv' },
      h('dt', {}, 'Socket'), h('dd', { class: 'mono' }, sock.template),
      h('dt', {}, 'Protocol'), h('dd', {}, f.proto || '—'),
      h('dt', {}, 'Time'), h('dd', {}, new Date(f.ts).toLocaleString()),
      h('dt', {}, 'Size'), h('dd', {}, `${formatBytes(f.size)}${f.data && f.size > f.data.length ? ' (shown truncated)' : ''}`)),
    h('pre', {}, body));
  $('drawer').hidden = false;
}

function openStorageEntry(e) {
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  $('drawerBody').replaceChildren(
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
  $('drawer').hidden = false;
}

// ---------------------------------------------------------------- actions
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function slug(origin) { return origin.replace(/^https?:\/\//, '').replace(/[^\w.-]+/g, '_'); }

async function runAction(btn, type, extra = {}) {
  if (!state.origin) return;
  btn.disabled = true;
  try {
    const r = await send(type, { origin: state.origin, ...extra });
    showProgress(1, 1, r?.message || 'Done');
    const titles = { scanJS: 'PATHS REVEALED', findHidden: 'SECRETS UNVEILED', analyze: 'LORE ACQUIRED', probe: 'ECHOES RETURNED', detectSketchy: 'OMENS READ', checkpoint: 'CHRONICLE UPDATED', detectTech: 'ARTS IDENTIFIED' };
    if (titles[type]) loreBanner(titles[type], r?.message || '');
    await refresh();
    return r;
  } catch (e) {
    showProgress(1, 1, '⚠ ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

function showProgress(done, total, label) {
  $('progress').hidden = false;
  $('progress').querySelector('div').style.width = `${Math.round((done / Math.max(total, 1)) * 100)}%`;
  $('progress').querySelector('span').textContent = label;
  clearTimeout(showProgress.t);
  if (done >= total) showProgress.t = setTimeout(() => { $('progress').hidden = true; }, 6000);
}

$('scanBtn').onclick = (e) => runAction(e.currentTarget, 'scanJS');
$('huntBtn').onclick = (e) => runAction(e.currentTarget, 'findHidden').then(() => { state.tab = 'findings'; renderView(); });
$('probeBtn').onclick = (e) => {
  if (!confirm('Probe sends GET requests to endpoints discovered in JS but never seen in traffic (same origin, rate-limited).\nOnly do this on sites you own or are authorised to test. Continue?')) return;
  runAction(e.currentTarget, 'probe');
};
$('sketchBtn').onclick = (e) => runAction(e.currentTarget, 'detectSketchy').then(() => { state.tab = 'sketchy'; renderView(); });
$('analyzeBtn').onclick = async (e) => {
  if (!state.origin) return;
  if (!state.aiOn) { showProgress(1, 1, 'AI is optional and currently off. Everything else works without it. Enable a provider in settings to add explanations.'); return; }
  try {
    const est = await send('estimate', { origin: state.origin });
    if (!est.pending) { if (!confirm('Every endpoint is already analyzed (cached). Re-run the site summary only?')) return; }
    else if (!confirm(`Analyze ${est.pending} new/changed endpoints in ~${est.batches} batched calls.\nEstimated ≈ ${est.tokens.toLocaleString()} input tokens with ${est.provider}${est.cost ? ` (~$${est.cost})` : ''}.\nRun cap: ${est.cap.toLocaleString()} tokens. Continue?`)) return;
  } catch (err) { showProgress(1, 1, '⚠ ' + err.message); return; }
  runAction(e.currentTarget, 'analyze');
};
$('exportSel').onchange = async (e) => {
  const kind = e.target.value; e.target.value = '';
  if (!state.origin || !kind) return;
  const data = await send('exportSite', { origin: state.origin });
  if (kind === 'json') download(`sitelore-${slug(state.origin)}.json`, JSON.stringify(data, null, 2), 'application/json');
  else if (kind === 'md') download(`sitelore-${slug(state.origin)}.md`, markdownReport(data), 'text/markdown');
  else {
    const spec = toOpenAPI(data);
    const ops = spec['x-sitelore'].operations;
    if (!ops) { showProgress(1, 1, 'No API endpoints recorded yet: browse the site with capture on, then export again.'); return; }
    if (kind === 'openapi') download(`sitelore-${slug(state.origin)}.openapi.json`, JSON.stringify(spec, null, 2), 'application/json');
    else download(`sitelore-${slug(state.origin)}.postman_collection.json`, JSON.stringify(toPostman(spec), null, 2), 'application/json');
    const sk = spec['x-sitelore'].skipped;
    showProgress(1, 1, `Exported ${ops} operations${sk.thirdParty ? `, left out ${sk.thirdParty} third-party endpoints` : ''}. Paths and schemas are inferred from traffic.`);
  }
};
$('wipeBtn').onclick = async () => {
  if (!state.origin || !confirm(`Delete all Sitelore data for ${state.origin}?`)) return;
  await send('wipeSite', { origin: state.origin });
  location.hash = '';
  await loadSites();
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const { origin } = await send('importSite', { data: JSON.parse(await file.text()) });
    await loadSites();
    location.hash = '#' + encodeURIComponent(origin);
  } catch (err) { alert('Import failed: ' + err.message); }
};
$('optsLink').onclick = (e) => { e.preventDefault(); browser.runtime.openOptionsPage(); };
$('drawerClose').onclick = () => { $('drawer').hidden = true; };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('drawer').hidden = true; });
$('siteFilter').oninput = renderSites;
$('tabs').onclick = (e) => { const t = e.target.closest('button')?.dataset.tab; if (t) { state.tab = t; renderView(); } };
window.addEventListener('hashchange', () => selectSite(decodeURIComponent(location.hash.slice(1)) || null));

let refreshTimer;
browser.runtime.onMessage.addListener((m) => {
  if (m.type === 'progress' && m.origin === state.origin) showProgress(m.done, m.total, m.label);
  if (m.type === 'kbUpdated' && m.origin === state.origin && ['overview', 'endpoints'].includes(state.tab) && $('drawer').hidden && document.activeElement?.tagName !== 'INPUT') {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 1500);
  }
  if (m.type === 'kbUpdated' && !state.sites.some((s) => s.origin === m.origin)) loadSites();
  if (m.type === 'historyUpdated' && m.origin === state.origin && ['overview', 'history'].includes(state.tab) && $('drawer').hidden) refresh();
});

state.aiOn = (await send('aiStatus')).enabled;
$('aiState').replaceChildren(state.aiOn ? h('span', {}, h('b', {}, '● AI on'), ' (optional layer)') : h('span', {}, h('b', {}, '● Local mode'), ' (no AI needed)'));
$('analyzeBtn').textContent = state.aiOn ? 'AI explain' : 'AI off';
await loadSites();
await selectSite(decodeURIComponent(location.hash.slice(1)) || state.sites[0]?.origin || null);
