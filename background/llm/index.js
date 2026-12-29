// Provider registry with one interface, plus a JSON-repair retry, a concurrency queue and a response cache.
import * as openai from './openai_compat.js';
import * as ollama from './ollama.js';
import * as gemini from './gemini.js';
import * as anthropic from './anthropic.js';
import * as kb from '../kb.js';
import { hash } from '../../lib/util.js';

export const PROVIDERS = {
  ollama:    { label: 'Ollama (local)', impl: ollama, needsKey: false },
  deepseek:  { label: 'DeepSeek', impl: openai, needsKey: true },
  gemini:    { label: 'Google Gemini', impl: gemini, needsKey: true },
  openai:    { label: 'OpenAI-compatible', impl: openai, needsKey: false },
  anthropic: { label: 'Anthropic Claude', impl: anthropic, needsKey: true },
};

const MAX_CONCURRENT = 2;
let active = 0;
const queue = [];

function acquire() {
  if (active < MAX_CONCURRENT) { active++; return Promise.resolve(); }
  return new Promise((r) => queue.push(r));
}
function release() {
  const next = queue.shift();
  if (next) next(); else active--;
}

export function extractJSON(text) {
  if (!text) return undefined;
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* fall through */ }
  const start = t.search(/[{[]/);
  const end = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (start >= 0 && end > start) { try { return JSON.parse(t.slice(start, end + 1)); } catch { /* */ } }
  return undefined;
}

/**
 * @param {string} name provider key
 * @param {object} cfg  provider settings {baseUrl, model, apiKey}
 * `origin` is the site the prompt is about: deleting the site deletes its cached answers.
 * @returns {{text, json?, usage:{in,out}, cached:boolean}}
 */
export async function complete(name, cfg, { system, prompt, json = false, maxTokens, useCache = true, origin }) {
  const p = PROVIDERS[name];
  if (!p) throw new Error(`Unknown provider "${name}"`);
  if (p.needsKey && !cfg.apiKey) throw new Error(`${p.label}: add an API key in Sitelore settings`);
  const key = 'c' + hash(`${name}|${cfg.model}|${system}|${prompt}`);
  if (useCache) {
    const hit = await kb.get('llmcache', key);
    if (hit) return { ...hit.value, usage: { in: 0, out: 0 }, cached: true };
  }
  await acquire();
  try {
    let r = await p.impl.complete(cfg, { system, prompt, json, maxTokens });
    let usage = { ...r.usage };
    let parsed;
    if (json) {
      parsed = extractJSON(r.text);
      if (parsed === undefined) { // one repair attempt
        const fix = await p.impl.complete(cfg, { system: 'You fix malformed JSON. Output only valid JSON.', prompt: r.text.slice(0, 12000), json: true, maxTokens });
        usage = { in: usage.in + fix.usage.in, out: usage.out + fix.usage.out };
        parsed = extractJSON(fix.text);
        if (parsed === undefined) throw new Error('Model did not return valid JSON');
      }
    }
    const value = { text: r.text, json: parsed };
    if (useCache) await kb.put('llmcache', { key, origin, ts: Date.now(), value });
    return { ...value, usage, cached: false };
  } finally {
    release();
  }
}

export async function testProvider(name, cfg) {
  const r = await complete(name, cfg, { system: 'Reply with JSON.', prompt: 'Return {"ok":true}', json: true, maxTokens: 600, useCache: false });
  return { ok: !!r.json?.ok, usage: r.usage };
}
