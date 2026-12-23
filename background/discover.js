// Discovery: JS bundle scanning, robots/sitemap, opt-in probing, and the local hidden-content finder.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { getSettings } from './settings.js';
import { classify } from '../lib/classify.js';
import { templateUrl } from '../lib/template.js';
import { extractFromJS, matchKey, parseRobots, parseSitemap, INTERESTING_PATH, isInterestingPath, pathOf, STATIC_FILE, PREPROD_HOST, junkPath, thirdPartyApi, guessCategory } from '../lib/jsextract.js';
import { leafExamples, keyPaths, SENSITIVE_KEY } from '../lib/schema.js';
import { hash, safeUrl, siteOf, truncate, tryParseJSON } from '../lib/util.js';
import { obfuscationReport } from '../lib/sketchy.js';
import { recordCode, detect as sketchyDetect } from './sketchy.js';

const MAX_SCRIPTS = 80;
const MAX_JS_BYTES = 6 * 1024 * 1024;
const DESTRUCTIVE = /(logout|log-out|signout|sign-out|delete|remove|destroy|drop|reset|revoke|unsubscribe|cancel|purge|wipe|deactivate|disable)/i;
const WELL_KNOWN = [
  '/robots.txt', '/sitemap.xml', '/.well-known/security.txt', '/.well-known/openid-configuration', '/manifest.json',
  '/humans.txt', '/ads.txt', '/feed', '/rss', '/rss.xml', '/atom.xml', '/feed.xml', '/index.xml', '/feed.json',
  '/swagger.json', '/openapi.json', '/api-docs', '/v2/api-docs', '/v3/api-docs', '/swagger-ui.html', '/api', '/api/v1',
  '/wp-json/', '/graphql', '/.well-known/assetlinks.json', '/.well-known/apple-app-site-association', '/crossdomain.xml',
];

function progress(origin, done, total, label) {
  browser.runtime.sendMessage({ type: 'progress', origin, done, total, label }).catch(() => {});
}

function finding(origin, source, type, key, f) {
  return { id: 'f' + hash(`${origin}|${type}|${key}`), origin, source, type, ts: Date.now(), severity: 'info', ...f };
}

async function replaceFindings(origin, source, list) {
  list = [...new Map(list.map((f) => [f.id, f])).values()];
  const old = await kb.byIndex('findings', 'origin', origin);
  for (const f of old.filter((x) => x.source === source)) await kb.del('findings', f.id);
  await kb.putMany('findings', list);
  return list.length;
}

async function fetchText(url, { maxBytes = MAX_JS_BYTES, timeoutMs = 15000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { credentials: 'omit', signal: ctl.signal, redirect: 'follow', cache: 'force-cache' });
    const text = await res.text();
    return { status: res.status, ok: res.ok, type: res.headers.get('content-type') || '', text: text.slice(0, maxBytes), size: text.length, finalUrl: res.url };
  } finally {
    clearTimeout(t);
  }
}

/** Index of existing endpoints by normalised key, so JS strings merge into seen traffic. */
async function keyIndex(origin) {
  const eps = await pipeline.allEndpoints(origin);
  const idx = new Map();
  for (const e of eps) if (e.method !== 'INLINE') idx.set(matchKey(e.template), e);
  return idx;
}

async function addDiscovered(origin, url, source, extra = {}) {
  const u = safeUrl(url);
  if (!u) return null;
  const site = await pipeline.getSite(origin);
  const tpl = templateUrl(url.replace(/\{var\}/g, '0'), origin).replace(/\/0(?=\/|$|\?)/g, '/{id}');
  const idx = extra.idx || (await keyIndex(origin));
  const existing = idx.get(matchKey(tpl));
  if (existing) {
    if (!existing.sources.includes(source)) { existing.sources.push(source); pipeline.putCachedEndpoint(existing); }
    return { ep: existing, isNew: false };
  }
  // routes built in JS code are usually fetch targets; robots.txt lines are mostly pages
  const { category, thirdParty, host } = classify({ url: u.href, type: source === 'robots' ? 'other' : 'xmlhttprequest', method: 'GET', topHost: safeUrl(site.origin)?.hostname });
  const ep = await pipeline.upsertEndpoint({ origin, method: 'ANY', template: tpl, category: category === 'other' ? guessCategory(u.pathname + u.search) : category, host, thirdParty, source });
  if (extra.jsRef) { ep.jsRefs = ep.jsRefs || []; if (ep.jsRefs.length < 3) ep.jsRefs.push(extra.jsRef); }
  idx.set(matchKey(tpl), ep);
  return { ep, isNew: true };
}

// ------------------------------------------------------------------ Scan (JS + robots + sitemap)
export async function scanJS({ origin }) {
  await pipeline.flush();
  const site = await pipeline.getSite(origin);
  const topSite = siteOf(safeUrl(origin).hostname);
  const [eps, pages] = await Promise.all([pipeline.allEndpoints(origin), kb.byIndex('pages', 'origin', origin)]);
  const scriptUrls = new Set();
  for (const p of pages) for (const s of p.scripts || []) scriptUrls.add(s);
  for (const e of eps) if (e.category === 'script') for (const x of e.examples) scriptUrls.add(x);
  // first party = same site, or the site's own asset domain (github.com → githubassets.com, bbc.com → bbci.co.uk)
  const brand = topSite.split('.')[0];
  const ownScript = (h) => { const s = siteOf(h); return s === topSite || (brand.length >= 3 && s.split('.')[0].startsWith(brand)); };
  const firstParty = [...scriptUrls].filter((s) => { const u = safeUrl(s); return u && ownScript(u.hostname); }).slice(0, MAX_SCRIPTS);

  const idx = await keyIndex(origin);
  const findings = [];
  let found = 0;
  let newEndpoints = 0;
  let i = 0;
  for (const scriptUrl of firstParty) {
    progress(origin, i++, firstParty.length + 2, `Scanning ${truncate(scriptUrl.split('/').pop(), 60)}`);
    let r;
    try { r = await fetchText(scriptUrl); } catch { continue; }
    if (!r.ok) continue;
    const { endpoints, secrets, sourceMap } = extractFromJS(r.text);
    const file = truncate(scriptUrl.replace(origin, ''), 120);
    await recordCode(origin, scriptUrl, obfuscationReport(r.text));
    for (const e of endpoints) {
      const abs = /^https?:/.test(e.value) ? e.value : origin + e.value;
      const absU = safeUrl(abs.replace(/\{var\}/g, '0'));
      if (!absU) continue;
      // keep first-party API bases + any third-party API-looking hosts, skip random CDN links
      if (!ownScript(absU.hostname) && !thirdPartyApi(absU)) continue;
      if (STATIC_FILE.test(absU.pathname) || junkPath(absU.pathname)) continue;
      found++;
      const res = await addDiscovered(origin, abs, 'jsscan', { idx, jsRef: { file, context: truncate(e.context, 160) } });
      if (res?.isNew) newEndpoints++;
      // reported on every scan until the path shows up in real traffic
      if (res && !res.ep.sources.includes('network')) {
        const preprod = PREPROD_HOST.test(absU.hostname);
        if (e.interesting || preprod) findings.push(finding(origin, 'scan', 'js-endpoint', res.ep.template, {
          severity: preprod || /admin|debug|internal|actuator|swagger|openapi|graphiql|\.env|\.git|phpinfo|impersonat|sudo/i.test(pathOf(e.value)) ? 'medium' : 'low',
          title: preprod ? `Non-production host in JS: ${truncate(res.ep.template, 100)}` : `Interesting path in JS: ${truncate(res.ep.template, 100)}`,
          detail: `Referenced in ${file}, never seen in traffic yet.${preprod ? ' Staging/test environments are often less protected.' : ''}`, evidence: e.context,
        }));
      }
    }
    for (const s of secrets) {
      findings.push(finding(origin, 'scan', 'secret', `${s.type}|${s.value}`, {
        severity: s.severity, title: `${s.type} in ${truncate(file, 60)}`, detail: 'Value masked. Verify whether it is meant to be public.', evidence: s.context,
      }));
    }
    if (sourceMap) {
      let mapUrl = sourceMap;
      try { mapUrl = new URL(sourceMap, scriptUrl).href; } catch { /* malformed: report it as written */ }
      findings.push(finding(origin, 'scan', 'source-map', mapUrl, {
        severity: 'low', title: `Source map referenced: ${truncate(mapUrl.split('/').pop(), 60)}`, detail: 'Source maps can expose original source code, comments and internal paths.', evidence: mapUrl,
      }));
    }
  }

  // robots.txt + sitemap.xml: public files, one request each
  progress(origin, firstParty.length, firstParty.length + 2, 'robots.txt / sitemap.xml');
  try {
    const r = await fetchText(origin + '/robots.txt', { maxBytes: 200000 });
    if (r.ok && !/html/i.test(r.type)) {
      const robots = parseRobots(r.text);
      site.robots = robots;
      for (const p of robots.disallow.slice(0, 150)) {
        const res = await addDiscovered(origin, origin + p.replace(/\*.*$/, '').replace(/\$$/, ''), 'robots', { idx });
        if (res?.isNew) newEndpoints++;
      }
      if (robots.disallow.length) findings.push(finding(origin, 'scan', 'robots', 'disallow', {
        severity: 'info', title: `robots.txt hides ${robots.disallow.length} paths`, detail: robots.disallow.slice(0, 25).join('  '), evidence: origin + '/robots.txt',
      }));
      for (const sm of robots.sitemaps) site.sitemaps = [...new Set([...(site.sitemaps || []), sm])].slice(0, 20);
    }
  } catch { /* ignore */ }
  try {
    const smUrl = site.sitemaps?.[0] || origin + '/sitemap.xml';
    const r = await fetchText(smUrl, { maxBytes: 5000000 });
    if (r.ok && /<(urlset|sitemapindex)/i.test(r.text)) {
      const sm = parseSitemap(r.text);
      site.sitemapInfo = { url: smUrl, isIndex: sm.isIndex, count: sm.locs.length, sample: sm.locs.slice(0, 30) };
      const pageTpls = new Set(pages.map((p) => p.template));
      const tpls = [...new Set(sm.locs.map((l) => templateUrl(l, origin)))];
      const unseen = tpls.filter((t) => !pageTpls.has(t));
      findings.push(finding(origin, 'scan', 'sitemap', smUrl, {
        severity: 'info', title: `Sitemap lists ${sm.locs.length} URLs (${tpls.length} page templates)`,
        detail: `${unseen.length} templates not visited yet: ${unseen.slice(0, 15).join('  ')}`, evidence: smUrl,
      }));
    }
  } catch { /* ignore */ }
  pipeline.markSiteDirty(origin);
  const kept = await replaceFindings(origin, 'scan', findings);
  await pipeline.flush();
  await sketchyDetect({ origin });
  const message = `Scanned ${firstParty.length} scripts · ${found} endpoint strings · ${newEndpoints} new endpoints · ${kept} findings`;
  progress(origin, 1, 1, message);
  return { scripts: firstParty.length, found, newEndpoints, findings: kept, message };
}

// ------------------------------------------------------------------ Probe (opt-in, same origin, GET only)
export async function probe({ origin }) {
  const settings = await getSettings();
  if (!settings.activeProbing) throw new Error('Active probing is off. Enable it in Settings first (only on sites you are authorised to test).');
  await pipeline.flush();
  const eps = await pipeline.allEndpoints(origin);
  const targets = new Map();
  for (const p of WELL_KNOWN) targets.set(origin + p, null);
  for (const e of eps) {
    if (e.sources.includes('network') || e.sources.includes('probe') || e.method === 'INLINE') continue;
    if (/^https?:/.test(e.template) || /\{[^}]+\}/.test(e.template) || DESTRUCTIVE.test(e.template)) continue;
    targets.set(origin + e.template.split('?')[0], e);
  }
  const list = [...targets.entries()].slice(0, 120);
  const findings = [];
  const idx = await keyIndex(origin);
  let n = 0;
  let hits = 0;
  // Many sites answer every path with the same page. Ask for one that cannot exist, to know what "no" looks like.
  const titleOf = (t) => (t.match(/<title[^>]*>([^<]*)/i)?.[1] || '').trim();
  let nope = null;
  try { nope = await fetchText(`${origin}/sitelore-${hash(origin + Date.now())}`, { maxBytes: 512 * 1024, timeoutMs: 10000 }); } catch { /* offline or blocked */ }
  const looksMissing = (path, r) => {
    const html = /html/i.test(r.type);
    if (html && /\.(json|xml|txt)$|^\/(feed|rss|api|graphql)\/?$/i.test(path)) return true; // a page where a file or API was asked for
    if (html && r.finalUrl.replace(/\/$/, '') === origin && path !== '/') return true;      // sent back to the home page
    return !!(nope?.ok && html && /html/i.test(nope.type) && (r.text === nope.text || titleOf(r.text) === titleOf(nope.text)));
  };
  for (const [url, ep] of list) {
    progress(origin, n++, list.length, `GET ${truncate(url.replace(origin, ''), 70)}`);
    let r;
    const path = url.replace(origin, '');
    try { r = await fetchText(url, { maxBytes: 512 * 1024, timeoutMs: 10000 }); } catch { continue; }
    finally { await new Promise((res) => setTimeout(res, settings.probeDelayMs)); }
    const real = r.ok && !looksMissing(path, r);
    const guarded = [400, 401, 403, 405].includes(r.status) && nope?.status !== r.status; // exists, but not for a plain visitor
    if (!ep && !real && !guarded) continue; // a guessed path that is not there is not an endpoint
    const target = ep || (await addDiscovered(origin, url, 'probe', { idx }))?.ep;
    if (!target) continue;
    if (!target.sources.includes('probe')) target.sources.push('probe');
    target.statuses[r.status] = (target.statuses[r.status] || 0) + 1;
    target.probe = { status: r.status, type: r.type.split(';')[0], size: r.size, ts: Date.now(), finalUrl: r.finalUrl };
    const ct = r.type.split(';')[0];
    if (ct && !target.contentTypes.includes(ct)) target.contentTypes.push(ct);
    if (real) {
      hits++;
      const json = tryParseJSON(r.text);
      if (json !== undefined) pipeline.absorbJSON(target, json, { url, status: r.status, rawText: r.text });
      if (/rss|atom|feed/i.test(r.type) || /<(rss|feed)[\s>]/i.test(r.text.slice(0, 500))) target.category = 'feed';
      const interesting = INTERESTING_PATH.test(path) || /swagger|openapi|api-docs|graphql|security\.txt|openid/.test(path);
      findings.push(finding(origin, 'probe', target.category === 'feed' ? 'feed' : 'probe-hit', path, {
        severity: /swagger|openapi|api-docs|actuator|admin|debug|\.env|\.git/.test(path) ? 'medium' : interesting ? 'low' : 'info',
        title: `${r.status} ${path}`, detail: `${ct || 'unknown type'} · ${r.size} bytes${json !== undefined ? ' · JSON schema captured' : ''}`, evidence: url,
      }));
    }
    pipeline.putCachedEndpoint(target);
  }
  await replaceFindings(origin, 'probe', findings);
  await pipeline.flush();
  const message = `Probed ${list.length} URLs · ${hits} responded with content`;
  progress(origin, 1, 1, message);
  return { probed: list.length, hits, message };
}

// ------------------------------------------------------------------ Hidden-content finder (local, no AI)
function ownScriptSite(host, origin) {
  const top = siteOf(safeUrl(origin).hostname);
  const s = siteOf(host);
  return s === top || (top.split('.')[0].length >= 3 && s.split('.')[0].startsWith(top.split('.')[0]));
}

export async function findHidden({ origin }) {
  await pipeline.flush();
  const site = await pipeline.getSite(origin);
  const [eps, pages] = await Promise.all([pipeline.allEndpoints(origin), kb.byIndex('pages', 'origin', origin)]);
  const F = [];
  const pageText = pages.map((p) => p.text || '').join('\n');

  // 1) fields returned by APIs but never rendered on any captured page
  if (pageText.length > 200) {
    for (const e of eps) {
      if (!e.schema || e.thirdParty || !['api', 'graphql', 'inline'].includes(e.category)) continue;
      const leaves = leafExamples(e.schema).filter((l) => typeof l.ex === 'string' && l.ex.length >= 4 && !/^(true|false|null)$/.test(l.ex) && !['url', 'path', 'uuid', 'hex', 'date', 'color', 'html'].includes(l.f));
      const hidden = leaves.filter((l) => !pageText.includes(String(l.ex).replace(/…$/, '')));
      if (hidden.length >= 2 && hidden.length / Math.max(leaves.length, 1) >= 0.3) {
        const sens = hidden.filter((l) => SENSITIVE_KEY.test(l.path.split('.').pop().replace('[]', '')));
        F.push(finding(origin, 'heuristic', 'hidden-field', e.id, {
          severity: sens.length ? 'medium' : 'low', endpointId: e.id,
          title: `${hidden.length} fields from ${truncate(`${e.method} ${e.template}`, 90)} never shown on a page`,
          detail: (sens.length ? `Sensitive-looking: ${sens.map((l) => l.path).slice(0, 8).join(', ')}. ` : '') + `Not rendered: ${hidden.map((l) => l.path).slice(0, 15).join(', ')}`,
          evidence: hidden.slice(0, 3).map((l) => `${l.path}=${sens.includes(l) || l.f === 'email' ? '•••' : truncate(String(l.ex), 30)}`).join(' · '),
        }));
      }
    }
  }

  // 2) sensitive keys present in responses
  for (const e of eps) {
    if (!e.schema || e.thirdParty) continue;
    const leaf = (p) => p.split('.').pop().replace('[]', '');
    const bad = keyPaths(e.schema).filter((p) => /(password|passwd|secret|api_?key|private_?key|access_?token|refresh_?token|ssn|credit_?card|cvv)$/i.test(leaf(p)));
    // passwords, private keys, card data = high; tokens and API keys are often public client keys = medium
    const worst = bad.some((p) => /(password|passwd|secret|private_?key|ssn|credit_?card|cvv)$/i.test(leaf(p))) ? 'high' : 'medium';
    if (bad.length) F.push(finding(origin, 'heuristic', 'sensitive-field', e.id, {
      severity: worst, endpointId: e.id, title: `Sensitive keys in ${truncate(`${e.method} ${e.template}`, 90)}`, detail: bad.slice(0, 10).join(', '), evidence: e.examples[0] || e.template,
    }));
  }

  // 3) endpoints referenced in JS/robots but never called
  const unused = eps.filter((e) => !e.sources.includes('network') && !e.sources.includes('probe') && e.method !== 'INLINE');
  if (unused.length) F.push(finding(origin, 'heuristic', 'unused-endpoint', 'all', {
    severity: 'info', title: `${unused.length} endpoints known from JS/robots but never called`,
    detail: unused.slice(0, 30).map((e) => e.template).join('  '), evidence: 'Browse more features, or 🛰 Probe (opt-in)',
  }));

  // 4) admin / debug / internal routes seen in traffic
  for (const e of eps) {
    if (e.sources.includes('network') && !e.thirdParty && !STATIC_FILE.test(pathOf(e.template).split('?')[0]) && /\/(admin|debug|internal|_debug|__debug|actuator|graphiql|staging|test)(\/|$|\?)/i.test(e.template)) {
      F.push(finding(origin, 'heuristic', 'sensitive-route', e.id, { severity: 'medium', endpointId: e.id, title: `Internal-looking route in use: ${truncate(e.template, 100)}`, detail: `Statuses ${Object.keys(e.statuses).join(', ')}`, evidence: e.examples[0] || '' }));
    }
  }

  // 5) feeds
  const feeds = new Map();
  for (const p of pages) for (const f of p.feeds || []) feeds.set(f.href, f.title || f.type);
  for (const e of eps) if (e.category === 'feed') feeds.set(e.examples[0] || origin + e.template, 'endpoint');
  for (const [href, label] of feeds) F.push(finding(origin, 'heuristic', 'feed', href, { severity: 'info', title: `Feed: ${truncate(href.replace(origin, ''), 100)}`, detail: label || '', evidence: href }));

  // 6) page-level hidden content
  const seen = new Set();
  for (const p of pages) {
    for (const f of p.forms || []) {
      const hid = f.fields.filter((x) => x.hidden);
      const k = `${f.method} ${f.action} ${hid.map((x) => x.name).join(',')}`;
      if (hid.length && !seen.has(k)) {
        seen.add(k);
        F.push(finding(origin, 'heuristic', 'hidden-input', k, { severity: 'info', title: `Form ${f.method} ${truncate(f.action.replace(origin, ''), 70)} has ${hid.length} hidden inputs`, detail: hid.map((x) => `${x.name}${x.value ? '=' + truncate(x.value, 24) : ''}`).join(', '), evidence: p.url }));
      }
    }
    for (const c of p.comments || []) {
      const strong = /\b(password|passwd|secret|api[_ -]?key|private[_ -]?key|access[_ -]?token|credentials?)\b/i.test(c);
      const notable = strong || /\b(todo|fixme|hack|xxx|debug|admin|internal|staging|deprecated|remove (this|before)|do not (ship|commit))\b/i.test(c) || isInterestingPath((c.match(/https?:\/\/\S+|\/[\w./-]{3,}/) || [''])[0]);
      if (!notable || seen.has(c)) continue;
      seen.add(c);
      F.push(finding(origin, 'heuristic', 'html-comment', c, { severity: strong ? 'medium' : 'low', title: `HTML comment: ${truncate(c, 80)}`, detail: truncate(c, 400), evidence: p.url }));
    }
    for (const l of p.hiddenLinks || []) {
      if (seen.has(l.href)) continue;
      seen.add(l.href);
      F.push(finding(origin, 'heuristic', 'hidden-link', l.href, { severity: isInterestingPath(l.href) ? 'low' : 'info', title: `Hidden link: ${truncate(l.href.replace(origin, ''), 90)}`, detail: l.text || '', evidence: p.url }));
    }
    // hidden elements are mostly menus and modals: one summary per page, not one finding each
    const els = (p.hiddenElements || []).filter((el) => { const k = el.text.slice(0, 80); if (seen.has(k)) return false; seen.add(k); return true; });
    if (els.length) F.push(finding(origin, 'heuristic', 'hidden-element', `${p.url}|${els.length}`, {
      severity: 'info', title: `${els.length} hidden element${els.length > 1 ? 's' : ''} with content on ${truncate(p.template || p.url, 70)}`,
      detail: els.slice(0, 8).map((el) => `<${el.tag}${el.id ? '#' + el.id : ''}> ${truncate(el.text, 80)}`).join('\n'), evidence: p.url }));
    // data-* URLs: only API-looking, interesting or off-site ones (not plain page links, CSS or images)
    for (const d of p.dataUrls || []) {
      if (seen.has(d.value)) continue;
      seen.add(d.value);
      let du;
      try { du = new URL(d.value, p.url); } catch { continue; }
      if (STATIC_FILE.test(du.pathname)) continue;
      const offSite = !ownScriptSite(du.hostname, origin);
      if (!offSite && guessCategory(du.pathname + du.search) !== 'api' && !isInterestingPath(du.pathname)) continue;
      F.push(finding(origin, 'heuristic', 'data-attribute-url', d.value, { severity: 'info', title: `URL in ${d.attr}: ${truncate(d.value, 90)}`, detail: offSite ? 'Points to another site.' : '', evidence: p.url }));
    }
  }

  // 7) site hygiene
  // access-control-allow-origin is recorded for context, but NOT sending it is the safe default
  const missing = Object.entries(site.securityHeaders || {}).filter(([k, v]) => !v && k !== 'access-control-allow-origin').map(([k]) => k);
  if (missing.length) F.push(finding(origin, 'heuristic', 'headers', 'missing', { severity: 'low', title: `Missing security headers: ${missing.join(', ')}`, detail: '', evidence: origin }));
  const trackers = Object.entries(site.hosts || {}).filter(([, v]) => v.categories.tracker || v.categories.beacon);
  if (trackers.length) F.push(finding(origin, 'heuristic', 'trackers', 'all', { severity: 'info', title: `${trackers.length} tracking/analytics hosts`, detail: trackers.map(([h, v]) => `${h}(${v.count})`).join(' '), evidence: '' }));

  const kept = await replaceFindings(origin, 'heuristic', F);
  const message = `Hidden-content finder: ${kept} findings`;
  progress(origin, 1, 1, message);
  return { findings: kept, message };
}
