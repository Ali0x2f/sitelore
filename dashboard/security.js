// Security: what a site's headers, cookies and scripts say about its safety, with settings to copy.
// The judging happens in lib/security.js and lib/csp.js; this file only draws it.
import { h, timeAgo } from '../ui/api.js';
import { SEVERITY_LABEL } from '../lib/findings.js';
import { COMPANIES } from '../lib/companies.js';
import { policyFromTraffic } from '../lib/csp.js';
import { securityReport, wantedSettings, serverSettings, guessServer, securityMarkdown, groupBySite, SERVERS, RESULT_LABEL } from '../lib/security.js';

const REQUESTS = 10000;
const NO_TRACKERS = 'security:no-trackers'; // kept in ui.state.open, so it is forgotten with the site
let chosen = null; // the server stays selected from site to site: people run one kind

const n = (count, one, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const RESULT_CLASS = { fail: 'bad', better: 'sev-medium' };

/** @param ui  see `ui` in dashboard.js */
export async function securityView(ui) {
  const { origin, site, endpoints, open } = ui.state;
  const [storage, findings, requests, pages] = await Promise.all([ui.load('getStorage'), ui.load('getFindings'), ui.load('getRequests', { limit: REQUESTS }), ui.load('getPages')]);
  const report = securityReport({ origin, site, storage: storage?.entries, findings, requests, pages });
  const reload = 'Open the site while “Record this site” is on, or reload it there. Then come back to this page.';
  if (!report.page && !requests.length) return h('div', {}, h('h1', {}, report.title), h('p', {}, reload));

  const withTrackers = !open.has(NO_TRACKERS);
  const policy = policyFromTraffic({ origin, requests, endpoints, pages, withTrackers });
  const server = chosen || guessServer(site);
  const wanted = wantedSettings(report.checks, policy.requests ? policy.value : '');
  const settings = serverSettings(server, wanted);
  const markdown = () => securityMarkdown(report, { origin, severityLabel: SEVERITY_LABEL, settings: { label: SERVERS[server], text: settings }, policy: policy.requests && !settings.includes('Report-Only') ? policy.value : '' });

  return h('div', { class: 'security' },
    h('h1', {}, report.title),
    h('p', {}, report.visitor),
    h('p', { class: 'muted' }, report.page ? ['Headers read from ', h('span', { class: 'url' }, report.page.url), `, ${timeAgo(report.page.ts)}. `] : site.pageError ? `The page answered with an error (${site.pageError.status}), so there are no headers to judge. Open a page that works. ` : `This site was recorded before SiteLore kept these headers. ${reload} `,
      report.page && report.unseen ? `${n(report.unseen, 'check is', 'checks are')} waiting for more. ` : null),
    h('p', {}, h('button', { 'data-k': 'copy:report', onclick: () => ui.copy(markdown(), 'Report copied as Markdown') }, 'Copy report')),
    h('h2', {}, 'Checks'),
    h('div', { class: 'rows' }, ...report.checks.map(checkRow)),
    ...settingsPart(ui, { server, settings, wanted, unseen: !report.page }),
    ...policyPart(ui, { policy, withTrackers, pages, requests, site }));
}

const line = (x) => (typeof x === 'string' ? h('p', {}, x) : h('pre', {}, x.code));

function checkRow(c) {
  return h('details', { 'data-k': `check:${c.id}` },
    h('summary', {}, h('span', { class: 'line' }, h('span', {}, c.name),
      h('span', { class: RESULT_CLASS[c.result] || 'muted' }, RESULT_LABEL[c.result], c.severity ? h('span', { class: 'muted' }, `, ${SEVERITY_LABEL[c.severity].toLowerCase()}`) : null))),
    h('div', { class: 'body' }, h('p', {}, c.means),
      h('h3', {}, 'What was seen'), ...c.seen.map(line),
      c.fix.length ? [h('h3', {}, c.result === 'pass' ? 'You could also' : 'How to fix it'), ...c.fix.map(line)] : null));
}

function settingsPart(ui, { server, settings, wanted, unseen }) {
  const title = h('h2', {}, 'Settings to copy');
  if (!settings) return [title, h('p', { class: 'muted' }, unseen ? 'They appear here once the headers of a page were seen.' : 'No header is missing.')];
  const count = wanted.headers.length;
  return [title,
    h('p', {}, `${count ? `${n(count, 'header')} that ${count === 1 ? 'is' : 'are'} missing or weak` : 'What the headers give away'}, for the server you use. Read each line before you use it, and try it on a test system first.`),
    h('div', { class: 'toolbar' }, h('label', { for: 'secServer' }, 'Server'),
      h('select', { id: 'secServer', 'data-k': 'security:server', onchange: (e) => { chosen = e.target.value; ui.redraw(); } }, ...Object.entries(SERVERS).map(([k, label]) => h('option', { value: k, selected: k === server }, label))),
      h('button', { 'data-k': 'copy:settings', onclick: () => ui.copy(settings, `Settings for ${SERVERS[server]} copied`) }, 'Copy settings')),
    h('pre', { class: 'copy' }, settings)];
}

function policyPart(ui, { policy, withTrackers, pages, requests, site }) {
  const title = h('h2', {}, 'Content security policy from real traffic');
  if (!policy.requests) return [title, h('p', { class: 'muted' }, 'Use the site while recording. The hosts it loads from then become a policy here.')];
  const header = `Content-Security-Policy-Report-Only: ${policy.value}`;
  const inline = pages.filter((p) => p.security?.inlineScripts > 0).length;
  const toggle = (e) => { if (e.target.checked) ui.state.open.delete(NO_TRACKERS); else ui.state.open.add(NO_TRACKERS); ui.redraw(); };
  const company = (domain) => (Object.hasOwn(COMPANIES, domain) ? COMPANIES[domain].filter(Boolean).join(', ') : '');
  return [title,
    h('p', {}, `This policy allows what ${n(policy.requests, 'request')} on ${n(policy.pages, 'page')} loaded, and nothing else. It is a trial version: browsers report what it would block, but block nothing.`),
    h('ol', { class: 'steps' },
      h('li', {}, 'Send it with every page, on a test system first. The settings above include it when your site has no good policy yet.'),
      h('li', {}, 'Use every part of the site: log in, pay, play videos. Reports appear in the browser console (F12).'),
      h('li', {}, 'Add what is missing. When nothing is reported any more, rename the header to Content-Security-Policy.')),
    policy.trackers.length ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: withTrackers, 'data-k': 'security:trackers', onchange: toggle }), `Allow the ${n(policy.trackers.length, 'tracking host')} listed below`) : null,
    h('pre', { class: 'copy' }, `Content-Security-Policy-Report-Only:\n${policy.directives.map(([d, s]) => `  ${d} ${s.join(' ')}`).join(';\n')}`),
    h('p', {}, h('button', { 'data-k': 'copy:policy', onclick: () => ui.copy(header, 'Policy copied as one line') }, 'Copy policy')),
    policy.trackers.length ? h('details', { 'data-k': 'security:trackerlist', open: true }, h('summary', {}, `Trackers and measuring tools ${withTrackers ? 'in this policy' : 'left out'}`),
      h('table', {}, h('thead', {}, h('tr', {}, ...['Company', 'Hosts', 'Used for'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, ...groupBySite(policy.trackers).map(({ site: domain, list }) => h('tr', {}, h('td', {}, company(domain) || domain), h('td', { class: 'url' }, list.map((t) => t.host).join(', ')), h('td', { class: 'url' }, [...new Set(list.flatMap((t) => t.uses))].join(', '))))))) : null,
    h('details', { 'data-k': 'security:limits' }, h('summary', {}, 'What this policy does not know'),
      h('ul', {},
        h('li', {}, 'It only knows what happened while you browsed. Pages you did not open, and files that a blocker or Firefox’s tracking protection stopped, are missing.'),
        requests.length < (site?.requestCount || 0) ? h('li', {}, `It is based on the latest ${n(requests.length, 'request')} of ${site.requestCount.toLocaleString()}.`) : null,
        h('li', {}, inline ? `Scripts written into the page were seen on ${n(inline, 'page')}. ` : 'Scripts written into the page do not show in the traffic. ', 'The policy blocks them. Give each one a nonce: a random value that is new for every response, both in the header (\'nonce-…\') and in the script tag (nonce="…"). The same goes for styles written into the page.'),
        h('li', {}, 'Images and fonts written into the page as data: or blob: addresses cannot be seen either. If they are reported, add data: or blob: to img-src or font-src, never to script-src.'),
        h('li', {}, 'Some code cannot run under this policy, and a nonce does not help: attributes such as onclick="…" and style="…", eval and new Function, and WebAssembly. Workers started from blob: addresses need blob: in worker-src. Move such code to files where you can. The trial version reports every case first.'),
        h('li', {}, 'frame-ancestors \'self\' stops other sites from showing your pages. If a partner does that, add their address.'),
        policy.skipped.length ? h('li', {}, 'These hosts cannot be written in a policy and were left out: ', h('span', { class: 'url' }, policy.skipped.slice(0, 10).join(', ')), '.') : null))];
}
