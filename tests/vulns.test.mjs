import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactVulns, findVulns, parseVersion, vulnFindings } from '../lib/vulns.js';
import { scoreFindings } from '../lib/sketchy.js';
import { summarize, summaryMarkdown } from '../lib/summary.js';
import { markdownReport } from '../lib/report.js';
import { redactExport } from '../lib/redact.js';

const raw = {
  jquery: { vulnerabilities: [
    { atOrAbove: '1.12.0', below: '3.5.0', severity: 'medium', identifiers: { CVE: ['CVE-2020-11022'], summary: 'XSS' }, info: ['http://plain.example', 'https://a.example'] },
    { below: '1.9.0b1', severity: 'low', identifiers: { summary: 'old' }, info: ['javascript:alert(1)'] },
    { atOrAbove: '3.5.0', below: '3.5.1', severity: 'high', identifiers: { githubID: 'GHSA-x' } },
    { atOrAbove: '1.0.0', severity: 'high', identifiers: {} },
  ] },
  bootstrap: { vulnerabilities: [{ atOrAbove: '3.0.0', below: '3.999.999', severity: 'medium', identifiers: { summary: 'never fixed' } }] },
  nextjs: { vulnerabilities: [
    { atOrAbove: '15.0.0-canary.0', below: '15.0.0-canary.206', severity: 'critical', identifiers: { summary: 'canary' } },
    { atOrAbove: '14.0.0', below: '14.2.25', severity: 'critical', identifiers: { summary: 'bypass' } },
  ] },
};
const libs = compactVulns(raw);
const at = (name, version) => findVulns(libs, name, version);

test('versions inside a range match, the fixed version does not', () => {
  assert.equal(at('jQuery', '3.4.1').list[0].ids[0], 'CVE-2020-11022');
  assert.equal(at('jQuery', 'v3.4.1 -ajax,-effects').severity, 'medium');
  assert.equal(at('jQuery', '3.5.1'), null);
  assert.equal(at('jQuery', '3.10.0'), null); // not compared as text
  assert.equal(at('Next.js', '14.2.24').severity, 'critical');
  assert.equal(at('Next.js', '14.2.25'), null);
});

test('the fixed version is not itself affected by another report', () => {
  assert.equal(at('jQuery', '3.4.1').fixed, '3.5.1');
  assert.equal(at('Bootstrap', '3.3.7').fixed, ''); // the placeholder is not shown as a version
});

test('a partial version is tagged only when every release it can mean is affected', () => {
  assert.equal(at('jQuery', '3'), null);
  assert.equal(at('jQuery', '3.5'), null);
  assert.ok(at('jQuery', '3.4'));
  assert.ok(at('jQuery', '2'));
});

test('pre-releases come before the release', () => {
  assert.ok(at('Next.js', '15.0.0-canary.100'));
  assert.equal(at('Next.js', '15.0.0-canary.206'), null);
  assert.equal(at('Next.js', '15.0.0'), null);
  assert.ok(at('jQuery', '1.8.3'));
  assert.equal(at('jQuery', '1.9.0'), null);
});

test('things that are not versions, and unknown technologies, are never tagged', () => {
  for (const v of ['', null, undefined, 'latest', '4f2a31b', '3x']) assert.equal(at('jQuery', v), null);
  assert.equal(parseVersion('4f2a31b'), null);
  for (const n of ['Nginx', 'constructor', '__proto__']) assert.equal(at(n, '1.0.0'), null);
});

test('only https links are kept, and entries without an upper bound are skipped', () => {
  assert.deepEqual(libs.jquery.map((v) => v.url), ['https://a.example', null, null]);
  assert.deepEqual(Object.values(compactVulns(null)).flat(), []);
});

const site = { origin: 'https://shop.example', requestCount: 50, hosts: {}, tech: { jQuery: { version: '3.4.1', reported: true, cats: ['JavaScript libraries'] }, 'Next.js': { version: '14.2.5', reported: false, cats: ['JavaScript frameworks'] }, Nginx: { version: '1.0.0' } } };
const known = Object.fromEntries(Object.entries(site.tech).map(([n, t]) => [`${n} ${t.version}`, at(n, t.version)]).filter(([, v]) => v));

test('each vulnerable library is one finding that says what fixes it', () => {
  const list = vulnFindings(site.origin, site.tech, known);
  assert.deepEqual(list.map((f) => [f.severity, f.title]), [['medium', 'jQuery 3.4.1: 1 known vulnerability, fixed in 3.5.1'], ['high', 'Next.js 14.2.5: 1 known vulnerability, fixed in 14.2.25']]);
  assert.doesNotMatch(list[0].detail, /may be wrong/);
  assert.match(list[1].detail, /critical.*may be wrong/);
  assert.equal(new Set(list.map((f) => f.id)).size, 2);
  assert.deepEqual(vulnFindings(site.origin, site.tech, {}), []);
});

test('outdated libraries never raise the risk level by themselves', () => {
  const many = Array.from({ length: 9 }, () => ({ category: 'libraries', severity: 'high' }));
  assert.deepEqual(scoreFindings(many), { score: 8, level: 'clean', breakdown: { libraries: 8 } });
});

test('the Simple view and its summary explain vulnerable libraries', () => {
  const findings = vulnFindings(site.origin, site.tech, known);
  const s = summarize({ site: { ...site, sketchyScore: scoreFindings(findings) }, endpoints: [{ id: 'e', method: 'GET', template: '/', category: 'api', sources: ['network'], hits: 1 }], findings });
  assert.equal(s.verdict.level, 'note');
  assert.equal(s.notable[0].title, 'The site uses 2 libraries with known security problems');
  const built = s.topics.find((t) => t.id === 'built');
  assert.match(built.headline, /2 with known security problems$/);
  assert.equal(built.lines[0].text, 'jQuery 3.4.1 and Next.js 14.2.5');
  assert.match(summaryMarkdown(s), /- Next\.js 14\.2\.5: 1 known vulnerability, fixed in 14\.2\.25/);
});

test('exports have a section with the advisories, and masking leaves them readable', () => {
  const findings = [...vulnFindings(site.origin, site.tech, known), { type: 'robots', severity: 'info', title: 'robots.txt', detail: '' }];
  const md = markdownReport(redactExport({ site, findings }));
  assert.match(md, /## Known vulnerabilities[\s\S]*### jQuery 3\.4\.1\n\n1 known, worst: medium\. Fixed in 3\.5\.1\.\n\n- \*\*medium\*\* CVE-2020-11022: XSS \(https:\/\/a\.example\)/);
  assert.doesNotMatch(md.split('## Findings')[1], /Next\.js/); // not repeated there
  assert.match(md, /## Findings\n\n- \*\*\[info\] robots\.txt/);
  assert.doesNotMatch(markdownReport({ site }), /Known vulnerabilities/);
});

test('the list is downloaded whole, once, and the request does not name what was detected', async () => {
  const store = {};
  globalThis.browser = {
    storage: { local: { get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}), set: async (o) => { Object.assign(store, structuredClone(o)); } }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } },
  };
  const asked = [];
  let online = false;
  globalThis.fetch = async (url) => { asked.push(String(url)); if (!online) throw new TypeError('offline'); return new Response(JSON.stringify(raw)); };
  const { lookup } = await import('../background/vulns.js');
  const { saveSettings } = await import('../background/settings.js');
  const items = [{ name: 'jQuery', version: '3.4.1' }, { name: 'jQuery UI', version: '' }, { name: 'Nginx', version: '1.0.0' }];

  assert.deepEqual(await lookup({ items: [{ name: 'jQuery', version: '' }] }), {});
  await saveSettings({ techDetect: false });
  assert.deepEqual(await lookup({ items }), {});
  assert.equal(asked.length, 0);

  await saveSettings({ techDetect: true });
  assert.deepEqual(await lookup({ items }), {}); // offline: no tag, no error
  await lookup({ items });
  assert.equal(asked.length, 1); // and no immediate retry

  online = true;
  const now = Date.now;
  Date.now = () => now() + 11 * 60 * 1000;
  try {
    assert.deepEqual(Object.keys(await lookup({ items })), ['jQuery 3.4.1']);
    await lookup({ items });
  } finally { Date.now = now; }
  assert.equal(asked.length, 2);
  assert.ok(asked.every((u) => /RetireJS\/retire\.js\/master\/repository\/jsrepository-v5\.json$/.test(u)));
});
