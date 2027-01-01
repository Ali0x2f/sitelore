// Handles pageInfo messages from the content script: pages store, inline JSON endpoints, tech hints.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { isEnabled } from './settings.js';
import { fingerprint } from '../lib/classify.js';
import { templateUrl } from '../lib/template.js';
import { tryParseJSON, safeUrl, truncate } from '../lib/util.js';
import { redactPage, redactUrl, redactString } from '../lib/redact.js';
import { captureCookies } from './storage.js';

export async function handlePageInfo({ page, inline, sender }) {
  const origin = safeUrl(sender?.tab?.url || page?.url)?.origin;
  if (!origin || !(await isEnabled(origin))) return { ignored: true };
  const site = await pipeline.getSite(origin);
  const pageTpl = templateUrl(page.url, origin);

  // tech hints from the DOM
  const tech = fingerprint({ headers: {}, url: page.url, generator: page.meta?.generator || '', scripts: page.scripts || [] });
  for (const { name, kind } of tech) if (!site.tech[name]) site.tech[name] = { kind, evidence: 'page: ' + truncate(pageTpl, 80), first: Date.now() };
  for (const blob of inline || []) {
    if (blob.kind === 'window.__NEXT_DATA__' && !site.tech['Next.js']) site.tech['Next.js'] = { kind: 'frontend', evidence: '__NEXT_DATA__', first: Date.now() };
    if (blob.kind === 'window.__NUXT__' && !site.tech['Nuxt.js']) site.tech['Nuxt.js'] = { kind: 'frontend', evidence: '__NUXT__', first: Date.now() };
    if (blob.kind === 'window.__APOLLO_STATE__' && !site.tech.Apollo) site.tech.Apollo = { kind: 'api', evidence: '__APOLLO_STATE__', first: Date.now() };
  }
  pipeline.markSiteDirty(origin);

  // inline JSON → endpoints with method INLINE (one per page template + blob kind)
  let n = 0;
  for (const blob of inline || []) {
    const json = tryParseJSON(blob.text);
    if (json === undefined) continue;
    const kindKey = blob.kind === 'ld+json' ? `ld+json:${(Array.isArray(json) ? json[0] : json)?.['@type'] || blob.index}` : blob.kind;
    const ep = await pipeline.upsertEndpoint({
      origin, method: 'INLINE', template: `${pageTpl}#${kindKey}`, category: blob.kind === 'ld+json' ? 'structured-data' : 'inline',
      host: safeUrl(page.url)?.hostname, thirdParty: false, source: 'inline', exampleUrl: page.url,
    });
    ep.hits++;
    if (!ep.pages.includes(pageTpl)) ep.pages.push(pageTpl);
    pipeline.absorbJSON(ep, json, { url: page.url, status: 200, rawText: blob.text });
    n++;
  }

  // pages store: one record per (redacted) URL, small enough to keep
  await kb.put('pages', redactPage({
    url: redactUrl(page.url), template: pageTpl, origin, title: page.title, ts: page.ts,
    scripts: page.scripts, meta: page.meta, feeds: page.feeds,
    forms: (page.forms || []).map((f) => ({ ...f, action: redactUrl(f.action), fields: f.fields.map((x) => ({ ...x, value: x.value ? redactString(x.value) : undefined })) })),
    comments: (page.comments || []).map(redactString),
    links: (page.links || []).map(redactUrl), hiddenLinks: page.hiddenLinks, hiddenElements: page.hiddenElements,
    dataUrls: page.dataUrls, inlineKinds: (inline || []).map((b) => b.kind), text: page.text,
    sizes: (Array.isArray(page.sizes) ? page.sizes : []).slice(0, 300).map(([url, n]) => [redactUrl(String(url)), Number(n) || 0]),
    security: page.security && { ...page.security, csp: (page.security.csp || []).map(redactString), integrity: (page.security.integrity || []).map(redactUrl), noIntegrity: (page.security.noIntegrity || []).map(redactUrl) },
  }));
  captureCookies({ origin }).catch(() => {});
  return { inline: n };
}
