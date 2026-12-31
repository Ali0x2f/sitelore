import { test } from 'node:test';
import assert from 'node:assert/strict';
import { infer, merge } from '../lib/schema.js';
import { endpointTypes, apiTypes } from '../lib/typescript.js';

const O = 'https://shop.example.com';
const ep = (o) => ({ origin: O, method: 'GET', template: '/api/v2/products/{id}', schema: null, reqSchema: null, ...o });

test('interfaces with optional fields, unions, arrays and nested types named after the path', () => {
  const schema = merge(infer({ id: 1, price: 1.5, title: 'a', categories: [{ name: 'x' }], owner: { ok: true }, tags: ['a', 1], none: null }),
    infer({ id: 'two', price: 2, title: null, categories: [{ name: 'x', count: 2 }], owner: { ok: true }, tags: [] }));
  assert.equal(endpointTypes(ep({ schema, reqSchema: infer({ q: 'x' }) })), `/** Sent with GET /api/v2/products/{id} */
export interface GetProductsByIdRequest {
  q: string;
}

/** Answer of GET /api/v2/products/{id} */
export interface GetProductsByIdResponse {
  id: number | string;
  price: number;
  title: string | null;
  categories: GetProductsByIdResponseCategory[];
  owner: GetProductsByIdResponseOwner;
  tags: (number | string)[];
  none?: null;
}

export interface GetProductsByIdResponseCategory {
  name: string;
  count?: number;
}

export interface GetProductsByIdResponseOwner {
  ok: boolean;
}`);
});

test('answers that are not an object, maps and empty values', () => {
  const type = (value) => endpointTypes(ep({ template: '/list', schema: infer(value) })).replace(/^\/\*\*.*\n/, '');
  assert.equal(type([{ a: 1 }]), 'export type GetListResponse = GetListResponseItem[];\n\nexport interface GetListResponseItem {\n  a: number;\n}');
  assert.equal(type([]), 'export type GetListResponse = unknown[];');
  assert.equal(type({}), 'export type GetListResponse = Record<string, unknown>;');
  assert.equal(type('x'), 'export type GetListResponse = string;');
  assert.equal(type(null), 'export type GetListResponse = null;');
  assert.equal(type([1, null]), 'export type GetListResponse = (number | null)[];');
  assert.match(type(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [`100${i}`, { n: i }]))), /^export type GetListResponse = Record<string, GetListResponseItemValue>;/);
});

test('names and comments made of hostile text stay names and comments', () => {
  const schema = infer({ constructor: 1, 'a-b': 1, 'x"; }\nevil(): void; interface Y {': 1, new: 1, 'zero\u2028width': 1, '1st': { a: 1 }, '***': { b: 1 } });
  const text = endpointTypes(ep({ template: '/a*/ export const x = 1; /*\u2028/{id}', schema }));
  assert.ok(!text.split('\n')[0].slice(0, -2).includes('*/'));
  assert.ok(!/[\u2028\u2029]/.test(text));
  assert.ok(text.includes('\n  "x\\"; }\\nevil(): void; interface Y {": number;\n'));
  assert.match(text, /\n {2}constructor: number;\n {2}"a-b": number;/);
});

test('the whole API: variants merged, other companies left out, every name once', () => {
  const { text, count } = apiTypes({ site: { origin: O }, endpoints: [
    ep({ template: '/api/items?page', schema: infer({ a: 1 }) }), ep({ template: '/api/items', schema: infer({ a: 1, b: 2 }) }),
    ep({ template: '/v1/items', schema: infer({ c: 1 }) }),
    ep({ template: '/x', schema: infer({}), thirdParty: true }), ep({ template: '/y' }), ep({ method: 'INLINE', template: '/#data', schema: infer({ a: 1 }) }),
    ep({ method: 'POST', template: '/graphql#getCart', schema: infer({ data: {} }) }), null,
  ], graphql: { schema: { types: [
    { kind: 'ENUM', name: 'Status', enumValues: [{ name: 'OPEN' }, { name: 'DONE' }] },
    { kind: 'OBJECT', name: 'Order', description: 'An */ order', fields: [{ name: 'id', type: 'ID!' }, { name: 'status', type: 'Status' }, { name: 'lines', type: '[Line]!' }, { name: 'at', type: 'DateTime' }] },
    { kind: 'INPUT_OBJECT', name: 'Line', inputFields: [{ name: 'qty', type: 'Int' }, { name: 'sku', type: 'String!' }] },
    { kind: 'UNION', name: 'string', possibleTypes: ['Order', 'Line'] }] } } }, { now: 0 });
  assert.equal(count, 3);
  assert.match(text, /recorded traffic on 1970-01-01/);
  assert.match(text, /interface GetItemsResponse {\n {2}a: number;\n {2}b\?: number;/);
  assert.match(text, /interface GetItemsResponse2 {\n {2}c: number;/);
  assert.match(text, /GraphQL getCart \*\/\nexport interface GetCartResponse/);
  assert.match(text, /export type Status = "OPEN" \| "DONE";/);
  assert.match(text, /id: string;\n {4}status: Status \| null;\n {4}lines: \(Line \| null\)\[\];\n {4}at: unknown;/);
  assert.match(text, /qty\?: number \| null;\n {4}sku: string;/);
  assert.match(text, /export type string_ = Order \| Line;/);
  assert.ok(!text.includes('An */'));
});

test('nothing recorded, and records with missing parts', () => {
  for (const data of [undefined, {}, { endpoints: [], site: null }]) assert.equal(apiTypes(data).count, 0);
  assert.equal(endpointTypes({}), '');
  assert.match(endpointTypes(ep({ schema: { t: 'arr|obj|weird' } })), /= unknown;$/);
  assert.match(endpointTypes(ep({ schema: { t: 'obj', deep: true } })), /Record<string, unknown>/);
  assert.match(endpointTypes(ep({ schema: {} })), /= unknown;$/);
});
