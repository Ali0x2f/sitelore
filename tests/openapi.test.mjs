import { test } from 'node:test';
import assert from 'node:assert/strict';
import { infer, merge } from '../lib/schema.js';
import { parseTemplate, namePathParams, shapeToSchema, toOpenAPI, toPostman, sampleFromSchema } from '../lib/openapi.js';

const O = 'https://shop.example.com';
const ep = (o) => ({
  origin: O, category: 'api', thirdParty: false, hits: 1, statuses: { 200: 1 }, contentTypes: ['application/json'],
  examples: [], sources: ['network'], auth: [], reqHeaderNames: [], pages: [], schema: null, reqSchema: null, ...o,
  id: `${o.method} ${o.template}`,
});

test('parseTemplate splits host, path, query keys and GraphQL operation', () => {
  assert.deepEqual(parseTemplate('/api/users/{id}?page&q', O), { server: O, path: '/api/users/{id}', query: ['page', 'q'], op: null });
  assert.deepEqual(parseTemplate('https://api.example.com/graphql#GetCart', O), { server: 'https://api.example.com', path: '/graphql', query: [], op: 'GetCart' });
});

test('namePathParams makes duplicate placeholders unique', () => {
  const r = namePathParams('/repos/{id}/{id}/pulls/{id}');
  assert.equal(r.path, '/repos/{id}/{id2}/pulls/{id3}');
  assert.deepEqual(r.params.map((p) => p.name), ['id', 'id2', 'id3']);
});

test('shapeToSchema: types, formats, required only when seen repeatedly, no sensitive examples', () => {
  const node = merge(infer({ id: 1, email: 'a@b.co', created: '2024-01-02T10:00:00Z', tags: ['x'], token: 'abc', nick: 'bo' }),
    infer({ id: 2, email: 'c@d.co', created: '2024-02-02T10:00:00Z', tags: [], token: 'def' }));
  const s = shapeToSchema(node);
  assert.equal(s.type, 'object');
  assert.equal(s.properties.id.type, 'integer');
  assert.equal(s.properties.email.format, 'email');
  assert.equal(s.properties.email.examples, undefined, 'no personal examples');
  assert.equal(s.properties.created.format, 'date-time');
  assert.equal(s.properties.tags.items.type, 'string');
  assert.equal(s.properties.token['x-sensitive'], true);
  assert.equal(s.properties.token.examples, undefined, 'no secret examples');
  assert.deepEqual(s.properties.nick.examples, ['bo']);
  assert.ok(s.required.includes('id') && !s.required.includes('nick'));
  assert.equal(shapeToSchema(infer({ a: 1 })).required, undefined, 'one sample proves nothing about required');
  const nullable = shapeToSchema(merge(infer({ v: 'x' }), infer({ v: null })));
  assert.deepEqual(nullable.properties.v.type, ['string', 'null']);
  const dict = shapeToSchema(infer({ 1001: { n: 1 }, 1002: { n: 2 }, 1003: { n: 3 }, 1004: { n: 4 }, 1005: { n: 5 }, 1006: { n: 6 } }));
  assert.equal(dict.additionalProperties.properties.n.type, 'integer');
});

test('toOpenAPI builds paths, merges variants, keeps hosts apart and skips what is not an API', () => {
  const endpoints = [
    ep({ method: 'GET', template: '/api/products/{id}', examples: ['https://shop.example.com/api/products/42'], schema: merge(infer({ id: 42, title: 'Shoe' }), infer({ id: 7, title: 'Hat' })), statuses: { 200: 5, 404: 1 }, hits: 6 }),
    ep({ method: 'GET', template: '/api/products/{uuid}', hits: 1 }),
    ep({ method: 'GET', template: '/api/search?page&q', examples: ['https://shop.example.com/api/search?q=boots&page=2'] }),
    ep({ method: 'GET', template: '/api/search?q' }),
    ep({ method: 'POST', template: '/cart/add', reqSchema: infer({ id: '5', quantity: '1' }), reqTypes: ['application/x-www-form-urlencoded'], auth: ['cookie', 'x-csrf-token'], reqHeaderNames: ['Content-Type', 'X-CSRF-Token'] }),
    ep({ method: 'POST', template: 'https://api.example.com/graphql#GetCart', category: 'graphql', reqSchema: infer({ query: 'q', operationName: 'GetCart' }), auth: ['bearer'] }),
    ep({ method: 'POST', template: 'https://api.example.com/graphql#AddItem', category: 'graphql' }),
    ep({ method: 'ANY', template: '/v1/hidden/debug', sources: ['jsscan'], statuses: {}, hits: 0 }),
    ep({ method: 'GET', template: 'https://api.segment.io/v1/p', thirdParty: true }),
    ep({ method: 'GET', template: '/about', category: 'document' }),
    ep({ method: 'INLINE', template: '/#__NEXT_DATA__', category: 'api' }),
    ep({ method: 'ANY', template: '/wiki/Special:Random', sources: ['robots'], statuses: {} }),
    ep({ method: 'ANY', template: '/{id}/{id}/branches/:branch', sources: ['jsscan'], statuses: {} }),
    ep({ method: 'GET', template: 'https://staging.example.com/api/products/{id}' }),
  ];
  const storage = [{ area: 'cookie', kind: 'session-id', key: '_shop_session' }];
  const doc = toOpenAPI({ site: { origin: O }, endpoints, storage, samples: [{ endpointId: endpoints[0].id, body: '{"id":42,"title":"Shoe","email":"x@y.z"}', ts: 1 }] });
  assert.equal(doc.openapi, '3.1.0');
  assert.deepEqual(doc.servers, [{ url: O }]);
  assert.deepEqual(Object.keys(doc.paths).sort(), ['/api/products/{id}', '/api/search', '/cart/add', '/graphql', '/v1/hidden/debug', '/{id}/{id2}/branches/{branch}']);

  const product = doc.paths['/api/products/{id}'].get;
  assert.equal(product.parameters[0].example, 42);
  assert.equal(product.parameters[0].schema.type, 'integer');
  assert.ok(product.responses['200'].content['application/json'].schema.properties.title);
  assert.equal(product.responses['200'].content['application/json'].example.email, '<redacted>');
  assert.ok(product.responses['404']);
  assert.equal(product['x-sitelore'].hits, 8, 'id, uuid and staging-host variants merged');
  assert.deepEqual(product.servers, [{ url: O }, { url: 'https://staging.example.com' }]);
  assert.equal(doc.paths['/wiki/Special:Random'], undefined, 'robots page is not an API');
  const js = doc.paths['/{id}/{id2}/branches/{branch}'].get;
  assert.ok(js.parameters.every((p) => p.schema.type === 'string'), 'JS placeholders are untyped strings');

  const search = doc.paths['/api/search'].get;
  assert.deepEqual(search.parameters.map((p) => [p.name, p.example]), [['page', '2'], ['q', 'boots']]);

  const add = doc.paths['/cart/add'].post;
  assert.ok(add.requestBody.content['application/x-www-form-urlencoded']);
  assert.deepEqual(add.security, [{ cookieAuth: [] }]);
  assert.equal(doc.components.securitySchemes.cookieAuth.name, '_shop_session');
  assert.ok(add.parameters.some((p) => p.name === 'x-csrf-token' && p.in === 'header'));

  const gql = doc.paths['/graphql'];
  assert.deepEqual(gql.post.servers, [{ url: 'https://api.example.com' }]);
  assert.deepEqual(gql.post['x-sitelore'].graphqlOperations, ['GetCart', 'AddItem']);
  assert.deepEqual(gql.post.security, [{ bearerAuth: [] }]);

  assert.equal(doc.paths['/v1/hidden/debug'].get['x-sitelore'].observed, false);
  assert.match(doc.paths['/v1/hidden/debug'].get.description, /never seen in traffic/);
  assert.equal(doc.paths['/v1/hidden/debug'].get['x-sitelore'].methodAssumed, true);
  assert.equal(product['x-sitelore'].methodAssumed, undefined);
  assert.equal(doc['x-sitelore'].skipped.thirdParty, 1);

  const ids = Object.values(doc.paths).flatMap((i) => Object.values(i).filter((o) => o.operationId).map((o) => o.operationId));
  assert.equal(new Set(ids).size, ids.length, 'operationIds unique');
  assert.equal(toOpenAPI({ site: { origin: O }, endpoints }, { includeUnverified: false }).paths['/v1/hidden/debug'], undefined);
  assert.ok(toOpenAPI({ site: { origin: O }, endpoints }, { includeThirdParty: true }).paths['/v1/p']);
});

test('toPostman turns the spec into a v2.1 collection with variables, bodies and auth', () => {
  const doc = toOpenAPI({ site: { origin: O }, endpoints: [
    ep({ method: 'GET', template: '/api/products/{id}', examples: ['https://shop.example.com/api/products/42'] }),
    ep({ method: 'POST', template: 'https://api.example.com/v2/orders', reqSchema: infer({ sku: 'A1', qty: 2 }), reqTypes: ['application/json'], auth: ['bearer'] }),
  ] });
  const pm = toPostman(doc);
  assert.match(pm.info.schema, /v2\.1\.0/);
  const reqs = pm.item.flatMap((f) => f.item);
  const get = reqs.find((r) => r.request.method === 'GET').request;
  assert.equal(get.url.raw, '{{baseUrl}}/api/products/:id');
  assert.deepEqual(get.url.variable, [{ key: 'id', value: '42' }]);
  const post = reqs.find((r) => r.request.method === 'POST').request;
  assert.equal(post.url.host[0], 'https://api.example.com');
  assert.deepEqual(JSON.parse(post.body.raw), { sku: 'A1', qty: 2 });
  assert.equal(post.auth.type, 'bearer');
  assert.ok(pm.variable.some((v) => v.key === 'token'));
  assert.deepEqual(sampleFromSchema({ type: 'object', properties: { a: { type: 'array', items: { type: 'integer' } } } }), { a: [0] });
});
