// Regressions found in the feature audit (pure modules).
import test from 'node:test';
import assert from 'node:assert/strict';
import { siteOf, isThirdParty, shellQuote } from '../lib/util.js';
import { isPrivateHost, networkSignals } from '../lib/sketchy.js';
import { parseFrame } from '../lib/wsframes.js';
import { storageFindings, classifyEntry } from '../lib/storage.js';

test('country second-level domains are not one big site', () => {
  assert.equal(siteOf('www.shop.co.il'), 'shop.co.il');
  assert.equal(siteOf('a.b.com.ar'), 'b.com.ar');
  assert.ok(isThirdParty('ads.co.il', 'shop.co.il'));
  assert.equal(siteOf('cdn.t.co'), 't.co');
  assert.equal(siteOf('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(siteOf('fr.wikipedia.org'), 'wikipedia.org');
});

test('ordinary domains are never "your local network"', () => {
  for (const h of ['fcbarcelona.com', 'fda.gov', 'fd-cdn.example', 'fe80.example']) assert.equal(isPrivateHost(h), false, h);
  for (const h of ['[fd12::1]', 'fe80::1', '192.168.1.1', 'localhost', 'nas.local']) assert.equal(isPrivateHost(h), true, h);
});

test('vendor patterns match whole domain labels', () => {
  const sig = (url) => networkSignals({ url, type: 'script', method: 'GET' }, { topUrl: 'https://x.example', thirdParty: true, host: new URL(url).hostname }).map((s) => s.type);
  assert.deepEqual(sig('https://cdn.cheap.com/a.js'), []);
  assert.deepEqual(sig('https://cdn.example/a.js?ref=fpjs.io'), []);
  assert.ok(sig('https://cdn.heap.io/a.js').includes('session-replay'));
  assert.ok(sig('https://static.hotjar.com/c.js').includes('session-replay'));
});

test('long JSON frames cut by the size limit still get their type', () => {
  const long = JSON.stringify({ type: 'orderbook', rows: Array(900).fill('x') }).slice(0, 4096);
  assert.deepEqual(parseFrame(long).type, 'orderbook');
});

test('a CSRF token in localStorage is not reported as an auth token', () => {
  const c = classifyEntry('csrf_token', 'abc123');
  const f = storageFindings('https://x.example', [{ id: '1', area: 'local', scope: 'https://x.example', key: 'csrf_token', ...c }]);
  assert.equal(f.length, 0);
});

test('copied curl commands survive $variables and quotes', () => {
  assert.equal(shellQuote(`query($id: ID!) { a(b: "it's") }`), `'query($id: ID!) { a(b: "it'\\''s") }'`);
});
