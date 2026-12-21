// IndexedDB knowledge base. Every store is scoped by `origin` (the top-level site).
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

/** Keep only the newest N samples of an endpoint. */
export async function addSample(sample, cap = SAMPLES_PER_ENDPOINT) {
  const existing = await byIndex('samples', 'endpointId', sample.endpointId);
  const db = await openDB();
  const tx = db.transaction('samples', 'readwrite');
  const os = tx.objectStore('samples');
  os.put(sample);
  existing.sort((a, b) => a.ts - b.ts);
  const excess = existing.length + 1 - cap;
  for (let i = 0; i < excess; i++) os.delete(existing[i].id);
  return done(tx);
}

/** Delete every record belonging to a site. */
export async function wipeSite(origin) {
  const db = await openDB();
  const stores = ['requests', 'endpoints', 'samples', 'pages', 'findings', 'storage', 'history', 'wsframes'];
  const tx = db.transaction([...stores, 'sites', 'chats', 'snapshots', 'meta'], 'readwrite');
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
export async function exportSite(origin, { includeStorageValues = false, mask = (v) => v, redact = (v) => v } = {}) {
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
  // WebSocket frames often carry auth messages: token-looking strings are masked in exports
  const frames = wsframes.slice(-1000).map((f) => ({ ...f, data: f.data == null ? f.data : redact(f.data) }));
  return { format: 'sitelore-kb', version: 4, exportedAt: new Date().toISOString(), storageValuesMasked: !includeStorageValues, site, endpoints, samples, pages, findings, requests, storage, history, wsframes: frames, graphql: graphql || null };
}

export async function importSite(data) {
  if (data?.format !== 'sitelore-kb') throw new Error('Not a Sitelore export');
  if (data.site) await put('sites', data.site);
  await putMany('endpoints', data.endpoints || []);
  await putMany('samples', (data.samples || []).map(({ id, ...s }) => s));
  await putMany('pages', data.pages || []);
  await putMany('findings', data.findings || []);
  await putMany('requests', (data.requests || []).map(({ id, ...r }) => r));
  await putMany('storage', data.storage || []);
  await putMany('history', (data.history || []).map(({ id, ...r }) => r));
  await putMany('wsframes', (data.wsframes || []).map(({ id, ...r }) => r));
  if (data.graphql?.key) await put('meta', data.graphql);
  return data.site?.origin;
}
