// Live-site check: SiteLore's real background code + real content script against public websites.
// Run: npm install && npm run live [-- https://site1 https://site2 …]   → live-report.json
// Fetches each homepage, up to 8 first-party scripts, robots.txt and the sitemap (like one page view).
// Network data is real (headers, HTML, JS bundles, robots.txt, sitemaps); the browser is mocked and
// the page DOM is linkedom (static HTML, page scripts are not executed).
import 'fake-indexeddb/auto';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';

const REPO = pathToFileURL(path.resolve(process.argv[2] || '.')).href;
const REPO_DIR = path.resolve(process.argv[2] || '.');
const DEFAULT_SITES = ['https://www.python.org/', 'https://wordpress.org/', 'https://github.com/', 'https://nextjs.org/', 'https://en.wikipedia.org/wiki/Main_Page', 'https://www.bbc.com/', 'https://vuejs.org/', 'https://www.mozilla.org/en-US/', 'https://httpbin.org/', 'https://developer.mozilla.org/en-US/'];
const SITES = process.argv.slice(3).length ? process.argv.slice(3) : DEFAULT_SITES;
const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts = {}) => realFetch(url, { ...opts, cache: undefined, headers: { 'user-agent': UA, accept: '*/*', 'accept-language': 'en-US,en;q=0.8', ...(opts.headers || {}) } });

const ev = () => { const fns = []; return { addListener: (f) => fns.push(f), removeListener() {}, hasListener: () => false, fns, fire: (...a) => fns.map((f) => f(...a)) }; };
const store = {};
const storageChanged = ev();
const filters = new Map();
let currentTab = { id: 1, url: 'about:blank' };
const errors = [];
const origErr = console.error;
console.error = (...a) => { errors.push(a.map((x) => (x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 300)); };
console.warn = () => {};

globalThis.browser = {
  storage: { local: {
    get: async (k) => (k == null ? { ...store } : typeof k === 'string' ? (k in store ? { [k]: structuredClone(store[k]) } : {}) : Object.fromEntries(Object.keys(k).map((x) => [x, store[x] ?? k[x]]))),
    set: async (o) => { for (const [k, v] of Object.entries(o)) { const old = store[k]; store[k] = structuredClone(v); storageChanged.fire({ [k]: { oldValue: old, newValue: v } }, 'local'); } },
  }, onChanged: storageChanged },
  runtime: { onMessage: ev(), sendMessage: async () => {}, getURL: (p) => 'moz-extension://x/' + p },
  tabs: { query: async () => [currentTab], onActivated: ev(), onUpdated: ev(), onRemoved: ev(), executeScript: async () => [], sendMessage: async () => ({ visible: [] }), create: async () => ({}) },
  browserAction: { setBadgeBackgroundColor() {}, setBadgeText() {} },
  contentScripts: { register: async () => ({ unregister: async () => {} }) },
  cookies: { getAll: async () => cookieJar, onChanged: ev() },
  permissions: { contains: async () => false },
  webRequest: {
    onBeforeRequest: ev(), onSendHeaders: ev(), onHeadersReceived: ev(), onBeforeRedirect: ev(), onCompleted: ev(), onErrorOccurred: ev(), onBeforeSendHeaders: ev(),
    filterResponseData: (id) => { const f = { write() {}, close() {}, disconnect() {} }; filters.set(id, f); return f; },
  },
};
let cookieJar = [];

await import(`${REPO}/background/main.js`);
const call = async (type, payload = {}, sender = {}) => {
  const [p] = browser.runtime.onMessage.fire({ type, ...payload }, sender);
  const r = await p;
  if (r && r.error) throw new Error(`${type}: ${r.error}`);
  return r;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let rid = 0;
const enc = new TextEncoder();
function fireRequest({ url, type, status = 200, headers = [], body }) {
  const id = String(++rid);
  const now = performance.timeOrigin + performance.now();
  const wr = browser.webRequest;
  wr.onBeforeRequest.fire({ requestId: id, tabId: currentTab.id, url, method: 'GET', type, timeStamp: now, documentUrl: type === 'main_frame' ? undefined : currentTab.url, originUrl: currentTab.url });
  wr.onSendHeaders.fire({ requestId: id, requestHeaders: [{ name: 'User-Agent', value: UA }] });
  wr.onHeadersReceived.fire({ requestId: id, statusCode: status, responseHeaders: headers });
  const f = filters.get(id);
  if (f) { filters.delete(id); if (body) f.ondata({ data: enc.encode(body).buffer }); f.onstop(); }
  wr.onCompleted.fire({ requestId: id, statusCode: status, fromCache: false, responseSize: body?.length || 0, timeStamp: now + 20, url });
}
const headerList = (res) => {
  const out = [];
  res.headers.forEach((v, k) => { if (k !== 'set-cookie') out.push({ name: k, value: v }); });
  for (const c of res.headers.getSetCookie?.() || []) out.push({ name: 'set-cookie', value: c });
  return out;
};
async function get(url, max = 3_000_000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctl.signal });
    const text = (await res.text()).slice(0, max);
    return { res, text };
  } finally { clearTimeout(t); }
}

/** Run the real content/content.js against the page's HTML in a linkedom window. */
async function runContentScript(html, url, sender) {
  const { window, document } = parseHTML(html);
  const timers = [];
  const memStorage = () => { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
  const u = new URL(url);
  const ctx = {
    document, location: { href: url, origin: u.origin, hostname: u.hostname, protocol: u.protocol, pathname: u.pathname },
    navigator: { userAgent: UA }, URL, URLSearchParams, TextEncoder, TextDecoder, console: { log() {}, warn() {}, error() {} },
    innerWidth: 1280, innerHeight: 800, localStorage: memStorage(), sessionStorage: memStorage(),
    indexedDB: { databases: async () => [] }, Node: window.Node, HTMLElement: window.HTMLElement, NodeFilter: window.NodeFilter || { SHOW_COMMENT: 128 },
    getComputedStyle: () => ({ opacity: '1', visibility: 'visible', display: 'block', pointerEvents: 'auto', clipPath: 'none', position: 'static' }),
    setTimeout: (f, ms) => { const h = setTimeout(f, ms); timers.push(h); return h; }, clearTimeout,
    setInterval: () => 0, clearInterval() {}, requestIdleCallback: (f) => setTimeout(f, 0),
    addEventListener: () => {}, removeEventListener() {},
    browser: { runtime: { sendMessage: (m) => call(m.type, m, sender).catch((e) => { errors.push('content→' + e.message); return null; }), onMessage: { addListener() {} } } },
  };
  if (!document.elementFromPoint) document.elementFromPoint = () => null;
  Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
  // linkedom gaps vs a real browser: document.scripts/links/forms and absolute .src/.href/.action
  for (const [prop, sel] of [['scripts', 'script'], ['links', 'a[href],area[href]'], ['forms', 'form'], ['images', 'img']]) {
    try { Object.defineProperty(document, prop, { get: () => document.querySelectorAll(sel), configurable: true }); } catch { /* */ }
  }
  for (const name of ['HTMLScriptElement', 'HTMLAnchorElement', 'HTMLLinkElement', 'HTMLImageElement', 'HTMLIFrameElement', 'HTMLFormElement', 'HTMLAreaElement', 'HTMLSourceElement']) {
    const C = window[name];
    if (!C) continue;
    for (const attr of ['src', 'href', 'action']) {
      Object.defineProperty(C.prototype, attr, { configurable: true, get() { const v = this.getAttribute(attr); if (v == null) return attr === 'action' ? url : ''; try { return new URL(v, url).href; } catch { return v; } } });
    }
  }
  if (window.HTMLElement && !('innerText' in window.HTMLElement.prototype)) Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  if (window.Element && !window.Element.prototype.getBoundingClientRect) window.Element.prototype.getBoundingClientRect = () => ({ width: 100, height: 20, left: 0, top: 0, right: 100, bottom: 20 });
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(REPO_DIR, 'content/techprobe.js'), 'utf8'), ctx, { filename: 'techprobe.js' });
  vm.runInContext(fs.readFileSync(path.join(REPO_DIR, 'content/content.js'), 'utf8'), ctx, { filename: 'content.js' });
  await sleep(4200); // harvest at 1.2 s, tech probe at 2.7 s, DOM scan at 2.5 s
  for (const h of timers) clearTimeout(h);
}

process.on('uncaughtException', (e) => errors.push('UNCAUGHT ' + (e.stack || e).toString().split('\n').slice(0, 2).join(' | ')));
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + String(e?.stack || e).split('\n').slice(0, 2).join(' | ')));
const report = [];
await call('updateTechDb').catch((e) => errors.push('techdb ' + e.message));
for (const start of SITES) {
  const t0 = Date.now();
  const errStart = errors.length;
  const r = { site: start };
  try {
    const { res, text: html } = await get(start);
    const finalUrl = res.url;
    const origin = new URL(finalUrl).origin;
    r.origin = origin; r.status = res.status; r.htmlKB = Math.round(html.length / 1024);
    currentTab = { id: currentTab.id + 1, url: finalUrl };
    const sender = { tab: currentTab };
    cookieJar = (res.headers.getSetCookie?.() || []).map((c) => {
      const [nv, ...attrs] = c.split(';'); const [name, ...v] = nv.split('=');
      const a = attrs.join(';').toLowerCase();
      return { name: name.trim(), value: v.join('=').trim(), domain: new URL(origin).hostname, path: '/', httpOnly: a.includes('httponly'), secure: a.includes('secure'), sameSite: /samesite=none/.test(a) ? 'no_restriction' : /samesite=strict/.test(a) ? 'strict' : 'lax', session: !/expires|max-age/.test(a), hostOnly: true, storeId: '0' };
    });
    await call('toggleCapture', { origin, on: true });
    fireRequest({ url: finalUrl, type: 'main_frame', status: res.status, headers: headerList(res), body: html });
    // sub-resources referenced by the HTML (first-party scripts fetched for real, others metadata only)
    const { document } = parseHTML(html);
    const abs = (x) => { try { return new URL(x, finalUrl).href; } catch { return null; } };
    const scripts = [...document.querySelectorAll('script[src]')].map((s) => abs(s.getAttribute('src'))).filter(Boolean);
    const styles = [...document.querySelectorAll('link[rel~=stylesheet][href]')].map((s) => abs(s.getAttribute('href'))).filter(Boolean);
    const imgs = [...document.querySelectorAll('img[src]')].map((s) => abs(s.getAttribute('src'))).filter((x) => x && /^https?:/.test(x)).slice(0, 25);
    r.scripts = scripts.length;
    let fetched = 0;
    for (const s of scripts.slice(0, 40)) {
      const sameSite = new URL(s).hostname.split('.').slice(-2).join('.') === new URL(origin).hostname.split('.').slice(-2).join('.');
      if (sameSite && fetched < 8) {
        try { const g = await get(s, 2_000_000); fetched++; fireRequest({ url: s, type: 'script', status: g.res.status, headers: headerList(g.res), body: g.text }); continue; } catch { /* fall through */ }
      }
      fireRequest({ url: s, type: 'script', headers: [{ name: 'content-type', value: 'application/javascript' }] });
    }
    for (const s of styles.slice(0, 15)) fireRequest({ url: s, type: 'stylesheet', headers: [{ name: 'content-type', value: 'text/css' }] });
    for (const s of imgs) fireRequest({ url: s, type: 'image', headers: [{ name: 'content-type', value: 'image/png' }] });
    await runContentScript(html, finalUrl, sender);
    await sleep(1700);
    const scan = await call('scanJS', { origin }).catch((e) => ({ message: 'ERR ' + e.message }));
    const hunt = await call('findHidden', { origin }).catch((e) => ({ message: 'ERR ' + e.message }));
    await call('detectTech', { origin }).catch((e) => errors.push('detectTech ' + e.message));
    const sk = await call('detectSketchy', { origin }).catch((e) => ({ message: 'ERR ' + e.message }));
    const cp = await call('checkpoint', { origin }).catch((e) => ({ message: 'ERR ' + e.message }));
    const [site, eps, findings, st, pages] = await Promise.all([call('getSite', { origin }), call('getEndpoints', { origin }), call('getFindings', { origin }), call('getStorage', { origin }), call('getPages', { origin })]);
    const exp = await call('exportSite', { origin });
    const { markdownReport } = await import(`${REPO}/lib/report.js`);
    r.reportKB = Math.round(markdownReport(exp).length / 1024);
    const { toOpenAPI } = await import(`${REPO}/lib/openapi.js`);
    const spec = toOpenAPI(exp);
    r.openapi = { operations: spec['x-sitelore'].operations, paths: Object.keys(spec.paths).length, skipped: spec['x-sitelore'].skipped };
    if (process.env.SITELORE_DUMP) fs.writeFileSync(path.join(process.env.SITELORE_DUMP, `${new URL(origin).hostname}.json`), JSON.stringify(exp));
    const bySrc = {}; const byCat = {};
    for (const e of eps) { for (const s of e.sources) bySrc[s] = (bySrc[s] || 0) + 1; byCat[e.category] = (byCat[e.category] || 0) + 1; }
    r.endpoints = eps.length; r.bySource = bySrc; r.byCategory = byCat;
    r.jsscanSample = eps.filter((e) => e.sources.includes('jsscan')).slice(0, 12).map((e) => e.template);
    r.inline = eps.filter((e) => e.method === 'INLINE').map((e) => e.template);
    r.tech = Object.entries(site.tech || {}).map(([n, t]) => `${n}${t.version ? ' ' + t.version : ''}${t.source === 'webappanalyzer' ? '' : '*'}`);
    r.findings = findings.map((f) => `[${f.severity}] ${f.type}: ${f.title}`.slice(0, 160));
    r.secrets = findings.filter((f) => f.type === 'secret').map((f) => `${f.title} | ${String(f.evidence).slice(0, 100)}`);
    r.storage = st.entries.map((e) => `${e.area}:${e.key}=${e.kind}`);
    r.page = pages[0] ? { title: pages[0].title, scripts: pages[0].scripts?.length, forms: pages[0].forms?.length, feeds: pages[0].feeds?.length, comments: pages[0].comments?.length, hiddenLinks: pages[0].hiddenLinks?.length, inlineKinds: pages[0].inlineKinds } : null;
    r.scan = scan.message; r.hunt = hunt.message; r.sketchy = sk.message; r.checkpoint = cp.message;
  } catch (e) { r.crash = e.stack?.split('\n').slice(0, 3).join(' | '); }
  r.errors = errors.slice(errStart);
  r.seconds = ((Date.now() - t0) / 1000).toFixed(1);
  report.push(r);
  process.stderr.write(`done ${start} in ${r.seconds}s\n`);
}
fs.writeFileSync('live-report.json', JSON.stringify(report, null, 1));
for (const r of report) origErr(`${r.crash ? 'CRASH' : 'ok   '} ${r.site}  ${r.endpoints ?? 0} endpoints · ${r.findings?.length ?? 0} findings · tech: ${(r.tech || []).slice(0, 6).join(', ')}${r.errors?.length ? ` · ${r.errors.length} errors` : ''}`);
origErr('wrote live-report.json');
process.exit(0);
