// AI analysis: incremental, batched, budgeted, hierarchical.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import * as llm from './llm/index.js';
import { getSettings } from './settings.js';
import { needsAnalysis, analysisHash, endpointLine, packBatches, groupKey, siteDigest, summaryLine, docText, rank, isAnalyzable } from '../lib/compact.js';
import { estimateTokens, hash, truncate } from '../lib/util.js';
import { redactString } from '../lib/redact.js';
import { storageDigest } from '../lib/storage.js';

const SYS_ENDPOINTS = `You reverse-engineer web apps from captured traffic. Each input line is one endpoint:
"#<i> METHOD template category statuses contentType [auth:..] [src:..] | req:<schema> | res:<schema>".
Schema notation: {key:type}, key? = optional, key* = sensitive-looking, [T] = array, map(n){...} = id-keyed dictionary.
For every line return a compact object. Be specific and terse (max ~25 words per field). Output JSON:
{"r":[{"i":<int>,"p":"purpose","u":"UI feature it powers","e":["entities"],"s":["sensitive fields"],"h":["fields probably NOT shown in the UI"],"n":"notes: anything unusual, debug/admin/internal hints, IDOR or data-leak risk"}]}`;

const SYS_GROUP = `Summarise this group of related endpoints of one web app in <=60 words: what feature area it is and how the endpoints relate. Output JSON {"g":"summary"}.`;

const SYS_SITE = `You build a knowledge base about a website from a compact digest of its traffic and endpoint summaries.
Output JSON:
{"overview":"<=120 words: what the site is, architecture, main data flows",
 "auth":"how auth/session works (tokens, cookies, endpoints)",
 "features":[{"name":"feature","endpoints":["METHOD template", ...]}],
 "leads":[{"title":"short","detail":"why interesting: hidden/undocumented endpoints, unused fields, feeds, admin/debug routes, data exposure","severity":"high|medium|low|info","evidence":"endpoint or field"}]}
Leads are for authorised security review and content discovery; only list things grounded in the input.`;

export const AI_OFF_MESSAGE = 'AI is off. Everything else in Sitelore works without it. To add AI explanations, pick a provider in Settings.';

/** Firefox data-collection consent: sending site content to an AI provider is an optional permission. */
export async function aiConsent() {
  try { return await browser.permissions.contains({ data_collection: ['websiteContent'] }); } catch { return true; } // API missing: nothing to check
}

const NO_CONSENT = 'AI is off: Firefox has not been given permission to share website content with an AI provider. Save the provider again in settings to be asked.';
async function requireConsent() {
  const s = await getSettings();
  if (s.llm.bulkProvider && s.llm.bulkProvider !== 'none' && !(await aiConsent())) throw new Error(NO_CONSENT); // 'none' gets the AI-off message later
}

export async function aiEnabled() {
  const s = await getSettings();
  return !!s.llm.bulkProvider && s.llm.bulkProvider !== 'none' && (await aiConsent());
}

function providerFor(settings, tier) {
  if (!settings.llm.bulkProvider || settings.llm.bulkProvider === 'none') throw new Error(AI_OFF_MESSAGE);
  const name = (tier === 'synth' && settings.llm.synthProvider) || settings.llm.bulkProvider;
  const cfg = settings.llm.providers[name];
  if (!cfg) throw new Error(`Provider "${name}" is not configured`);
  return { name, cfg };
}

function progress(origin, done, total, label) {
  browser.runtime.sendMessage({ type: 'progress', origin, done, total, label }).catch(() => {});
}

async function track(origin, usage) {
  const site = await pipeline.getSite(origin);
  site.usage = site.usage || { tokensIn: 0, tokensOut: 0, calls: 0 };
  site.usage.tokensIn += usage.in || 0;
  site.usage.tokensOut += usage.out || 0;
  if (usage.in || usage.out) site.usage.calls++;
  pipeline.markSiteDirty(origin);
}

async function pendingEndpoints(origin) {
  const eps = await pipeline.allEndpoints(origin);
  return eps.filter(needsAnalysis).sort((a, b) => b.hits - a.hits);
}

const LINE_OPTS = { examples: false };

export async function estimate({ origin }) {
  const settings = await getSettings();
  const pending = await pendingEndpoints(origin);
  const batches = packBatches(pending, (e) => endpointLine(e, LINE_OPTS), settings.llm.batchTokens);
  const sysT = estimateTokens(SYS_ENDPOINTS);
  const tokens = batches.reduce((n, b) => n + sysT + b.reduce((m, x) => m + estimateTokens(x.line) + 4, 0), 0) + 1500; // + site synthesis
  const { name, cfg } = providerFor(settings, 'bulk');
  const price = Number(cfg.pricePer1M || 0);
  return {
    pending: pending.length, batches: batches.length, tokens, cap: settings.llm.maxTokensPerRun,
    provider: `${name}/${cfg.model}`, cost: price ? ((tokens / 1e6) * price).toFixed(4) : null,
  };
}

export async function analyze({ origin }) {
  await requireConsent();
  const settings = await getSettings();
  await pipeline.flush();
  const bulk = providerFor(settings, 'bulk');
  const synth = providerFor(settings, 'synth');
  const cap = settings.llm.maxTokensPerRun;
  let spent = 0;
  let analyzed = 0;
  let cachedCalls = 0;

  // 1) endpoint pass: only new/changed endpoints, batched under a token budget
  const pending = await pendingEndpoints(origin);
  const batches = packBatches(pending, (e) => endpointLine(e, LINE_OPTS), settings.llm.batchTokens);
  for (let b = 0; b < batches.length; b++) {
    if (spent >= cap) { progress(origin, 1, 1, `Stopped at the token cap (${cap.toLocaleString()}). Run again to continue.`); break; }
    progress(origin, b, batches.length + 1, `Endpoint batch ${b + 1}/${batches.length} · ${bulk.name}`);
    const batch = batches[b];
    const prompt = batch.map((x, i) => `#${i} ${settings.redactForLLM ? redactString(x.line) : x.line}`).join('\n');
    const r = await llm.complete(bulk.name, bulk.cfg, { system: SYS_ENDPOINTS, prompt, json: true, origin, maxTokens: Math.min(4000, 120 * batch.length + 200) });
    if (r.cached) cachedCalls++;
    spent += (r.usage.in || 0) + (r.usage.out || 0);
    await track(origin, r.usage);
    const rows = Array.isArray(r.json?.r) ? r.json.r : Array.isArray(r.json) ? r.json : [];
    for (const row of rows) {
      const x = batch[Number(row.i)];
      if (!x) continue;
      const ep = x.item;
      ep.ai = {
        purpose: truncate(String(row.p || ''), 400), ui_feature: truncate(String(row.u || ''), 200),
        entities: (row.e || []).slice(0, 10).map(String), sensitive_fields: (row.s || []).slice(0, 20).map(String),
        hidden_or_unused_fields: (row.h || []).slice(0, 20).map(String), notes: truncate(String(row.n || ''), 400),
        analyzedHash: analysisHash(ep), model: `${bulk.name}/${bulk.cfg.model}`, ts: Date.now(),
      };
      pipeline.putCachedEndpoint(ep);
      analyzed++;
    }
  }

  // 2) hierarchical: big sites get group summaries first, so the synthesis prompt stays small
  const eps = (await pipeline.allEndpoints(origin)).filter(isAnalyzable);
  const site = await pipeline.getSite(origin);
  let endpointBlock;
  if (eps.length > 60) {
    const groups = {};
    for (const e of eps) (groups[groupKey(e)] ||= []).push(e);
    site.groups = site.groups || {};
    const lines = [];
    const entries = Object.entries(groups).sort((a, b) => b[1].length - a[1].length);
    for (const [key, list] of entries) {
      if (list.length < 3) { lines.push(...list.map(summaryLine)); continue; }
      const gh = hash(list.map((e) => e.id + (e.ai?.analyzedHash || '')).join());
      if (site.groups[key]?.hash !== gh && spent < cap) {
        const r = await llm.complete(bulk.name, bulk.cfg, { system: SYS_GROUP, prompt: `GROUP ${key}\n` + list.slice(0, 40).map(summaryLine).join('\n'), json: true, origin, maxTokens: 200 });
        spent += r.usage.in + r.usage.out;
        await track(origin, r.usage);
        site.groups[key] = { hash: gh, summary: truncate(String(r.json?.g || ''), 500), count: list.length };
      }
      lines.push(`GROUP ${key} (${list.length} endpoints): ${site.groups[key]?.summary || ''}`);
      lines.push(...list.slice(0, 4).map((e) => '  ' + summaryLine(e)));
    }
    endpointBlock = lines.join('\n');
  } else {
    endpointBlock = eps.map(summaryLine).join('\n');
  }

  // 3) site synthesis: digest + summaries (no raw traffic, no schemas)
  if (spent < cap) {
    progress(origin, batches.length, batches.length + 1, `Site synthesis · ${synth.name}`);
    const pages = await kb.byIndex('pages', 'origin', origin);
    const findings = await kb.byIndex('findings', 'origin', origin);
    const localLeads = findings.filter((f) => f.type !== 'ai-lead').slice(0, 25).map((f) => `- [${f.severity}] ${f.type}: ${f.title}`).join('\n');
    const sd = storageDigest(await kb.byIndex('storage', 'origin', origin)); // key names + kinds only, never values
    let prompt = `${siteDigest(site, eps, pages)}${sd ? '\n' + sd : ''}\n\nENDPOINTS\n${truncate(endpointBlock, 24000)}`;
    if (localLeads) prompt += `\n\nLOCAL HEURISTIC FINDINGS\n${localLeads}`;
    if (settings.redactForLLM) prompt = redactString(prompt);
    const r = await llm.complete(synth.name, synth.cfg, { system: SYS_SITE, prompt, json: true, origin, maxTokens: 2500 });
    spent += r.usage.in + r.usage.out;
    await track(origin, r.usage);
    const j = r.json || {};
    site.summary = {
      overview: String(j.overview || ''), auth: String(j.auth || ''),
      features: (j.features || []).slice(0, 40).map((f) => ({ name: String(f.name || ''), endpoints: (f.endpoints || []).slice(0, 15).map(String) })),
      model: `${synth.name}/${synth.cfg.model}`, ts: Date.now(),
    };
    pipeline.markSiteDirty(origin);
    // replace previous AI leads
    for (const f of findings.filter((x) => x.type === 'ai-lead')) await kb.del('findings', f.id);
    const leads = (j.leads || []).slice(0, 40).map((l) => ({
      id: 'f' + hash(`${origin} ai ${l.title}`), origin, type: 'ai-lead', ts: Date.now(),
      severity: ['high', 'medium', 'low', 'info'].includes(l.severity) ? l.severity : 'info',
      title: truncate(String(l.title || ''), 160), detail: truncate(String(l.detail || ''), 600), evidence: truncate(String(l.evidence || ''), 300),
    }));
    await kb.putMany('findings', leads);
  }
  await pipeline.flush();
  const message = `Analyzed ${analyzed} endpoints · ~${spent.toLocaleString()} tokens${cachedCalls ? ` · ${cachedCalls} cached calls` : ''}`;
  progress(origin, 1, 1, message);
  return { analyzed, tokens: spent, cachedCalls, message };
}

// ---- Ask the KB -------------------------------------------------------------------------
const SYS_CHAT = `You answer questions about one website using ONLY the knowledge base excerpt provided
(endpoint lines with compact schemas, AI summaries, findings). Cite endpoints as \`METHOD template\`.
If the KB does not contain the answer, say so and suggest what to capture or scan next. Be concise.`;

export async function chat({ origin, question }) {
  await requireConsent();
  const settings = await getSettings();
  const { name, cfg } = providerFor(settings, 'synth');
  const [site, eps, findings, prev] = await Promise.all([
    pipeline.getSite(origin), pipeline.allEndpoints(origin), kb.byIndex('findings', 'origin', origin), kb.get('chats', origin),
  ]);
  const top = rank(question, eps.map((e) => ({ e, text: docText(e) })), 12).filter((x) => x.score > 0 || eps.length <= 12);
  const lines = top.map(({ doc }) => endpointLine(doc.e, { maxDepth: 3, maxKeys: 20 }) + (doc.e.ai?.purpose ? ` — ${truncate(doc.e.ai.purpose, 120)}` : ''));
  const fTop = rank(question, findings.map((f) => ({ f, text: `${f.type} ${f.title} ${f.detail} ${f.evidence}` })), 8)
    .filter((x) => x.score > 0).map(({ doc }) => `- [${doc.f.severity}] ${doc.f.title}: ${truncate(doc.f.detail || '', 160)}`);
  const history = (prev?.messages || []).slice(-4).map((m) => `${m.role.toUpperCase()}: ${truncate(m.content, 400)}`).join('\n');
  let prompt = [
    `SITE ${origin}. ${truncate(site.summary?.overview || '', 600)}`,
    `TECH ${Object.keys(site.tech || {}).join(', ')}`,
    `RELEVANT ENDPOINTS (${lines.length} of ${eps.length})\n${lines.join('\n')}`,
    fTop.length ? `RELEVANT FINDINGS\n${fTop.join('\n')}` : '',
    history ? `RECENT CHAT\n${history}` : '',
    `QUESTION: ${question}`,
  ].filter(Boolean).join('\n\n');
  if (settings.redactForLLM) prompt = redactString(prompt);
  const r = await llm.complete(name, cfg, { system: SYS_CHAT, prompt, json: false, maxTokens: 1200, useCache: false });
  await track(origin, r.usage);
  const messages = [...(prev?.messages || []), { role: 'user', content: question, ts: Date.now() }, { role: 'assistant', content: r.text, ts: Date.now() }].slice(-50);
  await kb.put('chats', { origin, messages });
  await pipeline.flush();
  return { answer: r.text, tokens: r.usage.in + r.usage.out };
}
