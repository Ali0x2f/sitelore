// IndexedDB knowledge base. Every store is scoped by `origin` (the top-level site).
import { originOf } from '../lib/util.js';
import { redactExport, authNames } from '../lib/redact.js';
import { usableGraphql, usableRows, usableSite } from '../lib/importrows.js';

const DB_NAME = 'sitelore';
const DB_VERSION = 5;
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
      if (ev.oldVersion >= 1 && ev.oldVersion < 5) {
        // v5: earlier versions could keep a login token where the kind of login belongs. Requests carry it too: there
        // can be too many of them to go through here, so cleanOldRequests does that while everything else goes on
        req.transaction.objectStore('endpoints').openCursor().onsuccess = (e) => {
          const cur = e.target.result;
          if (!cur) return;
          const auth = authNames(cur.value.auth);
          if (JSON.stringify(auth) !== JSON.stringify(cur.value.auth || [])) cur.update({ ...cur.value, auth });
          cur.continue();
        };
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

/** Remove the login tokens that versions before 0.6.0 kept with the requests, once, in small steps. */
export async function cleanOldRequests(step = 1000) {
  const db = await openDB();
  if (await get('meta', 'requestsCleaned')) return 0;
  let cleaned = 0;
  let range = null;
  for (;;) {
    const tx = db.transaction('requests', 'readwrite');
    const saved = done(tx);
    const os = tx.objectStore('requests');
    const rows = await wrap(os.getAll(range, step));
    for (const r of rows) {
      if (!r.auth?.length) continue;
      const auth = authNames(r.auth);
      if (JSON.stringify(auth) !== JSON.stringify(r.auth)) { os.put({ ...r, auth }); cleaned++; }
    }
    await saved;
    if (rows.length < step) break;
    range = IDBKeyRange.lowerBound(rows.at(-1).id, true);
  }
  await put('meta', { key: 'requestsCleaned', ts: Date.now() });
  return cleaned;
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

// every store that holds rows of a site, found by their `origin`
const ROWS = ['requests', 'endpoints', 'samples', 'pages', 'findings', 'storage', 'history', 'wsframes'];
const SITE_STORES = [...ROWS, 'sites', 'chats', 'snapshots', 'meta', 'llmcache'];

export async function wipeSite(origin) {
  const db = await openDB();
  const tx = db.transaction(SITE_STORES, 'readwrite');
  const saved = done(tx);
  wipeIn(tx, origin).catch(() => {}); // a failure ends the transaction, which rejects below
  return saved;
}

/** Walk a cursor to its end, handing each row to `remove`. Settles inside the transaction. */
const sweep = (req, remove) => new Promise((res, rej) => {
  req.onerror = () => rej(req.error);
  req.onsuccess = () => {
    const cur = req.result;
    if (!cur) { res(); return; }
    remove(cur);
    cur.continue();
  };
});

/** Delete a site within a transaction. Rows may be added to it once this has settled, not before:
 *  the cursors would delete those too. */
function wipeIn(tx, origin, { chats = true } = {}) {
  tx.objectStore('sites').delete(origin);
  if (chats) tx.objectStore('chats').delete(origin);
  tx.objectStore('snapshots').delete(origin);
  tx.objectStore('meta').delete(`graphql:${origin}`);
  return Promise.all([
    ...ROWS.map((s) => sweep(tx.objectStore(s).index('origin').openKeyCursor(IDBKeyRange.only(origin)), (cur) => tx.objectStore(s).delete(cur.primaryKey))),
    // answers cached before 0.5.0 do not say which site they are about, so they all go
    sweep(tx.objectStore('llmcache').openCursor(), (cur) => { if (!cur.value.origin || cur.value.origin === origin) cur.delete(); }),
  ]);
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

/** Import an export file. It replaces what is stored for that site, so importing twice adds nothing.
 *  One transaction: if anything fails, what was stored before is still there. */
export async function importSite(data) {
  if (data?.format !== 'sitelore-kb') throw new Error('This is not a SiteLore export file');
  const origin = data.site?.origin;
  if (!origin || originOf(origin) !== origin) throw new Error('The file does not name a valid site');
  const rows = (store) => usableRows(store, data[store], origin);
  const fresh = (store) => rows(store).map(({ id, ...r }) => r);
  const clean = (r) => (r.auth ? { ...r, auth: authNames(r.auth) } : r);
  const keyed = { endpoints: rows('endpoints').map(clean), pages: rows('pages'), findings: rows('findings'), storage: rows('storage') };
  const lists = {
    requests: fresh('requests').map(clean).sort((a, b) => a.ts - b.ts), // exported newest first; ids must grow with time
    history: fresh('history'),
  };
  const db = await openDB();
  const tx = db.transaction(SITE_STORES, 'readwrite');
  const saved = done(tx);
  try {
    await wipeIn(tx, origin, { chats: false });
    // what is still there belongs to another site: a file about one site never changes another
    for (const [store, list] of Object.entries(keyed)) {
      const os = tx.objectStore(store);
      const taken = new Set((await Promise.all(list.map((r) => wrap(os.getKey(r[os.keyPath]))))).filter((k) => k !== undefined));
      keyed[store] = list.filter((r) => !taken.has(r[os.keyPath]));
      for (const row of keyed[store]) os.put(row);
    }
    const known = new Set(keyed.endpoints.map((e) => e.id));
    for (const store of ['samples', 'wsframes']) lists[store] = fresh(store).filter((r) => known.has(r.endpointId));
    for (const [store, list] of Object.entries(lists)) for (const row of list) tx.objectStore(store).put(row);
    tx.objectStore('sites').put(usableSite(data.site));
    if (data.graphql?.key) tx.objectStore('meta').put({ ...usableGraphql(data.graphql), key: `graphql:${origin}`, origin });
  } catch (e) { saved.catch(() => {}); try { tx.abort(); } catch { /* it already ended */ } throw e; }
  await saved;
  return origin;
}
