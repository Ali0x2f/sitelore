// Security: a graded report for site owners, with settings to copy.
import { h } from '../ui/api.js';

/** @param ui  see `ui` in dashboard.js */
export async function securityView(ui) { // eslint-disable-line no-unused-vars
  return h('div', {}, h('h1', {}, 'Security'));
}
