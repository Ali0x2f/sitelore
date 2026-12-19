import { test } from 'node:test';
import assert from 'node:assert/strict';
import { templateUrl, templateSegment, graphqlOperation } from '../lib/template.js';

test('numeric and uuid segments are templated', () => {
  assert.equal(templateUrl('https://x.com/api/users/123/posts?page=2&q=a', 'https://x.com'), '/api/users/{id}/posts?page&q');
  assert.equal(templateSegment('550e8400-e29b-41d4-a716-446655440000'), '{uuid}');
  assert.equal(templateSegment('507f1f77bcf86cd799439011'), '{oid}');
  assert.equal(templateSegment('2024-05-01'), '{date}');
  assert.equal(templateSegment('users'), 'users');
});

test('third-party URLs keep their origin', () => {
  assert.equal(templateUrl('https://cdn.y.com/a/1', 'https://x.com'), 'https://cdn.y.com/a/{id}');
});

test('hashed bundles collapse', () => {
  assert.equal(templateUrl('https://x.com/static/main.3f9a1c2b.js', 'https://x.com'), '/static/main.{h}.js');
});

test('graphql operation names', () => {
  assert.equal(graphqlOperation('https://x.com/graphql', '{"operationName":"GetUser","query":"query GetUser{me{id}}"}'), 'GetUser');
  assert.equal(graphqlOperation('https://x.com/graphql', '{"query":"mutation Save { a }"}'), 'Save');
  assert.equal(graphqlOperation('https://x.com/graphql?operationName=Feed', null), 'Feed');
});
