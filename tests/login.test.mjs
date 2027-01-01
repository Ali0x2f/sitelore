// A login token must never be kept where the kind of login belongs.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { authName, authNames, redactExport } from '../lib/redact.js';

const TOKEN = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';

test('only the kind of login is kept', () => {
  assert.deepEqual(['Bearer', 'basic', 'cookie', 'X-Api-Key', 'x-csrf-token', 'AWS4-HMAC-SHA256', ''].map(authName), ['bearer', 'basic', 'cookie', 'x-api-key', 'x-csrf-token', 'aws4-hmac-sha256', 'authorization']);
  assert.deepEqual(authNames(['cookie', TOKEN, 'another-token', `x-api-key-${'a'.repeat(60)}`]), ['cookie', 'authorization']);
  assert.deepEqual(authNames(undefined), []);
});

test('exports of older records are cleaned', () => {
  const out = JSON.stringify(redactExport({ endpoints: [{ id: 'a', auth: [TOKEN, 'cookie'] }], requests: [{ url: 'https://a.example/', auth: [TOKEN] }, null, { url: 'https://a.example/' }] }));
  assert.ok(!out.includes(TOKEN) && out.includes('"auth":["authorization","cookie"]'), out);
});

test('updating cleans what earlier versions stored, once, and leaves the rest alone', async () => {
  await new Promise((resolve, reject) => {
    const req = indexedDB.open('sitelore', 4);
    req.onupgradeneeded = () => {
      const e = req.result.createObjectStore('endpoints', { keyPath: 'id' });
      e.createIndex('origin', 'origin');
      e.put({ id: 'a', origin: 'https://a.example', auth: [TOKEN, 'cookie'], hits: 7 });
      e.put({ id: 'b', origin: 'https://a.example', auth: ['bearer'] });
      e.put({ id: 'c', origin: 'https://a.example' });
    };
    req.onsuccess = () => { req.result.close(); resolve(); };
    req.onerror = () => reject(req.error);
  });
  const kb = await import('../background/kb.js');
  assert.deepEqual(await kb.byIndex('endpoints', 'origin', 'https://a.example'), [
    { id: 'a', origin: 'https://a.example', auth: ['authorization', 'cookie'], hits: 7 }, { id: 'b', origin: 'https://a.example', auth: ['bearer'] }, { id: 'c', origin: 'https://a.example' }]);
});
