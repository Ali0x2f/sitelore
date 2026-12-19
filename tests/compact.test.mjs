import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endpointLine, packBatches, needsAnalysis, analysisHash, groupKey, rank } from '../lib/compact.js';
import { infer, schemaHash } from '../lib/schema.js';

const ep = (o) => ({ method: 'GET', template: '/api/items/{id}', category: 'api', statuses: { 200: 3 }, contentTypes: ['application/json'], sources: ['network'], hits: 3, ...o });

test('endpoint line is a compact one-liner', () => {
  const schema = infer({ id: 1, title: 'x' });
  const line = endpointLine(ep({ schema, schemaHash: schemaHash(schema) }));
  assert.equal(line, 'GET /api/items/{id} api 200×3 json | res:{id:int,title:str}');
});

test('incremental analysis skips unchanged endpoints', () => {
  const e = ep({ schemaHash: 'abc' });
  assert.equal(needsAnalysis(e), true);
  e.ai = { analyzedHash: analysisHash(e) };
  assert.equal(needsAnalysis(e), false);
  e.schemaHash = 'def';
  assert.equal(needsAnalysis(e), true);
  assert.equal(needsAnalysis(ep({ category: 'image' })), false);
});

test('batches respect the token budget', () => {
  const items = Array.from({ length: 50 }, (_, i) => ep({ template: `/api/thing${i}/{id}` }));
  const batches = packBatches(items, (e) => endpointLine(e), 100);
  assert.ok(batches.length > 1);
  assert.equal(batches.flat().length, 50);
});

test('grouping and retrieval', () => {
  assert.equal(groupKey(ep({ template: '/api/v1/users/{id}' })), '/api/v1');
  const docs = [{ id: 1, text: 'GET /api/users profile email' }, { id: 2, text: 'GET /api/products price' }];
  assert.equal(rank('user email', docs, 1)[0].doc.id, 1);
});
