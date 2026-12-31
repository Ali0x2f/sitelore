// Speed: why the site is slow and what to do about it. The rules and the wording are in lib/speed.js;
// this file only draws them.
import { h } from '../ui/api.js';
import { advice, defaultLoad, headline, pageLoads, plural, readRows, shortAddress, sizes, sizeText, slowest, speedMarkdown, timeText, visitorTip } from '../lib/speed.js';
import { truncate } from '../lib/util.js';

const LIMIT = 4000;   // newest requests looked at
const BARS = 80;      // rows of the waterfall before "Show the others"
const EVIDENCE = 20;  // rows of evidence under one suggestion
const SLOWEST = 10;
const LOADS = 100;    // in the menu

let picked = {};      // the load chosen in the menu: { origin, id }

/** @param ui  see `ui` in dashboard.js */
export async function speedView(ui) {
  const { origin, open } = ui.state;
  const [raw, pages] = await Promise.all([ui.load('getRequests', { limit: LIMIT }), ui.load('getPages')]);
  const rows = readRows(raw, pages);
  const loads = pageLoads(rows, { pages, limit: LIMIT });
  const load = (picked.origin === origin && loads.find((l) => l.id === picked.id)) || defaultLoad(loads);
  const endpoints = new Map(ui.state.endpoints.map((e) => [e.id, e]));

  const link = (label, run, k) => h('button', { class: 'link', 'data-k': k, onclick: run }, label);
  const more = (key, total, max, noun) => (total <= max ? null
    : h('p', {}, link(open.has(key) ? 'Show fewer' : `Show the other ${(total - max).toLocaleString()}${noun ? ` ${noun}` : ''}`, () => { if (!open.delete(key)) open.add(key); ui.redraw(); }, `more:${key}`)));
  const cut = (key, list, max) => (open.has(key) ? list : list.slice(0, max));
  const head = (names) => h('thead', {}, h('tr', {}, ...names.map((n) => h('th', { scope: 'col' }, n))));
  /** The address of a request; it opens the details when SiteLore keeps some about it. */
  const address = (r, label = shortAddress(r.url, origin)) => (endpoints.has(r.endpointId)
    ? h('button', { class: 'link mono', title: 'Show the details', onclick: () => ui.openEndpoint(endpoints.get(r.endpointId)) }, label) : h('span', { class: 'mono' }, label));

  const slow = slowest(rows, ui.state.endpoints);
  const everything = rows.length ? recorded() : [];
  const again = link('Look for newer page loads', () => ui.refresh(), 'speed:refresh');
  if (!load) {
    return h('div', { class: 'speed' }, h('h1', {}, 'No page load recorded yet'),
      h('p', {}, ui.state.captureOn || ui.state.captureAll ? 'Reload a page of this site and wait until it is ready. Then look here again.' : 'Switch on recording at the top, reload a page of this site and wait until it is ready.'),
      h('p', {}, again), ...everything);
  }

  const tips = advice(load, rows);
  return h('div', { class: 'speed' }, h('h1', {}, headline(load)), h('p', {}, facts()), toolbar(),
    h('h2', {}, 'What would help'),
    tips.length ? h('div', { class: 'rows' }, ...tips.map(tip)) : h('p', {}, 'Nothing stands out in this load.'),
    visitor(), ...waterfall(), ...everything);

  function facts() {
    const same = loads.filter((l) => l.complete && l.url === load.url);
    const times = same.map((l) => l.took);
    const low = timeText(Math.min(...times));
    const high = timeText(Math.max(...times));
    const top = sizes([], load).kinds[0];
    return [
      top?.bytes > load.bytes / 3 ? `The largest part is ${KIND_IN_TEXT[top.name] || top.name.toLowerCase()}, ${sizeText(top.bytes)}.` : '',
      load.cached ? `${plural(load.cached, 'request was', 'requests were')} answered from the copy the browser keeps, so a first visit loads more.` : '',
      load.unknown ? `The size of ${plural(load.unknown, 'answer')} is not known.` : '',
      same.length > 1 ? `The ${same.length} recorded loads of this page took ${low === high ? `about ${low}` : `between ${low} and ${high}`}.` : '',
      load.complete ? '' : load.interrupted ? 'You left this page before it had finished.' : 'This load may still be going on.',
    ].filter(Boolean).join(' ');
  }

  function toolbar() {
    const shown = loads.slice(0, LOADS);
    if (!shown.includes(load)) shown.push(load);
    const today = new Date().toDateString();
    const when = (t) => { const d = new Date(t); return `${d.toDateString() === today ? '' : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, `}${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`; };
    const select = h('select', { id: 'speedLoad', 'data-k': 'speed:load', onchange: (e) => { picked = { origin, id: e.target.value }; ui.redraw(); } },
      ...shown.map((l) => h('option', { value: l.id, selected: l === load }, `${l.title || l.path}, ${when(l.start)}${l.interrupted ? ' (left early)' : l.complete ? '' : ' (not finished)'}`)));
    return h('div', { class: 'toolbar' }, h('label', { for: 'speedLoad' }, 'Page load'), select,
      h('button', { 'data-k': 'speed:copy', onclick: () => ui.copy(speedMarkdown({ load, tips, slow }), 'Findings copied') }, 'Copy as text'), again);
  }

  function tip(a) {
    const key = `items:${a.id}`;
    return h('details', { 'data-k': `speed:${a.id}` },
      h('summary', {}, h('span', { class: 'line' }, h('span', {}, a.title), h('span', { class: 'muted' }, a.saving))),
      h('div', { class: 'body' }, h('p', {}, a.why), h('p', {}, h('b', {}, 'For the developer: '), a.todo),
        h('table', { class: 'numbers' }, head(['Address', ...a.head]), h('tbody', {}, ...cut(key, a.items, EVIDENCE).map(({ row, cells }) => h('tr', {}, h('td', { class: 'where' }, address(row)), ...cells.map((c) => h('td', { class: c.length > 14 ? 'long' : '' }, c)))))),
        more(key, a.items.length, EVIDENCE)));
  }

  function visitor() {
    const text = visitorTip(load);
    return text || load.blocked ? h('p', {}, h('b', {}, 'As a visitor: '), text, text && load.blocked ? ' ' : '',
      load.blocked ? `${plural(load.blocked, 'request was', 'requests were')} stopped before being sent and ${load.blocked === 1 ? 'is' : 'are'} not counted here.` : '') : null;
  }

  function waterfall() {
    const total = Math.max(load.took, 1);
    const at = (t) => Math.min(100, Math.max(0, ((t - load.start) / total) * 100));
    const ticks = axis(total);
    const grid = () => ticks.slice(1).map((t) => place(h('i', { class: 'grid' }), at(load.start + t)));
    const row = (r) => {
      const ep = endpoints.get(r.endpointId);
      const failed = r.error ? !r.cancelled : r.status >= 400;
      const from = at(r.start);
      const to = r.open && r.took == null ? 100 : at(r.end);
      const wait = r.wait != null && r.took ? Math.min(1, r.wait / r.took) : 0;
      const bar = place(h('i', { class: `bar${failed ? ' failed' : ''}` }, wait && !failed ? place(h('i', { class: 'wait' }), 0, wait * 100) : null), from, to - from);
      const u = shortAddress(r.url, origin, 300);
      const label = truncate(nameOf(r, u, ep), 60);
      const kind = `${r.kind}${r.thirdParty ? `, ${r.host}` : ''}${failed ? `, ${r.error || `error ${r.status}`}` : r.cancelled ? ', cancelled' : ''}`;
      const tr = h('tr', { class: ep ? 'click' : '', title: u },
        h('th', { scope: 'row' }, ep ? h('button', { class: 'link' }, label) : label, h('span', { class: failed ? 'bad' : 'muted' }, kind)),
        h('td', {}, r.cached ? 'cached' : r.hop || r.bytes == null ? '' : sizeText(r.bytes)), h('td', {}, `${((r.start - load.start) / 1000).toFixed(2)} s`),
        h('td', {}, r.took == null ? (r.stream ? 'stays open' : '') : timeText(r.took)),
        h('td', { class: 'time', 'aria-hidden': 'true' }, h('div', {}, ...grid(), bar)));
      // the button inside is what the keyboard uses; its click arrives here too
      if (ep) tr.addEventListener('click', () => ui.openEndpoint(ep));
      return tr;
    };
    const count = load.later.length;
    return [h('h2', {}, 'What loaded when'),
      h('p', { class: 'muted' }, 'Each line is one request. The first part of its bar is waiting for the answer, the second is receiving it.'),
      h('table', { class: 'waterfall' }, h('thead', {}, h('tr', {}, ...['Request', 'Size', 'Start', 'Took'].map((n) => h('th', { scope: 'col' }, n)),
        h('td', { class: 'time', 'aria-hidden': 'true' }, h('div', {}, ...ticks.map((t) => place(h('span', { class: at(load.start + t) > 90 ? 'last' : '' }, t ? timeText(t).replace('.0 s', ' s') : '0'), at(load.start + t))))))),
      h('tbody', {}, ...cut('waterfall', load.rows, BARS).map(row))),
      more('waterfall', load.rows.length, BARS),
      h('p', { class: 'muted small' }, `Loading counts as finished when nothing is under way and nothing new starts for one second. Live connections, signals and repeated calls do not keep it going. ${count ? `${plural(count, 'later request')} of this page, for example from clicking around, ${count === 1 ? 'is' : 'are'} left out. ` : ''}`,
        load.approximate ? 'This load was recorded by an older version of SiteLore, so the times are approximate and some advice is missing.' : 'Times and sizes are from your browser and your connection. Others can see different ones.')];
  }

  function recorded() {
    const { kinds, companies } = sizes(rows, load, `This site (${ui.nameOf(origin)})`);
    const range = raw.length >= LIMIT ? `the last ${LIMIT.toLocaleString()} requests` : `all ${plural(rows.length, 'recorded request')}`;
    const bytes = (n, count) => (count ? (n ? sizeText(n) : '0 B') : '');
    const table = (key, first, list) => [h('table', { class: 'numbers' }, head(load ? [first, 'This load', 'Requests', 'Everything', 'Requests'] : [first, 'Everything', 'Requests']),
      h('tbody', {}, ...cut(key, list, SLOWEST).map((x) => h('tr', {}, h('th', { scope: 'row' }, x.name), ...(load ? [h('td', {}, bytes(x.bytes, x.count)), h('td', {}, x.count ? x.count.toLocaleString() : '')] : []),
        h('td', {}, bytes(x.allBytes, x.allCount)), h('td', {}, x.allCount.toLocaleString()))))), more(key, list.length, SLOWEST)];
    return [h('h2', {}, 'Slowest addresses'), h('p', { class: 'muted' }, `From ${range}, counting addresses that answered at least 3 times while you browsed.`),
      slow.length ? h('table', { class: 'numbers' }, head(['Address', 'Median', '95th percentile', 'Answers']), h('tbody', {}, ...cut('slowest', slow, SLOWEST).map((s) => h('tr', {},
        h('td', { class: 'where' }, address(s.row, s.address ? `${s.method} ${s.address}` : undefined), ' ', h('span', { class: 'muted' }, s.kind)), h('td', {}, timeText(s.median)), h('td', {}, timeText(s.p95)), h('td', {}, s.count.toLocaleString())))))
        : h('p', {}, 'No address has answered 3 times yet.'),
      more('slowest', slow.length, SLOWEST),
      h('h2', {}, 'Size by kind'), ...table('kinds', 'Kind', kinds),
      h('h2', {}, 'Size by company'), ...table('companies', 'Who sent it', companies),
      h('p', { class: 'muted small' }, 'Answers that came from the browser’s own copy count as a request, with no size.')];
  }
}

const KIND_IN_TEXT = { Image: 'images', Script: 'scripts', Font: 'fonts', 'Style sheet': 'style sheets', Data: 'data', Page: 'the page itself', 'Embedded page': 'embedded pages', Tracker: 'trackers' };

/** What a request is called in the waterfall: the file, or enough of the path to tell calls apart. */
function nameOf(r, address, ep) {
  if (r.main) return address;
  const parts = address.split('?')[0].split('/').filter(Boolean);
  const last = parts.pop() || address;
  const operation = r.category === 'graphql' && /#(.+)$/.exec(ep?.template || '')?.[1];
  if (operation) return `${last} ${operation}`;
  return /\.\w{2,5}$/.test(last) || !parts.length ? last : `${parts.pop()}/${last}`;
}

/** Put a bar or a mark on the time axis, in percent. */
function place(el, left, width) {
  el.style.left = `${left}%`;
  if (width != null) el.style.width = `${width}%`;
  return el;
}

/** Round times for the axis: 3 to 5 of them. */
function axis(total) {
  const step = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 15000, 20000].find((s) => total / s <= 4) || 30000;
  return Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step);
}
