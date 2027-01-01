import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { infer } from '../lib/schema.js';
import { LANGUAGES, requestOf, snippet, maskBody, maskUrl, bashString, quoted, powershellString } from '../lib/snippets.js';

const O = 'https://shop.example.com';
const ep = (o = {}) => ({ id: 'e1', origin: O, method: 'POST', template: '/api/orders/{id}?dry', category: 'api', examples: [], auth: [], reqHeaderNames: [], reqTypes: ['application/json'], reqSchema: null, ...o });
const sample = (requestBody, o = {}) => ({ url: `${O}/api/orders/42?dry=1`, ts: 5, requestBody, ...o });
const codeFor = (language, e, samples) => snippet(language, requestOf(e, samples)).code;

// What a page could put into a request to break out of the code, or to hide something in it. The
// commands in here must stay harmless: if the quoting had a mistake, these tests would run them.
const HOSTILE = [
  `it's "quoted" \`echo a\` $(echo b) \${HOME} $HOME %PATH% %s !! !event \\ \\n \\' '\\'' '; echo c #`,
  'line one\nline two\r\nline three\ttab',
  'separators \u2028 and \u2029, nel \u0085, bidi \u202e hidden \u200b end\ufeff',
  'interrupt \u0003 escape \u001b[201~ bell \u0007 delete \u007f',
  'typographic \u2018a\u2019 \u201ab\u201b \u201cc\u201d \u201ed',
  "'''", '"""', '`"', '\\', '@file', '-X DELETE', '${jndi:x}', '%{url}', 'émojis 🎉👩‍💻 日本語', '</script><!--', "'@\nWrite-Host d\n@'",
];

const bash = spawnSync('bash', ['--version']).status === 0;
const python = spawnSync('python3', ['--version']).status === 0;
/** Run it with a stub in place of curl that prints its arguments, separated by NUL. No PATH: only
 *  what is built into bash can run. */
function runBash(code) {
  const r = spawnSync('bash', ['-c', `PATH=\ncurl() { printf '%s\\0' "$@"; }\n${code}`], { encoding: 'utf8' });
  assert.equal(r.stderr, '', code);
  return r.stdout.split('\0').slice(0, -1);
}
/** What fetch() is called with when the code runs. */
async function runFetch(code) {
  let call;
  const run = new Function('fetch', 'console', `return (async () => { ${code}\n })()`);
  await run(async (url, options = {}) => { call = { url, ...options }; return { status: 200, text: async () => '' }; }, { log() {} });
  return call;
}
/** The arguments of the requests call, read from the syntax tree: nothing is executed. */
function readPython(code) {
  const script = `
import ast, json, sys
call = ast.parse(sys.stdin.buffer.read().decode("utf-8")).body[1].value
def value(n):
    if isinstance(n, ast.Call) and n.func.attr == "encode": n = n.func.value
    return ast.literal_eval(n)
print(json.dumps({"verb": call.func.attr, "args": [value(a) for a in call.args], **{k.arg: value(k.value) for k in call.keywords}}))`;
  const r = spawnSync('python3', ['-c', script], { input: code, encoding: 'utf8' });
  assert.equal(r.stderr, '', code);
  return JSON.parse(r.stdout);
}

test('single values survive the quoting of every language', { skip: !bash || !python }, () => {
  for (const s of HOSTILE) {
    assert.deepEqual(runBash(`curl ${bashString(s)}`), [s]);
    assert.equal(new Function(`return ${quoted(s)}`)(), s);
    assert.equal(readPython(`import requests\nx = requests.get(${quoted(s)})`).args[0], s);
    for (const q of [bashString(s), quoted(s), powershellString(s)]) assert.ok(!/[\u0000-\u001f\u007f-\u009f\u200b\u2028\u2029\u202e\ufeff]/.test(q), `nothing invisible in ${JSON.stringify(q)}`);
  }
});

test('PowerShell strings: quotes doubled, typographic ones too, nothing expanded', () => {
  assert.equal(powershellString("it's $(x) `n"), "'it''s $(x) `n'");
  assert.equal(powershellString('\u2018a\u2019'), "'\u2018\u2018a\u2019\u2019'");
  assert.equal(powershellString('a\n$x "\u201c`'), '"a`n`$x `"`\u201c``"');
  assert.equal(powershellString('\u202e'), '"$([char]0x202e)"');
});

test('whole requests with hostile bodies decode to the recorded values', { skip: !bash || !python }, async () => {
  for (const text of HOSTILE) {
    const body = JSON.stringify({ text, [text]: [1, -2.5, true, false, null, [], {}] });
    const s = [sample(body, { url: `${O}/api/orders/42?dry=1&q=${encodeURIComponent(text)}&f[a]={x,y}'` })];
    const url = maskUrl(s[0].url);
    const want = JSON.parse(maskBody(body));
    assert.deepEqual(want[text], [1, -2.5, true, false, null, [], {}]);
    const curl = runBash(codeFor('curl', ep(), s));
    assert.deepEqual(curl.slice(0, 6), ['-X', 'POST', '--globoff', url, '-H', 'Content-Type: application/json']);
    assert.equal(curl[6], '--data-raw');
    assert.deepEqual(JSON.parse(curl[7]), want);
    const js = await runFetch(codeFor('fetch', ep(), s));
    assert.equal(js.url, url);
    assert.equal(js.method, 'POST');
    assert.deepEqual(JSON.parse(js.body), want);
    const py = readPython(codeFor('python', ep(), s));
    assert.deepEqual([py.verb, py.args], ['post', [url]]);
    assert.deepEqual(py.json, want);
  }
});

test('forms and plain text', { skip: !bash || !python }, async () => {
  for (const text of HOSTILE) {
    const form = new URLSearchParams({ note: text, 'a[b]': '1' }).toString();
    for (const body of [form, `<x>${text}</x>`]) {
      const type = body === form ? 'application/x-www-form-urlencoded' : 'text/plain;charset=UTF-8';
      const e = ep({ reqTypes: [] });
      const curl = runBash(codeFor('curl', e, [sample(body)]));
      assert.ok(curl.includes(`Content-Type: ${type}`));
      assert.equal(curl.at(-1), body);
      const js = await runFetch(codeFor('fetch', e, [sample(body)]));
      assert.deepEqual([js.body, js.headers], [body, { 'Content-Type': type }]);
      const py = readPython(codeFor('python', e, [sample(body)]));
      assert.deepEqual([py.data, py.headers], [body, { 'Content-Type': type }]);
    }
  }
});

test('secrets never appear, in any language', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0ODIxMyJ9.c2lnbmF0dXJl';
  const secrets = ['hunter2', 'ada@example.com', 'sess-1', jwt, 'rawtokenvalue'];
  const e = ep({ auth: ['cookie', 'rawtokenvalue', 'x-csrf-token'], reqHeaderNames: ['x-client', 'x-api-key', 'X-CSRF-Token', 'x-bad\nname'] });
  const bodies = [
    JSON.stringify({ password: 'hunter2', user: { email: 'ada@example.com' }, note: `see ${jwt}` }),
    `password=hunter2&email=ada%40example.com&data=${encodeURIComponent(JSON.stringify({ session: 'sess-1' }))}&t=${jwt}`,
    '--b\r\nContent-Disposition: form-data; name="email"\r\n\r\nada@example.com\r\n--hunter2\r\n--b\r\nContent-Disposition: form-data; name="qty"\r\n\r\n2\r\n--b--\r\n',
  ];
  for (const body of bodies) for (const language of Object.keys(LANGUAGES)) {
    const { code } = snippet(language, requestOf(e, [sample(body, { url: `https://ada:hunter2@shop.example.com/api/${jwt}/x?token=sess-1&variables=${encodeURIComponent('{"email":"ada@example.com"}')}#hunter2` })]));
    for (const s of secrets) assert.ok(!code.includes(s) && !decodeURIComponent(code.replace(/%(?![0-9a-f]{2})/gi, '')).includes(s), `${language}: ${s} in\n${code}`);
    assert.match(code, /YOUR_AUTHORIZATION/);
    assert.match(code, /YOUR_X_API_KEY/);
    assert.equal(code.match(/YOUR_X_CSRF_TOKEN/g).length, 1, 'one header, whatever its case');
    assert.ok(!code.includes('x-bad') && !code.includes('x-client'));
  }
  const multipart = requestOf(e, [sample(bodies[2])]);
  assert.equal(multipart.type, 'multipart/form-data; boundary=b');
  assert.match(multipart.body, /name="qty"\r\n\r\n2\r\n/);
  assert.match(multipart.notes.join(' '), /x-client/);
});

test('placeholders for the usual ways to log in', () => {
  const get = (auth) => ep({ method: 'GET', auth });
  const s = [sample(undefined)];
  assert.match(codeFor('curl', get(['bearer', 'cookie']), s), /-H 'Authorization: Bearer YOUR_TOKEN' \\\n {2}-H 'Cookie: YOUR_COOKIES'$/);
  assert.match(codeFor('curl', get(['basic']), s), /Basic YOUR_CREDENTIALS/);
  const js = snippet('fetch', requestOf(get(['cookie']), s));
  assert.match(js.code, /credentials: "include"/);
  assert.ok(!/YOUR_/.test(js.code + js.notes.join()), 'the browser adds cookies itself');
  assert.match(codeFor('powershell', get(['cookie']), s), /SetCookies\('https:\/\/shop\.example\.com', 'YOUR_COOKIE_NAME=YOUR_COOKIE_VALUE'\)/);
});

test('the newest sample wins, then an example, then the template', () => {
  const e = ep({ method: 'GET', examples: [`${O}/api/orders/1?dry=0`] });
  assert.equal(requestOf(e, [sample(undefined, { ts: 1, url: `${O}/old` }), sample(undefined, { ts: 9, url: `${O}/new` })]).url, `${O}/new`);
  assert.equal(requestOf(e, []).url, `${O}/api/orders/1?dry=0`);
  assert.equal(requestOf(ep({ method: 'ANY' }), []).url, `${O}/api/orders/YOUR_ID?dry=`);
  assert.equal(requestOf(ep({ method: 'ANY' }), []).method, 'GET');
  assert.match(requestOf(ep({ method: 'ANY' }), []).notes.join(' '), /not seen in use/);
});

test('without a recorded body it is made from the fields, without private values', () => {
  const reqSchema = infer({ qty: 2, email: 'ada@example.com', tags: ['a'] });
  const r = requestOf(ep({ reqSchema }), [sample(undefined)]);
  assert.deepEqual(JSON.parse(r.body), { qty: 2, email: '<redacted>', tags: ['a'] });
  assert.match(r.notes.join(' '), /example/);
  const cut = `{"qty":2,"text":"${'x'.repeat(4090)}`.slice(0, 4096) + '…';
  assert.deepEqual(JSON.parse(requestOf(ep({ reqSchema }), [sample(cut)]).body), { qty: 2, email: '<redacted>', tags: ['a'] });
  assert.match(requestOf(ep(), [sample(cut)]).notes.join(' '), /end is missing/);
  assert.equal(requestOf(ep({ reqSchema, reqTypes: ['application/x-www-form-urlencoded'] }), []).type, 'application/x-www-form-urlencoded');
  assert.equal(requestOf(ep(), [sample('\0\x01binary')]).body, '');
});

test('long numbers are kept as they were sent', { skip: !python }, async () => {
  const body = '{"id":12345678901234567890,"password":123,"n":1.50,"s":"12345678901234567890"}';
  assert.equal(maskBody(body), '{"id":12345678901234567890,"password":"<redacted>","n":1.5,"s":"12345678901234567890"}');
  assert.equal((await runFetch(codeFor('fetch', ep(), [sample(body)]))).body, maskBody(body));
  assert.equal(readPython(codeFor('python', ep(), [sample(body)])).data, maskBody(body));
});

test('odd records do not break it', () => {
  assert.equal(requestOf({ method: 'INLINE', template: '/x#__NEXT_DATA__', origin: O }), null);
  assert.equal(requestOf({ method: 'GET', template: 'wss://x.example/live', origin: O }), null);
  assert.equal(requestOf({ method: "GET'; echo", template: '/', origin: O }), null);
  assert.equal(requestOf({}), null);
  assert.equal(requestOf({ method: 'GET', template: '/a', origin: O }, null).url, `${O}/a`);
  assert.equal(requestOf({ method: 'GET', template: '/a', origin: O, examples: ['javascript:alert(1)'] }), null);
  assert.equal(snippet('constructor', requestOf({ method: 'GET', template: '/a', origin: O })).code, `curl '${O}/a'`);
  assert.equal(codeFor('curl', ep({ method: 'HEAD' }), [sample(undefined)]), `curl --head '${O}/api/orders/42?dry=1'`);
  const get = ep({ method: 'GET' });
  assert.match(codeFor('curl', get, [sample('{"a":1}')]), /-X GET/);
  const js = snippet('fetch', requestOf(get, [sample('{"a":1}')]));
  assert.ok(!js.code.includes('body') && js.notes[0].includes('cannot'));
  assert.equal(requestOf(ep(), [sample('half an emoji \ud83d')]).body, 'half an emoji \ufffd');
});
