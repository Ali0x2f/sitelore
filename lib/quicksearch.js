// Ranking for the quick search. Predictable on purpose: a better kind of match always wins, whatever
// it is a match for, and equal matches keep the order they were given in.
const EXACT = 0; const PREFIX = 1; const WORD = 2; const CONTAINS = 3; const ELSEWHERE = 4; const LETTERS = 6;

/** Does a word begin at i? After anything that is not a letter or digit, and at a capital: getUser. */
function wordAt(text, i) {
  const before = text[i - 1];
  return !/[\p{L}\p{N}]/u.test(before) || (/\p{Ll}/u.test(before) && /\p{Lu}/u.test(text[i])) || (/\D/.test(before) !== /\D/.test(text[i]));
}

function placeOf(term, text) {
  const lower = text.toLowerCase();
  const first = lower.indexOf(term);
  if (first < 0) return null;
  if (first === 0) return lower.length === term.length ? EXACT : PREFIX;
  for (let i = first; i >= 0; i = lower.indexOf(term, i + 1)) if (wordAt(text, i)) return WORD;
  return CONTAINS;
}

/** All letters in this order, the first one at the start of a word: "crtit" finds "cart items". */
function lettersIn(term, text) {
  const lower = text.toLowerCase();
  for (let start = lower.indexOf(term[0]); start >= 0; start = lower.indexOf(term[0], start + 1)) {
    if (start > 0 && !wordAt(text, start)) continue;
    let at = start;
    for (let i = 1; i < term.length && at >= 0; i++) at = lower.indexOf(term[i], at + 1);
    if (at >= 0) return true;
  }
  return false;
}

/** How well an item fits, lower is better, or null. Every word of the query must be found. */
export function score(item, terms) {
  const label = String(item.label ?? '');
  const more = `${item.hint ?? ''} ${item.words ?? ''}`.toLowerCase();
  let worst = 0; let sum = 0;
  for (const term of terms) {
    const place = placeOf(term, label) ?? (more.includes(term) ? ELSEWHERE : term.length > 2 && lettersIn(term, label) ? LETTERS : null);
    if (place === null) return null;
    worst = Math.max(worst, place);
    sum += place;
  }
  return worst * 100 + Math.min(sum, 99);
}

/**
 * The items that fit, best first. Without a query: those marked `start`, in the given order.
 * @param items  { label, hint?, words?: more text to find it by, start?: boolean }[]
 */
export function rank(items, query) {
  const text = String(query ?? '').trim().toLowerCase();
  if (!text) return items.filter((x) => x.start);
  const terms = text.split(/\s+/).slice(0, 8);
  // "add to cart" as typed counts as well as its three words
  const fit = (x) => { const words = score(x, terms); return terms.length > 1 ? [words, score(x, [text])].filter((s) => s !== null).sort((a, b) => a - b)[0] ?? null : words; };
  const found = items.map((x, i) => ({ x, i, s: fit(x) })).filter((f) => f.s !== null);
  // letters scattered over a name are a last resort: only when nothing really matches
  const real = found.filter((f) => f.s < LETTERS * 100);
  return (real.length ? real : found).sort((a, b) => a.s - b.s || a.i - b.i).map((f) => f.x);
}
