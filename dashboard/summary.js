// The Summary: what matters about a site, in plain words. The wording and the ranking come from
// lib/summary.js; this file only draws them.
import { h, timeAgo } from '../ui/api.js';
import { logo } from '../ui/logo.js';
import { riskScale } from '../ui/risk.js';
import { vulnOf } from '../ui/vuln.js';
import { companiesOf } from '../lib/summary.js';
import { techCategory, categoryRank } from '../lib/techdb.js';
import { CATEGORIES } from '../lib/sketchy.js';
import { formatBytes, truncate } from '../lib/util.js';

const FINDINGS = 5;   // shown before "Show n smaller findings"
const ROWS = 8;       // of the short tables on the side
const DETAILS = 20;   // items inside one finding

/**
 * @param s   result of summarize()
 * @param ui  { site, endpoints, captureOn, deepWatch, open: Set, toggle(key), openTab(tab), openEndpoint(id), openTech(name, t), action(name, button) }
 */
export function summaryView(s, ui) {
  const { site } = ui;
  const link = (label, run) => h('button', { class: 'link', onclick: run }, label);
  const more = (key, total, max, noun = 'more') => (total <= max ? null
    : h('p', {}, link(ui.open.has(key) ? 'Show fewer' : `Show ${total - max} ${noun}`, () => ui.toggle(key))));
  const cut = (key, list, max) => (ui.open.has(key) ? list : list.slice(0, max));
  const v = s.verdict;

  // ---- the answer
  const top = [h('h1', {}, v.title), riskScale(v.score), h('p', {}, v.text), nextStep(s, ui)];
  if (!s.counts.requests) return h('div', { class: 'summary' }, h('div', {}, ...top));

  // ---- what we found
  const endpoint = (id) => id && ui.endpoints.some((e) => e.id === id);
  const evidence = (f) => h('li', {}, f.title,
    f.detail && f.detail !== f.title ? h('div', { class: 'muted pre' }, f.detail) : null,
    f.evidence ? h('code', {}, truncate(String(f.evidence), 300)) : null,
    endpoint(f.endpointId) ? h('div', {}, link('Open the address', () => ui.openEndpoint(f.endpointId))) : null);
  const finding = (g) => h('details', { 'data-k': `find:${g.key}` },
    h('summary', {}, h('span', { class: 'line' }, h('span', {}, g.title), h('span', { class: `sev-${g.severity}` }, g.label))),
    h('div', { class: 'body' }, g.why ? h('p', {}, g.why) : null, g.todo ? h('p', {}, g.todo) : null,
      h('ul', {}, ...cut(`items:${g.key}`, g.items, DETAILS).map(evidence)), more(`items:${g.key}`, g.items.length, DETAILS)));
  const found = [h('h2', {}, 'What we found'),
    s.notable.length ? h('div', { class: 'rows' }, ...cut('findings', s.notable, FINDINGS).map(finding)) : h('p', { class: 'muted' }, s.lastCheck ? 'Nothing notable.' : 'Nothing yet. A check looks deeper.'),
    more('findings', s.notable.length, FINDINGS, 'smaller findings')];

  // ---- the short answers on the side
  const row = (name, text) => h('tr', {}, h('th', { scope: 'row' }, name), h('td', {}, text));
  const companies = companiesOf(site);
  const hears = [h('h2', {}, 'Who hears about your visit'),
    companies.length ? h('table', {}, ...cut('companies', companies, ROWS).map((c) => row(c.name, c.purpose || (c.tracker ? 'tracking' : 'files or services')))) : h('p', { class: 'muted' }, 'No other companies were contacted.'),
    more('companies', companies.length, ROWS)];

  const tech = Object.entries(site.tech || {}).map(([name, t]) => ({ name, t, v: vulnOf(name, t.version) }))
    .sort((a, b) => !!b.v - !!a.v || categoryRank(techCategory(a.t)) - categoryRank(techCategory(b.t)) || a.name.localeCompare(b.name));
  const src = site.techSource;
  const built = [h('h2', {}, 'Built with'),
    tech.length ? h('table', {}, ...cut('tech', tech, ROWS).map(({ name, t, v: bad }) => row([logo(name), ' ', link(name, () => ui.openTech(name, t))],
      [t.version || (bad ? '' : h('span', { class: 'muted' }, techCategory(t))), bad ? h('span', { class: 'bad' }, `${t.version ? ', ' : ''}vulnerable`) : null])))
      : h('p', { class: 'muted' }, 'Nothing recognised yet. Reload a page while recording.'),
    more('tech', tech.length, ROWS),
    h('p', { class: 'muted small' }, src ? ['Recognised with the ', h('a', { href: src.repo, target: '_blank', rel: 'noopener' }, src.name), ` rules (${src.license}). `] : 'Only the built-in rules so far. ',
      h('button', { class: 'link', onclick: (e) => ui.action('detectTech', e.currentTarget) }, 'Look again'))];

  const topic = (id) => s.topics.find((t) => t.id === id);
  const short = (title, id, label, tab) => { const t = topic(id); return [h('h2', {}, title), h('p', {}, `${t.headline}. `, t.lines.length ? link(label, () => ui.openTab(tab)) : null)]; };

  // ---- everything else, closed until asked for
  const lines = (t) => h('dl', {}, ...t.lines.flatMap((l) => [h('dt', {}, l.label), h('dd', {}, l.text || null,
    l.items ? h('ul', {}, ...l.items.map((i) => h('li', {}, endpoint(i.endpointId) ? link(i.text, () => ui.openEndpoint(i.endpointId)) : i.text, i.note ? h('span', { class: 'muted' }, ` ${i.note}`) : null)),
      l.more ? h('li', { class: 'muted' }, `and ${l.more} more`) : null) : null)]));
  const section = (key, title, note, ...body) => h('details', { 'data-k': `more:${key}` }, h('summary', {}, h('span', { class: 'line' }, h('span', {}, title), h('span', { class: 'muted' }, note))), h('div', { class: 'body' }, ...body));
  const head = (...names) => h('thead', {}, h('tr', {}, ...names.map((n) => h('th', { scope: 'col' }, n))));
  const score = site.sketchyScore;
  const hosts = Object.entries(site.hosts || {}).sort((a, b) => b[1].count - a[1].count);
  const headers = Object.entries(site.securityHeaders || {});
  const OPEN = 'access-control-allow-origin'; // not sending it is the safe default
  const missing = headers.filter(([k, x]) => !x && k !== OPEN).length;
  const sizeOf = (x) => (x.unsized ? (x.bytes ? `at least ${formatBytes(x.bytes)}` : 'not known') : formatBytes(x.bytes)); // some servers do not say
  const kinds = Object.entries(site.categories || {}).sort((a, b) => b[1] - a[1]);
  const ai = site.summary;
  const details = [h('h2', {}, 'More details'), h('div', { class: 'rows' },
    ai ? section('ai', 'About this site, by AI', '', h('p', {}, ai.overview || ''), ai.auth ? h('p', {}, h('b', {}, 'Login: '), ai.auth) : null,
      ai.features?.length ? h('table', {}, head('Feature', 'Addresses'), h('tbody', {}, ...ai.features.map((f) => h('tr', {}, h('td', {}, f.name), h('td', { class: 'url pre' }, (f.endpoints || []).join('\n')))))) : null) : null,
    score ? section('risk', 'How the risk adds up', `${score.score} of 100`,
      h('table', {}, head('Area', 'Points'), h('tbody', {}, ...Object.entries(CATEGORIES).map(([k, label]) => h('tr', {}, h('td', {}, label), h('td', {}, score.breakdown[k] || 0))))),
      h('p', { class: 'muted' }, `Each area has a maximum, so one noisy area cannot decide the result. Checked ${timeAgo(score.ts)}.`),
      ui.deepWatch ? null : h('p', { class: 'muted' }, 'Deep behaviour watch is off. It also catches canvas, WebGL and audio fingerprinting, clipboard tricks and pop-ups. You can switch it on in Settings.')) : null,
    s.info.length ? section('info', 'Good to know', String(s.info.length), ...s.info.map((g) => [h('h3', {}, g.title), g.why ? h('p', { class: 'muted' }, g.why) : null, h('ul', {}, ...cut(`items:${g.key}`, g.items, DETAILS).map(evidence)), more(`items:${g.key}`, g.items.length, DETAILS)]).flat()) : null,
    section('hidden', 'What the pages do not show', '', h('p', {}, `${topic('hidden').headline}.`), lines(topic('hidden'))),
    section('data', 'How it loads its data', '', h('p', {}, `${topic('data').headline}.`), lines(topic('data'))),
    section('hosts', 'All servers contacted', String(hosts.length),
      h('table', {}, head('Server', 'Requests', 'Size', 'Used for'), h('tbody', {}, ...cut('hosts', hosts, 60).map(([host, x]) => h('tr', {}, h('td', { class: 'url' }, host, x.thirdParty ? null : h('span', { class: 'muted' }, ' (this site)')), h('td', {}, x.count.toLocaleString()), h('td', {}, sizeOf(x)),
        h('td', {}, Object.entries(x.categories || {}).map(([c, n]) => `${c} ${n}`).join(', ')))))), more('hosts', hosts.length, 60)),
    section('kinds', 'What was loaded', `${s.counts.requests.toLocaleString()} requests`,
      h('table', {}, head('Kind', 'Requests', 'Files', 'Size'), h('tbody', {}, ...kinds.map(([c, n]) => h('tr', {}, h('td', {}, c), h('td', {}, n.toLocaleString()), h('td', {}, site.assets?.[c]?.count ?? ''), h('td', {}, site.assets?.[c] ? sizeOf(site.assets[c]) : '')))))),
    headers.length ? section('headers', 'Security headers', missing ? `${missing} missing` : 'all present',
      h('dl', {}, ...headers.flatMap(([k, x]) => [h('dt', { class: 'mono' }, k), h('dd', { class: x ? 'mono' : '' }, x || (k === OPEN ? 'not sent, which is the safe choice' : 'missing'))]))) : null)];

  return h('div', { class: 'summary' },
    h('div', {}, ...top, ...found, ...details,
      h('p', { class: 'muted small' }, 'Worked out on your device from the traffic SiteLore saw. It can miss things that did not happen while you browsed.')),
    h('aside', {}, ...hears, ...built, ...short('Kept in your browser', 'storage', 'See them', 'storage'), ...short('What changed', 'changes', 'See all changes', 'changes')));
}

function nextStep(s, ui) {
  const button = (label, name) => h('button', { class: 'primary', onclick: (e) => ui.action(name, e.currentTarget) }, label);
  if (!s.counts.requests || (s.verdict.level === 'none' && !s.counts.endpoints)) {
    return h('p', {}, ui.captureOn ? button('Open the site', 'open') : button('Record and open the site', 'captureOpen'));
  }
  if (!s.needsCheck) return null;
  return h('p', {}, button(s.lastCheck ? 'Check again' : 'Check this site', 'check'), ' ', h('span', { class: 'muted' }, s.lastCheck ? `There is new activity since the last check, ${timeAgo(s.lastCheck)}.` : 'Takes a few seconds. No AI.'));
}
