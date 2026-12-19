import { send, h, timeAgo } from '../ui/api.js';
import { sketch, keyPaths } from '../lib/schema.js';
import { formatBytes, truncate } from '../lib/util.js';
import { markdownReport } from '../lib/report.js';
import { CATEGORIES, LEVEL_LABEL } from '../lib/sketchy.js';

const $ = (id) => document.getElementById(id);
const COLORS = { api: '#a78bfa', graphql: '#f472b6', auth: '#fbbf24', feed: '#34d399', websocket: '#22d3ee', document: '#60a5fa', script: '#facc15', style: '#94a3b8', image: '#64748b', font: '#475569', media: '#334155', tracker: '#f87171', beacon: '#fb923c', inline: '#c084fc', 'structured-data': '#2dd4bf', other: '#9ca3af' };
const state = { origin: null, tab: 'overview', sites: [], site: null, endpoints: [], filter: '', reqFilter: '', catFilter: '' };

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
      h('small', {}, `${s.requestCount} req · ${timeAgo(s.lastSeen)}${s.analyzed ? ' · 🧠' : ''}`))));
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
  const [site, endpoints] = await Promise.all([send('getSite', { origin: state.origin }), send('getEndpoints', { origin: state.origin })]);
  state.site = site; state.endpoints = endpoints || [];
  $('siteTitle').textContent = state.origin;
  const tech = Object.keys(site?.tech || {});
  $('siteMeta').textContent = site ? `${site.requestCount} requests · ${state.endpoints.length} endpoints · seen ${timeAgo(site.lastSeen)}${tech.length ? ' · ' + tech.slice(0, 6).join(', ') : ''}` : 'No data yet';
  await renderView();
}

function emptyState() {
  return h('div', { class: 'empty' }, h('b', {}, '📜 Welcome to Sitelore'),
    'Turn capture on for a site from the toolbar popup, browse around, then come back here. ',
    'Every request, endpoint and JSON payload will be mapped into a local knowledge base.');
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
      h('div', { class: 'card click', onclick: () => { state.tab = 'sketchy'; renderView(); } }, h('h3', {}, 'Sketchiness'),
        s.sketchyScore ? [h('div', { class: `big lvl-${s.sketchyScore.level}` }, `${s.sketchyScore.score}/100`), h('div', { class: 'muted' }, `${LEVEL_LABEL[s.sketchyScore.level]} · ${s.sketchyScore.count} signals`)]
          : h('div', { class: 'muted' }, 'Not checked yet')),
      card('AI tokens used', h('div', { class: 'big' }, ((s.usage?.tokensIn || 0) + (s.usage?.tokensOut || 0)).toLocaleString()), h('div', { class: 'muted' }, `${s.usage?.calls || 0} calls`)),
      sum ? h('div', { class: 'card wide' }, h('h3', {}, '🧠 AI site summary'), h('div', { class: 'ai' }, sum.overview || ''),
        sum.auth ? h('p', {}, h('b', {}, 'Auth: '), sum.auth) : null,
        sum.features?.length ? h('table', {}, h('tr', {}, h('th', {}, 'Feature'), h('th', {}, 'Endpoints')),
          ...sum.features.map((f) => h('tr', {}, h('td', {}, f.name), h('td', { class: 'url' }, (f.endpoints || []).join('\n'))))) : null)
        : h('div', { class: 'card wide muted' }, 'No AI summary yet. Click 🧠 Analyze (only new or changed endpoints are sent, as compact schema sketches).'),
      h('div', { class: 'card wide' }, h('h3', {}, 'Request mix'),
        h('div', { class: 'bar' }, ...cats.map(([c, n]) => h('i', { style: `width:${(n / total) * 100}%;background:${COLORS[c] || '#888'}`, title: `${c}: ${n}` }))),
        h('div', { class: 'legend' }, ...cats.map(([c, n]) => h('span', { style: `--c:${COLORS[c] || '#888'}` }, `${c} ${n}`)))),
      h('div', { class: 'card' }, h('h3', {}, 'Tech stack'),
        h('div', { class: 'chips' }, ...Object.entries(s.tech || {}).map(([n, t]) => h('span', { class: 'pill', title: t.evidence }, `${n} · ${t.kind}`))),
        Object.keys(s.tech || {}).length ? null : h('div', { class: 'muted' }, 'Nothing detected yet')),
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
    return h('div', {},
      h('div', { class: 'toolbar' },
        h('input', { placeholder: 'Search templates, JSON keys, AI notes…', value: state.filter, oninput: (e) => { state.filter = e.target.value; rerenderKeepFocus(e.target); } }),
        h('select', { onchange: (e) => { state.catFilter = e.target.value; renderView(); } },
          h('option', { value: '' }, 'All categories'), ...cats.map((c) => h('option', { value: c, selected: c === state.catFilter }, c))),
        h('span', { class: 'muted' }, `${list.length} endpoints`)),
      h('table', {},
        h('tr', {}, ...['Method', 'Endpoint', 'Cat', 'Hits', 'Status', 'Source', 'AI purpose'].map((t) => h('th', {}, t))),
        ...list.map((e) => h('tr', { class: 'click', onclick: () => openEndpoint(e) },
          h('td', { class: 'mono' }, e.method),
          h('td', { class: 'url' }, e.template, e.thirdParty ? h('span', { class: 'muted' }, ' (3rd)') : null),
          h('td', {}, h('span', { class: `pill ${e.category}` }, e.category)),
          h('td', {}, e.hits),
          h('td', {}, ...Object.keys(e.statuses || {}).map((s) => h('span', { class: `st${String(s)[0]}` }, s + ' '))),
          h('td', { class: 'muted' }, e.sources.join(', ')),
          h('td', {}, truncate(e.ai?.purpose || '', 120))))));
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
    if (!findings.length) return h('div', { class: 'empty' }, h('b', {}, '🕵 No findings yet'), 'Click 🔎 Scan JS, then 🕵 Find hidden. Run 🧠 Analyze to add AI leads.');
    const byType = {};
    for (const f of findings) (byType[f.type] ||= []).push(f);
    return h('div', {}, ...Object.entries(byType).map(([type, list]) => h('div', { class: 'card', style: 'margin-bottom:12px' },
      h('h3', {}, `${type} (${list.length})`),
      h('table', {}, ...list.map((f) => h('tr', {},
        h('td', { class: `sev-${f.severity}`, style: 'width:70px' }, f.severity),
        h('td', {}, h('b', {}, f.title), h('div', { class: 'muted' }, f.detail || ''), f.evidence ? h('code', {}, truncate(String(f.evidence), 300)) : null)))))));
  },

  async sketchy() {
    const { score, findings, signals } = await send('getSketchy', { origin: state.origin });
    const recheck = h('button', { class: 'primary', onclick: async (e) => { e.target.disabled = true; await send('detectSketchy', { origin: state.origin }); await refresh(); } }, '🛡 Re-check now');
    if (!score) return h('div', { class: 'empty' }, h('b', {}, '🛡 Sketchy-behavior detector'),
      h('p', {}, 'Watches what the site does in your browser: fingerprinting (canvas, WebGL, audio, fonts, navigator probing), session replay and keystroke listeners, third-party scripts reading password/email fields, personal data sent to third parties, local-network probing, crypto-mining, hidden autofill traps, pop-ups without a click, back-button hijacking, clipboard tricks and obfuscated or anti-debugging code.'),
      h('p', {}, 'It runs automatically while capture is on. Reload the page so the watcher starts before the site\'s scripts.'), recheck);
    const sevOrder = { high: 0, medium: 1, low: 2, info: 3 };
    const byCat = {};
    for (const f of findings) (byCat[f.category] ||= []).push(f);
    return h('div', {},
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h3', {}, 'Sketchiness score'),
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
      findings.length ? null : h('div', { class: 'empty' }, h('b', {}, '🟢 Nothing sketchy detected so far'), 'Keep browsing with capture on; signals accumulate.'));
  },

  async pages() {
    const pages = await send('getPages', { origin: state.origin });
    if (!pages.length) return h('div', { class: 'empty' }, h('b', {}, 'No pages yet'), 'Pages are recorded when you browse with capture on.');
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
    $('view').replaceChildren(h('div', { class: 'empty' }, h('b', {}, '⚠ Error'), e.message));
  }
}

// ---------------------------------------------------------------- endpoint drawer
async function openEndpoint(e) {
  const samples = await send('getSamples', { endpointId: e.id });
  const body = $('drawerBody');
  const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
  body.replaceChildren(
    h('h2', {}, `${e.method} ${e.template}`),
    h('div', { class: 'chips' }, h('span', { class: `pill ${e.category}` }, e.category), ...e.sources.map((s) => h('span', { class: 'pill' }, s)), ...(e.auth || []).map((a) => h('span', { class: 'pill auth' }, '🔑 ' + a))),
    e.ai ? h('div', { class: 'ai' },
      h('b', {}, '🧠 '), e.ai.purpose || '',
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
$('analyzeBtn').onclick = async (e) => {
  if (!state.origin) return;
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
  else download(`sitelore-${slug(state.origin)}.md`, markdownReport(data), 'text/markdown');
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
});

await loadSites();
await selectSite(decodeURIComponent(location.hash.slice(1)) || state.sites[0]?.origin || null);
