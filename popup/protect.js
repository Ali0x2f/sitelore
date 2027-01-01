// The popup's protection part: who tracks this page, a switch to block them, and "clear my data".
import { send, h, fill } from '../ui/api.js';
import { listOf } from '../lib/summary.js';

const EVERY = 1000;
const companies = (n) => `${n} ${n === 1 ? 'company' : 'companies'}`;

/** The answer in one sentence. */
function headline(r, trackers) {
  if (!r.seen) return 'Not known yet who tracks this page';
  if (r.trackers) return r.on && r.blocked ? `${companies(r.trackers)} still ${r.trackers === 1 ? 'tracks' : 'track'} you on this page` : `${companies(r.trackers)} ${r.trackers === 1 ? 'tracks' : 'track'} you on this page`;
  if (trackers.length) return `${companies(trackers.length)} tried to track you on this page`;
  return r.partial ? 'No trackers seen since SiteLore started' : 'No trackers seen on this page';
}

const row = (c, on) => h('li', {}, h('span', {}, c.name, c.purpose ? h('span', { class: 'muted' }, ` ${c.purpose}`) : null),
  h('span', { class: 'muted' }, !on && !c.blocked ? `${c.requests} ${c.requests === 1 ? 'request' : 'requests'}` : c.tracking ? 'not blocked' : c.blocked ? 'blocked' : ''));

/** Draws into `el`. `ctx` is { origin, tab, flash(text), failed(error), stillHere() }. Works on any page, recorded or not. */
export async function renderProtect(el, ctx) {
  const { origin, tab, failed, stillHere = async () => true } = ctx;
  const where = { origin, tabId: tab.id };
  const title = h('h2', {});
  const summary = h('summary', {});
  const list = h('div', {});
  const who = h('details', {}, summary, list);
  const box = h('input', { type: 'checkbox', id: 'blockTrackers' });
  const hint = h('p', { class: 'muted' });
  const count = h('span', {});
  const reloadBtn = h('button', { onclick: () => reload().catch(failed) }, 'Reload');
  const state = h('p', { class: 'state', role: 'status' }, count, reloadBtn);
  const data = h('div', { class: 'data' });
  fill(el, title, who, h('label', { for: 'blockTrackers' }, box, 'Block trackers on this site'), hint, state, data);

  let last = '';
  async function update() {
    const r = await send('getProtection', where);
    const now = JSON.stringify(r);
    if (now === last) return; // nothing moves under the pointer without a reason
    last = now;
    const trackers = r.companies.filter((c) => c.tracker);
    const others = r.companies.filter((c) => !c.tracker);
    title.textContent = headline(r, trackers);
    who.hidden = !r.companies.length;
    // the sentence above counts those that got through, so they are the ones to name
    const told = trackers.filter((c) => c.tracking);
    const held = trackers.length - told.length;
    summary.textContent = told.length && held ? `${listOf(told.map((c) => c.name), 3)}, ${held} blocked` : trackers.length ? listOf(trackers.map((c) => c.name), 3) : `${companies(others.length)} contacted for other reasons`;
    fill(list,
      trackers.length ? h('ul', {}, ...[...told, ...trackers.filter((c) => !c.tracking)].map((c) => row(c, r.on))) : null,
      r.on && r.trackers ? h('p', { class: 'muted' }, 'Some are not blocked, because pages often need them: sign-in, chat, error reports.') : null,
      others.length && trackers.length ? h('p', { class: 'muted' }, 'Also contacted, not known for tracking:') : null,
      others.length ? h('ul', {}, ...others.map((c) => row(c, false))) : null);
    box.checked = r.on;
    box.disabled = !!tab.incognito;
    hint.textContent = tab.incognito ? 'Cannot be changed in a private window: SiteLore would have to save the address.'
      : r.on ? `If something stops working here, switch this off.${r.everywhere ? ' Blocking is on for every site in Settings.' : ''}` : '';
    hint.hidden = !hint.textContent;
    const stopped = r.stopped ? `${r.stopped} more did not get through anyway: Firefox, another add-on or your network stopped ${r.stopped === 1 ? 'it' : 'them'}.` : '';
    // "takes effect" only when it would change something: a page without trackers needs no reload
    const pending = r.reload && (r.on ? r.trackers : r.blocked);
    count.textContent = !r.seen ? 'Reload the page to find out.'
      : pending ? (r.on ? 'Reload the page to block them from the start.' : 'Reload the page to load what was blocked.')
        : r.blocked ? [`Blocked ${r.blocked} ${r.blocked === 1 ? 'request' : 'requests'} on this page.`, stopped].filter(Boolean).join(' ')
          : r.stopped ? `${r.stopped} tracking ${r.stopped === 1 ? 'request' : 'requests'} did not get through: Firefox, another add-on or your network stopped ${r.stopped === 1 ? 'it' : 'them'}.` : '';
    reloadBtn.hidden = r.seen && !pending;
    state.hidden = !count.textContent;
  }
  const reload = async () => { await browser.tabs.reload(tab.id); await update(); };

  box.addEventListener('change', async () => {
    const on = box.checked;
    if (!(await stillHere())) return;
    try { await send('setBlocking', { ...where, on }); } catch (e) { box.checked = !on; failed(e); }
    last = '';
    update().catch(failed);
  });

  // ---------------------------------------------------------------- what the site stored
  const link = () => h('button', { class: 'link', id: 'clearData', onclick: () => ask().catch((e) => { offer(); failed(e); }) }, 'Delete what this site stored');
  const offer = (...before) => fill(data, ...before, link());
  async function ask() {
    if (!(await stillHere())) return;
    data.querySelector('button').disabled = true;
    const n = await send('siteDataCount', where);
    if (!n.text) {
      offer(h('p', { role: 'status' }, n.kept ? `No cookies or saved items here. The site keeps ${n.kept === 1 ? 'a database or cache' : `${n.kept} databases or caches`}, which SiteLore does not delete.` : 'This site has stored nothing here.'));
      data.querySelector('button').focus();
      return;
    }
    const no = h('button', { onclick: () => { offer(); data.querySelector('button').focus(); } }, 'Cancel');
    const yes = h('button', { id: 'clearYes', class: 'danger', onclick: async () => {
      if (!(await stillHere())) return;
      yes.disabled = no.disabled = true;
      try {
        const { message } = await send('clearSiteData', where);
        const again = h('button', { onclick: () => reload().then(() => offer()).catch(failed) }, 'Reload the page');
        fill(data, h('p', { role: 'status' }, message), again);
        again.focus();
      } catch (e) { offer(); failed(e); }
    } }, 'Yes, delete');
    fill(data, h('p', { role: 'status' }, `Delete ${n.text}?${n.login ? ' If you are signed in here, you will be signed out.' : ''}`), h('div', { class: 'answers' }, yes, no));
    no.focus(); // the harmless answer
  }
  offer();

  await update();
  el.hidden = false;
  const timer = setInterval(() => { if (el.isConnected) update().catch(() => {}); else clearInterval(timer); }, EVERY);
}
