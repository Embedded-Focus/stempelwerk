/**
 * Fuzzy matching for the heading search, in the spirit of fzf.
 *
 * fzf accepts any subsequence because it sorts the best hits to the top. The
 * heading tree keeps document order, so a loose hit would sit between good
 * ones with nothing to tell them apart. This matcher therefore accepts a
 * subsequence only when it still looks like the term:
 *
 * - the term occurs as a substring ("review" in "PR-Review"), or
 * - its letters lie close together, with at most MAX_EXTRA_CHARS other
 *   characters in between ("labgrd" in "Labgrid"), or
 * - every jump lands on the start of a word ("sre" in "Site Reliability
 *   Engineering", "ci log" terms in "CI Logs").
 *
 * Matching uses smart case like fzf: a term in lower case ignores case, a
 * term with an upper case letter is case-sensitive.
 */

/** Other characters a compact match may contain between the matched ones. */
const MAX_EXTRA_CHARS = 2;

/** Splits a query into its terms. Every term must match. */
export function parseQuery(query: string): string[] {
  return query.split(/\s+/).filter((term) => term !== "");
}

/**
 * Returns the indexes in `text` that `term` matched, in ascending order, or
 * null when the term does not match. An empty term matches with no indexes.
 */
export function matchTerm(text: string, term: string): number[] | null {
  if (term === "") {
    return [];
  }
  const caseSensitive = term !== term.toLowerCase();
  const haystack = caseSensitive ? text : foldCase(text);
  const needle = caseSensitive ? term : foldCase(term);
  return (
    substringMatch(text, haystack, needle) ??
    compactMatch(haystack, needle) ??
    wordStartMatch(text, haystack, needle)
  );
}

/** Prefers an occurrence at a word start, so "log" highlights "Logs", not "Blog". */
function substringMatch(text: string, haystack: string, needle: string): number[] | null {
  let first = -1;
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + 1)) {
    if (isWordStart(text, index)) {
      first = index;
      break;
    }
    if (first === -1) {
      first = index;
    }
  }
  return first === -1 ? null : range(first, needle.length);
}

/** Finds the shortest window that holds the term as a subsequence. */
function compactMatch(haystack: string, needle: string): number[] | null {
  let best: number[] | null = null;
  for (let start = haystack.indexOf(needle[0]); start !== -1; start = haystack.indexOf(needle[0], start + 1)) {
    const positions = [start];
    for (let index = start + 1; index < haystack.length && positions.length < needle.length; index += 1) {
      if (haystack[index] === needle[positions.length]) {
        positions.push(index);
      }
    }
    if (positions.length < needle.length) {
      // Later starts leave even less text, so they cannot match either.
      break;
    }
    const span = positions[positions.length - 1] - start + 1;
    if (best === null || span < best[best.length - 1] - best[0] + 1) {
      best = positions;
    }
  }
  if (best === null || best[best.length - 1] - best[0] + 1 > needle.length + MAX_EXTRA_CHARS) {
    return null;
  }
  return best;
}

/**
 * Finds a subsequence where every non-adjacent step lands on a word start.
 * A depth-first search with a memo of dead ends keeps this polynomial.
 */
function wordStartMatch(text: string, haystack: string, needle: string): number[] | null {
  const deadEnds = new Set<number>();
  const positions: number[] = [];
  const search = (previous: number): boolean => {
    const next = positions.length;
    if (next === needle.length) {
      return true;
    }
    const key = previous * (needle.length + 1) + next;
    if (deadEnds.has(key)) {
      return false;
    }
    for (let index = previous + 1; index < haystack.length; index += 1) {
      if (haystack[index] !== needle[next]) {
        continue;
      }
      if (previous !== -1 && index !== previous + 1 && !isWordStart(text, index)) {
        continue;
      }
      positions.push(index);
      if (search(index)) {
        return true;
      }
      positions.pop();
    }
    deadEnds.add(key);
    return false;
  };
  return search(-1) ? positions : null;
}

/**
 * True at the first character of a word: at the start of the text, after a
 * character that is not a letter or digit, and at a lower-to-upper case
 * change ("TestInfrastruktur").
 */
function isWordStart(text: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  const before = text[index - 1];
  const current = text[index];
  if (!/[\p{L}\p{N}]/u.test(before)) {
    return true;
  }
  return /\p{Ll}/u.test(before) && /\p{Lu}/u.test(current);
}

/**
 * Lower-cases each UTF-16 unit on its own. String.toLowerCase() turns a few
 * characters (for example "İ") into two units, which would shift every later
 * index away from the original text.
 */
function foldCase(text: string): string {
  let folded = "";
  for (const unit of text.split("")) {
    const lower = unit.toLowerCase();
    folded += lower.length === 1 ? lower : unit;
  }
  return folded;
}

function range(start: number, length: number): number[] {
  return Array.from({ length }, (_, offset) => start + offset);
}
