// Markdown report of a site's knowledge base (export / sharing).
import { sketch } from './schema.js';
import { formatBytes } from './util.js';
import { observedOperations, schemaStats } from './graphql.js';

// Names, paths, titles and evidence can hold text copied from the page (or written by the AI from it),
// so keep it on one line, without live HTML, links or images.
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const text = (v) => oneLine(v).replace(/</g, '&lt;').replace(/\[/g, '\\[');
const paragraphs = (v) => String(v ?? '').split(/\n\s*\n/).map(text).filter(Boolean).join('\n\n');
const url = (v) => oneLine(v).replace(/[\s<>[\]]/g, encodeURIComponent);
/** Inline code, with a fence longer than any run of backticks inside it. */
function code(v) {
  const s = oneLine(v);
  const longest = Math.max(0, ...(s.match(/`+/g) || []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  return longest ? `${fence} ${s} ${fence}` : fence + s + fence;
}

export function markdownReport({ site, endpoints = [], findings = [], pages = [], history = [], samples = [], graphql = null }) {
  const L = [];
  L.push(`# Sitelore report: ${site?.origin || 'unknown site'}`, '');
  L.push(`_Generated ${new Date().toISOString()} · ${site?.requestCount ?? 0} requests · ${endpoints.length} endpoints · ${findings.length} findings_`, '');
  if (site?.summary) L.push('## Summary', '', paragraphs(site.summary.overview), '');
  if (site?.sketchyScore) L.push('## Sketchiness', '', `**${site.sketchyScore.score}/100 (${site.sketchyScore.level})**, ${site.sketchyScore.count} signals. Breakdown: ${Object.entries(site.sketchyScore.breakdown || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`, '');
  if (site?.storageStats) { const st = site.storageStats; L.push('## Storage', '', `${st.cookies} cookies · ${st.local} localStorage · ${st.session} sessionStorage · ${st.tokens} tokens/session ids · ${st.tracking} tracking ids (values not included)`, ''); }
  const tech = Object.entries(site?.tech || {});
  if (tech.length) {
    L.push('## Tech stack', '', ...tech.map(([n, t]) => `- **${text(n)}${t.version ? ' ' + text(t.version) : ''}** (${text(t.kind)}): ${text(t.evidence)}`), '');
    if (site.techSource) L.push(`_Fingerprints: [${site.techSource.name}](${site.techSource.repo}) (${site.techSource.license})_`, '');
  }
  const vulnerable = findings.filter((f) => f.vuln);
  if (vulnerable.length) {
    L.push('## Known vulnerabilities', '', 'JavaScript libraries whose detected version has published vulnerabilities. Whether the site is affected depends on how it uses them.', '');
    for (const { vuln: v, detail } of vulnerable) {
      L.push(`### ${text(v.name)} ${text(v.version)}`, '', `${v.count} known, worst: ${text(v.severity)}. ${v.fixed ? `Fixed in ${text(v.fixed)}.` : 'No fix in this release line.'}${/may be wrong/.test(detail) ? ' The version was read from a script address, so it may be wrong.' : ''}`, '');
      for (const x of v.list || []) L.push(`- **${text(x.severity)}** ${text((x.ids || []).join(', '))}${x.ids?.length ? ': ' : ''}${text(x.summary) || 'No description'}${x.url ? ` (${url(x.url)})` : ''}`);
      if (v.count > (v.list || []).length) L.push(`- and ${v.count - v.list.length} more`);
      L.push('');
    }
    L.push('_Source: [Retire.js](https://github.com/RetireJS/retire.js) (Apache-2.0). Servers and CMSs are not covered._', '');
  }
  const hosts = Object.entries(site?.hosts || {}).sort((a, b) => b[1].count - a[1].count);
  if (hosts.length) {
    L.push('## Hosts', '', '| Host | Requests | Bytes | 3rd-party | Categories |', '|---|---:|---:|:-:|---|');
    for (const [h, s] of hosts.slice(0, 50)) L.push(`| ${h} | ${s.count} | ${formatBytes(s.bytes)} | ${s.thirdParty ? '✓' : ''} | ${Object.keys(s.categories).join(', ')} |`);
    L.push('');
  }
  if (site?.summary?.features?.length) {
    L.push('## Features → endpoints', '');
    for (const f of site.summary.features) L.push(`- **${text(f.name)}**: ${(f.endpoints || []).map(code).join(', ')}`);
    L.push('');
  }
  const groups = {};
  for (const e of endpoints) (groups[e.category] ||= []).push(e);
  L.push('## Endpoints', '');
  for (const [cat, list] of Object.entries(groups).sort()) {
    L.push(`### ${cat} (${list.length})`, '');
    for (const e of list.sort((a, b) => b.hits - a.hits)) {
      L.push(`- ${code(`${e.method} ${e.template}`)} · ${e.hits} hits · ${Object.keys(e.statuses || {}).join('/')} · via ${e.sources.join(', ')}`);
      if (e.ai?.purpose) L.push(`  - ${text(e.ai.purpose)}`);
      if (e.schema) L.push(`  - schema: ${code(sketch(e.schema, { maxDepth: 4, maxKeys: 25 }))}`);
      if (e.ws?.messages) {
        L.push(`  - WebSocket (${(e.ws.protos || []).join(', ')}): ${e.ws.in} in / ${e.ws.out} out`);
        for (const m of Object.values(e.ws.messages).sort((x, y) => y.count - x.count).slice(0, 15)) {
          L.push(`    - ${m.dir === 'in' ? '⬇' : '⬆'} ${code(m.type)} ×${m.count}${m.schema ? `: ${code(sketch(m.schema, { maxDepth: 3, maxKeys: 15 }))}` : ''}`);
        }
      }
    }
    L.push('');
  }
  const gqlOps = observedOperations(endpoints, samples);
  if (gqlOps.length || graphql?.schema) {
    L.push('## GraphQL', '');
    if (graphql?.schema) { const st = schemaStats(graphql.schema); L.push(`Schema introspected from ${url(graphql.url)}: ${st.types} types, ${st.queries} queries, ${st.mutations} mutations, ${st.subscriptions} subscriptions.`, ''); }
    for (const o of gqlOps) L.push(`- ${code(`${o.type} ${o.name}`)}${o.persisted ? ' (persisted query)' : ''}: ${text(o.rootFields.join(', ')) || '—'}${Object.keys(o.variables || {}).length ? ` · vars ${Object.entries(o.variables).map(([k, v]) => `$${text(k)}: ${text(v)}`).join(', ')}` : ''}`);
    L.push('');
  }
  const others = findings.filter((f) => !f.vuln); // vulnerable libraries have their own section
  if (others.length) {
    L.push('## Findings', '');
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    for (const f of [...others].sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9))) {
      L.push(`- **[${f.severity}] ${text(f.title)}** (${f.type}): ${text(f.detail)}`);
      if (f.evidence) L.push(`  - evidence: ${code(String(f.evidence).slice(0, 200))}`);
    }
    L.push('');
  }
  const revs = [...history].sort((a, b) => b.ts - a.ts).filter((r) => !r.baseline).slice(0, 20);
  if (revs.length) {
    L.push('## Change history', '');
    for (const r of revs) {
      L.push(`### ${new Date(r.ts).toISOString().slice(0, 16).replace('T', ' ')}`, '');
      for (const c of r.changes) L.push(`- [${c.severity}] **${text(c.title)}**${c.detail ? `: ${text(c.detail)}` : ''}`);
      L.push('');
    }
  }
  const feeds = [...new Set(pages.flatMap((p) => (p.feeds || []).map((f) => f.href)))];
  if (feeds.length) L.push('## Feeds', '', ...feeds.map((f) => `- ${url(f)}`), '');
  return L.join('\n');
}
