import { test } from 'node:test';
import assert from 'node:assert/strict';
import { infer, merge, sketch, keyPaths, schemaHash } from '../lib/schema.js';
import { redactJSON, redactUrl } from '../lib/redact.js';
import { classify } from '../lib/classify.js';
import { siteOf, tryParseJSON } from '../lib/util.js';

test('sketch is compact and marks sensitive keys', () => {
  const s = sketch(infer({ id: 1, name: 'a', tags: ['x'], owner: { email: 'a@b.co' } }));
  assert.equal(s, '{id:int,name:str,tags:[str],owner:{email*:email}}');
});

test('merge detects optional keys and nullables', () => {
  const m = merge(infer({ a: 1, b: 'x' }), infer({ a: 2, b: null }));
  const m2 = merge(m, infer({ a: 3 }));
  assert.equal(sketch(m2), '{a:int,b?:str|null}');
});

test('id-keyed dictionaries collapse', () => {
  const dict = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(1000 + i), { v: i }]));
  assert.equal(sketch(infer(dict)), 'map(10){{key}:{v:int}}');
});

test('key paths and stable hash', () => {
  const n = infer({ data: { items: [{ id: 1 }] } });
  assert.deepEqual(keyPaths(n), ['data', 'data.items', 'data.items[].id']);
  assert.equal(schemaHash(n), schemaHash(infer({ data: { items: [{ id: 99 }] } })));
});

test('redaction', () => {
  assert.deepEqual(redactJSON({ password: 'x', ok: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc' }), { password: '<redacted>', ok: '<secret>' });
  assert.match(redactUrl('https://x.com/a?token=abc&page=1'), /token=REDACTED&page=1/);
});

test('classification + utils', () => {
  assert.equal(classify({ url: 'https://x.com/api/v1/items', type: 'xmlhttprequest', method: 'GET', contentType: 'application/json', topHost: 'x.com' }).category, 'api');
  assert.equal(classify({ url: 'https://www.google-analytics.com/g/collect', type: 'xmlhttprequest', method: 'POST', topHost: 'x.com' }).category, 'tracker');
  assert.equal(classify({ url: 'https://x.com/feed.xml', type: 'xmlhttprequest', method: 'GET', contentType: 'application/rss+xml' }).category, 'feed');
  assert.equal(siteOf('a.b.example.co.uk'), 'example.co.uk');
  assert.deepEqual(tryParseJSON(")]}',\n{\"a\":1}"), { a: 1 });
});
