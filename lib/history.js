// Site history: SiteLore keeps a compact snapshot of what a site exposes and diffs each new
// snapshot against the previous one. Every diff with something in it becomes a revision in
// the change log. Pure functions, no browser APIs, so they are unit-tested in Node.
import { keyPaths, SENSITIVE_KEY } from './schema.js';
import { OLD_TECH_NAMES } from './classify.js';
import { safeUrl } from './util.js';

const MAX_KEYS = 300;
const MAX_ITEMS = 60;
const SEV_RANK = { high: 3, medium: 2, low: 1, info: 0 };
const INTERESTING = /(admin|debug|internal|private|staging|beta|preview|graphql|upload|export|backup|config|token|auth|password|reset|invite)/i;
const SEC_HEADERS = ['content-security-policy', 'strict-transport-security', 'x-frame-options', 'access-control-allow-origin'];

/** Stable key for a JS/CSS bundle across deploys: hashed file names and build-id folders become {h}/{build}. */
export function bundleKey(path) {
  const parts = String(path || '').split('?')[0].split('/');
  return parts.map((seg, i) => {
    if (i < parts.length - 1) return /^[A-Za-z0-9_-]{16,}$/.test(seg) && /\d/.test(seg) && /[a-z]/i.test(seg) ? '{build}' : seg;
    return seg.replace(/([.\-_~])([A-Za-z0-9_-]{6,})(?=\.(?:m?js|css)$)/, (m, sep, hsh) => (/\d/.test(hsh) || hsh.includes('{h}') ? `${sep}{h}` : m))
      .replace(/\{h\}/g, '{h}');
  }).join('/');
}

/** A policy without its random values: a nonce has to be a new one on every load. They are cut to a length, so the
 *  last one may be incomplete. */
const steady = (v) => String(v).replace(/'?nonce-[^\s';,]*'?/gi, 'nonce').replace(/\s*'?(n(o(n(ce?)?)?)?)?…$/i, '…');

/** Status class used to spot regressions: '2', '3', '4', '5', 'x' (network error) or '' (unknown). */
function statusClass(s) {
  if (s == null || s === '') return '';
  return /^\d/.test(String(s)) ? String(s)[0] : 'x';
}

/**
 * Build a snapshot of a site. `scriptsNow` are first-party script/style URLs seen since the last
 * snapshot; they are merged into the remembered set so a bundle that was not reloaded is not
 * reported as removed.
 */
export function buildSnapshot({ site = {}, endpoints = [], storage = [], findings = [], scriptsNow = [], prev = null, ts = Date.now() }) {
  const eps = {};
  for (const e of endpoints) {
    if (e.thirdParty) continue;
    eps[e.id] = {
      m: e.method, t: e.template, c: e.category, src: (e.sources || []).slice(0, 4),
      sh: e.schemaHash || '', k: e.schema ? keyPaths(e.schema, '', [], MAX_KEYS) : [],
      s: e.lastStatus ?? null,
    };
  }
  const st = {};
  for (const x of storage) {
    if (x.present === false) continue;
    if (Object.keys(st).length >= 600) break;
    st[x.id] = { a: x.area, k: x.key, kind: x.kind, tp: !!x.thirdParty };
  }
  const fnd = {};
  for (const f of findings) {
    if (f.source === 'sketchy' && f.type !== 'sketchy:vulnerable-library') continue; // the rest is in the risk score
    if (Object.keys(fnd).length >= 400) break;
    fnd[f.id] = { t: f.title, s: f.severity, ty: f.type };
  }
  const seen = {};
  for (const u of scriptsNow) {
    const p = safeUrl(u);
    if (!p) continue;
    const key = bundleKey(p.pathname);
    seen[key] = p.pathname + p.search;
  }
  const scripts = { ...(prev?.scripts || {}), ...seen };
  const keys = Object.keys(scripts);
  if (keys.length > 400) for (const k of keys.slice(0, keys.length - 400)) delete scripts[k];
  return {
    origin: site.origin, ts,
    endpoints: eps,
    tech: Object.keys(site.tech || {}).sort(),
    hosts3p: Object.entries(site.hosts || {}).filter(([, v]) => v.thirdParty).map(([h]) => h).sort(),
    sec: Object.fromEntries(SEC_HEADERS.map((k) => [k, site.securityHeaders?.[k] ?? null])),
    secSeen: !!site.securityHeaders && Object.keys(site.securityHeaders).length > 0,
    storage: st,
    findings: fnd,
    scripts,
    scriptsNow: seen,
    risk: site.sketchyScore ? { score: site.sketchyScore.score, level: site.sketchyScore.level } : null,
  };
}

const LEVELS = ['clean', 'watch', 'sketchy', 'hostile'];
const sample = (arr, n = 4) => arr.slice(0, n).join(', ') + (arr.length > n ? ` +${arr.length - n} more` : '');
const label = (e) => `${e.m} ${e.t}`;

/**
 * Diff two snapshots into a list of changes:
 * { type: 'change' | 'discovery', area, severity, title, detail?, items? }
 * "discovery" means SiteLore saw something for the first time (it may have existed before);
 * "change" means something it already knew about is now different.
 */
export function diffSnapshots(prev, next) {
  const out = [];
  const add = (c) => out.push({ ...c, items: c.items?.slice(0, MAX_ITEMS) });

  // ---- endpoints: new ones, new response fields, status regressions
  const added = Object.entries(next.endpoints).filter(([id]) => !prev.endpoints[id]).map(([, e]) => e);
  if (added.length) {
    const hot = added.filter((e) => INTERESTING.test(String(e.t).replace(/\{[^}]*\}/g, '')) || ['auth', 'graphql'].includes(e.c));
    add({ type: 'discovery', area: 'endpoints', severity: hot.length ? 'low' : 'info',
      title: `${added.length} new endpoint${added.length > 1 ? 's' : ''}`,
      detail: hot.length ? `Worth a look: ${sample(hot.map(label), 3)}` : sample(added.map(label), 3),
      items: [...hot, ...added.filter((e) => !hot.includes(e))].map((e) => `${label(e)}  (${e.c}, via ${e.src.join('/') || '?'})`) });
  }
  const fieldChanges = [];
  const statusChanges = [];
  for (const [id, e] of Object.entries(next.endpoints)) {
    const p = prev.endpoints[id];
    if (!p) continue;
    if (p.sh && e.sh && p.sh !== e.sh) {
      const before = new Set(p.k);
      const gained = e.k.filter((k) => !before.has(k));
      if (gained.length) fieldChanges.push({ e, gained, sensitive: gained.filter((k) => SENSITIVE_KEY.test(k.split('.').pop())) });
    }
    const a = statusClass(p.s);
    const b = statusClass(e.s);
    if (a && b && a !== b) statusChanges.push({ e, from: p.s, to: e.s, a, b });
  }
  if (fieldChanges.length) {
    const sens = fieldChanges.filter((f) => f.sensitive.length);
    const total = fieldChanges.reduce((n, f) => n + f.gained.length, 0);
    add({ type: 'change', area: 'schema', severity: sens.length ? 'medium' : 'low',
      title: `${total} new response field${total > 1 ? 's' : ''} on ${fieldChanges.length} endpoint${fieldChanges.length > 1 ? 's' : ''}`,
      detail: sens.length ? `Sensitive-looking: ${sample(sens.flatMap((f) => f.sensitive), 5)}` : sample(fieldChanges.map((f) => label(f.e)), 3),
      items: fieldChanges.map((f) => `${label(f.e)}  + ${sample(f.gained, 8)}`) });
  }
  for (const s of statusChanges) {
    const broke = s.a === '2' && /[45x]/.test(s.b);
    const healed = /[45x]/.test(s.a) && s.b === '2';
    if (!broke && !healed) continue;
    const gone = broke && [404, 410].includes(Number(s.to));
    const locked = broke && [401, 403].includes(Number(s.to));
    add({ type: 'change', area: 'status', severity: broke ? 'medium' : 'info',
      title: `${label(s.e)}: ${s.from} → ${s.to}`,
      detail: gone ? 'Used to work, now not found: removed or renamed?' : locked ? 'Used to work, now needs auth or is blocked.' : broke ? 'Used to work, now failing.' : 'Works again.' });
  }

  // ---- JS/CSS bundles: same bundle name, new hash = a new build was deployed
  const rebuilt = [];
  const newBundles = [];
  for (const [key, url] of Object.entries(next.scriptsNow || {})) {
    const old = prev.scripts?.[key];
    if (!old) newBundles.push(url);
    else if (old !== url) rebuilt.push(`${old}  →  ${url}`);
  }
  if (rebuilt.length) {
    add({ type: 'change', area: 'deploy', severity: 'low',
      title: `New build deployed: ${rebuilt.length} bundle${rebuilt.length > 1 ? 's' : ''} changed`,
      detail: 'Check again to pick up addresses added in the new code.', items: rebuilt });
  }
  if (newBundles.length && Object.keys(prev.scripts || {}).length) {
    add({ type: 'discovery', area: 'scripts', severity: 'info', title: `${newBundles.length} new script/style file${newBundles.length > 1 ? 's' : ''}`, items: newBundles });
  }

  // ---- tech stack and third parties
  const techBefore = prev.tech.map((t) => (Object.hasOwn(OLD_TECH_NAMES, t) ? OLD_TECH_NAMES[t] : t)); // a new name is no change of the site
  const techAdded = next.tech.filter((t) => !techBefore.includes(t));
  if (techAdded.length) add({ type: 'change', area: 'tech', severity: 'low', title: `Tech stack: + ${sample(techAdded, 5)}` });
  const techGone = techBefore.filter((t) => !next.tech.includes(t));
  if (techGone.length) add({ type: 'change', area: 'tech', severity: 'info', title: `Tech stack: − ${sample(techGone, 5)}` });
  const hostsAdded = next.hosts3p.filter((h) => !prev.hosts3p.includes(h));
  if (hostsAdded.length) {
    add({ type: prev.hosts3p.length ? 'change' : 'discovery', area: 'third-party', severity: 'low',
      title: `${hostsAdded.length} new third-party host${hostsAdded.length > 1 ? 's' : ''}`, detail: sample(hostsAdded, 4), items: hostsAdded });
  }

  // ---- security headers (only when both snapshots saw a page load)
  if (prev.secSeen && next.secSeen) {
    for (const k of SEC_HEADERS) {
      const a = prev.sec?.[k] ?? null;
      const b = next.sec?.[k] ?? null;
      if (a === b || (a && b && steady(a) === steady(b))) continue;
      if (a && !b) add({ type: 'change', area: 'headers', severity: 'medium', title: `${k} removed`, detail: `Was: ${a}` });
      else if (!a && b) add({ type: 'change', area: 'headers', severity: 'info', title: `${k} added`, detail: b });
      else add({ type: 'change', area: 'headers', severity: k === 'access-control-allow-origin' && b === '*' ? 'medium' : 'low', title: `${k} changed`, detail: `${a}  →  ${b}` });
    }
  }

  // ---- cookies and web storage
  const stAdded = Object.entries(next.storage).filter(([id]) => !prev.storage[id]).map(([, x]) => x);
  const stGone = Object.entries(prev.storage).filter(([id]) => !next.storage[id]).map(([, x]) => x);
  if (stAdded.length) {
    const sens = stAdded.filter((x) => ['auth-token', 'session-id', 'tracking-id'].includes(x.kind));
    add({ type: 'change', area: 'storage', severity: sens.some((x) => x.kind === 'tracking-id') ? 'low' : 'info',
      title: `${stAdded.length} new cookie/storage key${stAdded.length > 1 ? 's' : ''}`,
      detail: sens.length ? `Incl. ${sample(sens.map((x) => `${x.k} (${x.kind})`), 3)}` : sample(stAdded.map((x) => x.k), 4),
      items: stAdded.map((x) => `${x.a}: ${x.k}  (${x.kind}${x.tp ? ', third-party' : ''})`) });
  }
  if (stGone.length) {
    add({ type: 'change', area: 'storage', severity: 'info', title: `${stGone.length} cookie/storage key${stGone.length > 1 ? 's' : ''} gone`,
      detail: sample(stGone.map((x) => x.k), 4), items: stGone.map((x) => `${x.a}: ${x.k}  (${x.kind})`) });
  }

  // ---- hidden findings
  const fAdded = Object.entries(next.findings).filter(([id]) => !prev.findings[id]).map(([, f]) => f);
  if (fAdded.length) {
    const worst = fAdded.reduce((m, f) => (SEV_RANK[f.s] > SEV_RANK[m] ? f.s : m), 'info');
    add({ type: 'discovery', area: 'findings', severity: worst === 'high' ? 'medium' : 'info',
      title: `${fAdded.length} new finding${fAdded.length > 1 ? 's' : ''}`, detail: sample(fAdded.map((f) => f.t), 3), items: fAdded.map((f) => `[${f.s}] ${f.t}`) });
  }

  // ---- libraries whose known vulnerabilities are gone: updated, or dropped by the site
  const isLib = (f) => f.ty === 'sketchy:vulnerable-library';
  const fixed = Object.entries(prev.findings).filter(([id, f]) => isLib(f) && !next.findings[id]).map(([, f]) => f);
  if (fixed.length) {
    add({ type: 'change', area: 'findings', severity: 'info', title: `${fixed.length} librar${fixed.length > 1 ? 'ies' : 'y'} no longer listed with known vulnerabilities`, detail: sample(fixed.map((f) => f.t), 3), items: fixed.map((f) => f.t) });
  }

  // ---- risk score
  if (prev.risk && next.risk && (prev.risk.level !== next.risk.level || Math.abs(prev.risk.score - next.risk.score) >= 10)) {
    const worse = next.risk.score > prev.risk.score;
    add({ type: 'change', area: 'risk', severity: worse && LEVELS.indexOf(next.risk.level) >= 2 ? 'medium' : worse ? 'low' : 'info',
      title: `Risk score ${prev.risk.score} → ${next.risk.score} (${next.risk.level})` });
  }

  return out.sort((a, b) => (a.type === b.type ? 0 : a.type === 'change' ? -1 : 1) || SEV_RANK[b.severity] - SEV_RANK[a.severity]);
}

/** First snapshot of a site: one baseline entry instead of hundreds of "new" items. */
export function baselineChange(snap) {
  const n = Object.keys(snap.endpoints).length;
  return [{ type: 'change', area: 'baseline', severity: 'info', title: 'Baseline recorded',
    detail: `${n} endpoints, ${snap.tech.length} technologies, ${snap.hosts3p.length} third-party hosts, ${Object.keys(snap.storage).length} cookies/storage keys, ${Object.keys(snap.scripts).length} bundles. Later changes are compared to this.` }];
}

export function revisionOf(origin, prev, next, changes) {
  const counts = { change: 0, discovery: 0 };
  for (const c of changes) counts[c.type]++;
  const severity = changes.reduce((m, c) => (SEV_RANK[c.severity] > SEV_RANK[m] ? c.severity : m), 'info');
  return { origin, ts: next.ts, prevTs: prev?.ts || null, baseline: !prev, counts, severity, changes };
}
