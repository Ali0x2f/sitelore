// IndexedDB knowledge base. Every store is scoped by `origin` (the top-level site).
import { originOf } from '../lib/util.js';
import { redactExport } from '../lib/redact.js';

const DB_NAME = 'sitelore';
const DB_VERSION = 4;
export const WS_FRAME_CAP_PER_SITE = 5000;
export const REQUEST_CAP_PER_SITE = 20000;
export const SAMPLES_PER_ENDPOINT = 3;

let dbPromise;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (ev.oldVersion < 2) {
        // v2: cookies + localStorage + sessionStorage entries
        const st = db.createObjectStore('storage', { keyPath: 'id' });
        st.createIndex('origin', 'origin');
      }
      if (ev.oldVersion < 3) {
        // v3: site history (latest snapshot per site + change log) and a key/value store (tech fingerprint DB)
        db.createObjectStore('snapshots', { keyPath: 'origin' });
        const hi = db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
        hi.createIndex('origin', 'origin');
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (ev.oldVersion < 4) {
        // v4: recent WebSocket frames (message types and shapes live on the socket's endpoint)
        const w = db.createObjectStore('wsframes', { keyPath: 'id', autoIncrement: true });
        w.createIndex('origin', 'origin');
        w.createIndex('endpointId', 'endpointId');
      }
      if (ev.oldVersion >= 1) return;
      db.createObjectStore('sites', { keyPath: 'origin' });
      const r = db.createObjectStore('requests', { keyPath: 'id', autoIncrement: true });
      r.createIndex('origin', 'origin');
      const e = db.createObjectStore('endpoints', { keyPath: 'id' });
      e.createIndex('origin', 'origin');
      const s = db.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
      s.createIndex('endpointId', 'endpointId');
      s.createIndex('origin', 'origin');
      const p = db.createObjectStore('pages', { keyPath: 'url' });
      p.createIndex('origin', 'origin');
      const f = db.createObjectStore('findings', { keyPath: 'id' });
      f.createIndex('origin', 'origin');
      db.createObjectStore('chats', { keyPath: 'origin' });
      db.createObjectStore('llmcache', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

export async function get(store, key) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).get(key));
}

export async function put(store, value) {
  const db = await openDB();
  return wrap(db.transaction(store, 'readwrite').objectStore(store).put(value));
}

export async function putMany(store, values) {
  if (!values.length) return;
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const v of values) os.put(v);
  return done(tx);
}

export async function del(store, key) {
  const db = await openDB();
  return wrap(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}

export async function all(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAll());
}

export async function byIndex(store, index, value, limit) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(value, limit));
}

export async function countByIndex(store, index, value) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).index(index).count(value));
}

/** Newest-first page of requests for a site. */
export async function recentRequests(origin, limit = 500) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const out = [];
    const req = db.transaction('requests').objectStore('requests').index('origin')
      .openCursor(IDBKeyRange.only(origin), 'prev');
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || out.length >= limit) return resolve(out);
      out.push(cur.value);
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/** Ring buffer: drop the oldest rows of a site beyond the cap (requests by default). */
export async function pruneRequests(origin, cap = REQUEST_CAP_PER_SITE, store = 'requests') {
  const n = await countByIndex(store, 'origin', origin);
  if (n <= cap) return 0;
  let toDelete = n - cap;
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const req = tx.objectStore(store).index('origin').openCursor(IDBKeyRange.only(origin), 'next');
  req.onsuccess = () => {
    const cur = req.result;
    if (!cur || toDelete <= 0) return;
    cur.delete();
    toDelete--;
    cur.continue();
  };
  await done(tx);
  return n - cap;
}

/** Add samples (oldest first), keeping only the newest N per endpoint. Samples that would be dropped at
 *  once are never written, and stored ones are found by key, without reading their bodies. */
export async function addSamples(samples, cap = SAMPLES_PER_ENDPOINT) {
  if (!samples.length) return;
  const byEndpoint = new Map();
  for (const s of samples) byEndpoint.set(s.endpointId, [...(byEndpoint.get(s.endpointId) || []), s].slice(-cap));
  const db = await openDB();
  const tx = db.transaction('samples', 'readwrite');
  const os = tx.objectStore('samples');
  for (const [endpointId, fresh] of byEndpoint) {
    const req = os.index('endpointId').getAllKeys(endpointId); // in key order, so oldest first
    req.onsuccess = () => {
      for (const key of req.result.slice(0, Math.max(0, req.result.length + fresh.length - cap))) os.delete(key);
      for (const s of fresh) os.add(s);
    };
  }
  await done(tx);
}

/** Delete every record belonging to a site. */
export async function wipeSite(origin) {
  const db = await openDB();
  const stores = ['requests', 'endpoints', 'samples', 'pages', 'findings', 'storage', 'history', 'wsframes'];
  const tx = db.transaction([...stores, 'sites', 'chats', 'snapshots', 'meta', 'llmcache'], 'readwrite');
  // answers cached before 0.5.0 do not say which site they are about, so they all go
  tx.objectStore('llmcache').openCursor().onsuccess = ({ target: { result: cur } }) => {
    if (!cur) return;
    if (!cur.value.origin || cur.value.origin === origin) cur.delete();
    cur.continue();
  };
  for (const s of stores) {
    const req = tx.objectStore(s).index('origin').openKeyCursor(IDBKeyRange.only(origin));
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      tx.objectStore(s).delete(cur.primaryKey);
      cur.continue();
    };
  }
  tx.objectStore('sites').delete(origin);
  tx.objectStore('chats').delete(origin);
  tx.objectStore('snapshots').delete(origin);
  tx.objectStore('meta').delete(`graphql:${origin}`);
  return done(tx);
}

/** Full export of a site. API keys are never included (they live in storage.local).
 *  Cookie/storage values are masked unless includeStorageValues is true. */
export async function exportSite(origin, { includeStorageValues = false, mask = (v) => v } = {}) {
  const storage = (await byIndex('storage', 'origin', origin)).map((e) => (includeStorageValues ? e : { ...e, value: mask(e.value), jwt: e.jwt ? { ...e.jwt, claims: Object.fromEntries(Object.keys(e.jwt.claims || {}).map((k) => [k, '…'])) } : null }));
  const [site, endpoints, samples, pages, findings, requests, history, wsframes, graphql] = await Promise.all([
    get('sites', origin),
    byIndex('endpoints', 'origin', origin),
    byIndex('samples', 'origin', origin),
    byIndex('pages', 'origin', origin),
    byIndex('findings', 'origin', origin),
    recentRequests(origin, 5000),
    byIndex('history', 'origin', origin),
    byIndex('wsframes', 'origin', origin),
    get('meta', `graphql:${origin}`),
  ]);
  // bodies, examples and frames can carry tokens and personal data: masked in every export
  return redactExport({ format: 'sitelore-kb', version: 4, exportedAt: new Date().toISOString(), storageValuesMasked: !includeStorageValues, site, endpoints, samples, pages, findings, requests, storage, history, wsframes: wsframes.slice(-1000), graphql: graphql || null });
}

/** Import an export file. It replaces what is stored for that site, so importing twice adds nothing. */
export async function importSite(data) {
  if (data?.format !== 'sitelore-kb') throw new Error('This is not a SiteLore export file');
  const origin = data.site?.origin;
  if (!origin || originOf(origin) !== origin) throw new Error('The file does not name a valid site');
  // every row belongs to the imported site, whatever the file says
  const rows = (list, key) => (Array.isArray(list) ? list : []).filter((r) => r && typeof r === 'object' && (!key || typeof r[key] === 'string')).map((r) => ({ ...r, origin }));
  const fresh = (list) => rows(list).map(({ id, ...r }) => r);
  const chat = await get('chats', origin);
  await wipeSite(origin);
  await put('sites', { hosts: {}, tech: {}, assets: {}, categories: {}, cookies: [], securityHeaders: {}, usage: {}, requestCount: 0, firstSeen: Date.now(), lastSeen: Date.now(), ...data.site });
  await putMany('endpoints', rows(data.endpoints, 'id').map((e) => ({ hits: 0, statuses: {}, contentTypes: [], examples: [], sources: [], auth: [], reqHeaderNames: [], pages: [], ...e })));
  await putMany('samples', fresh(data.samples));
  await putMany('pages', rows(data.pages, 'url'));
  await putMany('findings', rows(data.findings, 'id'));
  await putMany('requests', fresh(data.requests).sort((a, b) => a.ts - b.ts)); // exported newest first; ids must grow with time
  await putMany('storage', rows(data.storage, 'id'));
  await putMany('history', fresh(data.history));
  await putMany('wsframes', fresh(data.wsframes));
  if (data.graphql?.key) await put('meta', { ...data.graphql, key: `graphql:${origin}`, origin });
  if (chat) await put('chats', chat);
  return origin;
}
