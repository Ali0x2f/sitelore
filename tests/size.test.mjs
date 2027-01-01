import test from 'node:test';
import assert from 'node:assert/strict';
import { transferSize } from '../lib/util.js';
import { readRows } from '../lib/speed.js';

test('the size of an answer comes from what Firefox really tells', () => {
  const ok = { method: 'GET', status: 200, responseSize: 0 };
  assert.equal(transferSize({ ...ok, contentLength: 1200, bodySize: 9000 }), 1200);
  assert.equal(transferSize({ ...ok, contentLength: 0 }), 0);
  assert.equal(transferSize({ ...ok, responseSize: 1500, contentLength: 1200 }), 1200, 'older versions of Firefox count the headers, too');
  assert.equal(transferSize({ ...ok, responseSize: 1500, bodySize: 9000, transfer: { encoding: 'gzip' } }), 1500);
  assert.equal(transferSize({ ...ok, bodySize: 900, transfer: { encoding: 'none' } }), 900);
  assert.equal(transferSize({ ...ok, bodySize: 900, transfer: { encoding: 'br' } }), undefined, 'the unpacked size is another number');
  assert.equal(transferSize({ ...ok, bodySize: 900, truncated: true, transfer: { encoding: 'none' } }), undefined);
  assert.equal(transferSize(ok), undefined, 'unknown is not zero');
});

test('answers without a body, or from the cache, take nothing', () => {
  for (const x of [{ fromCache: true }, { method: 'HEAD' }, { status: 304 }, { status: 204 }]) assert.equal(transferSize({ method: 'GET', status: 200, contentLength: 5000, ...x }), 0);
});

test('open sizes are filled in from what the page measured', () => {
  const row = (url, extra) => ({ url, method: 'GET', status: 200, type: 'script', category: 'script', ts: 2000, start: 1000, duration: 50, ...extra });
  const pages = [{ sizes: [['https://a.example/x.js', 4096], ['https://a.example/y.js', 7]] }, {}, { sizes: 'odd' }];
  const [x, y, z, cached, old] = readRows([row('https://a.example/x.js'), row('https://a.example/y.js', { size: 10 }), row('https://a.example/z.js'), row('https://a.example/x.js', { fromCache: true }),
    row('https://a.example/z.js', { size: 0, start: undefined })], pages);
  assert.deepEqual([x.bytes, y.bytes, z.bytes, cached.bytes, old.bytes], [4096, 10, null, 0, null]);
});
