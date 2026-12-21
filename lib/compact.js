// Token-lean serialisation of the knowledge base for LLM prompts. Pure functions.
import { sketch, keyPaths, schemaHash } from './schema.js';
import { estimateTokens, hash, truncate, formatBytes } from './util.js';

/** Categories analysed endpoint-by-endpoint. Everything else is only rolled up in the site digest. */
export const ANALYZABLE = new Set(['api', 'graphql', 'auth', 'feed', 'websocket', 'inline', 'structured-data', 'other']);

export function isAnalyzable(ep) {
  if (!ANALYZABLE.has(ep.category)) return false;
  if (ep.thirdParty && !ep.schema) return false; // 3rd-party noise without payloads
  return true;
}

/** What the analysis depends on. If it hasn't changed, the cached AI result stays valid. */
export function analysisHash(ep) {
  return hash(`${ep.method} ${ep.template} ${ep.schemaHash || ''} ${ep.reqSchema ? schemaHash(ep.reqSchema) : ''}`);
}

export function needsAnalysis(ep) {
  return isAnalyzable(ep) && ep.ai?.analyzedHash !== analysisHash(ep);
}

function statusSummary(statuses) {
  return Object.entries(statuses || {}).map(([k, v]) => (v > 1 ? `${k}×${v}` : k)).join(',');
}

/**
 * One line per endpoint: "GET /api/items/{id} api 200×12 json auth:bearer src:network | res:{...} | req:{...}"
 * Schemas are depth/width limited; examples only when asked.
 */
export function endpointLine(ep, { maxDepth = 4, maxKeys = 25, examples = false, maxLen = 1400 } = {}) {
  const parts = [`${ep.method} ${ep.template}`, ep.category];
  const st = statusSummary(ep.statuses);
  if (st) parts.push(st);
  const ct = (ep.contentTypes || []).map((c) => c.replace(/^application\//, '').replace(/^text\//, '')).join(',');
  if (ct) parts.push(ct);
  if (ep.auth?.length) parts.push('auth:' + ep.auth.join(','));
  if (ep.sources?.length && !(ep.sources.length === 1 && ep.sources[0] === 'network')) parts.push('src:' + ep.sources.join(','));
  if (ep.thirdParty) parts.push('3rd');
  let line = parts.join(' ');
  if (ep.reqSchema) line += ' | req:' + sketch(ep.reqSchema, { maxDepth: 3, maxKeys: 20, examples });
  if (ep.schema) line += ' | res:' + sketch(ep.schema, { maxDepth, maxKeys, examples });
  if (ep.ws?.messages) {
    // WebSocket: the busiest message types with their shapes stand in for a response schema
    const msgs = Object.values(ep.ws.messages).sort((a, b) => b.count - a.count).slice(0, 8)
      .map((m) => `${m.dir} ${m.type}×${m.count}${m.schema ? sketch(m.schema, { maxDepth: 2, maxKeys: 12 }) : ''}`);
    line += ` | ws(${(ep.ws.protos || []).join(',')}): ${msgs.join('; ')}`;
  }
  return truncate(line, maxLen);
}

/** Greedy packing of lines into batches under a token budget. */
export function packBatches(items, toLine, budgetTokens = 3500) {
  const batches = [];
  let cur = [];
  let used = 0;
  for (const item of items) {
    const line = toLine(item);
    const t = estimateTokens(line) + 4;
    if (cur.length && used + t > budgetTokens) { batches.push(cur); cur = []; used = 0; }
    cur.push({ item, line });
    used += t;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/** Group key for hierarchical summaries: host (if 3rd-party) + first two path segments. */
export function groupKey(ep) {
  const t = ep.template.replace(/^https?:\/\/[^/]+/, (m) => m + ' ');
  const [host, path] = t.includes(' ') ? t.split(' ') : ['', t];
  const segs = path.split(/[?#]/)[0].split('/').filter(Boolean).slice(0, 2);
  return (host ? host + ' ' : '') + '/' + segs.join('/');
}

/** Compact, roll-up description of the whole site: no per-asset noise. */
export function siteDigest(site, endpoints = [], pages = []) {
  const L = [`SITE ${site.origin} · ${site.requestCount} requests · ${endpoints.length} endpoints`];
  const tech = Object.entries(site.tech || {}).map(([n, t]) => `${n}(${t.kind})`);
  if (tech.length) L.push('TECH ' + tech.join(', '));
  const cats = Object.entries(site.categories || {}).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}:${n}`);
  if (cats.length) L.push('MIX ' + cats.join(' '));
  const hosts = Object.entries(site.hosts || {}).sort((a, b) => b[1].count - a[1].count);
  const first = hosts.filter(([, v]) => !v.thirdParty).slice(0, 8).map(([h, v]) => `${h}(${v.count})`);
  const third = hosts.filter(([, v]) => v.thirdParty).slice(0, 15).map(([h, v]) => `${h}(${v.count})`);
  if (first.length) L.push('1P-HOSTS ' + first.join(' '));
  if (third.length) L.push('3P-HOSTS ' + third.join(' ') + (hosts.length > 23 ? ' …' : ''));
  const assets = Object.entries(site.assets || {}).map(([c, a]) => `${c}:${a.count}/${formatBytes(a.bytes)}`);
  if (assets.length) L.push('ASSETS ' + assets.join(' '));
  if (site.cookies?.length) L.push('COOKIES ' + site.cookies.slice(0, 25).join(','));
  const sec = Object.entries(site.securityHeaders || {}).filter(([, v]) => !v).map(([k]) => k);
  if (sec.length) L.push('MISSING-HEADERS ' + sec.join(','));
  const feeds = [...new Set(pages.flatMap((p) => (p.feeds || []).map((f) => f.href)))].slice(0, 10);
  if (feeds.length) L.push('FEEDS ' + feeds.join(' '));
  const pageTpls = [...new Set(pages.map((p) => p.template))].slice(0, 30);
  if (pageTpls.length) L.push('PAGES ' + pageTpls.join(' '));
  const forms = pages.flatMap((p) => (p.forms || []).map((f) => `${f.method} ${truncate(f.action, 80)} [${f.fields.map((x) => x.name + (x.hidden ? '*h' : '')).slice(0, 12).join(',')}]`));
  if (forms.length) L.push('FORMS ' + [...new Set(forms)].slice(0, 10).join(' ; '));
  return L.join('\n');
}

/** "GET /api/x — purpose" short lines for the synthesis prompt (uses AI results, no schemas). */
export function summaryLine(ep) {
  const p = ep.ai?.purpose ? ' — ' + truncate(ep.ai.purpose, 140) : '';
  return `${ep.method} ${ep.template} [${ep.category}]${p}`;
}

// ---- tiny BM25 for "Ask the KB" retrieval -------------------------------------------
const tokenize = (s) => (s || '').toLowerCase().replace(/[{}[\]()/.,:;?#=&|"'`_-]+/g, ' ').split(/\s+/).filter((w) => w.length > 1);

export function docText(ep) {
  return [ep.method, ep.template, ep.category, ep.ai?.purpose, ep.ai?.ui_feature, (ep.ai?.entities || []).join(' '),
    ep.schema ? keyPaths(ep.schema, '', [], 200).join(' ') : '', ep.reqSchema ? keyPaths(ep.reqSchema, '', [], 60).join(' ') : ''].join(' ');
}

export function rank(query, docs, k = 12) {
  const q = tokenize(query);
  if (!q.length) return docs.slice(0, k).map((d) => ({ doc: d, score: 0 }));
  const toks = docs.map((d) => tokenize(d.text));
  const N = docs.length;
  const avg = toks.reduce((n, t) => n + t.length, 0) / Math.max(N, 1) || 1;
  const df = new Map();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) || 0) + 1);
  const scored = docs.map((d, i) => {
    const tf = new Map();
    for (const w of toks[i]) tf.set(w, (tf.get(w) || 0) + 1);
    let s = 0;
    for (const w of q) {
      const f = tf.get(w) || 0;
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(w) || 0) + 0.5) / ((df.get(w) || 0) + 0.5));
      s += idf * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (toks[i].length / avg))));
    }
    return { doc: d, score: s };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, k);
}
