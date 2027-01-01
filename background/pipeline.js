// Turns raw captured records into the knowledge base: classify → template → dedupe → schema.
// Writes are buffered and flushed in batches so heavy pages don't hammer IndexedDB.
import * as kb from './kb.js';
import { classify, fingerprint, NEVER_SENT, OLD_TECH_NAMES } from '../lib/classify.js';
import { templateUrl, graphqlOperation } from '../lib/template.js';
import { infer, merge, schemaHash } from '../lib/schema.js';
import { hash, safeUrl, transferSize, tryParseJSON, tryParseNDJSON, truncate } from '../lib/util.js';
import { redactUrl, scrubTyped } from '../lib/redact.js';
import { noteSecurity } from '../lib/security.js';
import { getSettings } from './settings.js';

const STATIC = new Set(['image', 'font', 'media', 'style']);
const SAMPLE_BODY_CAP = 16 * 1024;
const FLUSH_MS = 1500;
const RETRY_MS = 30000;      // after a failed write (disk full, for example)
const MAX_WAITING = 5000;    // rows kept in memory while writing fails; the oldest go first

const sites = new Map();      // origin -> site (cached)
const endpoints = new Map();  // endpointId -> endpoint (cached)
const loading = new Map();    // origin -> promise that settles once the stored records are in memory
const dirtySites = new Set();
const dirtyEndpoints = new Set();
let requestBuffer = [];
let sampleBuffer = [];
let flushTimer = null;
let saveError = null;
export const lastSaveError = () => saveError;
let insertsSincePrune = 0;
const listeners = new Set();
export const requestHooks = []; // fn(site, rawRecord, {category, thirdParty, host})
export const live = new Map(); // origin -> { total, byCategory:{}, endpoints, bodies }

export function onUpdate(fn) { listeners.add(fn); }
function notify(origin) { for (const fn of listeners) try { fn(origin); } catch { /* */ } }

export function endpointId(origin, method, template) {
  return 'e' + hash(`${origin} ${method} ${template}`);
}

/** Callers that arrive while the first load is running wait for it: creating a blank record in the
 *  meantime would overwrite the stored one. */
function ensureLoaded(origin) {
  if (!loading.has(origin)) loading.set(origin, load(origin).catch((e) => { loading.delete(origin); throw e; }));
  return loading.get(origin);
}

async function load(origin) {
  const [site, eps] = await Promise.all([kb.get('sites', origin), kb.byIndex('endpoints', 'origin', origin)]);
  if (site && !sites.has(origin)) {
    for (const [old, name] of Object.entries(OLD_TECH_NAMES)) if (site.tech?.[old]) { site.tech[name] ||= site.tech[old]; delete site.tech[old]; }
    sites.set(origin, site);
  }
  for (const e of eps) if (!endpoints.has(e.id)) endpoints.set(e.id, e);
  const l = liveOf(origin);
  l.endpoints = eps.length;
}

export function liveOf(origin) {
  if (!live.has(origin)) live.set(origin, { total: 0, byCategory: {}, endpoints: 0, bodies: 0 });
  return live.get(origin);
}

/** Is there a record for this site? (Never creates one.) */
export async function hasSite(origin) {
  if (!origin) return false;
  await ensureLoaded(origin);
  return sites.has(origin);
}

export async function getSite(origin) {
  await ensureLoaded(origin);
  if (!sites.has(origin)) {
    sites.set(origin, {
      origin, firstSeen: Date.now(), lastSeen: Date.now(), requestCount: 0,
      hosts: {}, tech: {}, assets: {}, categories: {}, cookies: [], securityHeaders: {},
      usage: { tokensIn: 0, tokensOut: 0, calls: 0 },
    });
    dirtySites.add(origin);
  }
  return sites.get(origin);
}

export function markSiteDirty(origin) { dirtySites.add(origin); scheduleFlush(); }
export function getCachedEndpoint(id) { return endpoints.get(id); }
export function putCachedEndpoint(ep) { endpoints.set(ep.id, ep); dirtyEndpoints.add(ep.id); scheduleFlush(); }

function addTech(site, list, evidence) {
  const known = new Set(Object.keys(site.tech).map((k) => k.toLowerCase()));
  for (const { name, kind } of list) {
    if (known.has(name.toLowerCase())) continue; // "nginx" when "Nginx" is already listed
    if (!site.tech[name]) { site.tech[name] = { kind, evidence: truncate(evidence, 120), first: Date.now() }; }
  }
}

function parseBody(text, contentType) {
  if (!text) return undefined;
  if (/ndjson|jsonl|event-stream/i.test(contentType || '')) {
    const lines = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    if (lines.length) { const arr = lines.map((l) => tryParseJSON(l)).filter((x) => x !== undefined); if (arr.length) return arr; }
    return tryParseNDJSON(text);
  }
  return tryParseJSON(text) ?? (text.includes('\n') ? tryParseNDJSON(text) : undefined);
}

/** Get or create an endpoint record; shared by network, inline, jsscan and probe sources. */
export async function upsertEndpoint({ origin, method, template, category, host, thirdParty, source, exampleUrl }) {
  await ensureLoaded(origin);
  const id = endpointId(origin, method, template);
  let ep = endpoints.get(id);
  if (!ep) {
    ep = {
      id, origin, method, template, category, host, thirdParty: !!thirdParty,
      hits: 0, statuses: {}, contentTypes: [], examples: [], sources: [], auth: [], reqHeaderNames: [],
      firstSeen: Date.now(), lastSeen: Date.now(), schema: null, schemaHash: '', reqSchema: null,
      pages: [], ai: null,
    };
    endpoints.set(id, ep);
    liveOf(origin).endpoints++;
  }
  if (source && !ep.sources.includes(source)) ep.sources.push(source);
  if (exampleUrl) {
    const ex = redactUrl(exampleUrl);
    if (!ep.examples.includes(ex) && ep.examples.length < 5) ep.examples.push(ex);
  }
  ep.lastSeen = Date.now();
  dirtyEndpoints.add(id);
  scheduleFlush();
  return ep;
}

/** Merge a JSON payload into an endpoint's schema and keep a small sample. */
export function absorbJSON(ep, json, { url, status, rawText, requestBody, requestType, truncated }) {
  const node = infer(json);
  ep.schema = merge(ep.schema, node);
  const h = schemaHash(ep.schema);
  if (h !== ep.schemaHash) { ep.schemaHash = h; ep.schemaChanged = Date.now(); }
  sampleBuffer.push({
    endpointId: ep.id, origin: ep.origin, url: redactUrl(url), ts: Date.now(), status,
    body: truncate(rawText ?? JSON.stringify(json), SAMPLE_BODY_CAP), truncated: !!truncated,
    requestBody: requestBody ? truncate(requestBody, 4096) : undefined, requestType: requestBody ? requestType : undefined,
  });
  liveOf(ep.origin).bodies++;
  dirtyEndpoints.add(ep.id);
  scheduleFlush();
}

/** Entry point for every finished network request. */
export async function ingest(rec) {
  if (rec.completed && !rec.error && !rec.isHop) rec.size = transferSize(rec);
  const settings = await getSettings();
  const origin = rec.origin;
  rec.requestBody = scrubTyped(rec.requestBody);
  const requestType = rec.requestBody && rec.reqContentType ? truncate(rec.reqContentType.replace(/;\s*boundary=.*$/i, ''), 120) : undefined;
  const site = await getSite(origin);
  const graphqlOp = /graphql|gql/i.test(rec.url) || /"query"\s*:/.test(rec.requestBody || '')
    ? graphqlOperation(rec.url, rec.requestBody) : null;
  const { category, thirdParty, host } = classify({
    url: rec.url, type: rec.type, method: rec.method, contentType: rec.contentType,
    topHost: rec.topHost, urlClassification: rec.urlClassification, graphqlOp,
  });

  // --- site-level aggregates -------------------------------------------------------
  site.lastSeen = Date.now();
  site.requestCount++;
  site.categories[category] = (site.categories[category] || 0) + 1;
  const hs = site.hosts[host] || (site.hosts[host] = { count: 0, bytes: 0, thirdParty, categories: {} });
  hs.count++;
  hs.bytes += rec.size || 0;
  const unsent = (rec.isHop && !rec.status) || (!rec.status && NEVER_SENT.test(rec.error || ''));
  if (unsent) hs.unsent = (hs.unsent || 0) + 1; // Firefox sent it on by itself, or nobody answered: this company was not told
  else if (rec.size == null && !rec.isHop && rec.status !== 204 && rec.status !== 304) hs.unsized = (hs.unsized || 0) + 1;
  hs.categories[category] = (hs.categories[category] || 0) + 1;
  if (rec.setCookies?.length && !thirdParty) {
    for (const c of rec.setCookies) if (!site.cookies.includes(c) && site.cookies.length < 100) site.cookies.push(c);
  }
  if (rec.type === 'main_frame' && rec.resHeaders && !rec.isHop && (!rec.status || rec.status < 300 || rec.status === 304)) {
    const sec = {};
    for (const k of ['content-security-policy', 'strict-transport-security', 'x-frame-options', 'access-control-allow-origin'])
      sec[k] = rec.resHeaders[k] ? truncate(rec.resHeaders[k], 200) : null;
    site.securityHeaders = sec;
  }
  noteSecurity(site, rec, thirdParty);
  const u = safeUrl(rec.url);
  // what another company's server runs on says nothing about this site: only which service it is counts
  addTech(site, fingerprint(thirdParty ? { url: rec.url, path: '/' } : { headers: rec.resHeaders || {}, url: rec.url, path: u?.pathname, cookies: rec.setCookies || [] }), `${rec.method} ${truncate(redactUrl(rec.url), 80)}`);
  dirtySites.add(origin);
  for (const hook of requestHooks) { try { hook(site, rec, { category, thirdParty, host }); } catch (e) { console.error('[sitelore] hook', e); } }

  const l = liveOf(origin);
  l.total++;
  l.byCategory[category] = (l.byCategory[category] || 0) + 1;

  // --- static assets: roll up only (token + storage friendly) ---------------------
  let ep = null;
  if (STATIC.has(category)) {
    const a = site.assets[category] || (site.assets[category] = { count: 0, bytes: 0, hosts: {} });
    a.count++;
    a.bytes += rec.size || 0;
    if (!unsent && rec.size == null && !rec.isHop && rec.status !== 304) a.unsized = (a.unsized || 0) + 1;
    a.hosts[host] = (a.hosts[host] || 0) + 1;
  } else {
    let template = templateUrl(rec.url, origin);
    if (graphqlOp) template += `#${graphqlOp}`;
    ep = await upsertEndpoint({ origin, method: rec.method, template, category, host, thirdParty, source: 'network', exampleUrl: rec.url });
    ep.hits++;
    if (rec.status) { ep.statuses[rec.status] = (ep.statuses[rec.status] || 0) + 1; ep.lastStatus = rec.status; }
    if (rec.error) { ep.statuses[rec.error] = (ep.statuses[rec.error] || 0) + 1; ep.lastStatus = rec.error; }
    const ct = (rec.contentType || '').split(';')[0];
    if (ct && !ep.contentTypes.includes(ct)) ep.contentTypes.push(ct);
    for (const a of rec.auth || []) if (!ep.auth.includes(a)) ep.auth.push(a);
    for (const n of rec.reqHeaderNames || []) if (!ep.reqHeaderNames.includes(n)) ep.reqHeaderNames.push(n);
    if (rec.pageUrl) {
      const page = templateUrl(rec.pageUrl, origin);
      if (!ep.pages.includes(page) && ep.pages.length < 10) ep.pages.push(page);
    }
    if (rec.requestBody) {
      const rj = tryParseJSON(rec.requestBody);
      const reqTypes = ep.reqTypes || (ep.reqTypes = []);
      const multipart = /^multipart\//.test(requestType || '') && [...rec.requestBody.matchAll(/form-data; name="([^"]*)"[^\r\n]*(?:\r\n[^\r\n]+)*\r\n\r\n([\s\S]*?)\r\n--/g)].map((m) => [m[1], m[2]]);
      if (rj !== undefined) {
        ep.reqSchema = merge(ep.reqSchema, infer(rj));
        if (!reqTypes.includes('application/json')) reqTypes.push('application/json');
      } else if (multipart?.length) {
        ep.reqSchema = merge(ep.reqSchema, infer(Object.fromEntries(multipart)));
        if (!reqTypes.includes('multipart/form-data')) reqTypes.push('multipart/form-data');
      } else if (/^[\w%.\-[\]]+=/.test(rec.requestBody)) {
        const form = Object.fromEntries(new URLSearchParams(rec.requestBody));
        ep.reqSchema = merge(ep.reqSchema, infer(form));
        if (!reqTypes.includes('application/x-www-form-urlencoded')) reqTypes.push('application/x-www-form-urlencoded');
      }
    }
    const keepBody = rec.body && (!thirdParty || settings.storeThirdPartyBodies);
    if (keepBody) {
      const json = parseBody(rec.body, rec.contentType);
      if (json !== undefined) {
        // a body that cannot be read as a shape must not cost the record of the request
        try { absorbJSON(ep, json, { url: rec.url, status: rec.status, rawText: rec.body, requestBody: rec.requestBody, requestType, truncated: rec.truncated }); } catch (e) { console.error('[sitelore] schema', e); }
      }
      else {
        // XML/feeds/plain text: keep a small raw sample only
        sampleBuffer.push({ endpointId: ep.id, origin, url: redactUrl(rec.url), ts: Date.now(), status: rec.status, body: truncate(rec.body, 8192), requestBody: rec.requestBody ? truncate(rec.requestBody, 4096) : undefined, requestType: rec.requestBody ? requestType : undefined });
      }
    }
  }

  requestBuffer.push({
    origin, ts: Date.now(), pageUrl: rec.pageUrl ? redactUrl(rec.pageUrl) : undefined,
    method: rec.method, url: redactUrl(rec.url), type: rec.type, category, host, thirdParty,
    status: rec.status, error: rec.error, size: rec.size, duration: rec.duration, fromCache: rec.fromCache,
    contentType: (rec.contentType || '').split(';')[0], initiator: rec.initiator ? redactUrl(rec.initiator) : undefined,
    redirects: rec.redirects?.length ? rec.redirects.map((r) => ({ to: redactUrl(r.to), status: r.status })) : undefined,
    endpointId: ep?.id, auth: rec.auth?.length ? rec.auth : undefined,
    ...speedFields(rec, category),
  });
  scheduleFlush();
}

/** What lib/speed.js needs beyond the basics. Only what is known, so rows stay small. */
function speedFields(rec, category) {
  const { encoding, cacheControl, expiresIn, validator } = rec.transfer || {};
  const file = STATIC.has(category) || category === 'script'; // only for these is keeping a copy a question
  const all = {
    start: Math.round(rec.ts), load: rec.load, forced: rec.forced, wait: rec.wait, hop: rec.isHop, encoding,
    ...(file ? { cacheControl, expiresIn, validator } : {}),
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined && !Number.isNaN(v)));
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flush, FLUSH_MS);
}

// One flush at a time, so a wipe can wait for the write that is under way.
let writing = Promise.resolve();
export function flush() {
  clearTimeout(flushTimer);
  flushTimer = null;
  writing = writing.then(write, write);
  return writing;
}

async function write() {
  const reqs = requestBuffer; requestBuffer = [];
  const samples = sampleBuffer; sampleBuffer = [];
  const eps = [...dirtyEndpoints].map((id) => endpoints.get(id)).filter(Boolean); dirtyEndpoints.clear();
  const ss = [...dirtySites].map((o) => sites.get(o)).filter(Boolean); dirtySites.clear();
  const touched = new Set([...reqs.map((r) => r.origin), ...eps.map((e) => e.origin), ...ss.map((s) => s.origin)]);
  // each store is one transaction, saved whole or not at all: what failed waits for the next try
  const parts = [
    [() => kb.putMany('requests', reqs), () => { requestBuffer = [...reqs, ...requestBuffer].slice(-MAX_WAITING); }],
    [() => kb.addSamples(samples), () => { sampleBuffer = [...samples, ...sampleBuffer].slice(-MAX_WAITING / 10); }],
    [() => kb.putMany('endpoints', eps), () => { for (const e of eps) dirtyEndpoints.add(e.id); }],
    [() => kb.putMany('sites', ss), () => { for (const s of ss) dirtySites.add(s.origin); }],
  ];
  const results = await Promise.allSettled(parts.map(([save]) => save()));
  saveError = null;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    console.error('[sitelore] flush failed', r.reason);
    saveError = r.reason?.name === 'QuotaExceededError' ? 'the disk is full' : String(r.reason?.message || r.reason || 'unknown error');
    if (r.reason?.name !== 'DataCloneError') parts[i][1](); // a row that can never be stored would block the rest forever
  });
  if (saveError) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, RETRY_MS); }
  try {
    insertsSincePrune += reqs.length;
    if (insertsSincePrune > 500) {
      insertsSincePrune = 0;
      for (const o of touched) await kb.pruneRequests(o);
    }
  } catch (e) {
    console.error('[sitelore] prune failed', e);
  }
  for (const o of touched) notify(o);
}

/** Drop everything held in memory for a site (before and after wipe/import), unwritten rows included. */
export function forget(origin) {
  requestBuffer = requestBuffer.filter((r) => r.origin !== origin);
  sampleBuffer = sampleBuffer.filter((s) => s.origin !== origin);
  dirtySites.delete(origin);
  loading.delete(origin);
  sites.delete(origin);
  live.delete(origin);
  for (const [id, e] of endpoints) if (e.origin === origin) { endpoints.delete(id); dirtyEndpoints.delete(id); }
}

export async function allEndpoints(origin) {
  await ensureLoaded(origin);
  return [...endpoints.values()].filter((e) => e.origin === origin);
}
