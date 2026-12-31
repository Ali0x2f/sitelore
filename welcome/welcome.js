import { send } from '../ui/api.js';

const $ = (id) => document.getElementById(id);
const settings = await send('getSettings');
$('blockAll').checked = settings.blockAll;
$('notify').checked = settings.vulnNotify !== 'never';

const save = async (patch) => {
  try { await send('saveSettings', { patch }); $('saved').textContent = 'Saved'; } catch (e) { $('saved').textContent = `⚠ Not saved: ${e.message}`; }
};
$('blockAll').onchange = (e) => save({ blockAll: e.target.checked });
$('notify').onchange = (e) => save({ vulnNotify: e.target.checked ? 'high' : 'never' });
