// Network capture: metadata for EVERY request, bodies only for text/API responses.
import { originOf, safeUrl, isThirdParty, topUrlOf } from '../lib/util.js';
import { wantsBody } from '../lib/classify.js';
import { keepHeaders } from '../lib/security.js';
import { authName } from '../lib/redact.js';
import { getSettings } from './settings.js';
import { wasBlocked } from './protect.js';

const pending = new Map();   // requestId -> record
const chains = new Map();    // requestId -> redirects so far (every hop reuses the request id)
const tabTop = new Map();    // tabId -> top-level document URL (fallback only)
const loads = new Map();     // tabId -> { next, now, before }: page loads, each { requestId, id, url }
let lastLoad = 0;
const handed = new Map();    // "GET address" -> records given to the page's service worker, oldest first
const WORKER_WAIT = 3000;
const REQ_BODY_CAP = 64 * 1024;
const NOTABLE_RES_HEADERS = new Set([
  'server', 'x-powered-by', 'x-generator', 'x-aspnet-version', 'x-runtime', 'via',
  'cf-ray', 'x-vercel-id', 'x-nf-request-id', 'x-amz-cf-id', 'x-served-by', 'x-fastly-request-id',
  'x-akamai-transformed', 'x-shopid', 'x-nextjs-cache', 'content-security-policy',
  'access-control-allow-origin', 'access-control-allow-credentials', 'cache-control',
  'x-frame-options', 'strict-transport-security', 'x-ratelimit-limit', 'x-request-id', 'link',
]);

let sink = () => {};
// settings are read synchronously inside the (blocking) listeners
let settingsCache = { bodyCapBytes: 2 * 1024 * 1024, captureAll: false, enabledSites: [] };
const isCaptured = (origin) => settingsCache.captureAll || (settingsCache.enabledSites || []).includes(origin);

const bare = (u) => (u || '').split('#')[0];

/** Name of the page load a request belongs to: the time (ms) its first request to this site started. */
function loadOf(d) {
  const tab = loads.get(d.tabId) || {};
  if (d.type === 'main_frame') {
    // the hops of a redirect reuse the request id and stay one load, unless another site sent the browser here
    const hop = tab.next?.requestId === d.requestId && !isThirdParty(safeUrl(tab.next.url)?.hostname, safeUrl(d.url)?.hostname);
    tab.next = { requestId: d.requestId, id: hop ? tab.next.id : (lastLoad = Math.max(lastLoad + 1, Math.round(d.timeStamp) || 0)), url: bare(d.url) };
    loads.set(d.tabId, tab);
    return tab.next.id;
  }
  // until the new page has answered, the old one is still open; it may also send a last signal after that
  const doc = d.frameId === 0 ? bare(d.documentUrl) : '';
  if (doc && doc === tab.next?.url && doc !== tab.now?.url) openLoad(tab);
  return (doc && doc === tab.before?.url && doc !== tab.now?.url ? tab.before : tab.now)?.id;
}
function openLoad(tab) { tab.before = tab.now; tab.now = tab.next; tab.next = null; }

/** What the answer says about compression and about keeping a copy, for lib/speed.js. */
function transferFacts(headers) {
  const get = (name) => (headers || []).find((h) => h.name.toLowerCase() === name)?.value;
  const cacheControl = (get('cache-control') || '').slice(0, 200);
  const expires = get('expires');
  const out = { encoding: (get('content-encoding') || 'none').slice(0, 20), cacheControl, validator: get('last-modified') ? 'date' : get('etag') ? 'etag' : undefined };
  if (expires != null && !/max-age/i.test(cacheControl)) {
    // a date that cannot be read ("0", "-1") means already expired
    out.expiresIn = Math.max(0, Math.round((Date.parse(expires) - (Date.parse(get('date')) || Date.now())) / 1000)) || 0;
  }
  return out;
}

/** Firefox gives the fields of a file upload as if it were an ordinary form, and of a file only its name. */
function asMultipart(form) {
  const line = '--SiteLoreFormBoundary';
  const parts = [...new URLSearchParams(form)].map(([k, v]) => `${line}\r\nContent-Disposition: form-data; name="${k.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}"\r\n\r\n${v}\r\n`);
  return `${parts.join('')}${line}--\r\n`;
}

function decodeRequestBody(rb) {
  if (!rb) return undefined;
  if (rb.formData) {
    const p = new URLSearchParams();
    for (const [k, vs] of Object.entries(rb.formData)) for (const v of vs) p.append(k, v ?? '');
    return p.toString().slice(0, REQ_BODY_CAP);
  }
  if (rb.raw?.length) {
    let total = 0;
    const parts = [];
    for (const r of rb.raw) {
      if (!r.bytes) continue;
      parts.push(new Uint8Array(r.bytes));
      total += r.bytes.byteLength;
      if (total > REQ_BODY_CAP) break;
    }
    const buf = new Uint8Array(Math.min(total, REQ_BODY_CAP));
    let off = 0;
    for (const p of parts) { const n = Math.min(p.length, buf.length - off); buf.set(p.subarray(0, n), off); off += n; if (off >= buf.length) break; }
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }
  return undefined;
}

function headerMap(list, allow) {
  const out = {};
  for (const h of list || []) {
    const k = h.name.toLowerCase();
    if (!allow || allow.has(k)) out[k] = (h.value || '').slice(0, 300);
  }
  return out;
}

function finish(rec) {
  if (rec.finished || !rec.completed || !rec.bodyDone) return;
  rec.finished = true;
  pending.delete(rec.requestId);
  try { sink(rec); } catch (e) { console.error('[sitelore] sink', e); }
}

function charsetOf(ct) {
  const m = /charset=["']?([\w-]+)/i.exec(ct || '');
  return m ? m[1] : 'utf-8';
}

function attachFilter(rec, capBytes) {
  let filter;
  try { filter = browser.webRequest.filterResponseData(rec.requestId); } catch { return; }
  rec.bodyDone = false;
  const chunks = [];
  let size = 0;
  filter.ondata = (e) => {
    filter.write(e.data); // pass-through, the page is never affected
    if (size < capBytes) { chunks.push(e.data); size += e.data.byteLength; } else rec.truncated = true;
  };
  filter.onstop = () => {
    try { filter.close(); } catch { /* already closed */ }
    try {
      let dec;
      try { dec = new TextDecoder(charsetOf(rec.contentType)); } catch { dec = new TextDecoder('utf-8'); }
      let text = '';
      for (const c of chunks) text += dec.decode(c, { stream: true });
      text += dec.decode();
      rec.body = text;
      rec.bodySize = size;
    } catch (e) { rec.bodyError = String(e); }
    rec.bodyDone = true;
    finish(rec);
  };
  filter.onerror = () => { rec.bodyError = filter.error; rec.bodyDone = true; finish(rec); };
}

/** Firefox hands a request to the service worker of the page as a "redirect" to the same address, without a
 *  status. What follows, if the worker asks the network, is the real request. If nothing follows, the worker
 *  answered itself, and its answer cannot be seen from here. */
function handOver(rec) {
  const key = `${rec.method} ${rec.url}`;
  const entry = { rec, key, timer: setTimeout(() => {
    dropHanded(key, entry);
    if (pending.get(rec.requestId) !== rec) return;
    rec.completed = true;
    finish(rec);
  }, WORKER_WAIT) };
  handed.set(key, [...(handed.get(key) || []), entry]);
}
function dropHanded(key, entry) {
  const list = (handed.get(key) || []).filter((x) => x !== entry);
  if (list.length) handed.set(key, list); else handed.delete(key);
}
/** The network is asked after all: the record of the hand-over is not a request of its own. Returns it. */
function takeBack(d) {
  const key = `${d.method} ${d.url}`;
  const entry = (handed.get(key) || [])[0];
  if (!entry) return undefined;
  clearTimeout(entry.timer);
  dropHanded(key, entry);
  if (pending.get(entry.rec.requestId) === entry.rec) pending.delete(entry.rec.requestId);
  return entry.rec;
}

// The blocking listener makes Firefox wait for SiteLore on every response, so all of them are only
// registered while at least one site is being captured.
const LISTENERS = {
  onBeforeRequest: [(d) => {
    if (d.incognito) return; // private windows are never recorded
    const given = takeBack(d);
    // a worker that passes a request on asks without a tab: this is still the request of the page
    if (given && d.tabId < 0) { given.requestId = d.requestId; pending.set(d.requestId, given); return; }
    if (d.tabId < 0) return; // extension/background traffic (our own LLM calls) is never captured
    if (d.type === 'main_frame') tabTop.set(d.tabId, d.url);
    const load = loadOf(d);
    const topUrl = topUrlOf(d, tabTop.get(d.tabId));
    const origin = originOf(topUrl);
    const chain = chains.get(d.requestId) || [];
    chains.delete(d.requestId);
    pending.delete(d.requestId); // a redirect to a site that is not captured must not keep the old record alive
    if (!origin || !isCaptured(origin)) return;
    const rec = {
      requestId: d.requestId, tabId: d.tabId, origin, topHost: safeUrl(topUrl)?.hostname,
      pageUrl: d.type === 'main_frame' ? d.url : (d.documentUrl || topUrl),
      url: d.url, method: d.method, type: d.type, ts: d.timeStamp, load,
      initiator: d.originUrl, requestBody: decodeRequestBody(d.requestBody), isForm: !!d.requestBody?.formData,
      urlClassification: d.urlClassification, redirects: [...chain], completed: false, bodyDone: true,
    };
    pending.set(d.requestId, rec);
  }, ['requestBody']],

  onSendHeaders: [(d) => {
    const rec = pending.get(d.requestId);
    if (!rec) return;
    const names = [];
    const auth = [];
    for (const h of d.requestHeaders || []) {
      const k = h.name.toLowerCase();
      if (k === 'cache-control' && /no-cache/i.test(h.value || '') && rec.type === 'main_frame') rec.forced = true; // reloaded without the browser's copies
      if (k === 'authorization') auth.push(authName((h.value || '').trim().split(/\s/)[0]));
      else if (k === 'cookie') auth.push('cookie');
      else if (/^x-(api-key|auth|access-token|csrf|xsrf)/.test(k)) auth.push(k);
      if (k === 'content-type') rec.reqContentType = h.value;
      if (/^x-|^apollo|graphql/.test(k)) names.push(k);
    }
    if (rec.isForm && /^multipart\/form-data/i.test(rec.reqContentType || '')) rec.requestBody = asMultipart(rec.requestBody);
    rec.reqHeaderNames = names;   // names only, never values
    rec.auth = [...new Set(auth)];
  }, ['requestHeaders']],

  onHeadersReceived: [(d) => {
    const rec = pending.get(d.requestId);
    if (!rec) return {};
    rec.status = d.statusCode;
    rec.wait ??= Math.round(d.timeStamp - rec.ts); // a copy that is checked with the server reports its headers twice
    rec.transfer = transferFacts(d.responseHeaders);
    rec.resHeaders = headerMap(d.responseHeaders, NOTABLE_RES_HEADERS);
    if (rec.type === 'main_frame') {
      rec.secHeaders = keepHeaders(d.responseHeaders); // complete, for the security report
      // full document headers (minus Set-Cookie values) for technology fingerprinting
      rec.docHeaders = {};
      for (const h of d.responseHeaders || []) {
        const k = h.name.toLowerCase();
        if (k !== 'set-cookie') rec.docHeaders[k] = String(h.value || '').slice(0, 300);
      }
    }
    const ct = (d.responseHeaders || []).find((h) => h.name.toLowerCase() === 'content-type');
    const cl = (d.responseHeaders || []).find((h) => h.name.toLowerCase() === 'content-length');
    rec.contentType = ct?.value || '';
    if (/^\d+$/.test(cl?.value || '')) rec.contentLength = Number(cl.value);
    rec.setCookies = (d.responseHeaders || []).filter((h) => h.name.toLowerCase() === 'set-cookie')
      .map((h) => (h.value || '').split('=')[0].trim()).filter(Boolean); // cookie NAMES only
    if (rec.type === 'main_frame') {
      const tab = loads.get(rec.tabId);
      const stays = (d.statusCode >= 300 && d.statusCode < 400 && d.statusCode !== 304) || d.statusCode === 204 || d.statusCode === 205
        || /^\s*attachment/i.test((d.responseHeaders || []).find((h) => h.name.toLowerCase() === 'content-disposition')?.value || '');
      if (!stays && tab?.next?.requestId === rec.requestId) openLoad(tab);
    }
    if (rec.type === 'websocket') { rec.completed = true; finish(rec); return {}; }
    const okStatus = d.statusCode >= 200 && d.statusCode < 300 && d.statusCode !== 204;
    const huge = rec.contentLength > 20 * 1024 * 1024;
    const thirdParty = isThirdParty(safeUrl(rec.url)?.hostname, rec.topHost);
    // Only tee bodies we will actually keep: 2xx text/API responses, first party unless allowed.
    if (okStatus && !huge && (!thirdParty || settingsCache.storeThirdPartyBodies) && wantsBody(rec.type, rec.contentType) && !rec.filterAttached) {
      rec.filterAttached = true;
      attachFilter(rec, settingsCache.bodyCapBytes);
    }
    return {};
  }, ['blocking', 'responseHeaders']],

  onBeforeRedirect: [(d) => {
    const rec = pending.get(d.requestId);
    if (!rec) return;
    if (!d.statusCode && d.redirectUrl === d.url) {
      if (rec.redirects.length) chains.set(d.requestId, rec.redirects.slice(-20));
      handOver(rec);
      return;
    }
    // this hop is finished: record it, and hand the chain to the next hop (same request id)
    rec.redirects.push({ from: d.url, to: d.redirectUrl, status: d.statusCode });
    chains.set(d.requestId, rec.redirects.slice(-20));
    if (chains.size > 500) chains.delete(chains.keys().next().value);
    rec.isHop = true;
    rec.status = d.statusCode || rec.status;
    rec.duration = Math.round(d.timeStamp - rec.ts);
    rec.completed = true;
    rec.bodyDone = true;
    finish(rec);
  }],

  onCompleted: [(d) => {
    chains.delete(d.requestId);
    const rec = pending.get(d.requestId);
    if (!rec) return;
    rec.completed = true;
    rec.status = d.statusCode;
    rec.fromCache = d.fromCache;
    rec.ip = d.ip;
    rec.responseSize = d.responseSize;
    rec.duration = Math.round(d.timeStamp - rec.ts);
    rec.finalUrl = d.url;
    finish(rec);
  }],

  onErrorOccurred: [(d) => {
    chains.delete(d.requestId);
    const rec = pending.get(d.requestId);
    if (!rec) return;
    if (wasBlocked(d.requestId)) { pending.delete(d.requestId); return; } // SiteLore stopped it: no failure, and nobody was contacted
    rec.error = d.error;
    rec.completed = true;
    rec.bodyDone = true;
    rec.duration = Math.round(d.timeStamp - rec.ts);
    finish(rec);
  }],
};

let listening = false;
function listen(on) {
  if (on === listening) return;
  listening = on;
  for (const [name, [fn, extra]] of Object.entries(LISTENERS)) {
    const event = browser.webRequest[name];
    if (on) event.addListener(fn, { urls: ['<all_urls>'] }, ...(extra ? [extra] : []));
    else event.removeListener(fn);
  }
  if (!on) { pending.clear(); chains.clear(); loads.clear(); for (const e of [...handed.values()].flat()) clearTimeout(e.timer); handed.clear(); } // their remaining events will not arrive
}

/** Apply the current settings now. Callers that reload a page next must not depend on the storage event. */
export async function syncCapture() {
  settingsCache = await getSettings();
  if (started) listen(settingsCache.captureAll || settingsCache.enabledSites.length > 0);
}

let started = false;
export function startCapture({ onRecord }) {
  sink = onRecord;
  started = true;
  // registered right away, before the settings are read: Firefox holds back the first requests of a
  // browser start only for listeners that are added synchronously
  listen(true);
  syncCapture().catch((e) => console.error('[sitelore] capture', e));

  browser.tabs.onRemoved.addListener((tabId) => { tabTop.delete(tabId); loads.delete(tabId); });

  setInterval(sweepPending, 30000);
}

/** Requests that stay open (event streams, long downloads) are recorded once they have answered;
 *  ones that never answer are forgotten after 10 minutes. */
export function sweepPending() {
  const now = performance.timeOrigin + performance.now();
  for (const [id, rec] of pending) {
    const age = now - rec.ts;
    if (age < 120000) continue;
    if (rec.status && (rec.bodyDone || age > 600000)) {
      rec.stillOpen = true;
      rec.completed = true;
      rec.bodyDone = true;
      finish(rec);
    } else if (age > 600000) pending.delete(id);
  }
}

browser.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.settings) syncCapture().catch((e) => console.error('[sitelore] capture', e));
});
