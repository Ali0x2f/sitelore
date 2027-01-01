import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHAR } from '../lib/har.js';

const O = 'https://shop.example.com';
const req = (o = {}) => ({ origin: O, ts: 100000, method: 'GET', url: `${O}/api/a?x=1&x=2`, type: 'xmlhttprequest', status: 200, size: 2100, duration: 250, contentType: 'application/json', endpointId: 'e1', pageUrl: `${O}/home`, ...o });
const NUMBER = (v) => typeof v === 'number' && Number.isFinite(v);

/** The fields HAR 1.2 requires. */
function check(har) {
  const { log } = JSON.parse(JSON.stringify(har));
  assert.equal(log.version, '1.2');
  assert.ok(log.creator.name && typeof log.creator.version === 'string');
  const ids = new Set(log.pages.map((p) => p.id));
  for (const p of log.pages) assert.ok(!Number.isNaN(Date.parse(p.startedDateTime)) && p.title && p.pageTimings.onLoad === -1);
  for (const e of log.entries) {
    assert.match(e.startedDateTime, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    if ('pageref' in e) assert.ok(ids.has(e.pageref));
    for (const k of ['method', 'url', 'httpVersion']) assert.equal(typeof e.request[k], 'string');
    for (const k of ['statusText', 'httpVersion', 'redirectURL']) assert.equal(typeof e.response[k], 'string');
    for (const list of [e.request.cookies, e.request.headers, e.request.queryString, e.response.cookies, e.response.headers]) assert.ok(Array.isArray(list));
    assert.ok([e.time, e.response.status, e.response.content.size, e.request.headersSize, e.request.bodySize, e.response.headersSize, e.response.bodySize].every(NUMBER));
    assert.equal(typeof e.response.content.mimeType, 'string');
    assert.deepEqual(e.cache, {});
    const t = e.timings;
    assert.ok(t.send >= 0 && t.wait >= 0 && t.receive >= 0);
    assert.equal(e.time, t.send + t.wait + t.receive, 'the parts add up');
    assert.deepEqual([t.blocked, t.dns, t.connect, t.ssl], [-1, -1, -1, -1]);
  }
  return log;
}

test('entries are in order, start when the request started and carry the sample of that moment', () => {
  const log = check(toHAR({
    requests: [req({ ts: 200000 }), req({ ts: 100000 }), req({ ts: 150000, endpointId: undefined, url: 'https://cdn.example/x.png', type: 'image', fromCache: true, contentType: '' })],
    samples: [{ endpointId: 'e1', url: `${O}/api/a?x=1&x=2`, ts: 200001, status: 200, body: '{"ok":true}', requestBody: 'a=1&password=hunter2' }, { endpointId: 'e1', url: `${O}/api/a?x=1&x=2`, ts: 900000, status: 200, body: 'much later' }],
    pages: [{ url: `${O}/home`, title: 'Home' }],
  }, { version: '9.9' }));
  assert.equal(log.creator.version, '9.9');
  assert.deepEqual(log.entries.map((e) => e.startedDateTime), ['1970-01-01T00:01:39.750Z', '1970-01-01T00:02:29.750Z', '1970-01-01T00:03:19.750Z']);
  assert.equal(log.entries[0].response.content.text, undefined);
  assert.equal(log.entries[2].response.content.text, '{"ok":true}');
  assert.equal(log.entries[2].response.content.size, 11);
  assert.equal(log.entries[2].request.postData.mimeType, 'application/x-www-form-urlencoded');
  assert.ok(!JSON.stringify(log).includes('hunter2'));
  assert.deepEqual(log.entries[0].request.queryString, [{ name: 'x', value: '1' }, { name: 'x', value: '2' }]);
  assert.equal(log.entries[1].response.bodySize, 0);
  assert.deepEqual(log.pages.map((p) => p.title), ['Home']);
});

test('redirects, failures and addresses with secrets', () => {
  const log = check(toHAR({ requests: [
    req({ ts: 1, duration: 1, status: 302, redirects: [{ to: `${O}/first`, status: 301 }, { to: `${O}/login?token=abc`, status: 302 }] }),
    req({ ts: 2, duration: 1, status: 200, redirects: [{ to: `${O}/login`, status: 302 }] }),
    req({ ts: 3, duration: 1, status: undefined, error: 'NS_ERROR_NET_RESET', url: 'https://me:pw@shop.example.com/?token=abc', pageUrl: `${O}/reset?code=abc` }),
  ] }));
  assert.equal(log.entries[0].response.redirectURL, `${O}/login?token=REDACTED`);
  assert.equal(log.entries[1].response.redirectURL, '');
  assert.deepEqual([log.entries[2].response.status, log.entries[2].response._error], [0, 'NS_ERROR_NET_RESET']);
  assert.ok(!/abc|me:pw/.test(JSON.stringify(log)));
});

test('nothing recorded, and records with missing or odd parts', () => {
  for (const data of [undefined, {}, { requests: [], samples: null }]) assert.deepEqual(check(toHAR(data)).entries, []);
  const log = check(toHAR({ requests: [{ url: 'https://a.example/', ts: 1 }, { url: 'not a url', ts: 2, type: 'constructor' }, { url: 'https://a.example/', ts: NaN }, { ts: 1 }, null, { url: 'https://a.example/', ts: 5, duration: -3, size: -1, status: '200' }], samples: [null, { endpointId: 'e9', url: 'x' }] }));
  assert.equal(log.entries.length, 3);
  assert.deepEqual(log.pages, []);
  assert.equal(log.entries[1]._resourceType, 'other');
});

test('waiting and receiving are told apart when they were recorded', () => {
  const log = check(toHAR({ requests: [req({ start: 99000, duration: 250, wait: 180 }), req({ start: undefined, size: 0 }), req({ start: 99500, size: undefined, wait: 900 })] }));
  assert.equal(log.entries[0].startedDateTime, '1970-01-01T00:01:39.000Z');
  assert.deepEqual([log.entries[0].timings.wait, log.entries[0].timings.receive], [180, 70]);
  assert.deepEqual([log.entries[1].timings.wait, log.entries[1].timings.receive], [250, 0], 'never longer than the whole');
  assert.deepEqual(log.entries.map((e) => e.response.bodySize), [2100, -1, -1], 'earlier versions stored 0 for unknown');
});
