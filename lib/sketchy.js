// Sketchy-behaviour rules: fingerprinting, PII leaks, keylogging, local-network probing, miners,
// manipulation (popups, back-button hijack, clipboard), obfuscated code. Pure and unit-tested.
import { COMPANIES, TRACKING_PURPOSE } from './companies.js';
import { isKnownTracker } from './classify.js';
import { siteOf, safeUrl, hash, truncate } from './util.js';
import { redactString } from './redact.js';

export const SESSION_REPLAY = /(hotjar\.com|fullstory\.com|logrocket\.(io|com)|smartlook\.(com|cloud)|mouseflow\.com|clarity\.ms|contentsquare\.(net|com)|inspectlet\.com|luckyorange\.(com|net)|quantummetric\.com|sessioncam\.com|decibelinsight\.net|glassbox|heap(analytics)?\.(io|com)|posthog\.com|crazyegg\.com|yandex\.ru\/(metrika|watch)|mc\.yandex)/i;
export const FINGERPRINTERS = /(fingerprintjs|fpjs\.io|fpcdn\.io|api\.fpjs|iovation|online-metrix\.net|threatmetrix|seon\.io|sardine\.ai|perimeterx|px-cdn|datadome\.co|kasada|castle\.io|forter\.com|riskified|deviceatlas|sift(science)?\.com\/s\.js|bfp\.|maxmind.*device)/i;
export const MINERS = /(coinhive|coin-hive|authedmine|crypto-loot|cryptoloot|coinimp|webminepool|jsecoin|minero\.cc|monerominer|webmine\.|coinhave|ppoi\.org|minr\.pw|cryptonight|xmrpool|nanopool\.org|minexmr)/i;
export const SUSPICIOUS_TLD = /\.(xyz|top|tk|ml|ga|cf|gq|buzz|cyou|rest|icu|monster|click|link|work|loan|zip|mov|country|kim|support|cam|quest|bar|fit|surf)$/i;
const EMAIL = /[A-Za-z0-9._%+-]{2,}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const EMAIL_PARAM = /[?&;](e?mail|email_address|user_?email|em|phone|tel|mobile|ssn|dob|first_?name|last_?name|address|zip|postal)=([^&]{3,})/i;

// Vendor names must start a domain label or path segment, so "cheap.com" is not "heap.com".
const bounded = (re) => new RegExp(`(?:^|[./@_-])${re.source}`, 'i');
const isReplay = bounded(SESSION_REPLAY);
const isFingerprinter = bounded(FINGERPRINTERS);
const isMiner = bounded(MINERS);

export const CATEGORIES = {
  fingerprinting: 'Fingerprinting',
  tracking: 'Tracking & PII leaks',
  input: 'Keylogging & input capture',
  network: 'Network abuse',
  manipulation: 'Manipulation',
  code: 'Code tricks',
  libraries: 'Vulnerable libraries',
};

export function isPrivateHost(host) {
  if (!host) return false;
  host = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return true;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return host.includes(':') && /^(f[cd]|fe[89ab])/.test(host); // IPv6 only: fcbarcelona.com is a normal site
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

export function isRawIP(host) {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(host || '') || (host || '').includes(':');
}

export function maskEmail(e) {
  const [u, d] = e.split('@');
  return `${u[0]}***@${d}`;
}

/** Find PII in a request URL or body. Returns a masked sample or null. */
export function findPII(url, body) {
  const text = `${url || ''}\n${(body || '').slice(0, 8192)}`;
  let decoded = text;
  try { decoded = decodeURIComponent(text); } catch { /* keep raw */ }
  const e = decoded.match(EMAIL);
  if (e && !/@(2x|3x)\./.test(e[0]) && !/\.(png|jpe?g|gif|svg|webp|js|css)$/i.test(e[0])) return { kind: 'email', sample: maskEmail(e[0]) };
  const p = decoded.match(EMAIL_PARAM);
  if (p) return { kind: p[1].toLowerCase(), sample: `${p[1]}=${truncate(p[2], 3)}***` };
  return null;
}

/**
 * Classify one finished request into zero or more network signals.
 * @param rec  {url, type, method, requestBody, redirects, urlClassification}
 * @param ctx  {topUrl, thirdParty, host}
 */
export function networkSignals(rec, ctx) {
  const out = [];
  const host = ctx.host || safeUrl(rec.url)?.hostname || '';
  const top = safeUrl(ctx.topUrl);
  const topHost = top?.hostname || '';
  const cls = [...(rec.urlClassification?.firstParty || []), ...(rec.urlClassification?.thirdParty || [])];
  const add = (type, key, sample) => out.push({ type, key: `${type}|${key}`, host, sample: truncate(redactString(sample || rec.url), 200) });

  if (isPrivateHost(host) && !isPrivateHost(topHost)) add('local-network', host, `${rec.method} ${rec.url}`);
  if (ctx.thirdParty) {
    const pii = findPII(rec.url, rec.requestBody);
    if (pii) add('pii-leak', `${siteOf(host)}|${pii.kind}`, `${pii.kind} → ${host}: ${pii.sample}`);
  }
  const where = host + (safeUrl(rec.url)?.pathname || ''); // never the query: it often holds other sites' URLs
  if (isReplay.test(where)) add('session-replay', siteOf(host), host);
  if (isFingerprinter.test(where) || cls.some((c) => c.startsWith('fingerprinting'))) add('fingerprint-vendor', siteOf(host), host);
  if (isMiner.test(where) || cls.some((c) => c.startsWith('cryptomining'))) add('cryptominer', siteOf(host), rec.url);
  if (ctx.thirdParty && (isRawIP(host) && !isPrivateHost(host))) add('raw-ip', host, rec.url);
  if (ctx.thirdParty && host.split('.').some((l) => l.startsWith('xn--'))) add('punycode-host', host, host);
  if (ctx.thirdParty && SUSPICIOUS_TLD.test(host)) add('suspicious-tld', host, host);
  if (top?.protocol === 'https:' && /^http:/.test(rec.url) && !isPrivateHost(host)) add('mixed-content', host, rec.url);
  const tracks = (site) => isKnownTracker(site) || (Object.hasOwn(COMPANIES, site) && TRACKING_PURPOSE.test(COMPANIES[site][1]));
  const redirSites = new Set((rec.redirects || []).map((r) => siteOf(safeUrl(r.to)?.hostname)).filter(Boolean));
  // judged once, on the final hop, which carries the whole chain
  const firstHop = siteOf(safeUrl(rec.redirects?.[0]?.from)?.hostname) || siteOf(host);
  // a chain of ordinary addresses is a moved file; it takes someone in it who follows people
  const chain = [firstHop, ...redirSites];
  if (!rec.isHop && rec.type !== 'main_frame' && ctx.thirdParty && redirSites.size >= 2 && (cls.some((c) => /^tracking/.test(c)) || chain.some(tracks))) add('cookie-sync', firstHop, [...new Set(chain)].join(' → '));
  if (!rec.isHop && rec.type === 'main_frame' && rec.redirects?.length) {
    const sites = [siteOf(safeUrl(rec.redirects[0].from)?.hostname), ...redirSites];
    if (new Set(sites).size >= 3) add('redirect-chain', sites.join('>'), sites.join(' → '));
  }
  return out;
}

/** Heuristic obfuscation report for one JS file (minified code alone is NOT flagged). */
export function obfuscationReport(src) {
  const len = Math.max(src.length, 1);
  const hexIds = (src.match(/\b_0x[0-9a-f]{4,6}\b/gi) || []).length;
  const hexEsc = (src.match(/\\x[0-9a-f]{2}/gi) || []).length;
  const uniEsc = (src.match(/\\u[0-9a-f]{4}/gi) || []).length;
  const packer = /eval\(function\(p,a,c,k,e,[rd]\)/.test(src);
  const jsfuck = /(\[\]\+\[\]|!!\[\]|\+!\+\[\]){30,}/.test(src.replace(/\s/g, ''));
  const antiDebug = (src.match(/\bdebugger\b/g) || []).length;
  const antiDebugLoop = /(setInterval|setTimeout|while\s*\(\s*(true|!0|1)\s*\))[^;]{0,200}debugger/.test(src) || /constructor\(\s*["']debugger["']\s*\)/.test(src);
  const evalCount = (src.match(/\beval\s*\(|new\s+Function\s*\(/g) || []).length;
  const atob = (src.match(/\batob\s*\(/g) || []).length;
  const reasons = [];
  if (packer) reasons.push('Dean Edwards packer (eval(function(p,a,c,k,e,…)))');
  if (jsfuck) reasons.push('JSFuck-style encoding');
  if (hexIds > 40) reasons.push(`${hexIds} _0x… identifiers (obfuscator.io style)`);
  if ((hexEsc + uniEsc) / len > 0.004 && hexEsc + uniEsc > 200) reasons.push(`${hexEsc + uniEsc} escaped string chars`);
  if (antiDebugLoop) reasons.push('anti-debugging loop (debugger in a timer/loop)');
  else if (antiDebug > 3) reasons.push(`${antiDebug} debugger statements`);
  if (evalCount > 5 && atob > 3) reasons.push(`eval/new Function ×${evalCount} with atob ×${atob}`);
  return { obfuscated: reasons.length > 0, reasons, antiDebug: antiDebugLoop || antiDebug > 3 };
}

// ----------------------------------------------------------------------------- findings
const FP_APIS = ['canvas.read', 'webgl.renderer', 'audio.offline', 'font.probe', 'navigator.enum', 'battery', 'webrtc'];

function f(origin, type, key, o) {
  return { id: 'f' + hash(`${origin}|sketchy|${type}|${key}`), origin, source: 'sketchy', type: `sketchy:${type}`, ts: Date.now(), ...o };
}

/**
 * Build findings from collected signals.
 * @param origin
 * @param s  site.sketchy = { net:{key:{type,host,sample,count}}, rt:{key:{api,script,thirdParty,count,detail,inactive}}, code:{file:{reasons,antiDebug}}, dom:{...} }
 * @param site site record (for tracker host counts)
 */
export function buildFindings(origin, s = {}, site = {}) {
  const out = [];
  const net = Object.values(s.net || {});
  const rt = Object.values(s.rt || {});
  const byType = (t) => net.filter((x) => x.type === t);

  // ---- network
  for (const x of byType('local-network')) out.push(f(origin, 'local-network', x.host, { category: 'network', severity: 'high', title: `Page talks to your local network: ${x.host}`, detail: 'A public site making requests to localhost/private IPs is a sign of port scanning, local-service probing or fingerprinting.', evidence: `${x.sample} (×${x.count})` }));
  for (const x of byType('pii-leak')) out.push(f(origin, 'pii-leak', x.key, { category: 'tracking', severity: 'high', title: `Personal data sent to a third party (${x.host})`, detail: 'An email address or personal field appeared in a request to another company\'s server.', evidence: x.sample }));
  for (const x of byType('cryptominer')) out.push(f(origin, 'cryptominer', x.key, { category: 'network', severity: 'high', title: `Crypto-mining resource: ${x.host}`, detail: 'Known mining script/pool or Firefox classified it as cryptomining.', evidence: x.sample }));
  const replay = byType('session-replay');
  if (replay.length) out.push(f(origin, 'session-replay', 'all', { category: 'input', severity: 'medium', title: `Session-replay recording: ${replay.map((x) => x.host).join(', ')}`, detail: 'These services record mouse movements, clicks, scrolling and often typed text, then let the site replay your visit.', evidence: replay.map((x) => `${x.host} ×${x.count}`).join(' · ') }));
  const fpv = byType('fingerprint-vendor');
  if (fpv.length) out.push(f(origin, 'fingerprint-vendor', 'all', { category: 'fingerprinting', severity: 'medium', title: `Fingerprinting vendor: ${fpv.map((x) => x.host).join(', ')}`, detail: 'Known device-fingerprinting service (identifies your browser without cookies).', evidence: fpv.map((x) => x.host).join(' · ') }));
  for (const x of byType('raw-ip')) out.push(f(origin, 'raw-ip', x.host, { category: 'network', severity: 'medium', title: `Third-party request to a raw IP: ${x.host}`, detail: 'Legit services almost always use domain names.', evidence: x.sample }));
  for (const x of byType('punycode-host')) out.push(f(origin, 'punycode', x.host, { category: 'network', severity: 'medium', title: `Look-alike (punycode) domain: ${x.host}`, detail: 'Internationalised domains are sometimes used to impersonate real ones.', evidence: x.sample }));
  const tld = byType('suspicious-tld');
  if (tld.length) out.push(f(origin, 'suspicious-tld', 'all', { category: 'network', severity: 'low', title: `Third parties on abuse-prone TLDs: ${tld.map((x) => x.host).slice(0, 5).join(', ')}`, detail: 'Not proof of anything, but these TLDs are over-represented in malware/ad-fraud.', evidence: tld.map((x) => x.host).join(' · ') }));
  const mixed = byType('mixed-content');
  if (mixed.length) out.push(f(origin, 'mixed-content', 'all', { category: 'network', severity: 'low', title: `${mixed.length} insecure http:// requests from an https page`, detail: 'Can be read or tampered with on the network.', evidence: mixed.slice(0, 3).map((x) => x.sample).join(' · ') }));
  const sync = byType('cookie-sync');
  if (sync.length) out.push(f(origin, 'cookie-sync', 'all', { category: 'tracking', severity: sync.length > 3 ? 'medium' : 'low', title: `Cookie syncing between ad networks (${sync.length} ${sync.length === 1 ? 'chain' : 'chains'})`, detail: 'Third-party redirect chains hopping across tracking companies to match your IDs.', evidence: sync.slice(0, 3).map((x) => x.sample).join(' · ') }));
  for (const x of byType('redirect-chain')) out.push(f(origin, 'redirect-chain', x.key, { category: 'manipulation', severity: 'medium', title: 'Page load bounced through several sites', detail: 'Multi-site redirect chains are typical of affiliate hijacking, tracking bounces or malvertising.', evidence: x.sample }));
  const trackers = Object.entries(site.hosts || {}).filter(([, v]) => v.categories?.tracker || v.categories?.beacon);
  if (trackers.length >= 10) out.push(f(origin, 'tracker-swarm', 'all', { category: 'tracking', severity: trackers.length >= 25 ? 'medium' : 'low', title: `${trackers.length} tracking hosts on one site`, detail: 'Heavy third-party tracking.', evidence: trackers.slice(0, 12).map(([h]) => h).join(' ') }));

  // ---- runtime: fingerprinting (combined per script)
  const fpByScript = {};
  for (const x of rt.filter((r) => FP_APIS.includes(r.api))) (fpByScript[x.script || 'inline/unknown'] ||= new Set()).add(x.api);
  for (const [script, apis] of Object.entries(fpByScript)) {
    const third = rt.find((r) => r.script === script)?.thirdParty;
    const n = apis.size;
    if (n >= 3 || (n >= 2 && apis.has('canvas.read'))) {
      out.push(f(origin, 'fingerprinting', script, { category: 'fingerprinting', severity: n >= 4 || third ? 'high' : 'medium', title: `Browser fingerprinting by ${shortScript(script)}`, detail: `Combines ${[...apis].join(', ')}. Together these build a unique ID of your device.`, evidence: script }));
    } else if (apis.has('webrtc')) {
      out.push(f(origin, 'webrtc', script, { category: 'fingerprinting', severity: 'low', title: `WebRTC connection opened by ${shortScript(script)}`, detail: 'Can reveal local/public IP addresses even behind some VPNs.', evidence: script }));
    }
  }
  // ---- runtime: input capture
  for (const x of rt.filter((r) => r.api === 'input.read-sensitive')) out.push(f(origin, 'sensitive-read', x.script, { category: 'input', severity: x.thirdParty ? 'high' : 'low', title: `${x.thirdParty ? 'Third-party' : 'First-party'} script read ${x.detail || 'password/email'} fields: ${shortScript(x.script)}`, detail: x.thirdParty ? 'Another company\'s script reading what you type into sensitive fields.' : 'Normal for login/forms, listed for completeness.', evidence: `${x.script} ×${x.count}` }));
  const keyl = rt.filter((r) => r.api === 'listen.keys' && r.thirdParty);
  for (const x of keyl) out.push(f(origin, 'key-listener', x.script, { category: 'input', severity: 'medium', title: `Third-party script listens to keystrokes: ${shortScript(x.script)}`, detail: `Registered ${x.detail || 'key/input'} listeners on the page. Typical of session replay, sometimes of skimmers.`, evidence: `${x.script} ×${x.count}` }));
  for (const x of rt.filter((r) => r.api === 'clipboard.read')) out.push(f(origin, 'clipboard-read', x.script, { category: 'manipulation', severity: 'high', title: `Clipboard read by ${shortScript(x.script)}`, detail: 'The page tried to read your clipboard.', evidence: x.script }));
  for (const x of rt.filter((r) => r.api === 'clipboard.write' && r.inactive)) out.push(f(origin, 'clipboard-write', x.script, { category: 'manipulation', severity: 'medium', title: `Clipboard overwritten without a click: ${shortScript(x.script)}`, detail: 'Silent clipboard writes are used for address-swap and copy-hijack tricks.', evidence: `${x.script} ×${x.count}` }));
  for (const x of rt.filter((r) => r.api === 'popup' && r.inactive)) out.push(f(origin, 'popup', x.script, { category: 'manipulation', severity: 'medium', title: `Pop-up opened without a click by ${shortScript(x.script)}`, detail: x.detail || '', evidence: `${x.script} ×${x.count}` }));
  for (const x of rt.filter((r) => r.api === 'history.flood')) out.push(f(origin, 'back-hijack', x.script, { category: 'manipulation', severity: 'medium', title: 'Back-button hijacking', detail: `history.pushState called ${x.detail || 'many times'} in a burst. This traps the Back button.`, evidence: x.script }));
  for (const x of rt.filter((r) => r.api === 'permission.noclick')) out.push(f(origin, 'permission-prompt', x.detail, { category: 'manipulation', severity: 'low', title: `Permission requested on load: ${x.detail}`, detail: 'Asked for a permission without any user action.', evidence: x.script }));
  for (const x of rt.filter((r) => r.api === 'beforeunload' && r.thirdParty)) out.push(f(origin, 'exit-trap', x.script, { category: 'manipulation', severity: 'low', title: `Third-party "leave page?" trap: ${shortScript(x.script)}`, detail: 'beforeunload handler from another company.', evidence: x.script }));
  const wasm3p = rt.filter((r) => r.api === 'wasm' && r.thirdParty);
  if (wasm3p.length) out.push(f(origin, 'miner-pattern', 'rt', { category: 'network', severity: 'low', title: `Third-party WebAssembly: ${[...new Set(wasm3p.map((r) => shortScript(r.script)))].join(', ')}`, detail: 'Another company running compiled code on the page. This is how in-browser crypto-miners work, though many video, map and anti-bot scripts do it too.', evidence: wasm3p.map((r) => r.script).join(' · ') }));
  const evals = rt.filter((r) => r.api === 'eval' && r.thirdParty);
  for (const x of evals) out.push(f(origin, 'eval', x.script, { category: 'code', severity: 'low', title: `Third-party code evaluates strings: ${shortScript(x.script)}`, detail: 'eval/string timers run code that cannot be reviewed in advance.', evidence: `${x.script} ×${x.count}` }));

  // ---- DOM tricks
  for (const x of Object.values(s.dom || {})) {
    if (x.kind === 'autofill-trap') out.push(f(origin, 'autofill-trap', x.key, { category: 'input', severity: 'high', title: `Hidden form fields that harvest autofill: ${x.detail}`, detail: 'Invisible inputs with autocomplete names. The browser may fill your email/phone/address into them without you seeing it.', evidence: x.page }));
    if (x.kind === 'hidden-iframe') out.push(f(origin, 'hidden-iframe', x.key, { category: 'network', severity: 'low', title: `Invisible third-party iframe: ${x.detail}`, detail: 'Hidden frames are used for tracking, ad stuffing or clickjacking.', evidence: x.page }));
    if (x.kind === 'overlay') out.push(f(origin, 'overlay', x.key, { category: 'manipulation', severity: 'medium', title: 'Transparent full-page overlay', detail: 'A near-invisible element covering the page can intercept clicks (clickjacking/ad click-fraud).', evidence: x.detail }));
  }
  // ---- code
  for (const [file, c] of Object.entries(s.code || {})) {
    out.push(f(origin, c.antiDebug && c.reasons.length === 1 ? 'anti-debug' : 'obfuscated-js', file, { category: 'code', severity: c.antiDebug ? 'medium' : 'low', title: `${c.antiDebug ? 'Anti-debugging / obfuscated' : 'Obfuscated'} script: ${shortScript(file)}`, detail: c.reasons.join('; '), evidence: file }));
  }
  return out;
}

export function shortScript(s) {
  if (!s) return 'unknown script';
  const u = safeUrl(s);
  if (!u) return truncate(s, 60);
  const file = u.pathname.split('/').filter(Boolean).pop() || '/';
  return `${u.hostname}/…/${truncate(file, 40)}`;
}

const WEIGHT = { high: 25, medium: 10, low: 4, info: 1 };
const CATEGORY_CAP = 45;
// an outdated library is a weakness, not bad behaviour: it adds a little, and never raises the level by itself
const CAPS = { libraries: 8 };

/** 0–100 sketchiness score with a per-category cap so one noisy area can't dominate. */
export function scoreFindings(findings) {
  const byCat = {};
  for (const x of findings) byCat[x.category || 'other'] = (byCat[x.category || 'other'] || 0) + (WEIGHT[x.severity] || 0);
  const breakdown = Object.fromEntries(Object.entries(byCat).map(([k, v]) => [k, Math.min(v, CAPS[k] ?? CATEGORY_CAP)]));
  const score = Math.min(100, Object.values(breakdown).reduce((a, b) => a + b, 0));
  const level = Object.keys(LEVEL_FROM).findLast((k) => score >= LEVEL_FROM[k]);
  return { score, level, breakdown };
}

/** The score at which each level starts. */
export const LEVEL_FROM = { clean: 0, watch: 15, sketchy: 35, hostile: 60 };
export const LEVEL_LABEL = { clean: 'Low', watch: 'Some tracking', sketchy: 'Be careful', hostile: 'Be very careful' };
