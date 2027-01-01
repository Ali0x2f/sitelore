// HAR 1.2 (HTTP Archive) from the recorded requests, for the network tools of browsers and other
// analysers. Pure: no browser APIs. Format: http://www.softwareishard.com/blog/har-12-spec/
import { maskBody } from './snippets.js';
import { redactString, redactUrl } from './redact.js';
import { safeUrl, tryParseJSON } from './util.js';

const REDIRECT = new Set([301, 302, 303, 307, 308]);
const STATUS_TEXT = { 101: 'Switching Protocols', 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 206: 'Partial Content', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 410: 'Gone', 422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };
// the names Chrome uses, so its filters by kind work
const KIND = { main_frame: 'document', sub_frame: 'document', stylesheet: 'stylesheet', script: 'script', image: 'image', imageset: 'image', font: 'font', media: 'media', xmlhttprequest: 'xhr', websocket: 'websocket', ping: 'ping' };
const SAME_MOMENT = 5000; // a sample and its request are saved together

const count = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);
const iso = (ts) => new Date(ts).toISOString();
const isTime = (ts) => Number.isFinite(ts) && Math.abs(ts) <= 8.64e15;
const byteLength = (s) => new TextEncoder().encode(s).length;

/** Which sample belongs to which request: the same address at the same moment. */
function pair(requests, samples) {
  const byKey = new Map();
  const id = (x) => JSON.stringify([x.endpointId, redactUrl(x.url)]);
  for (const r of requests) if (r.endpointId) byKey.set(id(r), [...(byKey.get(id(r)) || []), r]);
  const out = new Map();
  for (const s of samples) {
    const near = (byKey.get(id(s)) || []).filter((r) => !out.has(r) && (s.status ?? null) === (r.status ?? null) && Math.abs((r.ts || 0) - (s.ts || 0)) <= SAME_MOMENT)
      .sort((a, b) => Math.abs(a.ts - s.ts) - Math.abs(b.ts - s.ts))[0];
    if (near) out.set(near, s);
  }
  return out;
}

function postData(text, sent) {
  const body = maskBody(text);
  const form = tryParseJSON(body) === undefined && /^[^=&\s{[<]+=[^\n]*$/.test(body);
  const params = form ? [...new URLSearchParams(body)].map(([name, value]) => ({ name, value })) : [];
  const boundary = /name="/.test(body) && /^--([^\r\n]+)/.exec(body)?.[1];
  const known = /^[\w.+-]{1,60}\/[\w.+-]{1,80}(;\s*charset=[\w-]{1,20})?$/i.test(sent || '') && !/^multipart\//i.test(sent);
  return { mimeType: known ? sent : form ? 'application/x-www-form-urlencoded' : tryParseJSON(body) !== undefined ? 'application/json' : boundary ? `multipart/form-data; boundary=${boundary}` : 'text/plain', params, text: body, comment: 'Secrets and personal fields are masked. Long bodies are cut.' };
}

/**
 * @param data  knowledge-base export: { site, requests, samples, pages }
 * @param opts  { version: of SiteLore }
 */
export function toHAR(data, { version = '' } = {}) {
  const requests = (data?.requests || []).filter((r) => r && typeof r.url === 'string' && isTime(r.ts))
    .map((r) => ({ r, start: isTime(r.start) ? r.start : r.ts - (count(r.duration) || 0) })).sort((a, b) => a.start - b.start); // ts is when it ended
  const samples = pair(requests.map((x) => x.r), (data?.samples || []).filter(Boolean));
  const titles = new Map((data?.pages || []).filter(Boolean).map((p) => [p.url, p.title]));

  const pages = new Map();
  const entries = requests.map(({ r, start }) => {
    const url = redactUrl(r.url);
    const startedDateTime = iso(start);
    if (r.pageUrl && !pages.has(r.pageUrl)) {
      const address = redactUrl(r.pageUrl);
      pages.set(r.pageUrl, { startedDateTime, id: `page_${pages.size + 1}`, title: redactString(String(titles.get(r.pageUrl) || address)), pageTimings: { onContentLoad: -1, onLoad: -1 }, comment: address });
    }
    const sample = samples.get(r);
    const status = count(r.status) || 0;
    const mimeType = r.contentType || '';
    const text = typeof sample?.body === 'string' && sample.body ? maskBody(sample.body) : undefined;
    const took = count(r.duration);
    const wait = took != null && count(r.wait) != null ? Math.min(took, count(r.wait)) : null; // until the answer began, kept since 0.6.0
    const weight = r.size === 0 && r.start == null ? null : count(r.size); // earlier versions stored 0 for "not known"
    const size = r.fromCache ? 0 : weight ?? -1;
    return {
      ...(r.pageUrl ? { pageref: pages.get(r.pageUrl).id } : {}),
      startedDateTime, time: took ?? 0,
      request: {
        method: String(r.method || 'GET'), url, httpVersion: 'unknown', cookies: [],
        headers: [], queryString: [...(safeUrl(url)?.searchParams || [])].map(([name, value]) => ({ name, value })),
        ...(sample?.requestBody ? { postData: postData(sample.requestBody, sample.requestType) } : {}),
        headersSize: -1, bodySize: -1,
      },
      response: {
        status, statusText: STATUS_TEXT[status] || '', httpVersion: 'unknown', cookies: [],
        headers: mimeType ? [{ name: 'Content-Type', value: mimeType }] : [],
        content: { size: text !== undefined && !/…$/.test(sample.body) ? byteLength(sample.body) : r.encoding && r.encoding !== 'none' ? -1 : weight ?? -1 /* the format wants the unpacked size */, mimeType: mimeType || 'x-unknown',
          ...(text !== undefined ? { text, comment: `Secrets and personal fields are masked.${/…$/.test(sample.body) || sample.truncated ? ' The end is missing: long bodies are cut.' : ''}` } : {}) },
        redirectURL: REDIRECT.has(status) ? redactUrl(String(r.redirects?.at(-1)?.to || '')) : '',
        headersSize: -1, bodySize: size,
        ...(r.error ? { _error: String(r.error) } : {}),
      },
      cache: {},
      // the format has no "unknown" for the last three: when only the total is known, it is all waiting
      timings: { blocked: -1, dns: -1, connect: -1, ssl: -1, send: 0, wait: wait ?? took ?? 0, receive: wait == null ? 0 : took - wait, ...(wait == null ? { comment: took == null ? 'Not recorded' : 'Only the total is recorded' } : {}) },
      _resourceType: Object.hasOwn(KIND, r.type) ? KIND[r.type] : 'other',
      ...(r.fromCache ? { _fromCache: 'disk' } : {}),
    };
  });
  return { log: {
    version: '1.2', creator: { name: 'SiteLore', version: String(version) }, pages: [...pages.values()], entries,
    comment: 'Made from what SiteLore recorded while browsing. Cookies and request headers are left out.',
  } };
}
