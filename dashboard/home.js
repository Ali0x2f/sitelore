// Your sites: every recorded site at a glance, and the companies that meet you on several of them.
import { h } from '../ui/api.js';

/** @param ui  see `ui` in dashboard.js */
export async function homeView(ui) { // eslint-disable-line no-unused-vars
  return h('div', {}, h('h1', {}, 'Your sites'));
}
