/**
 * Rank a palette row against a typeahead query. Returns null when the query is
 * not a subsequence of the text. Exact and prefix matches beat scattered ones.
 */
export function fuzzyScore(text: string, query: string): number | null {
  const haystack = text.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;

  const direct = haystack.indexOf(needle);
  if (direct >= 0) {
    const prefix = direct === 0 ? 40 : 0;
    const wordStart = direct === 0 || /[\s\-_/.]/.test(haystack[direct - 1] ?? '') ? 12 : 0;
    return 1000 + prefix + wordStart - direct * 2 - (haystack.length - needle.length) * 0.01;
  }

  let hayIndex = 0;
  let previous = -2;
  let score = 0;
  for (const character of needle) {
    const found = haystack.indexOf(character, hayIndex);
    if (found === -1) return null;
    score += found === previous + 1 ? 8 : 2;
    if (found === 0 || /[\s\-_/.]/.test(haystack[found - 1] ?? '')) score += 6;
    previous = found;
    hayIndex = found + 1;
  }
  return score - haystack.length * 0.01;
}

export interface Rankable {
  label: string;
  hint?: string;
}

/** Filter and sort rows for one palette group. Ties keep their original order. */
export function rankByQuery<T extends Rankable>(items: T[], query: string): T[] {
  if (!query.trim()) return items;
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const labelScore = fuzzyScore(item.label, query);
    const hintScore = item.hint ? fuzzyScore(item.hint, query) : null;
    const score = labelScore === null ? hintScore : Math.max(labelScore, hintScore ?? -Infinity);
    if (score !== null) scored.push({ item, score, index });
  });
  scored.sort((left, right) => right.score - left.score || left.index - right.index);
  return scored.map((entry) => entry.item);
}
