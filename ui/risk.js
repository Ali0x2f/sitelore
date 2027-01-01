// The risk of a site as a small scale, used by the popup and the dashboard.
import { h } from './api.js';
import { LEVEL_FROM } from '../lib/sketchy.js';

const LOOK = ['ok', 'note', 'warn', 'bad'];
const FROM = Object.values(LEVEL_FROM);

/** Four steps with the reached ones filled. The number is written next to it, so colour is never the only sign. */
export function riskScale(score) {
  if (score == null) return null;
  const level = FROM.findLastIndex((from) => score >= from);
  return h('div', { class: 'risk' },
    h('span', { class: `scale ${LOOK[level]}`, 'aria-hidden': 'true' }, ...LOOK.map((_, i) => h('i', { class: i <= level ? 'on' : '' }))),
    h('span', {}, h('b', {}, `Risk ${score}`), h('span', { class: 'muted' }, ' of 100')));
}
