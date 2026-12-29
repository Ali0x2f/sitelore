import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleKey, buildSnapshot, diffSnapshots, baselineChange, revisionOf } from '../lib/history.js';
import { infer } from '../lib/schema.js';

const site = (extra = {}) => ({
  origin: 'https://ex.com', tech: { React: {} }, hosts: { 'ex.com': { thirdParty: false }, 'cdn.x.com': { thirdParty: true } },
  securityHeaders: { 'content-security-policy': "default-src 'self'", 'strict-transport-security': 'max-age=1' }, ...extra,
});
const ep = (id, template, json, extra = {}) => ({ id, method: 'GET', template, category: 'api', sources: ['network'], schema: json ? infer(json) : null, schemaHash: json ? JSON.stringify(Object.keys(json)) : '', lastStatus: 200, ...extra });

test('bundleKey collapses hashed bundle names and build folders', () => {
  assert.equal(bundleKey('/static/js/main.3f9a1c2b.js'), bundleKey('/static/js/main.77aa00ff.js'));
  assert.equal(bundleKey('/assets/index-BxY7a1Zq.js'), '/assets/index-{h}.js');
  assert.equal(bundleKey('/_next/static/a1b2c3d4e5f6g7h8i9/_buildManifest.js'), '/_next/static/{build}/_buildManifest.js');
  assert.equal(bundleKey('/js/main-component.js'), '/js/main-component.js');
});

test('first snapshot gives a single baseline entry', () => {
  const s = buildSnapshot({ site: site(), endpoints: [ep('e1', '/api/a', { id: 1 })] });
  const c = baselineChange(s);
  assert.equal(c.length, 1);
  assert.equal(c[0].area, 'baseline');
  assert.match(c[0].detail, /1 endpoints/);
});

test('diff detects new endpoints, new fields, status regressions and deploys', () => {
  const prev = buildSnapshot({ site: site(), endpoints: [ep('e1', '/api/user/{id}', { id: 1, name: 'a' }), ep('e2', '/api/feed', { items: [] })],
    scriptsNow: ['https://ex.com/static/main.aaaaaa11.js'] });
  const next = buildSnapshot({ prev,
    site: site({ tech: { React: {}, 'Next.js': {} }, hosts: { 'cdn.x.com': { thirdParty: true }, 'track.y.com': { thirdParty: true } },
      securityHeaders: { 'content-security-policy': null, 'strict-transport-security': 'max-age=1' } }),
    endpoints: [ep('e1', '/api/user/{id}', { id: 1, name: 'a', password_hash: 'x' }), ep('e2', '/api/feed', { items: [] }, { lastStatus: 404 }), ep('e3', '/api/admin/stats', null)],
    scriptsNow: ['https://ex.com/static/main.bbbbbb22.js'] });
  const changes = diffSnapshots(prev, next);
  const areas = changes.map((c) => c.area);
  for (const a of ['endpoints', 'schema', 'status', 'deploy', 'tech', 'third-party', 'headers']) assert.ok(areas.includes(a), `missing ${a}: ${areas}`);
  assert.equal(changes.find((c) => c.area === 'schema').severity, 'medium'); // password_hash looks sensitive
  assert.match(changes.find((c) => c.area === 'status').detail, /removed or renamed/);
  assert.match(changes.find((c) => c.area === 'endpoints').detail, /admin/);
  assert.equal(changes.find((c) => c.area === 'headers').severity, 'medium'); // CSP removed
  assert.equal(changes[0].type, 'change'); // changes sort before discoveries
  const rev = revisionOf('https://ex.com', prev, next, changes);
  assert.equal(rev.severity, 'medium');
  assert.equal(rev.counts.discovery, 1);
});

test('no changes means an empty diff, and unseen bundles are not reported as removed', () => {
  const prev = buildSnapshot({ site: site(), endpoints: [ep('e1', '/api/a', { id: 1 })], scriptsNow: ['https://ex.com/app.js'] });
  const next = buildSnapshot({ prev, site: site(), endpoints: [ep('e1', '/api/a', { id: 1 })], scriptsNow: [] });
  assert.deepEqual(diffSnapshots(prev, next), []);
  assert.ok(next.scripts['/app.js']);
});

test('storage keys added and gone, third-party endpoints ignored', () => {
  const st = (id, key, kind) => ({ id, key, kind, area: 'cookie', present: true });
  const prev = buildSnapshot({ site: site(), storage: [st('c1', 'sid', 'session-id'), st('c2', 'old', 'other')], endpoints: [ep('t1', '/collect', null, { thirdParty: true })] });
  const next = buildSnapshot({ prev, site: site(), storage: [st('c1', 'sid', 'session-id'), st('c3', '_ga', 'tracking-id')], endpoints: [] });
  const changes = diffSnapshots(prev, next);
  assert.deepEqual(changes.map((c) => c.title).sort(), ['1 cookie/storage key gone', '1 new cookie/storage key']);
  assert.equal(Object.keys(prev.endpoints).length, 0);
});

test('libraries with known vulnerabilities show up in the history, and so does the fix', () => {
  const f = (id, type, title) => ({ id, type, source: 'sketchy', severity: 'high', title });
  const before = buildSnapshot({ site: site() });
  const during = buildSnapshot({ site: site(), findings: [f('v1', 'sketchy:vulnerable-library', 'jQuery 3.4.1: 1 known vulnerability'), f('s1', 'sketchy:eval', 'Evaluates strings')] });
  const found = diffSnapshots(before, during);
  assert.equal(found.length, 1);
  assert.match(found[0].detail, /jQuery 3\.4\.1/);
  const fixed = diffSnapshots(during, before);
  assert.equal(fixed.length, 1);
  assert.match(fixed[0].title, /1 library no longer listed/);
  assert.equal(fixed[0].severity, 'info');
});
