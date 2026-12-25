// "vulnerable" tag next to a technology whose detected version has known vulnerabilities.
import { send, h } from './api.js';

const known = new Map(); // "name version" -> result

/** Look up [{ name, version }] in the background. True when a new result arrived. */
export async function loadVulns(items) {
  const found = await send('techVulns', { items: items.map(({ name, version }) => ({ name, version })) }).catch(() => null);
  let news = false;
  for (const t of found ? items : []) {
    const k = `${t.name} ${t.version}`;
    if (JSON.stringify(known.get(k)) === JSON.stringify(found[k])) continue;
    if (found[k]) known.set(k, found[k]); else known.delete(k);
    news = true;
  }
  return news;
}

export const vulnOf = (name, version) => known.get(`${name} ${version}`) || null;

export function vulnTag(name, version) {
  const v = vulnOf(name, version);
  if (!v) return null;
  const n = v.list.length;
  return h('span', { class: `vuln sev-${v.severity}`, title: `${n} known ${n === 1 ? 'vulnerability' : 'vulnerabilities'} in ${name} ${version}, worst: ${v.severity}. ${v.fixed ? `Fixed in ${v.fixed}.` : 'No fix in this release line.'}` }, 'vulnerable');
}

/** The list for the technology drawer. */
export function vulnDetails(name, version) {
  const v = vulnOf(name, version);
  if (!v) return null;
  return h('div', {}, h('h3', {}, `Known vulnerabilities (${v.list.length})`),
    h('p', { class: 'muted' }, `Reported for ${name} ${version}. ${v.fixed ? `Version ${v.fixed} fixes all of them.` : 'At least one has no fix in this release line, so only a newer major version or a replacement helps.'} Whether this site is affected depends on how it uses the library, and it may have been patched without a new version number.`),
    h('ul', { class: 'vulns' }, ...v.list.map((x) => h('li', {},
      h('b', { class: `sev-${x.severity}` }, x.severity), ' ', x.summary || 'No description', ' ',
      x.url || x.ids.length ? h('a', { href: x.url || `https://github.com/advisories?query=${encodeURIComponent(x.ids[0])}`, target: '_blank', rel: 'noopener noreferrer' }, x.ids[0] || 'Details') : null))),
    h('p', { class: 'muted' }, 'Source: ', h('a', { href: 'https://github.com/RetireJS/retire.js', target: '_blank', rel: 'noopener' }, 'Retire.js'), ' (Apache-2.0). It covers JavaScript libraries, not servers or CMSs.'));
}
