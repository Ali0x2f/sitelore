// GraphQL schema viewer backend: the site's own operations (passive), an opt-in introspection
// request, and running a query you built. Requests only go to the site's own GraphQL endpoints
// (same registrable domain) and only when you click; mutations are never sent from here.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { INTROSPECTION_QUERY, compactSchema, observedOperations, observedSchema, usedFields, schemaStats, operationType, INTERESTING_FIELD } from '../lib/graphql.js';
import { hash, safeUrl, siteOf, truncate } from '../lib/util.js';

const MAX_RESPONSE = 15 * 1024 * 1024;
const metaKey = (origin) => `graphql:${origin}`;

function endpointUrls(origin, eps) {
  const urls = new Map();
  for (const e of eps) {
    if (e.category !== 'graphql' || e.method === 'INLINE') continue;
    const base = e.template.split('#')[0].split('?')[0];
    const url = /^https?:\/\//.test(base) ? base : origin + base;
    const u = safeUrl(url);
    if (!u) continue;
    const prev = urls.get(u.href) || { url: u.href, hits: 0, operations: 0, firstParty: siteOf(u.hostname) === siteOf(safeUrl(origin).hostname), methods: [] };
    prev.hits += e.hits || 0;
    prev.operations++;
    if (!prev.methods.includes(e.method)) prev.methods.push(e.method);
    urls.set(u.href, prev);
  }
  return [...urls.values()].sort((a, b) => b.hits - a.hits);
}

function checkTarget(origin, url) {
  const u = safeUrl(url);
  if (!u || !/^https?:$/.test(u.protocol)) throw new Error('Not a valid GraphQL URL');
  if (siteOf(u.hostname) !== siteOf(safeUrl(origin).hostname)) throw new Error('Only the site’s own GraphQL endpoints can be queried from SiteLore');
  return u.href;
}

/** "Name: value" lines or a JSON object -> headers (never stored). */
export function parseHeaders(text) {
  const t = String(text || '').trim();
  if (!t) return {};
  if (t.startsWith('{')) {
    const o = JSON.parse(t);
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
  }
  const out = {};
  for (const line of t.split('\n')) {
    const m = line.match(/^\s*([\w-]+)\s*:\s*(.+?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

async function post(url, body, headers) {
  const opts = { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', accept: 'application/graphql-response+json, application/json', ...headers }, body: JSON.stringify(body) };
  let r = await fetch(url, opts);
  if (r.status === 405 || r.status === 415) {
    // some servers only accept GET
    const u = new URL(url);
    u.searchParams.set('query', body.query);
    if (body.variables && Object.keys(body.variables).length) u.searchParams.set('variables', JSON.stringify(body.variables));
    if (body.operationName) u.searchParams.set('operationName', body.operationName);
    r = await fetch(u.href, { credentials: 'include', headers: { accept: 'application/json', ...headers } });
  }
  const text = await r.text();
  if (text.length > MAX_RESPONSE) throw new Error(`Response too large (${Math.round(text.length / 1048576)} MB)`);
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
}

export async function getGraphql({ origin }) {
  await pipeline.flush();
  const eps = await kb.byIndex('endpoints', 'origin', origin);
  const gql = eps.filter((e) => e.category === 'graphql');
  const ids = new Set(gql.map((e) => e.id));
  const samples = gql.length ? (await kb.byIndex('samples', 'origin', origin)).filter((s) => ids.has(s.endpointId)) : [];
  const ops = observedOperations(gql, samples);
  const stored = await kb.get('meta', metaKey(origin));
  const schema = stored?.schema || (ops.some((o) => o.selections.length) ? observedSchema(ops) : null);
  const used = schema ? [...usedFields(schema, ops)] : [];
  return {
    endpoints: endpointUrls(origin, gql),
    operations: ops.map(({ response, ...o }) => o),
    schema, stats: schema ? schemaStats(schema) : null, used,
    introspection: stored ? { url: stored.url, fetchedAt: stored.fetchedAt, ok: !!stored.schema, lastError: stored.lastError, triedAt: stored.triedAt } : null,
  };
}

export async function introspect({ origin, url, headers }) {
  const target = checkTarget(origin, url);
  const key = metaKey(origin);
  const prev = (await kb.get('meta', key)) || { key, origin };
  let res;
  try {
    res = await post(target, { query: INTROSPECTION_QUERY, operationName: 'IntrospectionQuery', variables: {} }, parseHeaders(headers));
  } catch (e) {
    await kb.put('meta', { ...prev, triedAt: Date.now(), lastError: `Request failed: ${e.message}` });
    throw new Error(`Request failed: ${e.message}`);
  }
  const s = res.json?.data?.__schema;
  if (!s) {
    const why = res.json?.errors?.[0]?.message || (res.json ? 'no schema in the response' : `HTTP ${res.status}, not JSON`);
    await kb.put('meta', { ...prev, triedAt: Date.now(), lastError: truncate(`HTTP ${res.status}: ${why}`, 300) });
    return { ok: false, message: `Introspection refused (HTTP ${res.status}): ${truncate(why, 200).replace(/\.$/, '')}. The schema below is rebuilt from the site’s own traffic instead.` };
  }
  const schema = compactSchema(res.json);
  await kb.put('meta', { key, origin, url: target, fetchedAt: Date.now(), schema, triedAt: Date.now(), lastError: null });
  const st = schemaStats(schema);
  const sensitive = schema.types.flatMap((t) => (t.fields || []).filter((f) => INTERESTING_FIELD.test(f.name)).map((f) => `${t.name}.${f.name}`));
  // an open schema is worth a finding: it documents the whole API, including what the UI never calls
  await kb.put('findings', {
    id: 'f' + hash(`${origin}|graphql-introspection|${target}`), origin, source: 'graphql', type: 'graphql-introspection', ts: Date.now(),
    severity: 'low', title: `GraphQL introspection is enabled on ${safeUrl(target).pathname}`,
    detail: `The full schema is public: ${st.types} types, ${st.queries} queries, ${st.mutations} mutations, ${st.subscriptions} subscriptions.${sensitive.length ? ` Fields worth a look: ${sensitive.slice(0, 12).join(', ')}${sensitive.length > 12 ? '…' : ''}.` : ''}`,
    evidence: target,
  });
  pipeline.markSiteDirty(origin);
  return { ok: true, message: `Schema loaded: ${st.types} types, ${st.queries} queries, ${st.mutations} mutations, ${st.subscriptions} subscriptions.` };
}

export async function runQuery({ origin, url, query, variables, headers }) {
  const target = checkTarget(origin, url);
  const type = operationType(query);
  if (type !== 'query') throw new Error(`SiteLore only runs queries. Copy this ${type} into your own tool if you mean to send it.`);
  let vars = variables;
  if (typeof vars === 'string') vars = vars.trim() ? JSON.parse(vars) : {};
  const t0 = Date.now();
  const res = await post(target, { query, variables: vars || {} }, parseHeaders(headers));
  return { status: res.status, ms: Date.now() - t0, body: truncate(res.json ? JSON.stringify(res.json, null, 2) : res.text, 300000) };
}

export async function forgetSchema({ origin }) {
  await kb.del('meta', metaKey(origin));
  return { ok: true };
}
