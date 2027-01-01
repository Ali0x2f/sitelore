// What SiteLore says about a site has to be true. Each of these was once claimed wrongly about a real website.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { networkSignals } from '../lib/sketchy.js';
import { companiesOf } from '../lib/summary.js';
import { siteCompanies, compareSites } from '../lib/overview.js';
import { buildSnapshot, diffSnapshots } from '../lib/history.js';
import { noteSecurity } from '../lib/security.js';
import { newPage, tally, pageReport, sameOwner } from '../lib/protect.js';
import { usableRows, usableSite } from '../lib/importrows.js';
import * as kb from '../background/kb.js';
globalThis.browser = { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }, runtime: { sendMessage: async () => {}, getURL: (p) => p } };
const pipeline = await import('../background/pipeline.js');

const sync = (from, ...to) => networkSignals({ url: to.at(-1), type: 'image', redirects: to.map((t, i) => ({ from: i ? to[i - 1] : from, to: t, status: 301 })) }, { topUrl: 'https://proxy.golang.org/', thirdParty: true, host: new URL(to.at(-1)).hostname }).filter((s) => s.type === 'cookie-sync').length;
test('moved files are not ad companies matching their IDs', () => {
  assert.equal(sync('https://golang.org/favicon.ico', 'https://golang.org/favicon.ico', 'https://go.dev/favicon.ico', 'https://cdn.example/f.ico'), 0);
  assert.equal(sync('https://cm.g.doubleclick.net/pixel', 'https://ib.adnxs.com/getuid', 'https://x.partner.example/match'), 1);
});

const O = 'https://shop.example';
const rec = (url, extra = {}) => ({ origin: O, topHost: 'shop.example', pageUrl: `${O}/`, url, method: 'GET', type: 'image', status: 200, contentType: 'image/png', ts: Date.now(), redirects: [], ...extra });
test('a company that was never reached is not told about your visit, and its server is not this site’s', async () => {
  await pipeline.ingest(rec(`${O}/`, { type: 'main_frame', contentType: 'text/html', size: 1000 }));
  await pipeline.ingest(rec('https://ib.adnxs.com/a.gif', { status: 0, contentType: '', error: 'NS_ERROR_CONNECTION_REFUSED' }));
  await pipeline.ingest(rec('http://www.google-analytics.com/a.gif', { status: 0, isHop: true }));
  await pipeline.ingest(rec('https://pics.example.net/wp-content/a.png', { resHeaders: { server: 'Apache/2.4' } }));
  await pipeline.ingest(rec('https://js.stripe.com/v3.js', { type: 'script', size: 10 }));
  const site = await pipeline.getSite(O);
  assert.deepEqual(companiesOf(site).map((c) => c.name).sort(), ['Stripe', 'example.net']);
  assert.deepEqual(Object.keys(site.tech).sort(), ['Google Analytics', 'Stripe']);
  assert.deepEqual([site.hosts['pics.example.net'].unsized, site.hosts['js.stripe.com'].unsized], [1, undefined]);
});

test('technologies stored under an older name are listed once, and that is no change of the site', async () => {
  const P = 'https://old.example';
  await kb.put('sites', { origin: P, requestCount: 1, hosts: {}, tech: { CloudFront: { kind: 'cdn' }, 'Amazon CloudFront': { kind: 'CDN' }, Vue: { kind: 'frontend' } }, assets: {}, categories: {}, cookies: [], securityHeaders: {} });
  const site = await pipeline.getSite(P);
  assert.deepEqual(Object.keys(site.tech).sort(), ['Amazon CloudFront', 'Vue.js']);
  const before = { ...buildSnapshot({ site }), tech: ['CloudFront', 'Vue'] };
  assert.deepEqual(diffSnapshots(before, buildSnapshot({ site })), []);
});

test('sizes that servers do not tell are not compared', () => {
  const side = (origin, bytes, unsized) => ({ origin, requestCount: 40, tech: {}, hosts: { [new URL(origin).hostname]: { count: 40, bytes, ...(unsized ? { unsized } : {}), categories: { document: 2 } } } });
  const known = compareSites(side('https://a.example', 4e6), side('https://b.example', 1e5));
  assert.match(known.difference, /transfers more per page/);
  const half = compareSites(side('https://a.example', 4e6), side('https://b.example', 1e5, 20));
  assert.doesNotMatch(half.difference, /transfers more/);
  assert.equal(half.b.perPage.bytes, null);
});

test('a nonce is a new one on every load', () => {
  const snap = (csp) => buildSnapshot({ site: { securityHeaders: { 'content-security-policy': csp } } });
  const csp = (n, more = '') => `script-src 'self' 'nonce-${n}'; style-src 'nonce-${n}'${more}`;
  assert.deepEqual(diffSnapshots(snap(csp('aB3+/=')), snap(csp('Zz9x'))), []);
  assert.equal(diffSnapshots(snap(csp('aB3')), snap(csp('Zz9x', " 'unsafe-inline'"))).length, 1);
  for (const cut of [5, 9, 20]) assert.deepEqual(diffSnapshots(snap(`${csp('AAAAAAAAAAAAAAAAAAAAAAAA').slice(0, -cut)}…`), snap(`${csp('BBBBBBBBBBBBBBBBBBBBBBBB').slice(0, -cut)}…`)), []);
});

test('a long part of an address is not a token because SiteLore calls it {token}', () => {
  const ep = (template) => [{ id: template, method: 'GET', template, category: 'document', sources: ['network'] }];
  const diff = (template) => diffSnapshots(buildSnapshot({}), buildSnapshot({ endpoints: ep(template) }))[0];
  assert.doesNotMatch(diff('/en/blog/vulnerability/{token}').detail, /Worth a look/);
  assert.match(diff('/internal/{id}').detail, /Worth a look/);
});

test('an error page is named as such, until the page works', () => {
  const site = {};
  const page = (status) => noteSecurity(site, { type: 'main_frame', status, contentType: 'text/html', secHeaders: {}, url: `${O}/` }, false);
  page(403);
  assert.ok(site.pageError.status === 403 && !site.headerCheck);
  page(200);
  assert.ok(!site.pageError && site.headerCheck);
});

test('a request Firefox moves to https by itself is one request', () => {
  const page = newPage(`${O}/`);
  const meta = { name: 'Meta', purpose: 'advertising', tracker: true };
  for (const what of ['sent', 'moved', 'sent', 'stopped']) tally(page, meta, what);
  assert.deepEqual([pageReport(page).trackers, pageReport(page).stopped], [0, 1]);
});

test('one owner is one company, and no company to itself', () => {
  const host = (count) => ({ count, thirdParty: true, categories: {} });
  const names = (origin, ...hosts) => siteCompanies({ origin, hosts: Object.fromEntries(hosts.map((x) => [x, host(1)])) }).map((c) => c.name);
  assert.deepEqual(names('https://packagist.org', 'x.algolia.net', 'x-1.algolianet.com'), ['Algolia']);
  assert.deepEqual(names('https://bitbucket.org', 'a.atl-paas.net', 'www.atlassian.com'), []);
  assert.deepEqual(names('https://www.nuget.org', 'x.azure.com', 'www.microsoft.com', 'c.office.net'), []);
  assert.ok(sameOwner('bitbucket.org', 'atl-paas.net') && sameOwner('nuget.org', 'azure.com'));
});

test('a site comes back from its own export as it was, and a damaged count does not break the page', async () => {
  const site = JSON.parse(JSON.stringify({ ...(await pipeline.getSite(O)), storageStats: { web: true, cookies: 2, local: 0 }, pageError: { status: 500, ts: 1 } }));
  const back = usableSite(site);
  for (const k of ['hosts', 'assets', 'storageStats', 'pageError', 'tech']) assert.deepEqual(back[k], site[k], k);
  site.hosts['pics.example.net'].count = null;
  assert.deepEqual(usableSite(site).hosts, {});
  const ep = (statuses) => usableRows('endpoints', [{ id: '1', method: 'GET', template: '/', statuses }], O)[0].statuses;
  assert.deepEqual([ep({ 200: 3 }), ep({ 404: {} })], [{ 200: 3 }, {}]);
});
