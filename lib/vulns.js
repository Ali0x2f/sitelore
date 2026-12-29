// Known vulnerabilities of a detected version, from the open-source Retire.js database (Apache-2.0).
// It covers JavaScript libraries. Pure functions, no browser APIs.
import { hash, truncate } from './util.js';

export const VULN_SOURCE = {
  name: 'Retire.js', license: 'Apache-2.0', repo: 'https://github.com/RetireJS/retire.js',
  url: 'https://raw.githubusercontent.com/RetireJS/retire.js/master/repository/jsrepository-v5.json',
};

// technology name in the webappanalyzer rules -> Retire.js libraries
export const LIBRARIES = {
  jQuery: ['jquery'], 'jQuery Migrate': ['jquery-migrate'], 'jQuery Mobile': ['jquery-mobile'],
  'jQuery UI': ['jquery-ui', 'jquery-ui-dialog', 'jquery-ui-autocomplete', 'jquery-ui-tooltip'],
  DataTables: ['jquery.datatables'], jPlayer: ['jPlayer'], 'Knockout.js': ['knockout'], TinyMCE: ['tinyMCE'], YUI: ['YUI'],
  Prototype: ['prototypejs'], 'Ember.js': ['ember'], Dojo: ['dojo'], AngularJS: ['angularjs'], Angular: ['@angular/core'],
  'Backbone.js': ['backbone.js'], Mustache: ['mustache.js'], Handlebars: ['handlebars'], Plupload: ['plupload'],
  React: ['react', 'react-dom'], Flowplayer: ['flowplayer'], 'Moment.js': ['moment.js'], 'Underscore.js': ['underscore.js'],
  Bootstrap: ['bootstrap'], 'Vue.js': ['vue'], ExtJS: ['ExtJS'], Svelte: ['svelte'], Axios: ['axios'], JSZip: ['jszip'],
  'Next.js': ['nextjs'], 'Chart.js': ['chart.js'], 'Froala Editor': ['froala'], Pendo: ['pendo'], Highcharts: ['highcharts'],
  Select2: ['select2'], 'C3.js': ['c3'], Lodash: ['lodash'], MathJax: ['mathjax'], 'PDF.js': ['pdf.js'], 'Three.js': ['threejs'],
  'Highlight.js': ['highlightjs'], Marked: ['marked'], 'Alpine.js': ['alpinejs'], ECharts: ['echarts'], D3: ['d3'],
  VideoJS: ['video.js'], Quill: ['quill'], Swiper: ['swiper'], MooTools: ['mootools'], GSAP: ['gsap'], Preact: ['preact'],
};

const SEVERITY = ['low', 'medium', 'high', 'critical'];
/**
 * Findings for libraries with known vulnerabilities, one per library.
 * @param tech   site.tech: { name: { version, reported } }
 * @param vulns  result of the background lookup: { "name version": { severity, fixed, list } }
 */
export function vulnFindings(origin, tech = {}, vulns = {}) {
  return Object.entries(tech).filter(([name, t]) => vulns[`${name} ${t.version}`]).map(([name, t]) => {
    const { severity, fixed, list } = vulns[`${name} ${t.version}`];
    const n = list.length;
    return {
      id: 'f' + hash(`${origin}|sketchy|vulnerable-library|${name}`), origin, source: 'sketchy', type: 'sketchy:vulnerable-library', category: 'libraries', ts: Date.now(),
      severity: severity === 'critical' ? 'high' : severity,
      title: `${name} ${t.version}: ${n} known ${n === 1 ? 'vulnerability' : 'vulnerabilities'}, ${fixed ? `fixed in ${fixed}` : 'no fix in this release line'}`,
      detail: `The worst is rated ${severity}. Whether this site is affected depends on how it uses the library.${t.reported === false ? ' The version was read from a script address, so it may be wrong.' : ''}`,
      evidence: list.flatMap((v) => v.ids.slice(0, 1)).slice(0, 6).join(', '),
      vuln: { name, version: t.version, severity, fixed, count: n, list: list.slice(0, 10) },
    };
  });
}

export const severityRank = (s) => SEVERITY.indexOf(s);
const PRE = /^(\d+(?:\.\d+)+)[-.]?(alpha|beta|canary|next|preview|pre|rc|b(?=\d))[-.]?([\d.]*)/i;

/** "3.0.0-rc.1" -> { nums: [3,0,0], pre: ['rc', 1] }. Null when it does not look like a version. */
export function parseVersion(str) {
  const s = String(str ?? '').trim().replace(/^v/i, '');
  const p = PRE.exec(s);
  const m = p || /^(\d+(?:\.\d+)*)(?=$|[\s+-])/.exec(s);
  if (!m) return null;
  const nums = m[1].split('.').map(Number);
  return { nums, pre: p ? [p[2].toLowerCase(), ...p[3].split('.').filter(Boolean).map(Number)] : null };
}

/** <0, 0 or >0. `fill` stands in for the parts version a leaves out (0, or Infinity for "any"). */
function compare(a, b, fill = 0) {
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length, 3); i++) {
    const x = a.nums[i] ?? fill;
    const y = b.nums[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (!a.pre || !b.pre) return (a.pre ? 0 : 1) - (b.pre ? 0 : 1); // 3.0.0-rc.1 comes before 3.0.0
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i] ?? -1;
    const y = b.pre[i] ?? -1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** True only if every release the version can stand for is affected: "3" could be 3.7, so "below 3.5" is not enough. */
function affects(v, from, below) {
  const upper = v.nums.length < 3 && !v.pre ? Infinity : 0;
  return (!from || compare(v, from) >= 0) && compare(v, below, upper) < 0;
}

/** Keep only what is needed from the downloaded file: { library: [{ from, below, severity, ids, summary, url }] }. */
export function compactVulns(raw) {
  const out = {};
  for (const lib of new Set(Object.values(LIBRARIES).flat())) {
    const list = Array.isArray(raw?.[lib]?.vulnerabilities) ? raw[lib].vulnerabilities : [];
    out[lib] = list.filter((v) => parseVersion(v.below) && (v.atOrAbove == null || parseVersion(v.atOrAbove))).map((v) => {
      const id = v.identifiers || {};
      const ids = [...(Array.isArray(id.CVE) ? id.CVE : []), ...(id.githubID ? [id.githubID] : [])].map(String);
      return {
        from: v.atOrAbove ?? null, below: v.below, severity: SEVERITY.includes(v.severity) ? v.severity : 'medium',
        ids, summary: truncate(String(id.summary || '').trim(), 300),
        url: (Array.isArray(v.info) ? v.info : []).find((u) => /^https:\/\//.test(u)) || null,
      };
    });
  }
  return out;
}

/** { severity, fixed, list } for a technology and version, or null when nothing is known. fixed is '' when there is no fix. */
export function findVulns(db, name, version) {
  const v = parseVersion(version);
  const libs = Object.hasOwn(LIBRARIES, name) ? LIBRARIES[name] : null;
  if (!v || !libs) return null;
  const rules = libs.flatMap((l) => db?.[l] || []).map((r) => ({ r, from: r.from == null ? null : parseVersion(r.from), below: parseVersion(r.below) }));
  const hits = rules.filter((x) => affects(v, x.from, x.below));
  if (!hits.length) return null;
  // the first version with every known problem fixed: a fix release can itself be affected by a later report
  let fixed = v;
  let label = '';
  for (let hit = hits[0]; hit; hit = rules.find((x) => affects(fixed, x.from, x.below))) {
    fixed = { nums: [...hit.below.nums, 0, 0].slice(0, Math.max(3, hit.below.nums.length)), pre: hit.below.pre };
    label = hit.below.nums.some((n) => n >= 999) ? '' : hit.r.below; // 3.999.999 stands for "no fix in 3.x"
    if (!label) break;
  }
  const seen = new Set();
  const list = hits.map((x) => x.r).filter((r) => { const k = r.ids[0] || r.summary; return !seen.has(k) && seen.add(k); })
    .sort((a, b) => SEVERITY.indexOf(b.severity) - SEVERITY.indexOf(a.severity));
  return { severity: list[0].severity, fixed: label, list };
}
