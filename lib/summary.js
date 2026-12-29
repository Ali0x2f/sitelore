// The Summary's content: everything SiteLore knows about a site, boiled down to a verdict, the
// findings that matter and a few plain answers. Pure and unit-tested; the dashboard only draws it.
import { findingInfo, SEVERITY_RANK, SEVERITY_LABEL } from './findings.js';
import { techCategory, categoryRank } from './techdb.js';
import { siteOf, safeUrl, truncate } from './util.js';

// Companies people are likely to meet, by registrable domain.
const COMPANIES = {
  'google-analytics.com': ['Google Analytics', 'measures visits'], 'googletagmanager.com': ['Google Tag Manager', 'loads other trackers'],
  'doubleclick.net': ['Google Ads', 'advertising'], 'googlesyndication.com': ['Google Ads', 'advertising'], 'googleadservices.com': ['Google Ads', 'advertising'],
  'gstatic.com': ['Google', 'shared files and fonts'], 'googleapis.com': ['Google', 'shared services'], 'google.com': ['Google', ''],
  'facebook.net': ['Meta (Facebook)', 'advertising'], 'facebook.com': ['Meta (Facebook)', 'advertising'],
  'hotjar.com': ['Hotjar', 'records visits'], 'hotjar.io': ['Hotjar', 'records visits'], 'fullstory.com': ['FullStory', 'records visits'], 'clarity.ms': ['Microsoft Clarity', 'records visits'], 'mouseflow.com': ['Mouseflow', 'records visits'], 'smartlook.com': ['Smartlook', 'records visits'],
  'segment.io': ['Segment', 'passes your activity to other tools'], 'segment.com': ['Segment', 'passes your activity to other tools'], 'mixpanel.com': ['Mixpanel', 'measures behaviour'], 'amplitude.com': ['Amplitude', 'measures behaviour'],
  'sentry.io': ['Sentry', 'error reports'], 'nr-data.net': ['New Relic', 'performance'], 'newrelic.com': ['New Relic', 'performance'], 'datadoghq.com': ['Datadog', 'performance'],
  'tiktok.com': ['TikTok', 'advertising'], 'linkedin.com': ['LinkedIn', 'advertising'], 'bing.com': ['Microsoft Ads', 'advertising'], 'criteo.com': ['Criteo', 'advertising'], 'taboola.com': ['Taboola', 'advertising'], 'outbrain.com': ['Outbrain', 'advertising'], 'adnxs.com': ['Xandr', 'advertising'],
  'stripe.com': ['Stripe', 'payments'], 'paypal.com': ['PayPal', 'payments'], 'intercom.io': ['Intercom', 'support chat'], 'hubspot.com': ['HubSpot', 'marketing'],
  'cloudflare.com': ['Cloudflare', 'delivery and protection'], 'cloudflareinsights.com': ['Cloudflare', 'measures visits'], 'jsdelivr.net': ['jsDelivr', 'shared files'], 'unpkg.com': ['unpkg', 'shared files'], 'cloudfront.net': ['Amazon CloudFront', 'delivery'], 'amazonaws.com': ['Amazon Web Services', 'hosting'],
  'youtube.com': ['YouTube', 'video'], 'vimeo.com': ['Vimeo', 'video'],
};

// risk categories as a reader would say them
const AREAS = { fingerprinting: 'recognising your device', tracking: 'tracking', input: 'recording what you do', network: 'unusual connections', manipulation: 'pushy tricks', code: 'code that hides what it does', libraries: 'outdated libraries' };

const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "a", "a and b", "a, b and 3 more" */
export function listOf(items, max = 3) {
  const list = [...new Set(items)];
  if (list.length > max) return `${list.slice(0, max).join(', ')} and ${list.length - max} more`;
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0] || '';
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// among equals: vulnerable libraries, then what the site does to visitors
const weight = (g) => (g.type === 'sketchy:vulnerable-library' ? 2 : String(g.type).startsWith('sketchy:') ? 1 : 0);

/** One entry per finding type, worst first. AI leads stay separate: each says something different. */
export function groupFindings(findings = []) {
  const groups = new Map();
  for (const f of findings) {
    const key = f.type === 'ai-lead' ? f.id : f.type;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  return [...groups.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));
    const f = sorted[0];
    const info = findingInfo(f.type);
    const ai = f.type === 'ai-lead';
    return {
      key, type: f.type, severity: f.severity || 'info', label: SEVERITY_LABEL[f.severity] || SEVERITY_LABEL.info, count: list.length,
      title: !ai && info.say ? cap(info.say(list.length)) : f.title, why: ai ? f.detail || info.why : info.why || f.detail || '', todo: info.todo || '',
      items: sorted, examples: sorted.slice(0, 8).map((x) => ({ title: x.title, detail: truncate(x.detail || '', 300), endpointId: x.endpointId || null })),
    };
  }).sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || weight(b) - weight(a) || b.count - a.count);
}

function verdictOf(site, endpoints, groups) {
  const seen = site?.requestCount || 0;
  if (seen < 3 || !endpoints.length) {
    return { level: 'none', title: 'Not enough seen yet', text: 'Record the site, reload the page and use the site for a moment. The summary fills in as you browse.' };
  }
  const score = site.sketchyScore;
  const serious = groups.filter((g) => g.severity === 'high');
  const basis = `Based on ${plural(seen, 'request')} seen while you browsed.`;
  if (!score) return { level: 'none', title: 'Not checked yet', text: `Check the site to get a verdict. ${basis}` };
  const areas = Object.entries(score.breakdown || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => AREAS[k] || k);
  const because = areas.length ? `Main ${areas.length > 1 ? 'reasons' : 'reason'}: ${listOf(areas, 3)}. ` : '';
  const base = { score: score.score, risk: score.level };
  if (score.level === 'hostile') return { ...base, level: 'bad', title: 'Be very careful here', text: `This site behaves in ways that can harm your privacy or security. ${because}${basis}` };
  if (score.level === 'sketchy') return { ...base, level: 'warn', title: 'Be careful here', text: `This site does several things you may not want. ${because}${basis}` };
  if (score.level === 'watch') return { ...base, level: 'note', title: 'Mostly fine, some tracking', text: `Nothing alarming, but a few things are worth knowing. ${because}${basis}` };
  if (serious.length) return { ...base, level: 'note', title: 'Behaves well, but has weak spots', text: `No suspicious behaviour, but ${plural(serious.length, 'important finding')} below. ${basis}` };
  return { ...base, level: 'ok', title: 'Nothing worrying seen', text: `No suspicious behaviour so far. ${basis}` };
}

/** Other companies the page contacted, grouped by who they are. */
export function companiesOf(site) {
  const out = new Map();
  for (const [host, v] of Object.entries(site?.hosts || {})) {
    if (!v.thirdParty) continue;
    const domain = siteOf(host);
    const [name, purpose] = COMPANIES[domain] || [domain, ''];
    const c = out.get(name) || { name, purpose, tracker: false, requests: 0, hosts: [] };
    c.tracker ||= !!(v.categories?.tracker || v.categories?.beacon) || /advert|records|activity|measures|trackers/.test(purpose);
    c.requests += v.count || 0;
    c.hosts.push(host);
    out.set(name, c);
  }
  return [...out.values()].sort((a, b) => b.tracker - a.tracker || b.requests - a.requests);
}

function topicBuilt(site, findings) {
  const weak = findings.filter((f) => f.type === 'sketchy:vulnerable-library' && f.vuln);
  const tech = Object.entries(site?.tech || {}).map(([name, t]) => ({ name, version: t.version || '', cat: techCategory(t) }))
    .sort((a, b) => categoryRank(a.cat) - categoryRank(b.cat) || a.name.localeCompare(b.name));
  const byCat = new Map();
  for (const t of tech) byCat.set(t.cat, [...(byCat.get(t.cat) || []), t.version ? `${t.name} ${t.version}` : t.name]);
  return { id: 'built', title: 'What it is built with', status: weak.length ? 'note' : 'ok',
    headline: (tech.length ? cap(listOf(tech.map((t) => t.name), 4)) : 'Nothing recognised yet') + (weak.length ? `. ${weak.length} with known security problems` : ''),
    lines: [...(weak.length ? [{ label: 'Known security problems', text: listOf(weak.map((f) => `${f.vuln.name} ${f.vuln.version}`), 6), flag: true }] : []),
      ...[...byCat].map(([cat, names]) => ({ label: cat, text: listOf(names, 6) }))] };
}

function topicSharing(site) {
  const list = companiesOf(site);
  const trackers = list.filter((c) => c.tracker);
  return { id: 'sharing', title: 'Who else is told about your visit', status: trackers.length > 5 ? 'warn' : trackers.length ? 'note' : 'ok',
    headline: !list.length ? 'No other companies were contacted' : `${plural(list.length, 'other company', 'other companies')}, ${trackers.length ? `${trackers.length} for tracking` : 'none known for tracking'}`,
    lines: list.map((c) => ({ label: c.name, text: [c.purpose || (c.tracker ? 'tracking' : 'files or services'), plural(c.requests, 'request')].join(' · '), flag: c.tracker })) };
}

function topicStorage(storage) {
  const live = (storage?.entries || []).filter((e) => e.present !== false);
  const cookies = live.filter((e) => e.area === 'cookie').length;
  const of = (...kinds) => live.filter((e) => kinds.includes(e.kind));
  const tracking = of('tracking-id');
  const login = of('session-id', 'auth-token');
  const exposed = login.filter((e) => (e.area === 'cookie' ? !e.httpOnly : true));
  const personal = live.filter((e) => e.pii);
  const names = (list) => listOf(list.map((e) => truncate(e.key, 40)), 5);
  const known = ['tracking-id', 'session-id', 'auth-token', 'consent', 'preference', 'cart', 'feature-flags', 'history'];
  const rest = live.filter((e) => !known.includes(e.kind) && !e.pii);
  return { id: 'storage', title: 'What it keeps in your browser', status: exposed.length ? 'warn' : tracking.length || personal.length ? 'note' : 'ok',
    headline: !live.length ? 'Nothing seen so far' : `${[cookies && plural(cookies, 'cookie'), live.length - cookies && plural(live.length - cookies, 'other saved item')].filter(Boolean).join(' and ')}${tracking.length ? `, ${tracking.length} for tracking` : ''}${exposed.length ? '. Scripts can read login data' : ''}`,
    lines: [
      login.length && { label: 'Keeps you logged in', text: names(login) },
      exposed.length && { label: 'Login data scripts can read', text: names(exposed), flag: true },
      tracking.length && { label: 'Recognises you', text: names(tracking), flag: true },
      personal.length && { label: 'Contains your email', text: names(personal), flag: true },
      of('consent').length && { label: 'Your consent choices', text: names(of('consent')) },
      of('preference', 'cart', 'history').length && { label: 'Settings, cart and history', text: names(of('preference', 'cart', 'history')) },
      of('feature-flags').length && { label: 'Feature tests', text: names(of('feature-flags')) },
      rest.length && { label: 'Everything else', text: names(rest) },
    ].filter(Boolean) };
}

const isCalled = (e) => (e.sources || []).some((s) => s === 'network' || s === 'websocket');

function topicData(endpoints) {
  const own = endpoints.filter((e) => !e.thirdParty);
  const apis = own.filter((e) => ['api', 'graphql', 'auth'].includes(e.category) && isCalled(e));
  const sockets = endpoints.filter((e) => e.category === 'websocket');
  const gql = apis.filter((e) => e.category === 'graphql');
  const locked = apis.filter((e) => (e.auth || []).some((a) => a !== 'cookie') || e.statuses?.[401] || e.statuses?.[403]);
  const failing = apis.filter((e) => /^(5|NS_)/.test(String(e.lastStatus)));
  const busiest = [...apis].sort((a, b) => b.hits - a.hits).slice(0, 5);
  return { id: 'data', title: 'How it loads its data', status: 'ok',
    headline: apis.length ? `${plural(apis.length, 'data address', 'data addresses')} (API)${sockets.length ? ` and ${plural(sockets.length, 'live connection')}` : ''}` : sockets.length ? plural(sockets.length, 'live connection') : 'No separate data requests seen',
    lines: [
      busiest.length && { label: 'Used most', items: busiest.map((e) => ({ text: `${e.method} ${truncate(e.template, 80)}`, note: e.ai?.purpose ? truncate(e.ai.purpose, 120) : '', endpointId: e.id })) },
      gql.length && { label: 'GraphQL', text: plural(gql.length, 'operation') },
      sockets.length && { label: 'Live updates', text: listOf(sockets.map((e) => safeUrl(e.template)?.host || e.host || e.template), 3) },
      locked.length && { label: 'Needs a login or key', text: plural(locked.length, 'address', 'addresses') },
      failing.length && { label: 'Failing right now', text: listOf(failing.map((e) => truncate(e.template, 60)), 3) },
    ].filter(Boolean) };
}

function topicHidden(endpoints, findings, site) {
  const unseen = endpoints.filter((e) => !isCalled(e) && !e.sources?.includes('probe') && e.method !== 'INLINE' && !e.thirdParty);
  const of = (type) => findings.filter((f) => f.type === type);
  const fields = of('hidden-field');
  const links = of('hidden-link');
  const feeds = of('feed');
  const comments = of('html-comment');
  const total = unseen.length + fields.length + links.length + comments.length + feeds.length;
  const strip = (t) => truncate(t.replace(/^[^:]+: /, ''), 80);
  return { id: 'hidden', title: 'What the pages do not show', status: fields.some((f) => f.severity !== 'low') ? 'note' : 'ok',
    headline: total ? cap(listOf([unseen.length && plural(unseen.length, 'unused address', 'unused addresses'), fields.length && plural(fields.length, 'response with unseen fields', 'responses with unseen fields'), links.length && plural(links.length, 'hidden link'), feeds.length && plural(feeds.length, 'feed'), comments.length && plural(comments.length, 'developer note')].filter(Boolean), 3))
      : site?.lastCheck ? 'Nothing hidden found' : 'Check the site to look for it',
    lines: [
      unseen.length && { label: 'Known but never used', items: unseen.slice(0, 5).map((e) => ({ text: truncate(e.template, 80), endpointId: e.id })), more: Math.max(0, unseen.length - 5) },
      fields.length && { label: 'Sent but not displayed', items: fields.slice(0, 5).map((f) => ({ text: truncate(f.title, 110), endpointId: f.endpointId })) },
      feeds.length && { label: 'Feeds', text: listOf(feeds.map((f) => strip(f.title)), 3) },
      links.length && { label: 'Hidden links', text: listOf(links.map((f) => strip(f.title)), 3) },
      comments.length && { label: 'Developer notes', text: listOf(comments.map((f) => strip(f.title)), 2) },
    ].filter(Boolean) };
}

function topicChanges(history = []) {
  const revs = [...history].sort((a, b) => b.ts - a.ts);
  const real = revs.filter((r) => !r.baseline);
  const last = real[0];
  return { id: 'changes', title: 'What changed since last time', status: last && ['high', 'medium'].includes(last.severity) ? 'note' : 'ok', ts: last?.ts || revs[0]?.ts || null,
    headline: last ? `${last.changes[0]?.title || 'Something changed'}${last.changes.length > 1 ? ` and ${last.changes.length - 1} more` : ''}` : revs.length ? 'No changes since the first visit' : 'Nothing to compare yet',
    lines: last ? last.changes.slice(0, 8).map((c) => ({ label: c.title, text: truncate(c.detail || '', 160) })) : [] };
}

/** Everything the Summary shows. */
export function summarize({ site = null, endpoints = [], findings = [], storage = null, history = [] } = {}) {
  const groups = groupFindings(findings);
  const notable = groups.filter((g) => g.severity !== 'info');
  const stale = !!site?.lastCheck && endpoints.some((e) => (e.firstSeen || 0) > site.lastCheck);
  return {
    origin: site?.origin || '', verdict: verdictOf(site, endpoints, groups),
    counts: { requests: site?.requestCount || 0, endpoints: endpoints.length, high: groups.filter((g) => g.severity === 'high').length, findings: findings.length },
    notable, info: groups.filter((g) => g.severity === 'info'),
    topics: [topicSharing(site), topicStorage(storage), topicHidden(endpoints, findings, site), topicData(endpoints), topicBuilt(site, findings), topicChanges(history)],
    ai: site?.summary?.overview || '', lastCheck: site?.lastCheck || null, needsCheck: !!site?.requestCount && (!site.lastCheck || stale),
  };
}

/** The same summary as a short, readable Markdown file. */
export function summaryMarkdown(s, { now = Date.now() } = {}) {
  const L = [`# ${s.origin.replace(/^https?:\/\//, '')} in plain words`, '', `_Made by SiteLore on ${new Date(now).toISOString().slice(0, 10)} from ${plural(s.counts.requests, 'request')} seen while browsing._`, '',
    `**${s.verdict.title}.** ${s.verdict.text}${s.verdict.score != null ? ` Risk score: ${s.verdict.score} of 100.` : ''}`, ''];
  if (s.ai) L.push('## About the site', '', s.ai, '');
  L.push('## What stands out', '');
  if (!s.notable.length) L.push('Nothing notable.', '');
  for (const g of s.notable) {
    L.push(`### ${g.title}`, '', `${g.label}. ${g.why}`, '');
    if (g.todo) L.push(`What you can do: ${g.todo}`, '');
    L.push(...g.examples.slice(0, 5).map((e) => `- ${e.title}`), '');
  }
  for (const t of s.topics) {
    L.push(`## ${t.title}`, '', `${t.headline}.`, '');
    for (const l of t.lines) L.push(`- ${l.label}${l.text ? `: ${l.text}` : ''}${l.items ? `: ${l.items.map((i) => `\`${i.text}\``).join(', ')}${l.more ? ` and ${l.more} more` : ''}` : ''}`);
    if (t.lines.length) L.push('');
  }
  return L.join('\n');
}
