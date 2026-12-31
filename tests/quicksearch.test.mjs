import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank } from '../lib/quicksearch.js';

const labels = (items, q) => rank(items.map((x) => (typeof x === 'string' ? { label: x } : x)), q).map((x) => x.label);

test('exact, then prefix, then word start, then contains, then other words', () => {
  assert.deepEqual(labels(['Discard', { label: 'Basket', words: 'card' }, 'GET /api/card', 'Cardigans', 'giftCard', 'Card'], 'card'),
    ['Card', 'Cardigans', 'GET /api/card', 'giftCard', 'Discard', 'Basket']);
  assert.deepEqual(labels(['discard', 'discard card'], 'card'), ['discard card', 'discard'], 'a later word start counts');
});

test('equal matches keep their order', () => {
  assert.deepEqual(labels(['/b/cart', '/a/cart', '/c/cart'], 'cart'), ['/b/cart', '/a/cart', '/c/cart']);
});

test('every word must be found, in any order', () => {
  assert.deepEqual(labels(['GET /cart/items', 'POST /cart/items', 'GET /cart'], 'items post'), ['POST /cart/items']);
  assert.deepEqual(labels(['Home, go', 'Go home now'], 'go home'), ['Go home now', 'Home, go']);
});

test('scattered letters are a last resort', () => {
  assert.deepEqual(labels(['cart items', 'charity'], 'crtit'), ['cart items']);
  assert.deepEqual(labels(['cat art', 'cart'], 'cart'), ['cart']);
  assert.deepEqual(labels(['scorecard'], 'crd'), [], 'the first letter starts a word');
  assert.deepEqual(labels(['cx'], 'cz'), []);
});

test('no query shows the starting points; odd input is harmless', () => {
  assert.deepEqual(labels([{ label: 'a', start: true }, { label: 'b' }], '  '), ['a']);
  assert.deepEqual(rank([{}, { label: null }], 'x'), []);
  assert.deepEqual(rank([], undefined), []);
  assert.deepEqual(labels(['a.*b', '(x'], '.*'), ['a.*b']);
  assert.deepEqual(labels(['constructor', '__proto__'], 'proto'), ['__proto__']);
});
