// Content Security Policy: reading one the way browsers do (CSP Level 3), judging it, and building
// one from recorded traffic. Pure functions, no browser APIs.
import { safeUrl, originOf, siteOf } from './util.js';

const KNOWN = new Set(['default-src', 'script-src', 'script-src-elem', 'script-src-attr', 'style-src', 'style-src-elem', 'style-src-attr', 'img-src', 'font-src', 'connect-src',
  'media-src', 'object-src', 'frame-src', 'child-src', 'worker-src', 'manifest-src', 'prefetch-src', 'fenced-frame-src', 'base-uri', 'sandbox', 'form-action', 'frame-ancestors',
  'navigate-to', 'webrtc', 'report-uri', 'report-to', 'require-sri-for', 'require-trusted-types-for', 'trusted-types', 'upgrade-insecure-requests', 'block-all-mixed-content',
  'plugin-types', 'referrer', 'reflected-xss']);
const FALLBACK = {
  'script-src-elem': ['script-src', 'default-src'], 'script-src-attr': ['script-src', 'default-src'],
  'worker-src': ['child-src', 'script-src', 'default-src'], 'frame-src': ['child-src', 'default-src'],
  ...Object.fromEntries(['script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'media-src', 'object-src', 'child-src', 'manifest-src'].map((d) => [d, ['default-src']])),
};
const WS = /[\t\n\f\r ]+/;
const NONCE_OR_HASH = /^'(nonce|sha256|sha384|sha512)-[a-z\d+/_-]+={0,2}'$/i;
const UNQUOTED = /^(self|none|unsafe-inline|unsafe-eval|unsafe-hashes|strict-dynamic|nonce-.+|sha(256|384|512)-.+)$/i;
// hosts that serve files anybody can upload: allowing them allows almost any script
const OPEN_CDN = new Set(['cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'esm.sh', 'cdn.skypack.dev', 'raw.githack.com', 'rawcdn.githack.com', 'cdn.rawgit.com', 'storage.googleapis.com', 's3.amazonaws.com']);

const isAscii = (s) => /^[\x00-\x7f]*$/.test(s); // eslint-disable-line no-control-regex

/** One serialized policy. The first of two equal directives counts, and a directive with a character outside ASCII is skipped. */
function parsePolicy(text) {
  const p = { directives: new Map(), duplicate: [], unknown: [], ignored: [] };
  for (const part of text.split(';')) {
    const [name, ...sources] = part.split(WS).filter(Boolean);
    if (!name) continue;
    const key = name.toLowerCase();
    if (!isAscii(part)) p.ignored.push(key);
    else if (p.directives.has(key)) p.duplicate.push(key);
    else {
      p.directives.set(key, sources);
      if (!KNOWN.has(key)) p.unknown.push(key);
    }
  }
  return p;
}

/** All policies in the values of a header. Several headers, or one with commas, are several policies, and all of them apply. */
export function parseCsp(values) {
  return (Array.isArray(values) ? values : [values]).filter((v) => typeof v === 'string')
    .flatMap((v) => v.split(',')).map(parsePolicy).filter((p) => p.directives.size || p.ignored.length);
}

/** Policies from <meta> tags: some directives only work in a header. */
export function parseMetaCsp(values) {
  const list = parseCsp(values);
  for (const p of list) for (const d of ['frame-ancestors', 'report-uri', 'sandbox']) p.directives.delete(d);
  return list.filter((p) => p.directives.size || p.ignored.length);
}

/** The sources that apply to a directive, following the fallbacks. Null: this policy does not limit it. */
export function sourcesFor(policy, directive) {
  for (const d of [directive, ...(FALLBACK[directive] || [])]) if (policy.directives.has(d)) return policy.directives.get(d);
  return null;
}

const has = (list, word) => list.some((s) => s.toLowerCase() === word);
/** `*`, or a whole scheme such as https: */
export const anyHost = (list) => ['*', 'http:', 'https:'].some((w) => has(list, w));
const allowsInline = (list) => !list || (has(list, "'unsafe-inline'") && !has(list, "'strict-dynamic'") && !list.some((s) => NONCE_OR_HASH.test(s)));

/** What one policy still lets through. */
function gaps(p) {
  const s = sourcesFor(p, 'script-src-elem');
  const listed = s && !has(s, "'strict-dynamic'") ? s : []; // strict-dynamic switches the list of hosts off
  const objects = sourcesFor(p, 'object-src');
  const base = p.directives.get('base-uri');
  return {
    scripts: !s,
    inline: allowsInline(s) || allowsInline(sourcesFor(p, 'script-src-attr')),
    hosts: !s || anyHost(listed),
    data: !s || has(listed, 'data:'),
    eval: !sourcesFor(p, 'script-src') || has(sourcesFor(p, 'script-src'), "'unsafe-eval'"),
    cdn: !s || anyHost(listed) || listed.some((x) => OPEN_CDN.has(x.toLowerCase().replace(/^https?:\/\//, '').replace(/(:[\d*]+)?\/?$/, ''))),
    objects: !objects || anyHost(objects),
    base: !base || anyHost(base),
  };
}

const GAPS = {
  scripts: ['medium', 'It does not limit scripts: there is no script-src and no default-src.', "Add script-src with 'self' and the hosts you use."],
  inline: ['medium', "Scripts written into the page may run ('unsafe-inline' without a nonce or hash), so injected code runs too.", "Give every inline script a nonce that is new for each response, list it as 'nonce-…' and remove 'unsafe-inline'."],
  hosts: ['medium', 'Scripts may come from any server (*, https: or http:).', 'Name the hosts you load scripts from.'],
  data: ['medium', 'Scripts may come from data: addresses, which works like allowing any code.', 'Remove data: from script-src.'],
  eval: ['low', "Text can be run as code ('unsafe-eval').", "Remove 'unsafe-eval' if your libraries work without it."],
  cdn: ['low', 'It allows a public file service where anyone can publish scripts.', 'Host those files yourself, or allow the exact path or a hash.'],
  objects: ['low', 'It does not limit plugins (object-src is missing).', "Add object-src 'none'."],
  base: ['low', 'Injected code could change where relative addresses lead (base-uri is missing).', "Add base-uri 'self'."],
};

/**
 * What the policies in force still allow. Something is only possible if every one of them allows it.
 * @returns [{ key, severity, text, fix }], most serious first; slips in the syntax come last
 */
export function reviewCsp(policies) {
  if (!policies.length) return [];
  const each = policies.map(gaps);
  const open = Object.keys(GAPS).filter((k) => each.every((g) => g[k]));
  // "no limit at all" and "any server" say the narrower points already
  const shown = open.filter((k) => !(open.includes('scripts') && ['inline', 'hosts', 'data', 'eval', 'cdn'].includes(k)) && !(k === 'cdn' && open.includes('hosts')));
  const out = shown.map((key) => { const [severity, text, fix] = GAPS[key]; return { key, severity, text, fix }; });
  const slip = (key, text, fix) => out.push({ key, severity: 'low', text, fix });
  const all = (pick) => [...new Set(policies.flatMap(pick))].map((x) => x.slice(0, 60)).slice(0, 5).join(', ');
  const bare = all((p) => [...p.directives].filter(([d]) => /-src|base-uri|form-action|frame-ancestors/.test(d)).flatMap(([, list]) => list.filter((s) => UNQUOTED.test(s))));
  if (bare) slip('quotes', `Written without quotes, so browsers read it as a host name: ${bare}.`, "Keywords need single quotes, for example 'self'.");
  const twice = all((p) => p.duplicate);
  if (twice) slip('duplicate', `Listed twice, and only the first one counts: ${twice}.`, 'Merge them into one.');
  const ignored = all((p) => p.ignored);
  if (ignored) slip('ignored', `Skipped by browsers because of a character that is not plain ASCII, often a curly quote: ${ignored}.`, 'Type the quotes again as plain \' characters.');
  const unknown = all((p) => p.unknown);
  if (unknown) slip('unknown', `Not a directive browsers know: ${unknown}.`, 'Check the spelling.');
  return out;
}

// ---------------------------------------------------------------- a policy from recorded traffic
const DIRECTIVE = {
  script: 'script-src', xslt: 'script-src', stylesheet: 'style-src', image: 'img-src', imageset: 'img-src', font: 'font-src', media: 'media-src',
  xmlhttprequest: 'connect-src', websocket: 'connect-src', beacon: 'connect-src', ping: 'connect-src', json: 'connect-src',
  sub_frame: 'frame-src', object: 'object-src', object_subrequest: 'object-src', web_manifest: 'manifest-src',
};
const ORDER = ['script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'media-src', 'frame-src', 'manifest-src', 'form-action', 'object-src'];
const MANY = 5; // subdomains of one site in one directive before a wildcard stands in for them
// anyone can get a subdomain here, so a wildcard would allow strangers
const SHARED = new Set(['amazonaws.com', 'windows.net', 'azureedge.net', 'azurefd.net', 'googleapis.com', 'googleusercontent.com', 'b-cdn.net', 'akamaized.net', 'akamaihd.net', 'fastly.net', 'edgekey.net',
  'digitaloceanspaces.com', 'r2.dev', 'workers.dev', 'myshopify.com', 'supabase.co', 'firebaseio.com', 'wordpress.com', 'blogspot.com', 'ngrok.io', 'ngrok-free.app', 'onrender.com', 'fly.dev', 'cdn77.org',
  'backblazeb2.com', 'zendesk.com', 'tumblr.com', 'glitch.me', 'surge.sh', 'deno.dev', 'gitlab.io', 'translate.goog', 'myqcloud.com', 'aliyuncs.com']);
const HOST = /^[a-z\d_-]+(\.[a-z\d_-]+)*$/; // the only characters that may reach the policy

/** A recorded address as a CSP source: "'self'", "https://host[:port]", or null when it cannot be one. */
export function sourceOf(url, origin) {
  const u = safeUrl(url);
  const page = safeUrl(origin);
  if (!u || !page || !/^(https?|wss?):$/.test(u.protocol)) return null;
  if (u.origin === page.origin) return "'self'";
  const host = u.hostname.replace(/\.$/, '');
  if (!HOST.test(host) || (u.port && !/^\d{1,5}$/.test(u.port))) return null;
  // what an https page loads should be encrypted too; an http page may use both
  const scheme = page.protocol === 'https:' ? u.protocol.replace(/^http:$/, 'https:').replace(/^ws:$/, 'wss:') : u.protocol;
  return `${scheme}//${host}${u.port ? `:${u.port}` : ''}`;
}

/** Many subdomains of one site become one wildcard, unless that would let a host in that was left out. */
function collapse(sources, leftOut) {
  const groups = new Map();
  for (const s of sources) {
    const m = /^(\w+):\/\/([^:]+)$/.exec(s);
    const site = m && siteOf(m[2]);
    if (!site || m[2] === site || /^[\d.]+$/.test(site) || !site.includes('.') || SHARED.has(site) || leftOut.has(site)) continue;
    const key = `${m[1]}://*.${site}`;
    groups.set(key, [...(groups.get(key) || []), s]);
  }
  const out = new Set(sources);
  for (const [wild, list] of groups) if (list.length >= MANY) { for (const s of list) out.delete(s); out.add(wild); }
  return [...out].sort();
}

/**
 * A policy that allows what the site's own pages were seen loading.
 * @param requests   the request log (own pages only are used; what a frame loads falls under the frame's policy)
 * @param endpoints  live connections are kept here even when the request log has none
 * @param pages      page records, for the addresses forms send to
 * @returns {{ directives: [string, string[]][], value: string, trackers: {host, uses: string[]}[], skipped: string[], requests: number, pages: number }}
 */
export function policyFromTraffic({ origin, requests, endpoints, pages, withTrackers = true }) {
  const list = (x) => (Array.isArray(x) ? x : []).filter((r) => r && typeof r === 'object');
  const uses = [];  // { directive, source, url, tracker }
  const visited = new Set();
  const skipped = new Set();
  const isTracker = new Set();
  let used = 0;
  const add = (directive, url, tracker) => {
    const source = sourceOf(url, origin);
    if (!source) { const u = safeUrl(url); if (u && /^(https?|wss?):$/.test(u.protocol)) skipped.add(u.host); return; }
    const host = source === "'self'" ? null : safeUrl(url).hostname;
    if (tracker && host) isTracker.add(host);
    uses.push({ directive, source, host });
  };
  for (const r of list(requests)) {
    const page = safeUrl(r.pageUrl);
    if (!page || page.origin !== origin) continue;
    visited.add(page.pathname);
    if (!Object.hasOwn(DIRECTIVE, r.type)) continue;
    used++;
    add(DIRECTIVE[r.type], r.url, r.thirdParty && (r.category === 'tracker' || r.category === 'beacon'));
  }
  for (const e of list(endpoints)) if (e.category === 'websocket') add('connect-src', e.examples?.[0] || e.template);
  for (const p of list(pages)) if (originOf(p.url) === origin) for (const f of list(p.forms)) if (typeof f.action === 'string') add('form-action', f.action);

  const by = new Map(ORDER.map((d) => [d, new Set()]));
  for (const x of uses) if (by.has(x.directive) && x.host && (withTrackers || !isTracker.has(x.host))) by.get(x.directive).add(x.source);
  const leftOut = new Set(withTrackers ? [] : [...isTracker].map(siteOf));
  const directives = [['default-src', ["'self'"]]];
  for (const [d, set] of by) if (set.size) directives.push([d, ["'self'", ...collapse([...set], leftOut)]]);
  if (!by.get('form-action').size) directives.push(['form-action', ["'self'"]]); // default-src does not cover it
  if (!by.get('object-src').size) directives.push(['object-src', [uses.some((x) => x.directive === 'object-src') ? "'self'" : "'none'"]]);
  directives.push(['base-uri', ["'self'"]], ['frame-ancestors', ["'self'"]]);
  return {
    directives, value: directives.map(([d, s]) => `${d} ${s.join(' ')}`).join('; '),
    trackers: [...isTracker].sort().map((host) => ({ host, uses: [...new Set(uses.filter((x) => x.host === host).map((x) => x.directive))] })),
    skipped: [...skipped].sort(), requests: used, pages: visited.size,
  };
}
