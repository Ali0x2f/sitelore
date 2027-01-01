// Secrets one level deeper, imports that cannot touch other sites, and what earlier versions left behind.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { scrubTyped, redactBody, redactUrl, redactExport, cleanEvidence, redactPage } from '../lib/redact.js';
import * as kb from '../background/kb.js';

test('the second password field is a password too, however it is spelled', () => {
  for (const name of ['password', 'password_confirmation', 'passwordConfirm', 'password1', 'pass2', 'user[password]', 'user[password_confirmation]', 'confirmPassword', 'newPassword', 'password_repeat', 'login.pwd', 'userPin', 'cc-number', 'cvc2']) {
    assert.ok(!scrubTyped(JSON.stringify({ [name]: 'S3cret' })).includes('S3cret'), `JSON ${name}`);
    assert.ok(!scrubTyped(`${encodeURIComponent(name)}=S3cret&x=1`).includes('S3cret'), `form ${name}`);
    assert.ok(!scrubTyped(`--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\nS3cret\r\n--b--`).includes('S3cret'), `multipart ${name}`);
  }
  assert.ok(!scrubTyped('{"plainPassword":{"first":"S3cret","second":"S3cret"}}').includes('S3cret'));
  for (const body of ['{"pinned":true,"spin":"x","passengers":2,"passport_country":"FR"}', 'passenger=2&opinion=good']) assert.equal(scrubTyped(body), body);
});

test('named secrets are found inside JSON strings, XML, GraphQL text and query parameters', () => {
  const bodies = ['{"payload":"{\\"password\\":\\"S3cret\\",\\"id\\":1234567890123456789}"}', '{"query":"mutation { login(user: \\"bo\\", password: \\"S3\\\\\\"cret\\") { id } }"}',
    '<l:login token="S3cret"><l:password>S3cret</l:password><password><![CDATA[S3cret]]></password></l:login>', 'a=1&variables=%7B%22password%22%3A%22S3cret%22%7D', '{"query":"mutation { login(password: \\"S3cret'];
  for (const b of bodies) assert.ok(!/S3cret|S3\\*"cret/.test(redactBody(b)), redactBody(b));
  assert.ok(redactBody(bodies[0]).includes('1234567890123456789'));
  for (const b of [bodies[0], bodies[1], bodies[3], bodies[4]]) assert.ok(!/S3cret|S3\\*"cret/.test(scrubTyped(b)), scrubTyped(b));
  const untouched = '{ "query": "query Q($id: ID!) { user(id: $id, name: \\"bo\\") { id } }",\n  "n": 1.50 }';
  assert.equal(scrubTyped(untouched), untouched);
  for (const u of ['https://a.example/g?variables=%7B%22password%22%3A%22S3cret%22%7D&q=1', 'https://a.example/g?query=%7Blogin(password%3A%22S3cret%22)%7Bid%7D%7D']) assert.ok(!redactUrl(u).includes('S3cret'), redactUrl(u));
  assert.equal(redactUrl('https://a.example/g?variables=%7B%22id%22%3A%225%22%7D'), 'https://a.example/g?variables=%7B%22id%22%3A%225%22%7D');
});

test('masking a long text stays fast', () => {
  for (const s of ['<a '.repeat(30000), 'password: "'.repeat(10000), '<password>'.repeat(10000), '"a\\'.repeat(30000), 'a: \\\\\\\\'.repeat(10000)]) {
    const t = performance.now(); redactBody(`x${s}`); scrubTyped(`{${s}`);
    assert.ok(performance.now() - t < 1500, `${s.slice(0, 12)}: ${Math.round(performance.now() - t)} ms`);
  }
});

test('the key to a page in its address is masked, words are not', () => {
  assert.equal(redactUrl('https://a.example/api/invite/Zk29fjw83Hdk29fjw83Hdk'), 'https://a.example/api/invite/REDACTED');
  assert.equal(redactUrl('https://a.example/reset-password/0b3c2c1e-95f0-4a8a-8a3e-0d7ce9a1f2b3?x=1'), 'https://a.example/reset-password/REDACTED?x=1');
  for (const u of ['https://a.example/login/forgot-password-form-2', 'https://a.example/auth/main.3f9a1c2b33aa11bb.js', 'https://a.example/posts/Zk29fjw83Hdk29fjw83Hdk']) assert.equal(redactUrl(u), u);
});

test('exports hold no cookie value and no CSRF token', () => {
  assert.equal(cleanEvidence('cookie phpsessid: k3v9q · cookie __cf_bm: a.b: c · header set-cookie: x=1 · script: https://a/b.js'), 'cookie phpsessid · cookie __cf_bm · header set-cookie · script: https://a/b.js');
  const out = JSON.stringify(redactExport({ site: { tech: { PHP: { evidence: 'cookie phpsessid: k3v9q2m7x1b8' }, X: null } }, pages: [{ url: 'https://a.example/', meta: { 'csrf-token': 'T0ken', author: 'Bo' }, forms: [{ fields: [{ name: 'csrf_token', value: 'T0ken' }, { name: 'page', value: '2' }] }] }, { url: 'x', forms: 'broken' }] }));
  assert.ok(!/k3v9q2|T0ken/.test(out) && /"author":"Bo"/.test(out) && /"value":"2"/.test(out), out);
  assert.deepEqual(redactPage({ url: 'a' }), { url: 'a' });
});

const A = 'https://a.example'; const B = 'https://b.example';
const ep = (id, x = {}) => ({ id, method: 'GET', template: `/${id}`, ...x });
test('a file about one site cannot move or overwrite the records of another', async () => {
  await kb.importSite({ format: 'sitelore-kb', site: { origin: A }, endpoints: [ep('e1', { hits: 5 })], pages: [{ url: `${A}/` }], storage: [{ id: 's1', key: 'k', area: 'local', value: 'v' }], samples: [{ endpointId: 'e1', body: 'mine' }] });
  await kb.importSite({ format: 'sitelore-kb', site: { origin: B }, endpoints: [ep('e1'), ep('e2')], pages: [{ url: `${A}/` }, { url: `${B}/` }], storage: [{ id: 's1', key: 'k', area: 'local', value: 'theirs' }], samples: [{ endpointId: 'e1', body: 'theirs' }, { endpointId: 'e2', body: 'b' }] });
  const count = (o) => Promise.all(['endpoints', 'pages', 'storage', 'samples'].map((s) => kb.countByIndex(s, 'origin', o)));
  assert.deepEqual([await count(A), await count(B)], [[1, 1, 1, 1], [1, 1, 0, 1]]);
  assert.deepEqual([(await kb.get('endpoints', 'e1')).hits, (await kb.get('storage', 's1')).value, (await kb.byIndex('samples', 'endpointId', 'e1')).map((s) => s.body)], [5, 'v', ['mine']]);
});

test('rows that mean nothing are left out, and the rest gets what the views rely on', async () => {
  await kb.importSite({ format: 'sitelore-kb', site: { origin: B, tech: { PHP: null }, hosts: 'x' }, history: [{}, { changes: [{}] }, { ts: 1, changes: [{ title: 'ok' }] }], findings: [{ id: 'f' }, { id: 'g', title: 'g', severity: 'awful' }],
    requests: [{ url: 5 }, { url: `${B}/x`, auth: ['9f8e7d6c-5b4a', 'cookie'], redirects: [{}] }], endpoints: [null, 7, ep('e3', { statuses: [], examples: [1], schema: 'x' })], storage: [{ id: 'z' }] });
  const one = async (s) => (await kb.byIndex(s, 'origin', B));
  assert.deepEqual((await one('history')).map((h) => [h.changes.length, h.severity, h.counts]), [[1, 'info', { change: 0, discovery: 0 }]]);
  assert.deepEqual((await one('findings')).map((f) => f.severity), ['info']);
  const [r] = await one('requests');
  assert.deepEqual([r.auth, r.redirects, r.method], [['authorization', 'cookie'], undefined, 'GET']);
  const [e] = await one('endpoints');
  assert.deepEqual([e.statuses, e.examples, e.schema, e.hits], [{}, [], null, 0]);
  assert.equal((await one('storage')).length, 0);
  const site = await kb.get('sites', B);
  assert.deepEqual([site.tech, site.hosts], [{}, {}]);
});

test('a good file comes back exactly as it was exported', async () => {
  const schema = { t: 'obj', n: 2, props: { id: { t: 'int', n: 2, ex: 1 }, list: { t: 'arr', n: 2, len: 3, items: { t: 'str', n: 3, null: true } } } };
  const G = 'https://g.example';
  await kb.importSite({ format: 'sitelore-kb', site: { origin: G, requestCount: 3, firstSeen: 1, lastSeen: 2, sketchyScore: { score: 4, level: 'low', breakdown: { a: 1 }, count: 1 } }, endpoints: [ep('g1', { schema, schemaHash: 'x' })], pages: [{ url: `${G}/`, title: 'T', feeds: [{ href: 'f' }], hiddenLinks: 2 }], requests: [{ url: `${G}/`, ts: 5, timing: { dns: 1 }, size: 3 }],
    history: [{ ts: 1, changes: [{ title: 'a', severity: 'low', area: 'x' }] }], graphql: { key: 'k', schema: { types: [{ name: 'Query', kind: 'OBJECT', fields: [{ name: 'me', type: 'User' }] }] } } });
  const clean = (f) => JSON.stringify({ ...f, exportedAt: 0 }, (k, v) => (k === 'id' && typeof v === 'number' ? undefined : v));
  const one = await kb.exportSite(G);
  await kb.importSite(JSON.parse(JSON.stringify(one)));
  assert.equal(clean(await kb.exportSite(G)), clean(one));
  assert.ok(one.graphql.schema.types.length === 1 && one.endpoints[0].schema.props.list.len === 3 && one.site.sketchyScore.score === 4);
});

test('login tokens that earlier versions kept with the requests are removed once', async () => {
  const C = 'https://c.example';
  await kb.putMany('requests', Array.from({ length: 25 }, (_, i) => ({ origin: C, url: `${C}/${i}`, ts: i, auth: i % 5 ? ['cookie'] : ['baretok77xyz', 'cookie'] })));
  assert.equal(await kb.cleanOldRequests(10), 5);
  const rows = await kb.byIndex('requests', 'origin', C);
  assert.ok(rows.length === 25 && !JSON.stringify(rows).includes('baretok'));
  assert.equal(await kb.cleanOldRequests(), 0);
});
