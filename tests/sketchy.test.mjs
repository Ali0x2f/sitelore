import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkSignals, findPII, isPrivateHost, obfuscationReport, buildFindings, scoreFindings } from '../lib/sketchy.js';

const types = (sigs) => sigs.map((s) => s.type).sort();

test('PII to third parties is detected and masked', () => {
  const p = findPII('https://t.co/px?em=john.doe%40gmail.com&x=1');
  assert.equal(p.kind, 'email');
  assert.equal(p.sample, 'j***@gmail.com');
  assert.equal(findPII('https://x.com/logo@2x.png'), null);
  const sigs = networkSignals({ url: 'https://ads.tracker.net/c?email=bob%40x.io', type: 'image', method: 'GET' }, { topUrl: 'https://shop.com', thirdParty: true, host: 'ads.tracker.net' });
  assert.ok(types(sigs).includes('pii-leak'));
  assert.ok(!sigs[0].sample.includes('bob@x.io'));
});

test('local network probing, miners, replay, mixed content', () => {
  assert.ok(isPrivateHost('127.0.0.1') && isPrivateHost('192.168.1.4') && isPrivateHost('localhost') && !isPrivateHost('8.8.8.8'));
  const ctx = { topUrl: 'https://news.com', thirdParty: true };
  assert.deepEqual(types(networkSignals({ url: 'http://127.0.0.1:5939/', type: 'websocket', method: 'GET' }, { ...ctx, host: '127.0.0.1' })), ['local-network']);
  assert.ok(types(networkSignals({ url: 'https://coinhive.com/lib/coinhive.min.js', type: 'script', method: 'GET' }, { ...ctx, host: 'coinhive.com' })).includes('cryptominer'));
  assert.ok(types(networkSignals({ url: 'https://static.hotjar.com/c/hotjar-1.js', type: 'script', method: 'GET' }, { ...ctx, host: 'static.hotjar.com' })).includes('session-replay'));
  assert.ok(types(networkSignals({ url: 'http://cdn.x.com/a.js', type: 'script', method: 'GET' }, { ...ctx, host: 'cdn.x.com' })).includes('mixed-content'));
  assert.deepEqual(networkSignals({ url: 'https://news.com/api/x', type: 'xmlhttprequest', method: 'GET' }, { topUrl: 'https://news.com', thirdParty: false, host: 'news.com' }), []);
});

test('obfuscation: minified is fine, obfuscator.io and anti-debug are flagged', () => {
  assert.equal(obfuscationReport('function a(b){return b+1}var c=a(2);'.repeat(500)).obfuscated, false);
  const ob = Array.from({ length: 60 }, (_, i) => `var _0x${(0xa1b2 + i).toString(16)}=1;`).join('') + 'setInterval(function(){debugger;},100)';
  const r = obfuscationReport(ob);
  assert.equal(r.obfuscated, true);
  assert.equal(r.antiDebug, true);
});

test('runtime fingerprinting combo + scoring', () => {
  const s = { rt: {
    a: { api: 'canvas.read', script: 'https://fp.evil.io/fp.js', thirdParty: true, count: 2 },
    b: { api: 'webgl.renderer', script: 'https://fp.evil.io/fp.js', thirdParty: true, count: 1 },
    c: { api: 'audio.offline', script: 'https://fp.evil.io/fp.js', thirdParty: true, count: 1 },
    d: { api: 'clipboard.read', script: 'https://x.com/app.js', thirdParty: false, count: 1 },
    e: { api: 'canvas.read', script: 'https://x.com/chart.js', thirdParty: false, count: 1 },
  } };
  const fs = buildFindings('https://x.com', s, {});
  assert.ok(fs.some((f) => f.type === 'sketchy:fingerprinting' && f.severity === 'high'));
  assert.ok(!fs.some((f) => f.evidence === 'https://x.com/chart.js')); // a lone canvas read isn't fingerprinting
  const sc = scoreFindings(fs);
  assert.equal(sc.score, 50);
  assert.equal(sc.level, 'sketchy');
  assert.deepEqual(scoreFindings([]), { score: 0, level: 'clean', breakdown: {} });
});
