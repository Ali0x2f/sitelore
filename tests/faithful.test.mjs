// What was sent and seen comes out again as it was: numbers, types of bodies, names of calls, long lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactBody, redactString, redactUrl, scrubTyped } from '../lib/redact.js';
import { infer, sketch } from '../lib/schema.js';
import { requestOf, snippet } from '../lib/snippets.js';
import { templateUrl } from '../lib/template.js';
import { toHAR } from '../lib/har.js';

const path = (p) => templateUrl(`https://x.example${p}`, 'https://x.example');

test('a sent body is stored as it was sent, long numbers included', () => {
  const sent = '{ "orderId": 1234567890123456789, "big": 1e400 }';
  assert.equal(scrubTyped(sent), sent);
  assert.equal(scrubTyped('{"id":1234567890123456789,"password":"hunter2"}'), '{"id":1234567890123456789,"password":"<hidden>"}');
  assert.equal(scrubTyped('{"a":[{"pin":1234}]}'), '{"a":[{"pin":"<hidden>"}]}');
  assert.equal(redactBody('{"id":1234567890123456789,"token":"abc"}'), '{"id":1234567890123456789,"token":"<redacted>"}');
});

test('the names of calls stay apart, entries still share one address', () => {
  for (const p of ['/api/find-all-open-orders-by-customer', '/api/v2/delete-all-old-orders-by-customer', '/rpc/getUserProfileSettingsV2', '/error404', '/error-404', '/year/top100', '/year/web2024', '/report-2024', '/api/2.0/items', '/reference', '/getOrders2Go'])
    assert.equal(path(p), p);
  assert.equal(path('/blog/how-to-make-a-lamp-at-home'), '/blog/{slug}');
  assert.equal(path('/orders/order12345'), '/orders/{ref}');
  assert.equal(path('/p/sku-99812'), '/p/{ref}');
  assert.equal(path('/commit/3f9a1c2'), '/commit/{hash}');
  assert.equal(path('/v/dQw4w9WgXcQ'), '/v/{token}');
  assert.equal(path('/n/V1StGXR8_Z5jdHi6B-myT'), '/n/{token}');
  assert.equal(path('/item/123.json'), '/item/{id}.json');
  assert.equal(path('/map/48.85,2.35'), '/map/{coordinates}');
});

test('later items of a long list count, too', () => {
  const list = Array.from({ length: 5000 }, (_, i) => (i < 4000 ? { id: i, name: 'x' } : { id: `n${i}`, name: null, late: true }));
  assert.equal(sketch(infer(list)), '[{id:int|str,name:str|null,late?:bool}]');
});

test('only parameters that hold a secret or personal data are masked', () => {
  const same = 'https://x.example/?keyword=lamp&author=ann&zipcode=1000&country_code=fr&sort_key=price&passage=2&monkey=1&signal=a&design=b';
  assert.equal(redactUrl(same), same);
  for (const k of ['key', 'api_key', 'apikey', 'accessKey', 'access_token', 'authorization', 'oauth_token', 'code', 'authcode', 'pass', 'sessionid', 'sig', 'x-amz-signature', 'author_token', 'keyword_secret', 'email', 'phone'])
    assert.equal(redactUrl(`https://x.example/?${k}=abc`), `https://x.example/?${k}=REDACTED`, k);
});

test('e-mail addresses are masked wherever they are, versions of libraries are not', () => {
  assert.equal(redactString('/contact/ada@example.com and ada%40mail.example.org.'), '/contact/<email> and <email>.');
  assert.equal(redactBody('{"pin":4242,"contact":"ada@example.com"}'), '{"pin":"<redacted>","contact":"<email>"}');
  for (const s of ['https://cdn.example/npm/react@18.2.0/umd/react.js', '/npm/vue@next.js', '/@scope/pkg@beta.min.js', 'icon@2x.png', '@media print']) assert.equal(redactString(s), s);
});

const O = 'https://shop.example';
const ep = (o) => ({ id: 'e', origin: O, method: 'POST', template: '/x', reqTypes: [], ...o });
const copied = (sample, e = {}) => requestOf(ep(e), [{ url: `${O}/x`, ts: 1, ...sample }]);

test('copied code sends the type of body that was seen', () => {
  for (const [body, type] of [['<a/>', 'application/xml'], ['a,b\n1,2', 'text/csv'], ['{"a":1}', 'application/vnd.api+json'], ['{"a":1}', 'text/plain;charset=UTF-8'], ['a=b', 'text/plain']]) assert.equal(copied({ requestBody: body, requestType: type }).type, type);
  assert.equal(copied({ requestBody: '{"a":1}' }).type, 'application/json', 'recorded before the type was kept');
  assert.equal(copied({ requestBody: '{"a":1}', requestType: "x'; echo INJECTED" }).type, 'application/json');
  assert.match(snippet('python', copied({ requestBody: '{"a":1}', requestType: 'application/vnd.api+json' })).code, /"Content-Type": "application\/vnd\.api\+json"/);
  assert.match(snippet('python', copied({ requestBody: 'null', requestType: 'application/json' })).code, /data="null"/);
});

test('a file upload is copied as one, and says what is missing', () => {
  const line = '--SiteLoreFormBoundary';
  const requestBody = `${line}\r\nContent-Disposition: form-data; name="title"\r\n\r\nx\r\n${line}\r\nContent-Disposition: form-data; name="file"\r\n\r\nphoto.jpg\r\n${line}--\r\n`;
  const r = copied({ requestBody, requestType: 'multipart/form-data' });
  assert.equal(r.type, 'multipart/form-data; boundary=SiteLoreFormBoundary');
  assert.ok(r.notes.some((x) => /Files are not recorded/.test(x)));
});

test('HAR does not call a packed size the unpacked one', () => {
  const r = { origin: O, ts: 1e5, method: 'GET', url: `${O}/a.js`, type: 'script', status: 200, size: 900, start: 9e4 };
  const content = (o) => toHAR({ requests: [{ ...r, ...o }] }).log.entries[0].response;
  assert.equal(content({ encoding: 'br' }).content.size, -1);
  assert.equal(content({ encoding: 'br' }).bodySize, 900);
  assert.equal(content({ encoding: 'none' }).content.size, 900);
});
