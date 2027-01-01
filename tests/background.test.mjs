// Regression tests for the background modules, run on a fake IndexedDB and a mocked browser.*.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';

// the background's long timers (sweeps, history) must not keep the test process alive
const { setInterval: every, setTimeout: later } = globalThis;
globalThis.setInterval = (...a) => every(...a).unref();
globalThis.setTimeout = (fn, ms, ...a) => { const t = later(fn, ms, ...a); return ms > 5000 ? t.unref() : t; };

const ev = () => { const fns = []; return { addListener: (f) => fns.push(f), removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); }, fns, fire: (...a) => fns.map((f) => f(...a)) }; };
const store = {};
const changed = ev();
const filters = new Map();
let cookieQueries = [];
globalThis.browser = {
  storage: { local: {
    get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}),
    set: async (o) => { for (const [k, v] of Object.entries(o)) { const old = store[k]; store[k] = structuredClone(v); changed.fire({ [k]: { oldValue: old, newValue: v } }, 'local'); } },
  }, onChanged: changed },
  runtime: { onMessage: ev(), sendMessage: async () => {}, getURL: (p) => 'moz-extension://x/' + p },
  tabs: { query: async () => [], onActivated: ev(), onUpdated: ev(), onRemoved: ev(), sendMessage: async () => {} },
  cookies: { getAll: async (q) => { cookieQueries.push(q); return []; }, onChanged: ev() },
  permissions: { contains: async () => false },
  webRequest: { onBeforeRequest: ev(), onSendHeaders: ev(), onHeadersReceived: ev(), onBeforeRedirect: ev(), onCompleted: ev(), onErrorOccurred: ev(),
    filterResponseData: (id) => { const f = { write() {}, close() {}, disconnect() {} }; filters.set(id, f); return f; } },
};
const kb = await import('../background/kb.js');
const pipeline = await import('../background/pipeline.js');
const capture = await import('../background/capture.js');
const discover = await import('../background/discover.js');
const history = await import('../background/history.js');
const websocket = await import('../background/websocket.js');
const { saveSettings } = await import('../background/settings.js');
const wr = browser.webRequest;
const rec = (origin, path, extra = {}) => ({ origin, topHost: new URL(origin).hostname, pageUrl: origin + '/', url: origin + path, method: 'GET', type: 'xmlhttprequest', status: 200, contentType: 'application/json', ts: Date.now(), redirects: [], ...extra });
const now = () => performance.timeOrigin + performance.now();

test('requests arriving together after a restart do not wipe the saved site', async () => {
  const origin = 'https://saved.example';
  await kb.put('sites', { origin, firstSeen: 1, lastSeen: 2, requestCount: 500, hosts: {}, tech: { Old: { kind: 'cms' } }, assets: {}, categories: {}, cookies: [], securityHeaders: {}, usage: {} });
  const id = pipeline.endpointId(origin, 'GET', '/api/a');
  await kb.put('endpoints', { id, origin, method: 'GET', template: '/api/a', category: 'api', hits: 40, statuses: {}, contentTypes: [], examples: [], sources: ['network'], auth: [], reqHeaderNames: [], pages: [], schema: null, schemaHash: '' });
  await Promise.all([pipeline.ingest(rec(origin, '/api/a')), pipeline.ingest(rec(origin, '/api/a')), pipeline.ingest(rec(origin, '/api/b'))]);
  await pipeline.flush();
  const site = await kb.get('sites', origin);
  assert.equal(site.requestCount, 503);
  assert.ok(site.tech.Old);
  assert.equal((await kb.get('endpoints', id)).hits, 42);
});

test('deleting a site also drops what was waiting to be written', async () => {
  const origin = 'https://wiped.example';
  await pipeline.ingest(rec(origin, '/api/a', { body: '{"a":1}' }));
  await kb.wipeSite(origin);
  pipeline.forget(origin);
  await pipeline.flush();
  assert.equal(await kb.get('sites', origin), undefined);
  assert.equal(await kb.countByIndex('requests', 'origin', origin), 0);
  assert.equal(await kb.countByIndex('samples', 'origin', origin), 0);
  await history.checkpoint({ origin }); // a timer armed before the wipe
  await pipeline.flush();
  assert.equal(await kb.get('sites', origin), undefined);
});

test('importing the same file twice does not duplicate rows', async () => {
  const origin = 'https://import.example';
  await pipeline.ingest(rec(origin, '/api/a', { body: '{"a":1}' }));
  await pipeline.flush();
  const data = await kb.exportSite(origin);
  await kb.importSite(data);
  await kb.importSite(data);
  assert.equal(await kb.countByIndex('requests', 'origin', origin), 1);
  assert.equal(await kb.countByIndex('samples', 'origin', origin), 1);
  await assert.rejects(kb.importSite({ format: 'sitelore-kb', site: { origin: 'javascript:1' } }), /valid site/);
});

test('typed passwords are never stored; sensitive values are masked in exports', async () => {
  const origin = 'https://login.example';
  await pipeline.ingest(rec(origin, '/api/login', { method: 'POST', requestBody: '{"user":"ada","password":"hunter2-x"}', body: '{"access_token":"tok_live_abcdefgh","name":"Ada"}' }));
  await pipeline.ingest(rec(origin, '/form', { method: 'POST', requestBody: 'user=ada&passwd=hunter2-y', body: '{"ok":true}' }));
  await pipeline.flush();
  const raw = JSON.stringify([await kb.byIndex('samples', 'origin', origin), await kb.byIndex('endpoints', 'origin', origin)]);
  assert.doesNotMatch(raw, /hunter2/);
  assert.match(raw, /ada/);
  const exp = JSON.stringify(await kb.exportSite(origin));
  assert.doesNotMatch(exp, /tok_live_abcdefgh/);
  assert.match(exp, /access_token/);
  assert.match(exp, /Ada/);
});

const records = [];
capture.startCapture({ onRecord: (r) => records.push(r) });
await saveSettings({ enabledSites: ['https://site.example'] });
const begin = (o) => wr.onBeforeRequest.fire({ tabId: 1, frameId: 0, method: 'GET', type: 'xmlhttprequest', timeStamp: now(), ...o });

test('a download from another host does not redirect later requests to the wrong site', () => {
  records.length = 0;
  begin({ requestId: 'd1', type: 'main_frame', url: 'https://site.example/' });
  begin({ requestId: 'd2', type: 'main_frame', url: 'https://files.other.example/big.zip' }); // the page stays open
  begin({ requestId: 'd3', url: 'https://site.example/api/x', documentUrl: 'https://site.example/' });
  wr.onHeadersReceived.fire({ requestId: 'd3', statusCode: 204, responseHeaders: [] });
  wr.onCompleted.fire({ requestId: 'd3', statusCode: 204, timeStamp: now(), url: 'https://site.example/api/x' });
  assert.equal(records.length, 1);
  assert.equal(records[0].origin, 'https://site.example');
});

test('a page load stores its complete security headers for the report', async () => {
  records.length = 0;
  const csp = `default-src 'self'; img-src ${'https://img.example '.repeat(40)}`;
  begin({ requestId: 'h1', type: 'main_frame', url: 'https://site.example/' });
  wr.onHeadersReceived.fire({ requestId: 'h1', statusCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }, { name: 'Content-Security-Policy', value: csp }, { name: 'X-Frame-Options', value: 'DENY' }, { name: 'X-Frame-Options', value: 'SAMEORIGIN' }] });
  wr.onCompleted.fire({ requestId: 'h1', statusCode: 200, timeStamp: now(), url: 'https://site.example/' });
  await pipeline.ingest(records[0]);
  const site = await pipeline.getSite('https://site.example');
  assert.deepEqual(site.headerCheck.headers, { 'content-security-policy': [csp], 'x-frame-options': ['DENY', 'SAMEORIGIN'] });
  assert.equal(site.headerCheck.url, 'https://site.example/');
});

test('an Authorization header that is only a token leaves no trace of it', () => {
  records.length = 0;
  for (const [id, value] of [['t1', 'SeCrEtToKeN123'], ['t2', 'Bearer SeCrEtToKeN123'], ['t3', '  ']]) {
    begin({ requestId: id, type: 'main_frame', url: 'https://site.example/' });
    wr.onSendHeaders.fire({ requestId: id, requestHeaders: [{ name: 'Authorization', value }] });
    wr.onCompleted.fire({ requestId: id, statusCode: 200, timeStamp: now(), url: 'https://site.example/' });
  }
  assert.deepEqual(records.map((r) => r.auth), [['authorization'], ['bearer'], ['authorization']]);
  assert.ok(!/secrettoken/i.test(JSON.stringify(records)));
});

test('every redirect hop is recorded and the chain is kept', () => {
  records.length = 0;
  const doc = { documentUrl: 'https://site.example/' };
  begin({ requestId: 'r1', url: 'https://site.example/go', ...doc });
  wr.onHeadersReceived.fire({ requestId: 'r1', statusCode: 302, responseHeaders: [] });
  wr.onBeforeRedirect.fire({ requestId: 'r1', url: 'https://site.example/go', redirectUrl: 'https://a.example/', statusCode: 302, timeStamp: now() });
  begin({ requestId: 'r1', url: 'https://a.example/', ...doc });
  wr.onHeadersReceived.fire({ requestId: 'r1', statusCode: 204, responseHeaders: [] });
  wr.onCompleted.fire({ requestId: 'r1', statusCode: 204, timeStamp: now(), url: 'https://a.example/' });
  assert.deepEqual(records.map((r) => [r.url, r.status, r.redirects.length]), [['https://site.example/go', 302, 1], ['https://a.example/', 204, 1]]);
});

test('streams that stay open are recorded instead of being forgotten', () => {
  records.length = 0;
  begin({ requestId: 's1', url: 'https://site.example/events', documentUrl: 'https://site.example/', timeStamp: now() - 200000 });
  wr.onHeadersReceived.fire({ requestId: 's1', statusCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/event-stream' }] });
  capture.sweepPending();
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 200);
});

test('nothing listens to the browser\'s traffic while no site is captured', async () => {
  const events = ['onBeforeRequest', 'onSendHeaders', 'onHeadersReceived', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred'];
  const counts = () => [...new Set(events.map((e) => wr[e].fns.length))];
  assert.deepEqual(counts(), [1]);
  records.length = 0;
  begin({ requestId: 'i1', url: 'https://site.example/api/slow', documentUrl: 'https://site.example/' });
  await saveSettings({ enabledSites: [] });
  await capture.syncCapture();
  assert.deepEqual(counts(), [0]);
  await saveSettings({ enabledSites: ['https://site.example'] });
  await capture.syncCapture();
  await capture.syncCapture(); // never registered twice
  assert.deepEqual(counts(), [1]);
  wr.onCompleted.fire({ requestId: 'i1', statusCode: 200, timeStamp: now(), url: 'https://site.example/api/slow' });
  assert.equal(records.length, 0); // cut off half-way: dropped, not recorded with parts missing
  begin({ requestId: 'i2', url: 'https://site.example/api/y', documentUrl: 'https://site.example/' });
  wr.onHeadersReceived.fire({ requestId: 'i2', statusCode: 204, responseHeaders: [] });
  wr.onCompleted.fire({ requestId: 'i2', statusCode: 204, timeStamp: now(), url: 'https://site.example/api/y' });
  assert.equal(records.length, 1);
});

const withFetch = async (fn, run) => { const real = globalThis.fetch; globalThis.fetch = fn; try { return await run(); } finally { globalThis.fetch = real; } };
const reply = (body, type, status = 200, url = '') => { const r = new Response(body, { status, headers: { 'content-type': type } }); Object.defineProperty(r, 'url', { value: url }); return r; };

test('scanning twice keeps the findings of the first scan', async () => {
  const origin = 'https://scan.example';
  await kb.put('pages', { url: origin + '/', origin, template: '/', scripts: [origin + '/app.js'] });
  const js = 'fetch("/api/admin/export");\n//# sourceMappingURL=http://[bad';
  await withFetch(async (u) => (String(u).endsWith('app.js') ? reply(js, 'application/javascript', 200, u) : reply('', 'text/plain', 404, u)), async () => {
    const a = await discover.scanJS({ origin });
    const b = await discover.scanJS({ origin });
    assert.ok(a.findings >= 1);
    assert.equal(b.findings, a.findings);
  });
});

test('probing stores only paths that exist, and is not fooled by catch-all pages', async () => {
  const origin = 'https://spa.example';
  await saveSettings({ activeProbing: true, probeDelayMs: 0 });
  await withFetch(async (u) => (String(u).endsWith('/openapi.json') ? reply('{"openapi":"3.0.0"}', 'application/json', 200, u)
    : String(u).endsWith('/api-docs') ? reply('no', 'text/html', 404, u) : reply('<html><title>App</title></html>', 'text/html', 200, u)), async () => {
    const r = await discover.probe({ origin });
    assert.equal(r.hits, 1);
  });
  const eps = (await kb.byIndex('endpoints', 'origin', origin)).map((e) => e.template);
  assert.deepEqual(eps, ['/openapi.json']);
});

test('technologies are not listed twice when only the case differs', async () => {
  const origin = 'https://tech.example';
  const site = await pipeline.getSite(origin);
  site.tech.Nginx = { kind: 'Web servers' };
  await pipeline.ingest(rec(origin, '/api/a', { resHeaders: { server: 'nginx' } }));
  assert.deepEqual(Object.keys(site.tech), ['Nginx']);
});

test('frames dropped by the rate limit are counted once', async () => {
  const origin = 'https://site.example';
  const sender = { tab: { id: 5, url: origin + '/' }, frameId: 0 };
  await websocket.handleFrames({ sockets: [{ s: 'a', url: 'wss://site.example/live' }], frames: [{ s: 'a', dir: 'in', ts: 1, size: 9, dropped: true }, { s: 'a', dir: 'in', ts: 2, size: 5, dropped: true }], sender });
  const ep = (await pipeline.allEndpoints(origin)).find((e) => e.category === 'websocket');
  assert.equal(ep.ws.in, 2);
  assert.equal(ep.ws.bytesIn, 14);
  assert.equal(ep.ws.dropped, 2);
  assert.deepEqual(Object.keys(ep.ws.messages), []);
});

test('a site that never goes quiet still gets history snapshots', () => {
  const t0 = 1_000_000;
  assert.equal(history.nextWait({ now: t0, armedAt: t0, lastRun: 0 }), 45000);
  assert.ok(history.nextWait({ now: t0 + 595000, armedAt: t0, lastRun: 0 }) <= 5000);
});

test('only the newest samples of an endpoint are kept, within one batch and across batches', async () => {
  const sample = (endpointId, n) => ({ endpointId, origin: 'https://samples.example', ts: n, body: String(n) });
  const kept = async (id) => (await kb.byIndex('samples', 'endpointId', id)).map((s) => s.ts);
  await kb.addSamples([1, 2, 3, 4, 5].map((n) => sample('smpA', n)).concat(sample('smpB', 1)));
  assert.deepEqual([await kept('smpA'), await kept('smpB')], [[3, 4, 5], [1]]);
  await kb.addSamples([sample('smpA', 6), sample('smpB', 2)]);
  assert.deepEqual([await kept('smpA'), await kept('smpB')], [[4, 5, 6], [1, 2]]);
  await kb.addSamples([]);
  assert.deepEqual(await kept('smpA'), [4, 5, 6]);
});

test('private windows are never recorded', async () => {
  const origin = 'https://private.example';
  await saveSettings({ enabledSites: [origin], captureAll: false });
  const seen = [];
  capture.startCapture({ onRecord: (r) => seen.push(r.url) });
  await capture.syncCapture();
  for (const [requestId, incognito] of [['p1', true], ['p2', false]]) {
    const d = { requestId, tabId: 9, url: `${origin}/${requestId}`, method: 'GET', type: 'main_frame', timeStamp: now(), incognito };
    wr.onBeforeRequest.fire(d);
    wr.onSendHeaders.fire({ ...d, requestHeaders: [] });
    wr.onHeadersReceived.fire({ ...d, statusCode: 204, responseHeaders: [] });
    wr.onCompleted.fire({ ...d, statusCode: 204 });
  }
  assert.deepEqual(seen, [`${origin}/p2`]);
});

test('deleting a site deletes the AI answers about it', async () => {
  await kb.put('llmcache', { key: 'mine', origin: 'https://ai.example', value: {} });
  await kb.put('llmcache', { key: 'other', origin: 'https://ai2.example', value: {} });
  await kb.put('llmcache', { key: 'old', value: {} }); // cached before answers were tied to a site
  await kb.wipeSite('https://ai.example');
  assert.deepEqual((await kb.all('llmcache')).map((r) => r.key), ['other']);
});

test('secrets in web addresses are masked when recording and in every part of an export', async () => {
  const origin = 'https://export.example';
  const secret = 'hunter2secret';
  const url = `${origin}/api/a?token=${secret}&page=2`;
  await pipeline.ingest(rec(origin, `/wp-json/a?token=${secret}&page=2`, { resHeaders: { 'x-powered-by': 'PHP/8.1' }, body: '{"id":1}' }));
  await pipeline.flush();
  const saved = await kb.get('sites', origin);
  assert.ok(Object.keys(saved.tech).length);
  assert.ok(!JSON.stringify(saved).includes(secret));
  // what earlier versions stored
  await kb.put('sites', { ...saved, tech: { PHP: { evidence: `GET ${url}` } }, sketchy: { net: { a: { sample: url } } } });
  await kb.put('findings', { id: 'x1', origin, evidence: `http://203.0.113.5/p?access_key=${secret} · ${url}` });
  await kb.put('pages', { url: origin + '/', origin, scripts: [url], feeds: [{ href: url }] });
  await kb.put('history', { origin, ts: 1, changes: [{ detail: `/a.js?key=${secret}` }] });
  await kb.put('meta', { key: `graphql:${origin}`, origin, url, hash: 'a'.repeat(64) });
  const out = await kb.exportSite(origin);
  assert.ok(!JSON.stringify(out).includes(secret), JSON.stringify(out).match(/.{60}hunter2secret/)?.[0]);
  assert.match(out.site.tech.PHP.evidence, /token=REDACTED&page=2/);
  assert.equal(out.graphql.hash, 'a'.repeat(64)); // identifies a persisted query, not a secret
});

test('a JSON field called "constructor" does not cost the request', async () => {
  const origin = 'https://names.example';
  await pipeline.ingest(rec(origin, '/api/x', { body: '[{"a":1},{"constructor":"x","toString":1}]' }));
  await pipeline.flush();
  assert.equal(await kb.countByIndex('requests', 'origin', origin), 1);
  const [ep] = await pipeline.allEndpoints(origin);
  assert.deepEqual(Object.keys(ep.schema.items.props).sort(), ['a', 'constructor', 'toString']);
});

/** Run `fn` while every write to `stores` (all by default) fails as if the disk were full. */
async function diskFull(fn, stores) {
  const real = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (names, mode) {
    if (mode === 'readwrite' && (!stores || stores.some((s) => [names].flat().includes(s)))) throw new DOMException('full', 'QuotaExceededError');
    return real.call(this, names, mode);
  };
  const { error } = console;
  console.error = () => {};
  try { return await fn(); } finally { IDBDatabase.prototype.transaction = real; console.error = error; }
}

test('a failed write is kept and tried again, without storing anything twice', async () => {
  const origin = 'https://full.example';
  await pipeline.ingest(rec(origin, '/api/a', { body: '{"a":1}' }));
  await diskFull(() => pipeline.flush(), ['requests', 'sites']);
  assert.equal(pipeline.lastSaveError(), 'the disk is full');
  assert.equal(await kb.countByIndex('samples', 'origin', origin), 1);
  assert.equal(await kb.countByIndex('requests', 'origin', origin), 0);
  await pipeline.ingest(rec(origin, '/api/b'));
  await pipeline.flush();
  assert.equal(pipeline.lastSaveError(), null);
  assert.deepEqual((await kb.byIndex('requests', 'origin', origin)).map((r) => new URL(r.url).pathname), ['/api/a', '/api/b']);
  assert.equal(await kb.countByIndex('samples', 'origin', origin), 1);
  assert.equal((await kb.get('sites', origin)).requestCount, 2);
});

test('an import that fails leaves the stored site untouched', async () => {
  const origin = 'https://keep.example';
  await pipeline.ingest(rec(origin, '/api/a'));
  await pipeline.flush();
  const file = await kb.exportSite(origin);
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) { if (this.name === 'history') throw new DOMException('full', 'QuotaExceededError'); return put.apply(this, a); };
  try { await assert.rejects(kb.importSite({ ...file, requests: [], history: [{ ts: 1, changes: [] }] }), /full/); } finally { IDBObjectStore.prototype.put = put; }
  assert.equal(await kb.countByIndex('requests', 'origin', origin), 1);
  assert.ok(await kb.get('sites', origin));
  await kb.importSite(file);
  assert.equal(await kb.countByIndex('requests', 'origin', origin), 1);
});

test('a technology the site stopped using is forgotten, once every page it was on has loaded twice without it', async () => {
  const tech = await import('../background/tech.js');
  const origin = 'https://drop.example';
  await kb.put('meta', { key: 'techdb', fetchedAt: Date.now(), base: 'x', categories: { 59: { name: 'JavaScript libraries' } }, technologies: { jQuery: { cats: [59], js: { 'jQuery.fn.jquery': '([\\d.]+)\\;version:\\1' }, scriptSrc: ['jquery.*\\.js'] } } });
  await saveSettings({ enabledSites: [origin], techDetect: true });
  const site = await pipeline.getSite(origin);
  site.tech.Homemade = { kind: 'x' }; // not from the rules: stays
  const load = async (path, jquery) => {
    tech.onRequest(site, { type: 'main_frame', docHeaders: {}, url: origin + path }, { thirdParty: false, host: 'drop.example' });
    if (jquery) tech.onRequest(site, { type: 'script', url: origin + '/jquery.min.js', pageUrl: origin + path }, { thirdParty: false, host: 'drop.example' });
    await tech.handlePageTech({ probe: { url: origin + path, js: jquery ? { 'jQuery.fn.jquery': '3.4.1' } : {} }, sender: { tab: { url: origin + path } } });
    return !!site.tech.jQuery;
  };
  assert.equal(await load('/', true), true);
  assert.equal(site.tech.jQuery.version, '3.4.1');
  assert.equal(await load('/about', false), true); // a page that never had it says nothing
  assert.equal(await load('/', false), true); // one miss can be a slow page
  assert.equal(await load('/', true), true);
  assert.equal(await load('/', false), true);
  assert.equal(await load('/', false), false);
  assert.ok(site.tech.Homemade);
  tech.forget(origin);
});

test('requests carry the page load they belong to and what the speed section needs', async () => {
  await saveSettings({ enabledSites: ['https://site.example'] });
  await capture.syncCapture();
  capture.startCapture({ onRecord: (r) => records.push(r) }); // an earlier test took the records elsewhere
  records.length = 0;
  const origin = 'https://site.example';
  const t = now();
  const answer = (requestId, statusCode, headers = {}, at = t) => wr.onHeadersReceived.fire({ requestId, statusCode, timeStamp: at, responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })) });
  const done = (requestId, url, at) => wr.onCompleted.fire({ requestId, statusCode: 200, timeStamp: at, url });
  const file = (id, documentUrl, at) => { begin({ requestId: id, type: 'script', url: `${origin}/${id}.js`, documentUrl, timeStamp: at }); answer(id, 200, { 'Content-Type': 'text/javascript', Expires: '0', ETag: 'x' }, at + 5); done(id, `${origin}/${id}.js`, at + 9); return records.at(-1).load; };
  begin({ requestId: 'n1', type: 'main_frame', url: `${origin}/old`, timeStamp: t });
  answer('n1', 301);
  wr.onBeforeRedirect.fire({ requestId: 'n1', url: `${origin}/old`, redirectUrl: `${origin}/a`, statusCode: 301, timeStamp: t + 50 });
  begin({ requestId: 'n1', type: 'main_frame', url: `${origin}/a`, timeStamp: t + 50 });
  answer('n1', 200, { 'Content-Type': 'text/html', 'Content-Encoding': 'br' }, t + 90);
  const first = records[0].load;
  assert.equal(file('f1', `${origin}/a`, t + 100), first);
  done('n1', `${origin}/a`, t + 120);
  assert.equal(records.at(-1).load, first); // both hops are one load
  assert.equal(records.at(-1).wait, 40);
  // the next page has been asked for but has not answered: the old one is still there
  begin({ requestId: 'n2', type: 'main_frame', url: `${origin}/b`, timeStamp: t + 500 });
  assert.equal(file('f2', `${origin}/a`, t + 510), first);
  answer('n2', 200, { 'Content-Type': 'text/html' }, t + 600);
  const second = file('f3', `${origin}/b`, t + 610);
  assert.ok(second > first);
  assert.equal(file('f4', `${origin}/a`, t + 611), first); // a last signal from the page before
  begin({ requestId: 'n3', type: 'main_frame', url: `${origin}/file.zip`, timeStamp: t + 700 });
  answer('n3', 200, { 'Content-Disposition': 'attachment; filename=x' }, t + 710);
  assert.equal(file('f5', `${origin}/b`, t + 720), second); // a download leaves the page in place

  await pipeline.ingest({ ...records.at(-1), origin: 'https://speed.example' });
  await pipeline.ingest(rec('https://speed.example', '/api/x', { ts: undefined }));
  await pipeline.flush();
  const [bare, row] = await kb.recentRequests('https://speed.example', 5);
  assert.deepEqual([row.start, row.load, row.wait, row.encoding, row.cacheControl, row.expiresIn, row.validator], [Math.round(t + 720), second, 5, 'none', '', 0, 'etag']);
  assert.ok(!('start' in bare) && !('wait' in bare) && !('encoding' in bare));
});

test('a request that goes through the service worker of the page is recorded once, with its real answer', async () => {
  const origin = 'https://worker.example';
  const rows = [];
  capture.startCapture({ onRecord: (r) => { if (r.origin === origin) rows.push([r.url.slice(origin.length), r.status, r.contentLength, !!r.isHop, r.redirects.length]); } });
  await saveSettings({ enabledSites: [origin] });
  await capture.syncCapture();
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => timer(fn, ms === 3000 ? 5 : ms, ...a); // do not wait for a worker that answers itself
  const base = (id, path, o = {}) => ({ requestId: id, tabId: 7, url: origin + path, method: 'GET', type: 'xmlhttprequest', documentUrl: origin + '/', originUrl: origin + '/', timeStamp: now(), frameId: 0, ...o });
  const start = (d) => { wr.onBeforeRequest.fire(d); return d; };
  const toWorker = (d) => wr.onBeforeRedirect.fire({ ...d, statusCode: 0, redirectUrl: d.url });
  const answer = (d) => { wr.onSendHeaders.fire({ ...d, requestHeaders: [] }); wr.onHeadersReceived.fire({ ...d, statusCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Content-Length', value: '5' }] }); wr.onCompleted.fire({ ...d, statusCode: 200, fromCache: false }); };
  try {
    toWorker(start(base('w1', '/not-handled')));
    answer(start(base('w1', '/not-handled'))); // the worker had no use for it: the same id goes on
    toWorker(start(base('w2', '/passed-on')));
    answer(start(base('w3', '/passed-on', { tabId: -1 }))); // the worker asks itself, without a tab
    toWorker(start(base('w4', '/answered')));
    await new Promise((r) => timer(r, 60));
  } finally { globalThis.setTimeout = timer; }
  assert.deepEqual(rows, [['/not-handled', 200, 5, false, 0], ['/passed-on', 200, 5, false, 0], ['/answered', undefined, undefined, false, 0]]);
});
