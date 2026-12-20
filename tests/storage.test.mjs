import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyEntry, decodeJWT, maskValue, storageFindings, storageDigest } from '../lib/storage.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload, header = { alg: 'HS256', typ: 'JWT' }) => `${b64(header)}.${b64(payload)}.sig123`;

test('classifies common keys', () => {
  assert.equal(classifyEntry('_ga', 'GA1.2.123.456').kind, 'tracking-id');
  assert.equal(classifyEntry('PHPSESSID', 'abc123').kind, 'session-id');
  assert.equal(classifyEntry('OptanonConsent', 'groups=C0001').kind, 'consent');
  assert.equal(classifyEntry('persist:root', '{"user":{"id":1}}').kind, 'app-state');
  assert.equal(classifyEntry('theme', 'dark').kind, 'preference');
  assert.equal(classifyEntry('ld:abc:flags', '{}').kind, 'feature-flags');
});

test('JWT is detected and decoded, even nested in JSON', () => {
  const t = jwt({ sub: '42', exp: Math.floor(Date.now() / 1000) + 3600, role: 'admin' });
  assert.equal(decodeJWT(t).payload.role, 'admin');
  const c = classifyEntry('user', JSON.stringify({ accessToken: t }));
  assert.equal(c.kind, 'auth-token');
  assert.equal(c.sensitive, true);
  assert.equal(c.jwt.claims.sub, '42');
  assert.equal(c.jwt.expired, false);
});

test('findings: token in localStorage, cookie without HttpOnly, alg none', () => {
  const tok = jwt({ sub: '1' }, { alg: 'none' });
  const entries = [
    { id: 'a', area: 'local', scope: 'https://x.com', key: 'access_token', value: tok, ...classifyEntry('access_token', tok) },
    { id: 'b', area: 'cookie', scope: 'x.com', key: 'sessionid', value: 'z', domain: 'x.com', httpOnly: false, secure: false, sameSite: 'lax', ...classifyEntry('sessionid', 'z') },
    { id: 'c', area: 'cookie', scope: 'x.com', key: 'old', value: 'z', present: false, ...classifyEntry('sessionid', 'z') },
  ];
  const types = storageFindings('https://x.com', entries).map((f) => f.type);
  assert.ok(types.includes('storage:token-in-webstorage'));
  assert.ok(types.includes('storage:cookie-no-httponly'));
  assert.ok(types.includes('storage:cookie-no-secure'));
  assert.ok(types.includes('storage:jwt-alg-none'));
  assert.ok(types.includes('storage:jwt-no-exp'));
  assert.equal(types.filter((t) => t === 'storage:cookie-no-httponly').length, 1); // gone entry ignored
});

test('digest never contains values; masking hides the middle', () => {
  const d = storageDigest([{ area: 'cookie', key: 'sid', value: 'SECRET-VALUE-123', kind: 'session-id', httpOnly: true }]);
  assert.ok(d.includes('sid(session-id,httpOnly)'));
  assert.ok(!d.includes('SECRET'));
  assert.equal(maskValue('abcdefghijkl'), 'abc••••••jkl');
});

test('access/refresh/id tokens are auth tokens, not CSRF tokens', () => {
  for (const key of ['access_token', 'refresh_token', 'id_token']) assert.equal(classifyEntry(key, 'x').kind, 'auth-token', key);
  for (const key of ['csrf_token', 'XSRF-TOKEN', '_token']) assert.equal(classifyEntry(key, 'x').kind, 'csrf', key);
});
