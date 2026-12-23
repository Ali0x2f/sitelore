// The Simple view: one page that says what matters about a site, in plain words. All wording and
// ranking comes from lib/summary.js; this file only draws it.
import { h, timeAgo } from '../ui/api.js';

const LEVEL_MARK = { ok: '✓', note: 'i', warn: '!', bad: '!', none: '?' };
const SHOWN = 5;

/**
 * @param s   result of summarize()
 * @param ui  { captureOn, showAll, onShowAll, openTab(tab), openEndpoint(id), action(name, button) }
 */
export function simpleView(s, ui) {
  const v = s.verdict;
  const button = (label, name, attrs = {}) => h('button', { ...attrs, onclick: (e) => ui.action(name, e.currentTarget) }, label);

  // ---- 1. the answer
  const verdict = h('section', { class: `verdict v-${v.level}` },
    h('div', { class: 'mark', 'aria-hidden': 'true' }, h('span', {}, LEVEL_MARK[v.level])),
    h('div', { class: 'verdict-text' }, h('h2', {}, v.title), h('p', {}, v.text),
      s.ai ? h('p', { class: 'about' }, h('b', {}, 'About this site: '), s.ai) : null,
      nextStep(s, ui, button)),
    v.score != null ? h('button', { class: 'score', title: 'See how the risk score is made up', onclick: () => ui.openTab('sketchy') }, h('b', {}, v.score), h('small', {}, 'risk of 100')) : null);

  // ---- 2. what stands out
  const list = ui.showAll ? s.notable : s.notable.slice(0, SHOWN);
  const finding = (g) => h('details', { class: 'find', 'data-k': `find:${g.key}` },
    h('summary', {}, h('span', { class: `sev-dot sev-${g.severity}`, 'aria-hidden': 'true' }), h('span', { class: 'find-title' }, g.title), h('span', { class: `find-sev sev-${g.severity}` }, g.label)),
    h('div', { class: 'find-body' },
      g.why ? h('p', {}, g.why) : null,
      g.todo ? h('p', {}, h('b', {}, 'What you can do: '), g.todo) : null,
      h('ul', {}, ...g.examples.slice(0, 5).map((x) => h('li', {}, x.endpointId ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); ui.openEndpoint(x.endpointId); } }, x.title) : x.title))),
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); ui.openTab(g.tab); } }, g.count > 5 ? `See all ${g.count} in Expert view` : 'See the details in Expert view')));
  const stands = s.counts.requests ? h('section', {},
    h('h2', { class: 'sec' }, 'What stands out'),
    s.notable.length ? h('div', { class: 'finds' }, ...list.map(finding)) : h('p', { class: 'muted' }, s.lastCheck ? 'Nothing notable found.' : 'Nothing yet. A full check looks deeper.'),
    s.notable.length > SHOWN ? h('button', { class: 'link', onclick: ui.onShowAll }, ui.showAll ? 'Show fewer' : `Show ${s.notable.length - SHOWN} more`) : null) : null;

  // ---- 3. the questions people ask
  const line = (l) => [h('dt', { class: l.flag ? 'flag' : '' }, l.label), h('dd', {}, l.text || null,
    l.items ? h('ul', {}, ...l.items.map((i) => h('li', {}, i.endpointId ? h('a', { href: '#', class: 'mono', onclick: (e) => { e.preventDefault(); ui.openEndpoint(i.endpointId); } }, i.text) : i.text, i.note ? h('span', { class: 'muted' }, ` ${i.note}`) : null)), l.more ? h('li', { class: 'muted' }, `and ${l.more} more`) : null) : null)];
  const topic = (t) => h('details', { class: 'topic', 'data-k': `topic:${t.id}` },
    h('summary', {}, h('span', { class: 'topic-q' }, t.title), h('span', { class: `topic-a t-${t.status}` }, t.headline, t.id === 'changes' && t.ts ? h('span', { class: 'muted' }, ` · ${timeAgo(t.ts)}`) : null)),
    h('div', { class: 'topic-body' }, t.lines.length ? h('dl', {}, ...t.lines.flatMap(line)) : h('p', { class: 'muted' }, 'No more to show here yet.'),
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); ui.openTab(t.tab); } }, 'Open in Expert view')));
  const topics = s.counts.requests ? h('section', {}, h('h2', { class: 'sec' }, 'About this site'), h('div', { class: 'topics' }, ...s.topics.map(topic))) : null;

  return h('div', { class: 'simple' }, verdict, stands, topics,
    h('p', { class: 'muted foot' }, 'All of this was worked out on your device from traffic SiteLore saw. It can miss things that did not happen while you browsed.'));
}

function nextStep(s, ui, button) {
  if (!s.counts.requests || (s.verdict.level === 'none' && !s.counts.endpoints)) {
    return h('div', { class: 'next' }, ui.captureOn ? h('span', {}, 'Capture is on. Open the site, or reload it if it is already open.') : null,
      ui.captureOn ? button('Open the site', 'open', { class: 'primary' }) : button('Turn on capture and open the site', 'captureOpen', { class: 'primary' }));
  }
  if (s.needsCheck) return h('div', { class: 'next' }, button(s.lastCheck ? 'Check again' : 'Run a full check', 'check', { class: 'primary' }), h('span', { class: 'muted' }, s.lastCheck ? `New activity since the last check, ${timeAgo(s.lastCheck)}` : 'Takes a few seconds, stays on your device'));
  return h('div', { class: 'next' }, button('Save this summary', 'summary'), h('span', { class: 'muted' }, `Last full check ${timeAgo(s.lastCheck)}`));
}
