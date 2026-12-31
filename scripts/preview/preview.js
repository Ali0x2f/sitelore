// Screenshot harness: runs SiteLore's REAL background code in a normal page with an in-page
// browser.* mock, feeds it a fictional shop's traffic (shop.example is a reserved domain), then opens
// the real dashboard or popup in the same page. Used by scripts/screenshots.mjs.
//   /scripts/preview/preview.html?view=dashboard&tab=endpoints   or   ?view=popup
const params = new URLSearchParams(location.search);
const ORIGIN = 'https://shop.example';
const TAB = { id: 7, url: ORIGIN + '/collections/lamps', status: 'complete', active: true };
const ev = () => { const fns = []; return { addListener: (f) => fns.push(f), removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); }, hasListener: (f) => fns.includes(f), fns, fire: (...a) => fns.map((f) => f(...a)) }; };
const store = {};
const storageChanged = ev();
const onMessage = ev();
const filters = new Map();
let probeResult = null;

async function dispatch(msg, sender = {}) {
  const results = onMessage.fns.map((f) => { try { return f(structuredClone(msg), sender); } catch (e) { return Promise.reject(e); } });
  for (const r of results) if (r !== undefined) return structuredClone(await r);
  return undefined;
}

globalThis.browser = {
  storage: { local: {
    get: async (k) => (k == null ? structuredClone(store) : typeof k === 'string' ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(Object.keys(k).map((x) => [x, store[x] ?? k[x]]))),
    set: async (o) => { for (const [k, v] of Object.entries(o)) { const old = store[k]; store[k] = structuredClone(v); storageChanged.fire({ [k]: { oldValue: old, newValue: v } }, 'local'); } },
  }, onChanged: storageChanged },
  runtime: { onMessage, sendMessage: (m) => dispatch(m, {}), getURL: (p) => '/' + p, openOptionsPage() {}, id: 'sitelore@preview' },
  tabs: {
    query: async () => [TAB], get: async () => TAB, create: async () => ({}), reload: async () => {}, sendMessage: async () => {},
    executeScript: async (id, o) => (o.code && probeResult ? [probeResult] : []),
    onActivated: ev(), onUpdated: ev(), onRemoved: ev(),
  },
  browserAction: { setBadgeBackgroundColor() {}, setBadgeText() {}, setTitle() {} },
  contentScripts: { register: async () => ({ unregister: async () => {} }) },
  permissions: { contains: async () => false, request: async () => false },
  cookies: {
    getAll: async (q) => (q?.partitionKey || /container/.test(q?.storeId || '') ? [] : [
      { name: '_shop_session', value: '9f2c41d7e0a84b3c', domain: 'shop.example', path: '/', httpOnly: true, secure: true, sameSite: 'lax', session: true, hostOnly: true, storeId: '0' },
      { name: 'cart_id', value: 'c_7Hq2Lm', domain: 'shop.example', path: '/', httpOnly: false, secure: true, sameSite: 'lax', expirationDate: Date.now() / 1000 + 14 * 86400, hostOnly: true, storeId: '0' },
      { name: 'csrf_token', value: 'Zk2p9Qe1', domain: 'shop.example', path: '/', httpOnly: false, secure: true, sameSite: 'strict', session: true, hostOnly: true, storeId: '0' },
      { name: '_ga', value: 'GA1.1.18273645.1766300000', domain: '.shop.example', path: '/', httpOnly: false, secure: true, sameSite: 'lax', expirationDate: Date.now() / 1000 + 400 * 86400, hostOnly: false, storeId: '0' },
      { name: 'consent', value: '{"ads":false,"analytics":true}', domain: 'shop.example', path: '/', httpOnly: false, secure: true, sameSite: 'lax', expirationDate: Date.now() / 1000 + 180 * 86400, hostOnly: true, storeId: '0' },
      { name: 'ff_new_checkout', value: '1', domain: 'shop.example', path: '/', httpOnly: false, secure: true, sameSite: 'lax', session: true, hostOnly: true, storeId: '0' },
    ]),
    onChanged: ev(),
  },
  webRequest: {
    onBeforeRequest: ev(), onSendHeaders: ev(), onHeadersReceived: ev(), onBeforeRedirect: ev(), onCompleted: ev(), onErrorOccurred: ev(), onBeforeSendHeaders: ev(),
    filterResponseData: (id) => { const f = { write() {}, close() {}, disconnect() {} }; filters.set(id, f); return f; },
  },
};

// fake GraphQL server for the introspection step (the shop's API is fictional)
const INTRO = await (await fetch('/scripts/preview/shop-schema.json')).json();
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).startsWith(ORIGIN + '/graphql')) return new Response(JSON.stringify(INTRO), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(url).startsWith(ORIGIN)) return new Response('', { status: 404 });
  if (String(url).includes('/RetireJS/')) return realFetch('/__rules/vulns.json');
  return realFetch(url, opts);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (type, payload = {}, sender) => { const r = await dispatch({ type, ...payload }, sender || {}); if (r?.error) throw new Error(`${type}: ${r.error}`); return r; };
const csender = { tab: TAB, frameId: 0 };
await import('/background/main.js');
await sleep(50);
await call('saveSettings', { patch: { techDbUrl: location.origin + '/__rules', wsCapture: true } });
await call('toggleCapture', { origin: ORIGIN, on: true });
await call('updateTechDb').catch((e) => console.warn('rules', e.message));
await call('techLogos', {}); // in place before the pictures are taken

// ------------------------------------------------------------------ traffic
let rid = 0;
const enc = new TextEncoder();
// `at` is the start on the clock of the page load, `wait` the time until the answer began, `took` until it was complete
let clock = performance.timeOrigin + performance.now();
function request({ url, type = 'xmlhttprequest', method = 'GET', status = 200, ct = 'application/json', body, reqBody, headers = [], auth = true, error, page = TAB.url, at = 1380 + (rid * 37) % 260, took = 40 + (rid * 13) % 260, wait = Math.round(took * 0.7), size, cached = false, redirect }) {
  const id = String(redirect === 'to' ? rid : ++rid);
  const now = clock + at;
  const wr = browser.webRequest;
  const answers = wr.onBeforeRequest.fire({ requestId: id, tabId: TAB.id, frameId: 0, url, method, type, timeStamp: now, documentUrl: type === 'main_frame' ? undefined : page, originUrl: page,
    requestBody: reqBody ? { raw: [{ bytes: enc.encode(reqBody).buffer }] } : undefined });
  if (answers.some((r) => r?.cancel)) { wr.onErrorOccurred.fire({ requestId: id, tabId: TAB.id, url, type, error: 'NS_ERROR_ABORT', timeStamp: now + 1 }); return; }
  wr.onSendHeaders.fire({ requestId: id, requestHeaders: [...(auth ? [{ name: 'Cookie', value: '_shop_session=…' }] : []), ...(url.includes('/graphql') ? [{ name: 'Authorization', value: 'Bearer eyJ…' }, { name: 'X-Shop-Client', value: 'web/4.12' }] : [])] });
  if (error) { wr.onErrorOccurred.fire({ requestId: id, error, timeStamp: now + took }); return; }
  wr.onHeadersReceived.fire({ requestId: id, statusCode: status, timeStamp: now + wait, responseHeaders: [{ name: 'Content-Type', value: ct }, { name: 'Content-Length', value: String(size ?? (body?.length || 2000 + (rid * 37) % 9000)) }, ...headers] });
  if (redirect && redirect !== 'to') { wr.onBeforeRedirect.fire({ requestId: id, url, redirectUrl: redirect, statusCode: status, timeStamp: now + took }); return; }
  const f = filters.get(id);
  if (f) { filters.delete(id); if (body != null) f.ondata({ data: enc.encode(body).buffer }); f.onstop(); }
  wr.onCompleted.fire({ requestId: id, statusCode: status, fromCache: cached, responseSize: 0, timeStamp: now + took, url });
}
const J = JSON.stringify;
const product = (id, name, price, extra = {}) => ({ id, handle: name.toLowerCase().replace(/\s+/g, '-'), title: name, price, currency: 'EUR', available: id % 3 !== 0, images: [{ src: `https://cdn.shop.example/p/${id}.webp`, alt: name }], vendor: 'Lumen Supply', tags: ['lighting'], ...extra });
const gql = (op, query, data, variables = {}) => request({ url: ORIGIN + '/graphql', method: 'POST', reqBody: J({ operationName: op, variables, query }), body: J({ data }) });

function visit(round) {
  const docHeaders = [{ name: 'Server', value: 'nginx/1.25.3' }, { name: 'X-Powered-By', value: 'Next.js' }, { name: 'Strict-Transport-Security', value: 'max-age=31536000' }, { name: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' 'unsafe-inline' https:; img-src * data:" }, { name: 'X-Content-Type-Options', value: 'nosniff' }, { name: 'Referrer-Policy', value: 'no-referrer-when-downgrade' }, { name: 'Set-Cookie', value: '_shop_session=9f2c; Path=/; HttpOnly; Secure' }];
  const gzip = { name: 'Content-Encoding', value: 'br' };
  const year = { name: 'Cache-Control', value: 'public, max-age=31536000, immutable' };
  const KB = 1024;
  // the page in the open tab comes last: the data calls below belong to it
  for (const [n, path] of ['/products/arc-floor-lamp', '/cart', '/account', '/collections/lamps'].entries()) {
    const page = ORIGIN + path;
    const seen = n > 0; // files the browser kept from the page before
    clock = performance.timeOrigin + performance.now() - (4 - n) * 30000;
    if (path === '/collections/lamps') request({ url: ORIGIN + '/lamps', type: 'main_frame', status: 301, redirect: page, page: ORIGIN + '/lamps', at: 0, took: 160 });
    request({ url: page, type: 'main_frame', ct: 'text/html; charset=utf-8', body: '<html></html>', headers: [...docHeaders, gzip], page, redirect: path === '/collections/lamps' ? 'to' : undefined, at: path === '/collections/lamps' ? 160 : 0, wait: 420 + n * 210, took: 520 + n * 215, size: 38 * KB });
    const start = 480 + n * 280;
    request({ url: `${ORIGIN}/_next/static/chunks/main-${round === 1 ? '3f9a1c2b' : '8d21e07a'}.js`, type: 'script', ct: 'application/javascript', body: 'fetch("/api/v2/admin/orders/export");fetch("/api/internal/feature-flags")', page, headers: [year], at: start, wait: 60, took: 540, size: 412 * KB });
    request({ url: `${ORIGIN}/_next/static/chunks/pages/app-91ac22fe.js`, type: 'script', ct: 'application/javascript', body: '//', page, headers: [gzip, year], at: start + 5, wait: seen ? 2 : 70, took: seen ? 6 : 210, size: 96 * KB, cached: seen });
    request({ url: `${ORIGIN}/_next/static/css/4c1f.css`, type: 'stylesheet', ct: 'text/css', page, headers: [gzip, year], at: start + 2, wait: seen ? 2 : 50, took: seen ? 4 : 90, size: 24 * KB, cached: seen });
    request({ url: 'https://fonts.gstatic.com/s/inter/v13/inter.woff2', type: 'font', ct: 'font/woff2', page, auth: false, headers: [year], at: start + 140, wait: seen ? 1 : 40, took: seen ? 3 : 85, size: 47 * KB, cached: seen });
    for (let i = 1; i <= 6; i++) request({ url: `https://cdn.shop.example/p/${100 + i}.webp`, type: 'image', ct: 'image/webp', page, auth: false, headers: [{ name: 'Cache-Control', value: 'no-store' }], at: start + 180 + i * 12, wait: 50 + i * 9, took: 160 + i * 95, size: [64, 540, 88, 71, 890, 102][i - 1] * KB });
    request({ url: 'https://www.googletagmanager.com/gtag/js?id=G-LUMEN1', type: 'script', ct: 'application/javascript', page, auth: false, headers: [gzip, { name: 'Cache-Control', value: 'private, max-age=900' }], at: start + 230, wait: 45, took: 190, size: 104 * KB });
    request({ url: 'https://static.hotjar.com/c/hotjar-3141592.js?sv=6', type: 'script', ct: 'application/javascript', page, auth: false, headers: [gzip], at: start + 440, wait: 60, took: 150, size: 61 * KB });
    request({ url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-LUMEN1&en=page_view', type: 'ping', ct: 'text/plain', status: 204, page, auth: false, at: start + 450, took: 60, size: 300 });
    request({ url: 'https://api.segment.io/v1/t', method: 'POST', reqBody: J({ event: 'Page Viewed' }), ct: 'application/json', body: '{"success":true}', page, auth: false, at: start + 460, took: 120 });
    // a heavy page, for checking long lists: preview.html?…&big
    if (params.has('big')) for (let i = 0; i < 140; i++) request({ url: `https://cdn.shop.example/gallery/${i}.webp`, type: 'image', ct: 'image/webp', page, auth: false, headers: [year], at: start + 200 + i * 40, wait: 60, took: 120 + (i * 37) % 400, size: (20 + (i * 53) % 130) * KB });
  }
  request({ url: ORIGIN + '/api/v2/session', body: J({ user: { id: 48213, email: 'reader@shop.example', first_name: 'Ada', role: 'customer', loyalty_tier: 'gold' }, csrf: 'Zk2p9Qe1', expires_at: '2026-12-22T10:00:00Z' }) });
  request({ url: ORIGIN + '/api/v2/products?collection=lamps&page=1&sort=popular', body: J({ items: [product(101, 'Arc Floor Lamp', 189), product(102, 'Brass Desk Lamp', 79), product(103, 'Paper Pendant', 49)], page: 1, total: 42, next: '/api/v2/products?collection=lamps&page=2' }) });
  request({ url: ORIGIN + '/api/v2/products?collection=lamps&page=2&sort=popular', body: J({ items: [product(104, 'Opal Wall Light', 99)], page: 2, total: 42, next: null }) });
  for (const [id, name, price] of [[101, 'Arc Floor Lamp', 189], [102, 'Brass Desk Lamp', 79], [104, 'Opal Wall Light', 99]]) {
    request({ url: `${ORIGIN}/api/v2/products/${id}`, body: J(product(id, name, price, { description: 'Hand-finished.', stock: { warehouse: 'EU-2', count: 14 + id % 5 }, cost_price: round === 2 ? price * 0.42 : undefined, supplier: round === 2 ? { name: 'Northwind Metals', contact_email: 'orders@northwind.example' } : undefined })) });
    request({ url: `${ORIGIN}/api/v2/products/${id}/reviews?limit=5`, body: J({ reviews: [{ id: id * 10, rating: 5, body: 'Lovely light.', author: { name: 'M.', verified: true } }], average: 4.7 }) });
  }
  request({ url: ORIGIN + '/api/v2/cart', body: J({ id: 'c_7Hq2Lm', items: [{ product_id: 101, quantity: 1, unit_price: 189 }], subtotal: 189, discount_code: null }) });
  request({ url: ORIGIN + '/api/v2/cart/items', method: 'POST', reqBody: J({ product_id: 102, quantity: 1 }), status: 201, body: J({ ok: true, items: 2 }) });
  request({ url: ORIGIN + '/api/v2/recommendations?for=101', body: J({ items: [product(105, 'Linen Shade', 35)], model: 'co-view-v3' }), at: 1450, took: 1240, wait: 1190 });
  request({ url: ORIGIN + '/api/v2/search/suggest?q=lam', body: J({ suggestions: ['lamp', 'lampshade'], products: [product(101, 'Arc Floor Lamp', 189)] }) });
  request({ url: ORIGIN + '/api/internal/feature-flags', body: J({ new_checkout: true, admin_preview: false, show_cost_price: false }) });
  request({ url: ORIGIN + '/api/v2/orders?status=open', status: round === 1 ? 200 : 401, body: round === 1 ? J({ orders: [{ id: 'SO-1042', total: 268, status: 'shipped' }] }) : J({ error: 'auth_required' }) });
  request({ url: ORIGIN + '/api/v1/legacy/wishlist', status: round === 1 ? 200 : 404, body: round === 1 ? J({ items: [] }) : '' });
  request({ url: ORIGIN + '/feeds/new-arrivals.rss', ct: 'application/rss+xml', body: '<rss><channel><title>New</title></channel></rss>' });
  request({ url: ORIGIN + '/api/v2/inventory/stream', ct: 'text/event-stream', body: 'data: {"sku":101,"count":13}\n\n' });
  request({ url: ORIGIN + '/api/v2/checkout/rates', error: 'NS_ERROR_NET_RESET' });
  gql('GetCollection', 'query GetCollection($handle: String!, $first: Int) { collection(handle: $handle) { __typename id title products(first: $first) { __typename id title price available } } }', { collection: { __typename: 'Collection', id: 'col_1', title: 'Lamps', products: [{ __typename: 'Product', id: 'p101', title: 'Arc Floor Lamp', price: 189, available: true }] } }, { handle: 'lamps', first: 24 });
  gql('ProductPage', 'query ProductPage($id: ID!) { product(id: $id) { __typename id title description price variants { __typename id sku price } reviews(first: 3) { __typename rating body } } }', { product: { __typename: 'Product', id: 'p101', title: 'Arc Floor Lamp', description: '…', price: 189, variants: [{ __typename: 'Variant', id: 'v1', sku: 'ARC-BLK', price: 189 }], reviews: [{ __typename: 'Review', rating: 5, body: 'Lovely' }] } }, { id: 'p101' });
  gql('Viewer', 'query Viewer { viewer { __typename id firstName loyaltyTier } }', { viewer: { __typename: 'Customer', id: 'u48213', firstName: 'Ada', loyaltyTier: 'GOLD' } });
  gql('AddToCart', 'mutation AddToCart($input: CartLineInput!) { cartLinesAdd(input: $input) { __typename cart { __typename id totalQuantity } } }', { cartLinesAdd: { __typename: 'CartLinesAddPayload', cart: { __typename: 'Cart', id: 'c_7Hq2Lm', totalQuantity: 2 } } }, { input: { productId: 'p102', quantity: 1 } });
}

visit(1);
await call('pageInfo', { page: {
  url: TAB.url, title: 'Lamps · Lumen Supply', ts: Date.now(), scripts: [ORIGIN + '/_next/static/chunks/main-3f9a1c2b.js'], meta: { generator: 'Next.js' },
  security: { csp: [], referrer: '', integrity: [], noIntegrity: ['https://www.googletagmanager.com/gtag/js?id=G-LUMEN1', 'https://static.hotjar.com/c/hotjar-3141592.js?sv=6'], inlineScripts: 2 },
  feeds: [{ href: ORIGIN + '/feeds/new-arrivals.rss', type: 'rss' }],
  forms: [{ method: 'POST', action: ORIGIN + '/account/login', fields: [{ name: 'email' }, { name: 'password', type: 'password' }, { name: 'csrf_token', hidden: true, value: 'Zk2p9Qe1' }] }],
  comments: ['TODO: remove /api/internal/debug before launch'], links: [], hiddenLinks: [{ href: ORIGIN + '/admin/preview', text: 'Preview' }], hiddenElements: [], dataUrls: [], text: 'Arc Floor Lamp Brass Desk Lamp',
}, inline: [{ kind: 'window.__NEXT_DATA__', text: J({ props: { pageProps: { collection: { id: 'col_1', handle: 'lamps' }, user: { id: 48213, role: 'customer', segments: ['vip'] } } }, buildId: 'b8c1', runtimeConfig: { apiBase: 'https://api-staging.shop.example' } }) }] }, csender);
await call('storageSnapshot', { scope: ORIGIN, url: TAB.url, local: {
  'lumen:cart': { value: J({ id: 'c_7Hq2Lm', count: 2 }), size: 32 }, 'ajs_user_id': { value: '"48213"', size: 7 }, 'auth.refresh': { value: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0ODIxMyJ9.c2lnbmF0dXJl', size: 54 }, theme: { value: 'dark', size: 4 },
}, session: { 'checkout:step': { value: 'shipping', size: 8 } }, idb: [{ name: 'lumen-offline', version: 3 }] }, csender);
await call('watchEvents', { frameUrl: TAB.url, events: [
  { api: 'canvas.read', script: 'https://static.hotjar.com/c/hotjar-3141592.js', count: 2, detail: 'toDataURL 240x60', inactive: true },
  { api: 'webgl.renderer', script: 'https://static.hotjar.com/c/hotjar-3141592.js', count: 1, detail: 'UNMASKED_VENDOR/RENDERER', inactive: true },
], dom: [] }, csender);
probeResult = { url: TAB.url, meta: { generator: ['Next.js'] }, js: { 'next.version': '14.2.5', __NEXT_DATA__: true, 'React.version': '18.3.1', 'hj': true, 'gtag': true, 'dataLayer': true }, dom: {}, html: '<div id="__next"></div><script src="/_next/static/chunks/main-3f9a1c2b.js"></script>', scripts: '', text: '', scriptSrc: [ORIGIN + '/_next/static/chunks/main-3f9a1c2b.js', 'https://www.googletagmanager.com/gtag/js?id=G-LUMEN1', 'https://static.hotjar.com/c/hotjar-3141592.js?sv=6'] };
await call('pageTech', { probe: probeResult }, csender);

// WebSocket: live inventory + support chat
const t0 = Date.now() - 120000;
const frames = [{ s: '1', dir: 'out', ts: t0, size: 70, data: J({ type: 'auth', token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0ODIxMyJ9.c2lnbmF0dXJl' }) }, { s: '1', dir: 'in', ts: t0 + 80, size: 30, data: J({ type: 'auth_ok', session: 'ws_19ad' }) },
  { s: '1', dir: 'out', ts: t0 + 120, size: 60, data: J({ type: 'subscribe', channel: 'inventory', skus: [101, 102, 104] }) }];
for (let i = 0; i < 46; i++) frames.push({ s: '1', dir: 'in', ts: t0 + 1000 + i * 2400, size: 64, data: J({ type: 'stock', sku: [101, 102, 104][i % 3], count: 14 - (i % 7), warehouse: 'EU-2' }) });
for (let i = 0; i < 9; i++) frames.push({ s: '1', dir: 'in', ts: t0 + 1500 + i * 13000, size: 90, data: J({ type: 'price', sku: 101, price: 189 - (i % 2) * 10, currency: 'EUR', promo: i % 2 ? 'WINTER10' : null }) });
for (let i = 0; i < 6; i++) frames.push({ s: '1', dir: 'in', ts: t0 + 4000 + i * 20000, size: 2, data: 'ping' }, { s: '1', dir: 'out', ts: t0 + 4010 + i * 20000, size: 2, data: 'pong' });
const chat = [['in', '0{"sid":"Kx2","upgrades":[],"pingInterval":25000}'], ['out', '40'], ['in', '40{"sid":"Kx2b"}'], ['out', '42["join",{"room":"support-48213"}]'], ['in', '42["agent_assigned",{"agent":{"name":"Sam","id":77}}]'], ['out', '42["message",{"text":"Is the arc lamp dimmable?"}]'], ['in', '42["typing",{"agent":77}]'], ['in', '42["message",{"text":"Yes, with the inline dimmer.","agent":77}]'], ['in', '2'], ['out', '3']];
chat.forEach(([dir, data], i) => frames.push({ s: '2', dir, ts: t0 + 30000 + i * 3000, size: data.length, data }));
await call('wsFrames', { page: TAB.url, sockets: [{ s: '1', url: 'wss://shop.example/realtime?v=2', protocol: '', ts: t0 }, { s: '2', url: 'wss://chat.shop.example/socket.io/?EIO=4&transport=websocket', protocol: '', ts: t0 + 30000 }], frames }, csender);

await sleep(1800);
await call('checkpoint', { origin: ORIGIN, manual: true });
await sleep(300);
visit(2); // a later visit: new fields, a new deploy, auth now required, a removed endpoint
await sleep(1800);
await call('checkpoint', { origin: ORIGIN, manual: true });
await call('fullCheck', { origin: ORIGIN }).catch((e) => console.warn(e.message));
await call('gqlIntrospect', { origin: ORIGIN, url: ORIGIN + '/graphql' }).catch((e) => console.warn(e.message));
await sleep(1800);

// protection states for layout checks: protect=on (blocking, page loaded again) or protect=none (a page without trackers)
if (params.get('protect') === 'on') { await call('setBlocking', { origin: ORIGIN, on: true, tabId: TAB.id }); visit(2); request({ url: 'https://o4501.ingest.sentry.io/api/1/envelope/', method: 'POST' }); }
if (params.get('protect') === 'none') request({ url: TAB.url, type: 'main_frame', ct: 'text/html', body: '<html></html>', page: TAB.url });

if (params.has('new')) await call('wipeSite', { origin: ORIGIN }); // the page as it is before recording

// ------------------------------------------------------------------ more sites, for the start page only (home=one: just the shop)
if (params.has('home') && params.get('home') !== 'one') {
  const kb = await import('/background/kb.js');
  const GA = ['www.google-analytics.com', 'tracker']; const ADS = ['securepubads.g.doubleclick.net', 'tracker']; const META = ['connect.facebook.net', 'tracker'];
  const HOTJAR = ['static.hotjar.com', 'tracker']; const FONTS = ['fonts.gstatic.com', 'font']; const JSD = ['cdn.jsdelivr.net', 'script']; const CRITEO = ['static.criteo.net', 'tracker'];
  const DAYS = 86400000;
  const more = [
    { host: 'harbourpost.example', days: 0.1, requests: 1840, pages: 9, kb: 21400, score: [52, 'sketchy', { tracking: 35, input: 10, fingerprinting: 7 }], others: [GA, ADS, META, CRITEO, HOTJAR, FONTS], tech: { WordPress: '6.7.1', PHP: '', 'Google Analytics': '' }, headers: [1, 0, 0], paths: ['/wp-json/wp/v2/posts', '/wp-json/wp/v2/comments', '/newsletter/subscribe'], fields: { email: 'a@b.example', topics: ['harbour'] } },
    { host: 'tinykitchen.example', days: 2, requests: 412, pages: 6, kb: 9800, score: [24, 'watch', { tracking: 20, libraries: 4 }], others: [GA, META, JSD], tech: { jQuery: '3.4.1', Bootstrap: '4.6.2' }, headers: [1, 1, 0], vulnerable: ['jQuery', '3.4.1'], paths: ['/api/recipes/{id}', '/api/recipes/search?q', '/api/comments'], fields: { title: 'Soup', author: { name: 'Mo', email: 'mo@tinykitchen.example' } } },
    { host: 'my.northbank.example', days: 5, requests: 133, pages: 4, kb: 1900, score: [3, 'clean', { code: 3 }], others: [], tech: { Java: '', Angular: '17.3.0' }, headers: [1, 1, 1], paths: ['/api/accounts', '/api/accounts/{id}/transactions', '/api/session'], fields: { iban: 'x', balance: 12 } },
    { host: 'trailmaps.example', days: 17, requests: 265, pages: 3, kb: 14600, others: [GA, FONTS, JSD], tech: { 'Vue.js': '3.4.21', nginx: '' }, headers: [1, 0, 0], paths: ['/tiles/{id}/{id}/{id}', '/api/v1/routes', '/api/v1/elevation?lat&lon'], fields: { route: { length: 12, email: 'x@y.example' } } },
    { host: 'oldforum.example', days: 131, requests: 74, pages: 5, kb: 1200, score: [12, 'clean', { libraries: 8, tracking: 4 }], others: [GA], tech: { jQuery: '1.12.4', phpBB: '3.2' }, headers: [0, 0, 0], vulnerable: ['jQuery', '1.12.4'], paths: ['/viewtopic.php?t', '/ucp.php?mode'], fields: null },
  ];
  const { infer } = await import('/lib/schema.js');
  for (const s of more) {
    const origin = `https://${s.host}`; const ts = Date.now() - s.days * DAYS;
    const hosts = { [s.host]: { count: s.requests - s.others.length * 6, bytes: s.kb * 1000, thirdParty: false, categories: { document: s.pages, api: 20 } } };
    for (const [host, kind] of s.others) hosts[host] = { count: 6, bytes: 42000, thirdParty: true, categories: { [kind]: 6 } };
    await kb.put('sites', { origin, firstSeen: ts - DAYS, lastSeen: ts, requestCount: s.requests, hosts, tech: Object.fromEntries(Object.entries(s.tech).map(([name, version]) => [name, { kind: 'other', version }])), assets: {}, categories: { document: s.pages }, cookies: [], usage: {},
      securityHeaders: { 'strict-transport-security': s.headers[0] ? 'max-age=31536000' : null, 'content-security-policy': s.headers[1] ? "default-src 'self'" : null, 'x-frame-options': s.headers[2] ? 'DENY' : null },
      ...(s.score ? { sketchyScore: { score: s.score[0], level: s.score[1], breakdown: s.score[2], ts }, lastCheck: ts } : {}) });
    await kb.putMany('endpoints', s.paths.map((template, i) => ({ id: `${s.host}-${i}`, origin, method: 'GET', template, category: 'api', host: s.host, thirdParty: false, hits: 6 - i, statuses: { 200: 6 - i }, contentTypes: ['application/json'], examples: [], sources: ['network'], auth: [], reqHeaderNames: [], pages: ['/'], firstSeen: ts, lastSeen: ts, schema: s.fields && infer(s.fields), schemaHash: '' })));
    if (s.vulnerable) await kb.put('findings', { id: `${s.host}-v`, origin, source: 'sketchy', type: 'sketchy:vulnerable-library', category: 'libraries', severity: 'medium', ts, title: `${s.vulnerable.join(' ')}: 2 known vulnerabilities, fixed in 3.5.0`, detail: '', vuln: { name: s.vulnerable[0], version: s.vulnerable[1], severity: 'medium', fixed: '3.5.0', count: 2, list: [] } });
  }
}

// ------------------------------------------------------------------ render the real page
const view = params.get('view') || 'dashboard';
const page = ['popup', 'options', 'welcome'].includes(view) ? view : 'dashboard';
const html = await (await fetch(`/${page}/${page}.html`)).text();
const doc = new DOMParser().parseFromString(html, 'text/html');
const base = document.createElement('base');
base.href = `/${page}/`;
document.head.prepend(base);
for (const l of doc.querySelectorAll('link[rel=stylesheet]')) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: l.getAttribute('href') }));
for (const s of doc.body.querySelectorAll('script')) s.remove();
document.body.innerHTML = doc.body.innerHTML;
document.body.className = doc.body.className;
if (page === 'dashboard' && !params.has('home')) location.hash = '#' + encodeURIComponent(ORIGIN);
await import(`/${page}/${page}.js`);
await sleep(1500);
if (page === 'popup' && params.has('click')) for (const sel of params.get('click').split(',')) { document.querySelector(sel)?.click(); await sleep(400); }
if (page === 'dashboard') {
  const open = params.get('open'); // comma-separated data-k values to expand in the Summary
  if (open) { for (const k of open.split(',')) { const d = document.querySelector(`details[data-k="${k}"]`); if (d) d.open = true; } }
  const tab = params.get('tab');
  if (tab) location.hash = `#${encodeURIComponent(ORIGIN)}/${tab}`; // not a click: the <base> above would turn the link into another page
  await sleep(1200);
  const click = params.get('click');
  if (click) { document.querySelector(click)?.click(); await sleep(900); }
  const key = params.get('key'); // a shortcut, such as ctrl+k or ?, and what to type after it
  if (key) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: key.replace('ctrl+', ''), ctrlKey: key.startsWith('ctrl+'), bubbles: true, cancelable: true }));
    if (params.has('type')) { document.activeElement.value = params.get('type'); document.activeElement.dispatchEvent(new Event('input')); }
    await sleep(600);
  }
}
document.title = 'READY';
globalThis.previewReady = true; // the dashboard writes its own title again at the next refresh
