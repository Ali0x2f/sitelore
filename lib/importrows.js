// The rows of an export file, checked before they are stored: a file can be damaged, or written by something else,
// and the views rely on the kind of every field.
const S = (v) => typeof v === 'string';
const N = (v) => typeof v === 'number' && Number.isFinite(v);
const L = Array.isArray;
const O = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const texts = (v) => L(v) && v.every(S);
const rows = (v) => L(v) && v.every(O);
const all = (is) => (v) => O(v) && Object.values(v).every(is);
/** A shape from lib/schema.js, without the parts that are none. */
function shape(node, depth = 0) {
  if (!O(node) || !S(node.t) || depth > 20) return null;
  const out = { ...node, n: N(node.n) ? node.n : 1 };
  if (!S(out.f)) delete out.f;
  if (!['string', 'number', 'boolean'].includes(typeof out.ex)) delete out.ex;
  if ('items' in out) { out.items = shape(out.items, depth + 1); if (!out.items) delete out.items; }
  if ('props' in out) { if (O(out.props)) out.props = Object.fromEntries(Object.entries(out.props).map(([k, v]) => [k, shape(v, depth + 1)]).filter(([, v]) => v)); else delete out.props; }
  return out;
}
const numbers = (row, keys) => orElse(row, Object.fromEntries(keys.map((k) => [k, [N, 0]])));
/** The summary of a live connection from lib/wsframes.js. */
function socket(ws) {
  const out = numbers(orElse({ ...ws }, { protos: [texts, []], messages: [O, {}], closes: [all(N), {}] }), ['in', 'out', 'bytesIn', 'bytesOut', 'sockets', 'firstFrame', 'lastFrame']);
  out.messages = Object.fromEntries(Object.entries(out.messages).filter(([, m]) => O(m) && S(m.type)).map(([k, m]) => [k, numbers({ ...m, dir: m.dir === 'out' ? 'out' : 'in', proto: S(m.proto) ? m.proto : 'text', schema: shape(m.schema), example: S(m.example) ? m.example : null }, ['count', 'bytes', 'first', 'last'])]));
  return out;
}
const primitives = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => !v || typeof v !== 'object'));
/** The parts of a row that are checked deeper than one level. */
const DEEPER = {
  endpoints: (e) => ({ ...e, schema: shape(e.schema), reqSchema: shape(e.reqSchema), ...(e.ws ? { ws: socket(e.ws) } : {}), ...(e.wsInfo ? { wsInfo: orElse({ ...e.wsInfo }, { opened: [N, 0], protocols: [texts, []], closes: [all(N), {}] }) } : {}) }),
  history: (h) => ({ ...h, changes: h.changes.map((c) => ({ ...primitives(c), severity: severity(c.severity) ? c.severity : 'info' })) }),
  storage: (s) => ({ ...s, ...(s.jwt ? { jwt: { ...s.jwt, header: O(s.jwt.header) ? s.jwt.header : {}, claims: O(s.jwt.claims) ? s.jwt.claims : {} } } : {}), ...(s.schema ? { schema: shape(s.schema) } : {}) }),
};
const SEVERITIES = new Set(['info', 'low', 'medium', 'high', 'critical']);
const severity = (v) => SEVERITIES.has(v);
/** `must`: without these a row means nothing. `may`: dropped when of the wrong kind. `else`: what to use instead. */
const SHAPES = {
  endpoints: { must: { id: S, method: S, template: S }, may: { ws: O, wsInfo: O, host: S, category: S, gql: O, ai: O, lastStatus: (v) => N(v) || S(v) }, else: { hits: [N, 0], statuses: [all(N), {}], contentTypes: [texts, []], examples: [texts, []], sources: [texts, []], auth: [texts, []], reqHeaderNames: [texts, []], pages: [texts, []], category: [S, 'other'], firstSeen: [N, 0], lastSeen: [N, 0] } },
  samples: { must: { endpointId: S }, may: { body: S, requestBody: S, url: S }, else: { ts: [N, 0] } },
  pages: { must: { url: S }, may: { title: S, text: S, security: O }, else: { template: [S, '/'], scripts: [texts, []], meta: [O, {}], feeds: [rows, []], forms: [(v) => L(v) && v.every((f) => O(f) && L(f.fields) && f.fields.every(O)), []], comments: [texts, []], links: [texts, []], hiddenLinks: [rows, []], hiddenElements: [(v) => rows(v) && v.every((e) => S(e.text)), []], dataUrls: [(v) => rows(v) && v.every((d) => S(d.value)), []], inlineKinds: [texts, []], sizes: [(v) => L(v) && v.every(L), []], ts: [N, 0] } },
  findings: { must: { id: S, title: S }, may: { detail: S, evidence: S, type: S, source: S }, else: { severity: [severity, 'info'], type: [S, 'other'], source: [S, 'import'], ts: [N, 0] } },
  requests: { must: { url: S }, may: { redirects: (v) => L(v) && v.every((r) => O(r) && S(r.to)), timing: O, type: S, contentType: S, pageUrl: S, initiator: S, error: S, graphql: S, size: N, ms: N, auth: texts }, else: { method: [S, 'GET'], ts: [N, 0], category: [S, 'other'], host: [S, ''] } },
  storage: { must: { id: S, key: S, area: (v) => ['cookie', 'local', 'session'].includes(v) }, may: { jwt: O, schema: O, pii: S }, else: { value: [S, ''], scope: [S, ''], kind: [S, 'other'], size: [N, 0], changes: [N, 0], firstSeen: [N, 0], lastSeen: [N, 0] } },
  history: { must: { changes: (v) => rows(v) && v.every((c) => S(c.title)) }, may: {}, else: { ts: [N, 0], severity: [severity, 'info'], counts: [(v) => O(v) && N(v.change) && N(v.discovery), { change: 0, discovery: 0 }] } },
  wsframes: { must: { endpointId: S }, may: { data: S, parsed: O, proto: S }, else: { ts: [N, 0], dir: [S, 'in'], type: [S, ''] } },
};
const numeric = (v) => N(v) || typeof v === 'boolean';
/** What one server or kind of file added up to. */
const counted = (h) => O(h) && N(h.count) && Object.values(h).every((x) => numeric(x) || all(N)(x));
const SITE = {
  hosts: [all(counted), {}], tech: [all(O), {}], assets: [all(counted), {}], categories: [all(N), {}], cookies: [texts, []], securityHeaders: [O, {}], usage: [O, {}],
  requestCount: [N, 0],
};
// written by the checks: without one of these the check has simply not run
const SITE_MAY = {
  sketchy: (v) => all(all((x) => O(x) && ['count', 'sites'].every((k) => x[k] === undefined || N(x[k]))))(v), sketchyScore: (v) => O(v) && N(v.score) && S(v.level) && all(N)(v.breakdown), storageStats: all(numeric), idb: all(rows), cors: rows, robots: O, sitemaps: texts, sitemapInfo: (v) => O(v) && texts(v.sample),
  summary: (v) => O(v) && S(v.overview) && rows(v.features) && v.features.every((f) => S(f.name) && texts(f.endpoints)), techSource: O, headerCheck: (v) => O(v) && S(v.url) && N(v.ts) && O(v.headers), groups: O, lastCheck: N, pageError: (v) => O(v) && N(v.status),
};

const orElse = (row, defaults) => { for (const [k, [is, value]] of Object.entries(defaults)) if (!is(row[k])) row[k] = structuredClone(value); return row; };
// parts that are lists or objects; anything else that is one where the views expect a text or number goes
const NESTED = {
  requests: ['redirects', 'timing', 'auth'], samples: [], findings: [], wsframes: ['parsed'], history: ['changes', 'counts'],
  storage: ['jwt', 'schema'],
};
function flat(row, keep) { if (keep) for (const [k, v] of Object.entries(row)) if (v && typeof v === 'object' && !keep.includes(k)) delete row[k]; return row; }

/** The rows of a list that can be used, each a copy that belongs to `origin`, whatever the file says. */
export function usableRows(store, list, origin) {
  const { must, may, else: defaults } = SHAPES[store];
  return (L(list) ? list : []).filter((r) => O(r) && Object.entries(must).every(([k, is]) => is(r[k]))).map((r) => {
    const row = flat({ ...r, origin }, NESTED[store]);
    for (const [k, is] of Object.entries(may)) if (row[k] != null && !is(row[k])) delete row[k];
    return (DEEPER[store] || ((x) => x))(orElse(row, defaults));
  });
}

export function usableSite(site) {
  const now = Date.now();
  const row = orElse({ ...site }, { ...SITE, firstSeen: [N, now], lastSeen: [N, now] });
  for (const [k, is] of Object.entries(SITE_MAY)) if (row[k] != null && !is(row[k])) delete row[k];
  row.tech = Object.fromEntries(Object.entries(row.tech).map(([k, t]) => [k, { ...t, ...Object.fromEntries(['kind', 'version', 'evidence', 'description', 'website'].map((f) => [f, t[f]]).filter(([, v]) => v !== undefined).map(([f, v]) => [f, S(v) ? v : ''])), ...(t.cats !== undefined ? { cats: texts(t.cats) ? t.cats : [] } : {}), ...(t.pages !== undefined ? { pages: O(t.pages) ? t.pages : {} } : {}) }]));
  return row;
}

const named = (v) => v === undefined || (rows(v) && v.every((f) => S(f.name) && (f.args === undefined || named(f.args))));
/** A stored GraphQL schema. Without a usable one it is rebuilt from the recorded requests. */
export function usableGraphql(stored) {
  const ok = O(stored.schema) && rows(stored.schema.types) && stored.schema.types.every((t) => S(t.name) && S(t.kind) && [t.fields, t.inputFields, t.enumValues].every(named));
  return Object.fromEntries(Object.entries(stored).filter(([k, v]) => (k === 'schema' ? ok : !O(v) && !L(v))));
}
