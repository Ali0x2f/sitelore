// Speed: why the site is slow and what to do about it.
import { h } from '../ui/api.js';

/** @param ui  see `ui` in dashboard.js */
export async function speedView(ui) { // eslint-disable-line no-unused-vars
  return h('div', {}, h('h1', {}, 'Speed'));
}
