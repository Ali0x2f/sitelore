// Strip secrets before anything leaves the machine (LLM prompts) or gets exported.
import { SENSITIVE_KEY } from './schema.js';
import { safeUrl } from './util.js';

const SECRET_QS = /(token|key|sig|signature|auth|password|pass|secret|session|code|ticket|jwt|access|credential)/i;
const SECRET_VALUE = [
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, // JWT
  /\b(sk|pk|rk)_(live|test)_[\w]{10,}/g, // Stripe
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS key id
  /\bAIza[\w-]{35}\b/g, // Google API key
  /\bgh[pousr]_[\w]{30,}\b/g, // GitHub
  /\bxox[abprs]-[\w-]{10,}/g, // Slack
  /\b[A-Fa-f0-9]{40,}\b/g, // long hex secrets
];

export function redactString(s) {
  if (typeof s !== 'string') return s;
  let out = s;
  for (const re of SECRET_VALUE) out = out.replace(re, '<secret>');
  return out;
}

export function redactUrl(url) {
  const u = safeUrl(url);
  if (!u) return redactString(url);
  for (const [k] of [...u.searchParams]) if (SECRET_QS.test(k)) u.searchParams.set(k, 'REDACTED');
  u.username = ''; u.password = '';
  return redactString(u.toString());
}

/** Deep-redact a JSON value: sensitive keys masked, token-looking strings masked. */
export function redactJSON(v, depth = 0) {
  if (depth > 12) return '…';
  if (Array.isArray(v)) return v.map((x) => redactJSON(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      o[k] = SENSITIVE_KEY.test(k) && (typeof val === 'string' || typeof val === 'number') ? '<redacted>' : redactJSON(val, depth + 1);
    }
    return o;
  }
  return typeof v === 'string' ? redactString(v) : v;
}

/** Shrink a JSON value for prompts: arrays to N items, strings to M chars, depth capped. */
export function shrinkJSON(v, { arr = 2, str = 60, depth = 5 } = {}, d = 0) {
  if (d > depth) return '…';
  if (Array.isArray(v)) {
    const out = v.slice(0, arr).map((x) => shrinkJSON(x, { arr, str, depth }, d + 1));
    if (v.length > arr) out.push(`…+${v.length - arr}`);
    return out;
  }
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v).slice(0, 30)) o[k] = shrinkJSON(val, { arr, str, depth }, d + 1);
    return o;
  }
  if (typeof v === 'string' && v.length > str) return v.slice(0, str) + '…';
  return v;
}
