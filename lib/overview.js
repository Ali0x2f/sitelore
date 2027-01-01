// All recorded sites together: who meets you on several of them, one table row per site, search across
// everything and the comparison of two sites. Pure and unit-tested.
import { companiesOf, listOf } from './summary.js';
import { COMPANIES } from './companies.js';
import { LEVEL_LABEL, isPrivateHost } from './sketchy.js';
import { keyPaths } from './schema.js';
import { templateUrl } from './template.js';
import { redactString } from './redact.js';
import { siteOf, safeUrl, formatBytes } from './util.js';

const DAY = 24 * 3600 * 1000;
export const OLD_DAYS = 90;
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const nameOf = (origin) => String(origin || '').replace(/^https?:\/\//, '');
const domainOf = (origin) => siteOf(safeUrl(origin)?.hostname || '');
const num = (n) => Number(n || 0).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- companies
// services of one owner, by the names lib/companies.js gives them
const OWNER = {
  'Google Analytics': 'Google', 'Google Tag Manager': 'Google', 'Google Ads': 'Google', YouTube: 'Google',
  'Microsoft Clarity': 'Microsoft', 'Microsoft Ads': 'Microsoft', 'Amazon CloudFront': 'Amazon', 'Amazon Web Services': 'Amazon',
};
// a company's own domains that are no service of their own, so its site and its files count as one
const OWN_DOMAINS = {
  'ytimg.com': 'Google', 'googlevideo.com': 'Google', 'ggpht.com': 'Google', 'googleusercontent.com': 'Google', 'gmail.com': 'Google', 'youtube-nocookie.com': 'Google',
  'fbcdn.net': 'Meta (Facebook)', 'instagram.com': 'Meta (Facebook)', 'cdninstagram.com': 'Meta (Facebook)', 'whatsapp.com': 'Meta (Facebook)', 'whatsapp.net': 'Meta (Facebook)', 'threads.com': 'Meta (Facebook)',
  'microsoft.com': 'Microsoft', 'live.com': 'Microsoft', 'office.com': 'Microsoft', 'msn.com': 'Microsoft', 'outlook.com': 'Microsoft', 'microsoftonline.com': 'Microsoft', 's-microsoft.com': 'Microsoft', 'office.net': 'Microsoft', 'azure.com': 'Microsoft', 'azureedge.net': 'Microsoft', 'aspnetcdn.com': 'Microsoft', 'nuget.org': 'Microsoft', 'visualstudio.com': 'Microsoft',
  'atl-paas.net': 'Atlassian', 'atlassian.com': 'Atlassian', 'atlassian.net': 'Atlassian', 'bitbucket.org': 'Atlassian', 'trello.com': 'Atlassian', 'statuspage.io': 'Atlassian',
  'media-amazon.com': 'Amazon', 'ssl-images-amazon.com': 'Amazon', 'amazon-adsystem.com': 'Amazon',
  'criteo.net': 'Criteo', 'licdn.com': 'LinkedIn', 'tiktokcdn.com': 'TikTok', 'ttwstatic.com': 'TikTok', 'paypalobjects.com': 'PayPal', 'stripe.network': 'Stripe', 'vimeocdn.com': 'Vimeo', 'intercomcdn.com': 'Intercom',
  'x.com': 'X (Twitter)', 'twitter.com': 'X (Twitter)', 'twimg.com': 'X (Twitter)', 't.co': 'X (Twitter)',
};
const COUNTRY = /^(google|amazon)\.(com?\.)?[a-z]{2}$/; // google.de, amazon.co.uk

function ownerOf(domain) {
  const country = COUNTRY.exec(domain)?.[1];
  if (country) return country === 'google' ? 'Google' : 'Amazon';
  const name = own(COMPANIES, domain)?.[0];
  return own(OWN_DOMAINS, domain) || (name && (own(OWNER, name) || name)) || domain;
}

const label = (domain) => domain.split('.')[0].replace(/-?(cdn|static|assets?|img|images?|media|usercontent)$/, '');
/** Is the contacted domain the site's own company? github.com and githubassets.com, shop.de and shop.com. */
function sameCompany(siteDomain, domain) {
  if (ownerOf(siteDomain) === ownerOf(domain)) return true;
  const a = label(siteDomain);
  return a.length > 3 && a === label(domain);
}

/** The other companies one site contacted, one entry per owner: Google Analytics and Google Ads are both Google. */
export function siteCompanies(site) {
  const home = domainOf(site?.origin);
  const out = new Map();
  for (const c of companiesOf(site)) {
    const hosts = c.hosts.filter((host) => !isPrivateHost(host) && !sameCompany(home, siteOf(host)));
    if (!hosts.length) continue;
    const name = own(OWNER, c.name) || ownerOf(siteOf(hosts[0]));
    const x = out.get(name) || { name, tracker: false, requests: 0, purposes: [], hosts: [] };
    x.requests += c.requests;
    // of a company that tracks, only the tracking is named: fonts from it are beside the point
    if (c.tracker && !x.tracker) { x.tracker = true; x.purposes = []; }
    if (c.purpose && c.tracker === x.tracker && !x.purposes.includes(c.purpose)) x.purposes.push(c.purpose);
    x.hosts.push(...hosts);
    out.set(name, x);
  }
  return [...out.values()].sort((a, b) => b.tracker - a.tracker || b.requests - a.requests || a.name.localeCompare(b.name));
}

/** Companies seen on more than one recorded site. Subdomains of one site do not count as two sites:
 *  nobody has to follow you from www.shop.com to my.shop.com. */
export function followers(sites = []) {
  const seen = sites.filter((s) => s?.origin && s.requestCount > 0);
  const all = new Map();
  for (const s of seen) {
    for (const c of siteCompanies(s)) {
      if (!all.has(c.name)) all.set(c.name, []);
      all.get(c.name).push({ origin: s.origin, tracker: c.tracker, purposes: c.purposes, requests: c.requests });
    }
  }
  const several = (list) => new Set(list.map((s) => domainOf(s.origin))).size > 1;
  const trackers = []; const others = [];
  for (const [name, on] of all) {
    if (!several(on)) continue;
    const tracking = on.filter((s) => s.tracker);
    const isTracker = several(tracking);
    const list = isTracker ? tracking : on; // "can link" is said only about sites where it was seen tracking
    (isTracker ? trackers : others).push({
      name, purpose: listOf([...new Set(list.flatMap((s) => s.purposes))], 3) || (isTracker ? 'tracking' : 'files or services'),
      count: list.length, requests: list.reduce((n, s) => n + s.requests, 0),
      sites: list.map(({ origin, purposes }) => ({ origin, purpose: listOf(purposes, 3) })).sort((a, b) => a.origin.localeCompare(b.origin)),
      also: isTracker ? on.filter((s) => !s.tracker).map((s) => s.origin).sort() : [],
    });
  }
  const order = (a, b) => b.count - a.count || b.requests - a.requests || a.name.localeCompare(b.name);
  return { total: seen.length, trackers: trackers.sort(order), others: others.sort(order) };
}

/** The page's answer in one sentence. */
export function headline({ total, trackers }, recorded) {
  if (recorded === 1) return 'One site recorded so far';
  if (trackers.length) return `${trackers[0].name} can link your visits to ${trackers[0].count === total ? (total === 2 ? 'both' : `all ${total}`) : `${trackers[0].count} of`} ${trackers[0].count === total ? 'of your sites' : `your ${total} sites`}`;
  return total > 1 ? `No tracker was seen on more than one of your ${total} sites` : `${recorded} sites, most with nothing recorded yet`;
}

// ---------------------------------------------------------------- the table
export function riskOf(site) {
  const s = site?.sketchyScore;
  if (!site?.requestCount) return { text: 'Nothing recorded yet', score: null, level: '' };
  if (!Number.isFinite(s?.score)) return { text: 'Not checked yet', score: null, level: '' };
  if (site.requestCount < 3) return { text: 'Not enough seen yet', score: null, level: '' };
  return { text: own(LEVEL_LABEL, s.level) || 'Checked', score: s.score, level: s.level };
}

/** One row. `vulnerable` is null as long as nobody has looked. */
export function rowOf(site, { recording = false, vulnerable = null, bytes = null } = {}) {
  return {
    origin: site.origin, name: nameOf(site.origin), risk: riskOf(site), score: riskOf(site).score,
    trackers: site.requestCount ? siteCompanies(site).filter((c) => c.tracker).map((c) => c.name) : null,
    vulnerable, requests: site.requestCount || 0, bytes, lastSeen: site.lastSeen || null, recording,
  };
}

const VALUE = {
  name: (r) => r.name.replace(/^www\./, ''), risk: (r) => r.score, trackers: (r) => r.trackers?.length ?? null, vulnerable: (r) => r.vulnerable?.length ?? null,
  requests: (r) => r.requests, bytes: (r) => r.bytes, lastSeen: (r) => r.lastSeen, recording: (r) => Number(!!r.recording),
};
/** Sorted copy. What is not known comes last in both directions. */
export function sortRows(rows, key = 'lastSeen', dir = 'desc') {
  const value = own(VALUE, key) || VALUE.lastSeen;
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x == null || y == null) return (x == null) - (y == null) || a.name.localeCompare(b.name);
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sign || a.name.localeCompare(b.name);
  });
}

/** Sites whose last visit is known and long ago. */
export const oldSites = (rows, now = Date.now()) => rows.filter((r) => r.lastSeen && now - r.lastSeen > OLD_DAYS * DAY);

// ---------------------------------------------------------------- search
/** What can be found of one site, as text. Kept in memory between two key presses, so it is flat. */
export function indexSite(site, endpoints = [], findings = []) {
  const line = (raw, extra) => { const low = raw.toLowerCase(); return { raw, low: low === raw ? raw : low, ...extra }; };
  return {
    origin: site.origin,
    addresses: endpoints.map((e) => line(`${e.method || ''} ${e.template || ''}\n${[...new Set([...keyPaths(e.schema, '', [], 300), ...keyPaths(e.reqSchema, '', [], 300)])].join('\n')}`, { id: e.id })),
    technologies: Object.entries(site.tech || {}).map(([name, t]) => line(t?.version ? `${name} ${t.version}` : name, { name })),
    companies: companiesOf(site).map((c) => line(`${c.name}\n${c.hosts.join('\n')}`, { name: c.name, hosts: c.hosts })),
    findings: findings.map((f) => line(`${f.title || ''}\n${f.detail || ''}`, { type: f.type, title: f.title || '', severity: f.severity || 'info' })),
  };
}

/** Null when there is too little to search for. */
export function parseQuery(q) {
  const text = String(q ?? '').trim().slice(0, 300);
  if (text.length < 2) return null;
  return { text, url: /^https?:\/\/./i.test(text) ? safeUrl(text) : null, terms: text.toLowerCase().split(/\s+/) };
}

const mask = (s) => redactString(s);
/** Matches of one site: up to `limit` per kind, and how many there are. Null when nothing matches. */
export function matchSite(index, query, limit = 5) {
  let hit = (x) => query.terms.every((t) => x.low.includes(t));
  if (query.url) {
    // a pasted address is found although ids were replaced: /users/12 is stored as /users/{id}
    const [address] = templateUrl(query.url.href, index.origin).toLowerCase().split('?');
    hit = (x) => x.id != null && x.low.includes(` ${address}`);
  }
  const named = query.url ? query.url.origin === index.origin : query.terms.every((t) => index.origin.toLowerCase().includes(t));
  const out = { origin: index.origin, named, total: 0, counts: {} };
  const take = (kind, show) => {
    const list = index[kind].filter(hit);
    out.counts[kind] = list.length;
    out.total += list.length;
    out[kind] = list.slice(0, limit).map(show);
  };
  take('addresses', (x) => {
    const [address, ...fields] = x.raw.split('\n');
    const matched = query.url ? [] : fields.filter((f) => query.terms.some((t) => f.toLowerCase().includes(t)));
    return { id: x.id, address: mask(address.trim()), fields: matched.slice(0, 4).map(mask), moreFields: Math.max(0, matched.length - 4) };
  });
  take('technologies', (x) => ({ name: x.name, text: x.raw }));
  take('companies', (x) => ({ name: x.name, hosts: x.hosts.slice(0, 3).map(mask) }));
  take('findings', (x) => ({ type: x.type, title: mask(x.title), severity: x.severity }));
  return out.total || named ? out : null;
}

// ---------------------------------------------------------------- comparison
const PROTECTION = [
  ['Encrypted connection enforced', 'strict-transport-security', (h) => !!h['strict-transport-security']],
  ['Limits which code may run', 'content-security-policy', (h) => !!h['content-security-policy']],
  ['Cannot be shown inside other sites', 'x-frame-options or frame-ancestors', (h) => !!h['x-frame-options'] || /frame-ancestors/i.test(h['content-security-policy'] || '')],
];

function sideOf(site) {
  const companies = siteCompanies(site);
  const hosts = Object.values(site?.hosts || {});
  // documents from the site's own servers stand for the pages opened; frames of other companies do not
  const pages = hosts.reduce((n, x) => n + (x.thirdParty ? 0 : x.categories?.document || 0), 0);
  const bytes = hosts.reduce((n, x) => n + (x.bytes || 0), 0);
  const unsized = hosts.reduce((n, x) => n + (x.unsized || 0), 0); // a sum without many of its parts compares nothing
  const headers = Object.keys(site?.securityHeaders || {}).length ? site.securityHeaders : null;
  return {
    origin: site.origin, name: nameOf(site.origin), risk: riskOf(site), requests: site.requestCount || 0, pages,
    trackers: companies.filter((c) => c.tracker).map((c) => c.name), companies: companies.map((c) => c.name), tech: Object.keys(site.tech || {}).sort((a, b) => a.localeCompare(b)),
    perPage: pages ? { requests: Math.round((site.requestCount || 0) / pages), bytes: bytes && unsized <= 0.05 * (site.requestCount || 0) ? bytes / pages : null } : null,
    protection: headers && PROTECTION.map(([, , test]) => test(headers)),
  };
}

const split = (a, b) => ({ both: a.filter((x) => b.includes(x)), a: a.filter((x) => !b.includes(x)), b: b.filter((x) => !a.includes(x)) });

/** The biggest difference in one sentence. The order is what matters to a visitor: risk, trackers, size, safety settings. */
function mainDifference(a, b) {
  const [ra, rb] = [a.risk.score, b.risk.score];
  if (ra != null && rb != null && Math.abs(ra - rb) >= 10) {
    const [hi, lo] = ra > rb ? [a, b] : [b, a];
    return `${hi.name} has the higher risk: ${hi.risk.score} of 100, against ${lo.risk.score} for ${lo.name}.`;
  }
  if (a.requests && b.requests && Math.abs(a.trackers.length - b.trackers.length) >= 2) {
    const [hi, lo] = a.trackers.length > b.trackers.length ? [a, b] : [b, a];
    return `${hi.name} tells ${plural(hi.trackers.length, 'tracking company', 'tracking companies')} about your visit, ${lo.name} ${lo.trackers.length || 'none'}.`;
  }
  const [sa, sb] = [a.perPage?.bytes, b.perPage?.bytes];
  if (sa && sb && Math.max(sa, sb) >= 1.5 * Math.min(sa, sb)) {
    const [hi, lo] = sa > sb ? [a, b] : [b, a];
    return `${hi.name} transfers more per page: about ${formatBytes(hi.perPage.bytes)}, against ${formatBytes(lo.perPage.bytes)} for ${lo.name}.`;
  }
  const on = (s) => s.protection?.filter(Boolean).length ?? null;
  if (on(a) != null && on(b) != null && on(a) !== on(b)) {
    const [hi, lo] = on(a) > on(b) ? [a, b] : [b, a];
    return `${hi.name} has more safety settings switched on: ${on(hi)} of ${PROTECTION.length}, against ${on(lo)} for ${lo.name}.`;
  }
  const missing = [a, b].filter((s) => s.risk.score == null);
  if (missing.length) return `${listOf(missing.map((s) => s.name))} ${missing.length === 1 ? 'has' : 'have'} no risk result yet, so only the traffic can be compared.`;
  return 'No big difference in risk, trackers, size or safety settings.';
}

export function compareSites(siteA, siteB) {
  const [a, b] = [sideOf(siteA), sideOf(siteB)];
  return { a, b, difference: mainDifference(a, b), protection: PROTECTION.map(([text, header]) => ({ text, header })), companies: split(a.companies, b.companies), tech: split(a.tech, b.tech) };
}
