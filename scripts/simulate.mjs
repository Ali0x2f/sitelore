// End-to-end simulation of SiteLore's background page in Node: fake IndexedDB, mocked browser.*,
// synthetic webRequest traffic, content-script messages, then every dashboard handler.
// Run: npm install && npm run e2e   (the technology step downloads the webappanalyzer rules; offline it is skipped)
import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = pathToFileURL(path.resolve(process.argv[2] || '.')).href;
const ORIGIN = 'https://shop.test';
const TAB = { id: 7, url: ORIGIN + '/products' };
const sender = { tab: TAB };
const ev = () => { const fns = []; return { addListener: (f) => fns.push(f), removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); }, fns, fire: (...a) => fns.map((f) => f(...a)) }; };
const store = {};
const storageChanged = ev();
const filters = new Map();
const results = [];
const ok = (name, cond, extra = '') => { results.push([cond ? 'PASS' : 'FAIL', name, extra]); };

globalThis.browser = {
  storage: { local: {
    get: async (k) => (k == null ? { ...store } : typeof k === 'string' ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(Object.keys(k).map((x) => [x, store[x] ?? k[x]]))),
    set: async (o) => { for (const [k, v] of Object.entries(o)) { const old = store[k]; store[k] = structuredClone(v); storageChanged.fire({ [k]: { oldValue: old, newValue: v } }, 'local'); } },
  }, onChanged: storageChanged },
  runtime: { onMessage: ev(), sendMessage: async () => {}, getURL: (p) => 'moz-extension://x/' + p, openOptionsPage() {} },
  tabs: { query: async () => [TAB], onActivated: ev(), onUpdated: ev(), onRemoved: ev(), executeScript: async (id, o) => (browser._probe && o.code ? [browser._probe] : []), get: async (id) => (id === 77 ? { id: 77, url: 'https://blog.other.test/post/1', status: 'complete' } : { ...TAB, status: 'complete' }), sendMessage: async () => {}, create: async () => ({}) },
  browserAction: { setBadgeBackgroundColor() {}, setBadgeText() {} },
  contentScripts: { register: async (o) => { browser._registered.push(o); return { unregister: async () => { browser._registered.splice(browser._registered.indexOf(o), 1); } }; } },
  _registered: [],
  cookies: {
    getAll: async () => [
      { name: 'sid', value: 'a8f3k2j4h5g6f7d8s9a0', domain: 'shop.test', path: '/', httpOnly: false, secure: false, sameSite: 'no_restriction', session: true, hostOnly: true, storeId: '0' },
      { name: '_ga', value: 'GA1.1.12345.67890', domain: '.shop.test', path: '/', httpOnly: false, secure: true, sameSite: 'lax', expirationDate: Date.now() / 1000 + 400 * 86400, hostOnly: false, storeId: '0' },
    ],
    onChanged: ev(),
  },
  permissions: { contains: async () => false },
  webRequest: {
    onBeforeRequest: ev(), onSendHeaders: ev(), onHeadersReceived: ev(), onBeforeRedirect: ev(), onCompleted: ev(), onErrorOccurred: ev(), onBeforeSendHeaders: ev(),
    filterResponseData: (id) => { const f = { write() {}, close() {}, disconnect() {} }; filters.set(id, f); return f; },
  },
};

const t0 = Date.now();
await import(`${REPO}/background/main.js`);
const call = async (type, payload = {}, from = undefined) => {
  const [p] = browser.runtime.onMessage.fire({ type, ...payload }, from || {});
  const r = await p;
  if (r && r.error) throw new Error(`${type}: ${r.error}`);
  return r;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(50);

// ---- capture on
await call('toggleCapture', { origin: ORIGIN, on: true });
await sleep(150);
ok('content script registered only for the captured site', browser._registered.length === 1 && browser._registered[0].matches.join() === 'https://shop.test/*', JSON.stringify(browser._registered.map((r) => r.matches)));
ok('runtime watcher not registered by default', !browser._registered.some((r) => r.js[0].file.includes('watch')));

// ---- synthetic traffic
let rid = 0;
const enc = new TextEncoder();
function request({ url, type = 'xmlhttprequest', method = 'GET', status = 200, ct = 'application/json', body, reqBody, headers = [], error }) {
  const id = String(++rid);
  const now = performance.timeOrigin + performance.now();
  const wr = browser.webRequest;
  wr.onBeforeRequest.fire({ requestId: id, tabId: TAB.id, url, method, type, timeStamp: now, documentUrl: type === 'main_frame' ? undefined : TAB.url, originUrl: TAB.url,
    requestBody: reqBody ? { raw: [{ bytes: enc.encode(reqBody).buffer }] } : undefined });
  wr.onSendHeaders.fire({ requestId: id, requestHeaders: [{ name: 'Authorization', value: 'Bearer abc.def.ghi' }, { name: 'X-Client', value: '1' }] });
  if (error) { wr.onErrorOccurred.fire({ requestId: id, error, timeStamp: now + 5 }); return; }
  wr.onHeadersReceived.fire({ requestId: id, statusCode: status, responseHeaders: [{ name: 'Content-Type', value: ct }, ...headers] });
  const f = filters.get(id);
  if (f) { filters.delete(id); if (body != null) f.ondata({ data: enc.encode(body).buffer }); f.onstop(); }
  wr.onCompleted.fire({ requestId: id, statusCode: status, fromCache: false, responseSize: 0 /* as in Firefox, see transferSize() */, timeStamp: now + 12, url });
}
function round(v) {
  request({ url: ORIGIN + '/products', type: 'main_frame', ct: 'text/html; charset=utf-8', body: '<html></html>', headers: [
    { name: 'Server', value: 'nginx/1.25.3' }, { name: 'X-Powered-By', value: 'Next.js 14.1.0' }, { name: 'Set-Cookie', value: 'sid=a8f3; Path=/' },
    ...(v === 1 ? [{ name: 'Content-Security-Policy', value: "default-src 'self'" }] : [])] });
  request({ url: ORIGIN + `/_next/static/chunks/main-${v === 1 ? '3f9a1c2b' : '77aa00ff'}.js`, type: 'script', ct: 'application/javascript', body: 'fetch("/api/v2/admin/stats")' });
  request({ url: ORIGIN + '/api/v2/products/123', body: JSON.stringify({ id: 123, name: 'Lamp', price: 9.5, tags: ['a'], ...(v === 2 ? { internal_notes: 'x', supplier_email: 'a@b.c' } : {}) }) });
  request({ url: ORIGIN + '/api/v2/products/456', body: JSON.stringify({ id: 456, name: 'Desk', price: 99, tags: [] }) });
  request({ url: ORIGIN + '/api/v1/feed', status: v === 1 ? 200 : 404, body: v === 1 ? '{"items":[]}' : '' });
  request({ url: ORIGIN + '/graphql', method: 'POST', reqBody: JSON.stringify({ operationName: 'GetCart', query: 'query GetCart { cart { id items { id qty } } }' }), body: JSON.stringify({ data: { cart: { id: 'c1', items: [{ id: 1, qty: 2 }] } } }) });
  request({ url: 'https://cdn.images.test/p/123.jpg', type: 'image', ct: 'image/jpeg' });
  request({ url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-1', type: 'ping', ct: 'text/plain', status: 204 });
  request({ url: ORIGIN + '/api/v2/stream', ct: 'text/event-stream', body: 'data: {"x":1}\n\n' });
  request({ url: ORIGIN + '/api/v2/broken', error: 'NS_ERROR_NET_RESET' });
}
round(1);
await call('pageInfo', { page: { url: TAB.url, title: 'Products', ts: Date.now(), scripts: [ORIGIN + '/_next/static/chunks/main-3f9a1c2b.js'], meta: { generator: 'Next.js' }, feeds: [{ href: '/feed.xml', type: 'rss' }], forms: [{ method: 'POST', action: ORIGIN + '/login', fields: [{ name: 'email' }, { name: 'csrf', hidden: true, value: 'tok123' }] }], comments: ['TODO remove /debug route'], links: [], hiddenLinks: [{ href: ORIGIN + '/admin' }], hiddenElements: [], dataUrls: [], text: 'Lamp Desk' },
  inline: [{ kind: 'window.__NEXT_DATA__', text: JSON.stringify({ props: { pageProps: { user: { id: 1, role: 'admin' } } }, buildId: 'abc' }) }] }, sender);
await call('storageSnapshot', { scope: ORIGIN, url: TAB.url, local: { access_token: { value: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.', size: 40 }, theme: { value: 'dark', size: 8 } }, session: {}, idb: [{ name: 'keyval-store', version: 1 }] }, sender);
await sleep(1800); // pipeline flush is 1.5 s

// ---- dashboard handlers
const eps = await call('getEndpoints', { origin: ORIGIN });
const tpl = eps.map((e) => `${e.method} ${e.template}`);
ok('endpoints templated and deduped', tpl.includes('GET /api/v2/products/{id}') && eps.find((e) => e.template === '/api/v2/products/{id}').hits === 2, tpl.join(' | '));
ok('graphql operation captured', tpl.some((t) => /graphql#GetCart/.test(t)));
ok('JSON schema inferred from teed body', !!eps.find((e) => e.template === '/api/v2/products/{id}')?.schema);
ok('inline __NEXT_DATA__ captured as endpoint', eps.some((e) => e.method === 'INLINE'));
ok('stream response not teed', !eps.find((e) => e.template === '/api/v2/stream')?.schema);
ok('network error recorded', !!eps.find((e) => e.template === '/api/v2/broken')?.statuses?.NS_ERROR_NET_RESET);
ok('auth kind recorded without value', eps.find((e) => e.template === '/api/v2/products/{id}')?.auth?.includes('bearer'));
const site = await call('getSite', { origin: ORIGIN });
ok('static assets rolled up', site.assets?.image?.count === 1);
ok('third-party host flagged', site.hosts['cdn.images.test']?.thirdParty === true);
ok('built-in tech rules', Object.keys(site.tech).length > 0, Object.keys(site.tech).join(', '));
const reqs = await call('getRequests', { origin: ORIGIN });
ok('request log written', reqs.length === 10, String(reqs.length));
const st = await call('getStorage', { origin: ORIGIN });
ok('access_token classified as auth token', st.entries.find((e) => e.key === 'access_token')?.kind === 'auth-token');
ok('cookies and web storage captured', st.entries.some((e) => e.area === 'cookie' && e.key === 'sid') && st.entries.some((e) => e.area === 'local' && e.key === 'access_token'), st.entries.map((e) => `${e.area}:${e.key}:${e.kind}`).join(' '));
const hidden = await call('findHidden', { origin: ORIGIN });
const findings = await call('getFindings', { origin: ORIGIN });
ok('hidden finder produced findings', findings.length > 0, `${findings.length}: ${[...new Set(findings.map((f) => f.type))].join(', ')}`);
const sk = await call('detectSketchy', { origin: ORIGIN });
ok('sketchy score computed', typeof sk.score === 'number', sk.message);

// ---- AI off by default
const ai = await call('aiStatus');
ok('AI off by default', ai.enabled === false);
let aiErr = '';
try { await call('analyze', { origin: ORIGIN }); } catch (e) { aiErr = e.message; }
ok('analyze refuses cleanly with AI off', /AI/.test(aiErr), aiErr.slice(0, 90));

// ---- history: baseline, then a changed round
const c1 = await call('checkpoint', { origin: ORIGIN });
ok('baseline checkpoint', /Baseline/.test(c1.message), c1.message);
round(2);
await sleep(1800);
const c2 = await call('checkpoint', { origin: ORIGIN });
const hist = await call('getHistory', { origin: ORIGIN });
const areas = hist[0].changes.map((c) => c.area);
ok('second checkpoint finds changes', hist.length === 2 && !hist[0].baseline, c2.message);
for (const a of ['schema', 'status', 'deploy', 'headers']) ok(`history detects ${a}`, areas.includes(a), hist[0].changes.map((c) => c.title).join(' | '));
const summ = await call('historySummary', { origin: ORIGIN });
ok('history summary for popup', !!summ.last, JSON.stringify(summ.last));

// ---- technology detection with the real open-source rules (network)
let techMsg = '';
try { techMsg = (await call('updateTechDb')).message; } catch (e) { techMsg = 'ERR ' + e.message; }
const online = /fingerprints loaded/.test(techMsg);
if (!online) results.push(['SKIP', 'technology detection (rules could not be downloaded)', techMsg]);
else {
ok('webappanalyzer rules downloaded', true, techMsg);
const spec = await call('techSpec', {}, sender);
ok('tech probe spec served to captured tab', spec && spec.js.length > 500 && spec.dom.length > 100, spec ? `js ${spec.js.length}, dom ${spec.dom.length}` : 'null');
await call('pageTech', { probe: { url: TAB.url, meta: { generator: ['Next.js'] }, js: { 'next.version': '14.1.0', __NEXT_DATA__: true, 'React.version': '18.3.1' }, dom: {}, html: '<div id="__next"></div>', scripts: '', text: '', scriptSrc: [ORIGIN + '/_next/static/chunks/main-77aa00ff.js', 'https://www.googletagmanager.com/gtag/js?id=G-1'] } }, sender);
await call('detectTech', { origin: ORIGIN });
const site2 = await call('getSite', { origin: ORIGIN });
const tech = Object.entries(site2.tech).filter(([, t]) => t.source === 'webappanalyzer').map(([n, t]) => `${n}${t.version ? ' ' + t.version : ''}`);
ok('technologies detected with versions', tech.some((t) => t === 'Nginx 1.25.3') && tech.some((t) => t.startsWith('Next.js 14.1')), tech.join(', '));
ok('no case-duplicate tech entries', new Set(Object.keys(site2.tech).map((k) => k.toLowerCase())).size === Object.keys(site2.tech).length, Object.keys(site2.tech).join(', '));
ok('rule source recorded', site2.techSource?.license === 'GPL-3.0');
await call('detectSketchy', { origin: ORIGIN });
const lib = (await call('getFindings', { origin: ORIGIN })).find((f) => f.type === 'sketchy:vulnerable-library' && f.vuln.name === 'Next.js');
ok('vulnerable library becomes a finding', lib?.vuln.version === '14.1.0' && lib.vuln.list.length > 0, lib?.title || 'none');
const tstat = await call('techDbStatus');
ok('tech status for settings', tstat.count > 3000, `${tstat.count} technologies`);
// popup quick glance on a site that is NOT captured: one page probe + its document headers, nothing stored
browser.webRequest.onHeadersReceived.fire({ requestId: 'g1', tabId: 77, type: 'main_frame', url: 'https://blog.other.test/post/1', statusCode: 200, responseHeaders: [{ name: 'Server', value: 'nginx/1.24.0' }, { name: 'X-Powered-By', value: 'PHP/8.2.1' }] });
browser._probe = { url: 'https://blog.other.test/post/1', meta: { generator: ['WordPress 6.5.2'] }, js: { jQuery: true, 'jQuery.fn.jquery': '3.7.1' }, dom: {}, html: '<link rel="stylesheet" href="/wp-content/themes/x/style.css">', scripts: '', text: '', scriptSrc: ['https://blog.other.test/wp-includes/js/jquery/jquery.min.js?ver=3.7.1'] };
const g = await call('techGlance', { tabId: 77 });
const gn = g.items.map((t) => `${t.name}${t.version ? ' ' + t.version : ''}`);
ok('popup glance works on an uncaptured site', ['WordPress 6.5.2', 'Nginx 1.24.0', 'PHP 8.2.1', 'jQuery 3.7.1'].every((x) => gn.includes(x)), gn.join(', '));
ok('popup glance stores nothing for uncaptured sites', !(await call('listSites')).some((x) => x.origin === 'https://blog.other.test'));
browser._probe = null;
const g2 = await call('techGlance', { tabId: TAB.id });
ok('popup glance on a captured site includes the stored stack', g2.items.some((t) => t.name === 'Next.js'), g2.items.map((t) => t.name).join(', '));
}

// ---- WebSocket messages (opt-in capture)
await call('saveSettings', { patch: { wsCapture: true } });
await sleep(250);
ok('WebSocket capture script registered at document_start only when enabled', browser._registered.some((r) => r.js[0].file === '/content/wscapture.js' && r.runAt === 'document_start'));
const wsJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
await call('wsFrames', {
  page: TAB.url,
  sockets: [{ s: '1', url: 'wss://shop.test/live?room=7', protocol: '', ts: Date.now() }],
  frames: [
    { s: '1', dir: 'out', ts: Date.now(), size: 120, data: JSON.stringify({ type: 'auth', token: wsJwt }) },
    { s: '1', dir: 'out', ts: Date.now(), size: 40, data: '{"type":"subscribe","channel":"prices"}' },
    { s: '1', dir: 'in', ts: Date.now(), size: 50, data: '{"type":"price","sku":"A1","price":9.5}' },
    { s: '1', dir: 'in', ts: Date.now(), size: 50, data: '{"type":"price","sku":"B2","price":12}' },
    { s: '1', dir: 'in', ts: Date.now(), size: 9, dropped: true },
  ],
}, { tab: TAB, frameId: 0 });
const wsEp = (await call('getEndpoints', { origin: ORIGIN })).find((e) => e.category === 'websocket');
ok('socket becomes an endpoint with message types', wsEp && wsEp.ws?.messages['in price']?.count === 2 && wsEp.ws.messages['out subscribe'] && wsEp.ws.dropped === 1, wsEp ? Object.keys(wsEp.ws?.messages || {}).join(', ') : 'none');
const wsList = await call('getWsFrames', { endpointId: wsEp?.id });
ok('recent frames kept for the frame log', wsList.length === 4 && wsList[0].type === 'price', `${wsList.length} frames`);
ok('frames from uncaptured sites are ignored', (await call('wsFrames', { sockets: [{ s: '9', url: 'wss://x.other/ws' }], frames: [] }, { tab: { id: 99, url: 'https://x.other/' }, frameId: 0 })).ignored === true);

// ---- GraphQL viewer: operations from traffic, introspection on request, guarded query runner
const gql0 = await call('getGraphql', { origin: ORIGIN });
ok('GraphQL operations read from traffic', gql0.operations.some((o) => o.name === 'GetCart' && o.rootFields[0] === 'cart') && gql0.schema?.source === 'observed', gql0.operations.map((o) => o.name).join(', '));
ok('schema rebuilt from traffic when not introspected', gql0.schema?.types.some((t) => t.name === 'Query' && t.fields.some((f) => f.name === 'cart')) && gql0.endpoints[0]?.url === ORIGIN + '/graphql');
const realFetch2 = globalThis.fetch;
const gqlCalls = [];
const intro = { data: { __schema: { queryType: { name: 'Query' }, mutationType: { name: 'Mutation' }, subscriptionType: null, types: [
  { kind: 'OBJECT', name: 'Query', fields: [
    { name: 'cart', args: [], type: { kind: 'OBJECT', name: 'Cart' } },
    { name: 'adminOrders', args: [{ name: 'first', type: { kind: 'SCALAR', name: 'Int' } }], type: { kind: 'LIST', ofType: { kind: 'OBJECT', name: 'Cart' } } }] },
  { kind: 'OBJECT', name: 'Mutation', fields: [{ name: 'deleteCart', args: [{ name: 'id', type: { kind: 'NON_NULL', ofType: { kind: 'SCALAR', name: 'ID' } } }], type: { kind: 'SCALAR', name: 'Boolean' } }] },
  { kind: 'OBJECT', name: 'Cart', fields: [{ name: 'id', args: [], type: { kind: 'SCALAR', name: 'ID' } }, { name: 'items', args: [], type: { kind: 'LIST', ofType: { kind: 'OBJECT', name: 'Item' } } }, { name: 'secretNote', args: [], type: { kind: 'SCALAR', name: 'String' } }] },
  { kind: 'OBJECT', name: 'Item', fields: [{ name: 'id', args: [], type: { kind: 'SCALAR', name: 'Int' } }, { name: 'qty', args: [], type: { kind: 'SCALAR', name: 'Int' } }] },
] } } };
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).startsWith(ORIGIN + '/graphql')) {
    gqlCalls.push({ url: String(url), opts });
    const body = JSON.parse(opts.body || '{}');
    const json = /__schema/.test(body.query) ? intro : { data: { cart: { id: 'c1' } } };
    return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch2(url, opts);
};
const ir = await call('gqlIntrospect', { origin: ORIGIN, url: ORIGIN + '/graphql', headers: 'x-api-key: k1' });
const gql1 = await call('getGraphql', { origin: ORIGIN });
ok('introspection loads the full schema with cookies and extra headers', ir.ok && gql1.schema.source === 'introspection' && gqlCalls[0].opts.credentials === 'include' && gqlCalls[0].opts.headers['x-api-key'] === 'k1', ir.message);
ok('fields the UI never used are told apart', gql1.used.includes('Query.cart') && gql1.used.includes('Item.qty') && !gql1.used.includes('Query.adminOrders') && !gql1.used.includes('Cart.secretNote'), gql1.used.join(', '));
ok('open introspection becomes a finding', (await call('getFindings', { origin: ORIGIN })).some((f) => f.type === 'graphql-introspection' && /adminOrders|secretNote/.test(f.detail)));
let refused = '';
try { await call('gqlRun', { origin: ORIGIN, url: ORIGIN + '/graphql', query: 'mutation { deleteCart(id: "1") }' }); } catch (e) { refused = e.message; }
ok('mutations are never sent', /only runs queries/.test(refused) && gqlCalls.length === 1);
let cross = '';
try { await call('gqlIntrospect', { origin: ORIGIN, url: 'https://evil.example/graphql' }); } catch (e) { cross = e.message; }
ok('other sites cannot be queried', /own GraphQL endpoints/.test(cross));
const run = await call('gqlRun', { origin: ORIGIN, url: ORIGIN + '/graphql', query: 'query { cart { id } }', variables: '{}' });
ok('queries run and return the response', run.status === 200 && run.body.includes('"c1"'));
globalThis.fetch = realFetch2;

// ---- export / report / import / wipe
const exp = await call('exportSite', { origin: ORIGIN });
ok('export masks storage values', exp.storageValuesMasked && !JSON.stringify(exp.storage).includes('a8f3k2j4h5g6f7d8s9a0'));
ok('export includes history', exp.history?.length === 2);
ok('export includes the fetched GraphQL schema', exp.graphql?.schema?.source === 'introspection');
ok('export includes WebSocket frames with tokens masked', exp.wsframes?.length === 4 && !JSON.stringify(exp.wsframes).includes(wsJwt));
ok('export has no API keys', !JSON.stringify(exp).includes('apiKey'));
const { markdownReport } = await import(`${REPO}/lib/report.js`);
const md = markdownReport(exp);
const { toOpenAPI, toPostman } = await import(`${REPO}/lib/openapi.js`);
const spec = toOpenAPI(exp);
if (process.env.SITELORE_DUMP) fs.writeFileSync(path.join(process.env.SITELORE_DUMP, 'e2e-shop.test.json'), JSON.stringify(exp));
const specOps = Object.values(spec.paths).flatMap((i) => Object.keys(i).filter((k) => k !== 'servers'));
ok('OpenAPI export has the first-party API operations', spec.openapi === '3.1.0' && specOps.length >= 3 && !JSON.stringify(spec).includes('analytics'), `${specOps.length} operations: ${Object.keys(spec.paths).join(' ')}`);
ok('OpenAPI export carries no secrets', !/a8f3k2j4h5g6f7d8s9a0|eyJ[\w-]{10,}\./.test(JSON.stringify(spec)));
ok('Postman collection built from the spec', toPostman(spec).item.flatMap((f) => f.item).length === specOps.length);
ok('markdown report renders', md.includes('## Endpoints') && md.includes('## Change history') && (!online || md.includes('webappanalyzer')));
await call('wipeSite', { origin: ORIGIN });
ok('wipe clears the site', (await call('getEndpoints', { origin: ORIGIN })).length === 0 && (await call('getHistory', { origin: ORIGIN })).length === 0);
await call('importSite', { data: exp });
ok('import restores endpoints and history', (await call('getEndpoints', { origin: ORIGIN })).length === exp.endpoints.length && (await call('getHistory', { origin: ORIGIN })).length === 2);

// ---- protection: trackers counted, then blocked; what SiteLore stops is not the site's failure
const GA = 'https://www.google-analytics.com/g/collect?v=2&tid=G-1';
async function visitTracked() {
  request({ url: TAB.url, type: 'main_frame', ct: 'text/html', body: '<html></html>' });
  const cancelled = [];
  for (const [url, type] of [[GA, 'ping'], ['https://static.hotjar.com/c/hotjar-1.js', 'script'], ['https://js.stripe.com/v3/', 'script'], [ORIGIN + '/api/v2/products/123', 'xmlhttprequest']]) {
    const d = { requestId: String(++rid), tabId: TAB.id, frameId: 0, url, type, method: 'GET', timeStamp: performance.timeOrigin + performance.now(), documentUrl: TAB.url, originUrl: TAB.url };
    if ((await Promise.all(browser.webRequest.onBeforeRequest.fire(d))).some((r) => r?.cancel)) { cancelled.push(new URL(url).hostname); browser.webRequest.onErrorOccurred.fire({ ...d, error: 'NS_ERROR_ABORT' }); }
    else { browser.webRequest.onHeadersReceived.fire({ ...d, statusCode: 200, responseHeaders: [] }); browser.webRequest.onCompleted.fire({ ...d, statusCode: 200 }); }
  }
  return cancelled;
}
await call('toggleCapture', { origin: ORIGIN, on: true }); // deleting the site switched it off
const blockers = () => browser.webRequest.onBeforeRequest.fns.length;
const idle = blockers();
const tracked = await visitTracked();
const prot0 = await call('getProtection', { tabId: TAB.id, origin: ORIGIN });
ok('trackers on a page are counted without blocking', !tracked.length && prot0.trackers === 2 && prot0.blocked === 0 && !prot0.on && prot0.companies.find((c) => c.name === 'Stripe')?.tracker === false, JSON.stringify(prot0.companies.map((c) => c.name)));
await call('setBlocking', { origin: ORIGIN, on: true, tabId: TAB.id });
ok('the blocking listener exists only while blocking applies somewhere', blockers() === idle + 1);
await call('detectSketchy', { origin: ORIGIN });
await sleep(1700);
const state = async () => { const [s, e, f] = await Promise.all([call('getSite', { origin: ORIGIN }), call('getEndpoints', { origin: ORIGIN }), call('getFindings', { origin: ORIGIN })]); return { hosts: Object.fromEntries(Object.entries(s.hosts).filter(([h]) => /hotjar|google-an/.test(h)).map(([h, v]) => [h, v.count])), failed: e.filter((x) => x.statuses?.NS_ERROR_ABORT).length, findings: f.map((x) => x.id).sort(), score: s.sketchyScore?.score }; };
const beforeBlock = await state();
const stopped = await visitTracked();
const prot1 = await call('getProtection', { tabId: TAB.id, origin: ORIGIN });
ok('blocking stops the trackers and nothing else', stopped.join() === 'www.google-analytics.com,static.hotjar.com' && prot1.blocked === 2 && prot1.trackers === 0 && prot1.scope === 'site', stopped.join(', '));
await call('detectSketchy', { origin: ORIGIN });
await sleep(1700);
const afterBlock = await state();
ok('blocked requests are not failures, findings, risk points or "told" companies', beforeBlock.hosts['static.hotjar.com'] === 1 && afterBlock.failed === 0 && JSON.stringify(afterBlock) === JSON.stringify(beforeBlock), JSON.stringify({ hosts: afterBlock.hosts, score: afterBlock.score, findings: afterBlock.findings.length }));
await call('setBlocking', { origin: ORIGIN, on: false, tabId: TAB.id });
ok('switched off again: nothing is stopped, no listener is left', !(await visitTracked()).length && blockers() === idle);

// ---- capture off: traffic ignored
await call('toggleCapture', { origin: ORIGIN, on: false });
await sleep(150);
const before = (await call('getRequests', { origin: ORIGIN })).length;
request({ url: ORIGIN + '/api/v2/products/789', body: '{"id":789}' });
await sleep(1700);
ok('capture off: nothing recorded', (await call('getRequests', { origin: ORIGIN })).length === before);
ok('capture off: content scripts unregistered', browser._registered.length === 0, String(browser._registered.length));

for (const [s, n, x] of results) console.log(`${s}  ${n}${x ? `  [${x}]` : ''}`);
const fails = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.filter((r) => r[0] === 'PASS').length} passed, ${fails} failed, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(fails ? 1 : 0);
