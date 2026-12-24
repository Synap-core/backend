/**
 * ONE 0..1 score for every row of `palette.search`, whichever source found
 * it (search plan f3ddf5ae). The index ranks by its own huge, unitless
 * number and each find catalog by its own scale, so neither can be compared
 * with the other; the door scores the TEXT instead, the same way for all:
 *
 *   score = 0.8 * lexical(words, title or snippet) + 0.2 * source signal
 *
 * `lexical` reads whole words: an exact word counts 1, a word the typed
 * letters begin 0.9, a word one typo away 0.7 (the index forgives typos, so
 * the door must not throw away what it forgave). `signal` is the source's
 * own rank, 0..1, a tiebreaker only: a row whose words match nothing cannot
 * pass the floor on signal alone (0.2 < the 0.3 floor).
 *
 * The words scored are the WANTED ones the search grammar read
 * (`wantedWords`): its plain words and the words of its quoted phrases, never
 * an excluded `-word` (the index already left those hits out; scoring the
 * excluded word as wanted dropped the very rows it kept, probe 789bf465).
 */
import { PALETTE_SCORE_FLOOR } from "@synap-core/types/cell-bridge";
import {
  searchWords,
  type ParsedSearchQuery,
} from "@synap-core/types/vocabulary";

/** The words a row is scored on: the plain words, then each phrase's words. */
export function wantedWords(
  parsed: Pick<ParsedSearchQuery, "terms" | "phrases">
): string[] {
  return [...parsed.terms, ...parsed.phrases.flatMap(searchWords)];
}

/** True when `a` and `b` differ by at most one edit (insert, delete, swap, replace). */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diffs: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs.push(i);
    if (diffs.length === 1) return true;
    return (
      diffs.length === 2 &&
      diffs[1] === diffs[0]! + 1 &&
      a[diffs[0]!] === b[diffs[1]!] &&
      a[diffs[1]!] === b[diffs[0]!]
    );
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}

/** How well one typed word matches one word of a text: 1, 0.9, 0.7 or 0. */
function wordMatch(term: string, word: string): number {
  if (term === word) return 1;
  if (word.startsWith(term)) return 0.9;
  if (term.length >= 4 && withinOneEdit(term, word)) return 0.7;
  return 0;
}

/** How well `terms` (the typed words) match `text`, 0..1. */
export function lexicalScore(terms: readonly string[], text: string): number {
  if (terms.length === 0) return 0;
  const textWords = searchWords(text);
  if (textWords.length === 0) return 0;
  if (terms.join(" ") === textWords.join(" ")) return 1;
  const best = terms.map((term) =>
    Math.max(0, ...textWords.map((w) => wordMatch(term, w)))
  );
  const avg = best.reduce((a, b) => a + b, 0) / terms.length;
  if (best.every((m) => m > 0)) {
    const startsWith = textWords.join(" ").startsWith(terms.join(" "));
    return Math.min(0.95, 0.85 * avg + (startsWith ? 0.1 : 0));
  }
  return 0.5 * avg;
}

/** True when every typed word matches a word of the title or the snippet. */
export function coversEveryTerm(
  terms: readonly string[],
  title: string,
  snippet?: string | null
): boolean {
  const words = [...searchWords(title), ...searchWords(snippet ?? "")];
  return terms.every((t) => words.some((w) => wordMatch(t, w) > 0));
}

/**
 * A row's score. A row that misses a typed word scores 0: "zebra plan" must
 * not list every "plan" document (review 86f14e8d, K8). The title counts in full; a snippet (the words an index
 * matched inside the body) at 0.6, so a body match can pass the floor but
 * never outrank a title match.
 */
export function rowScore(args: {
  terms: readonly string[];
  title: string;
  snippet?: string | null;
  /** The source's own rank for this row, 0..1. */
  signal: number;
}): number {
  if (!coversEveryTerm(args.terms, args.title, args.snippet)) return 0;
  const title = lexicalScore(args.terms, args.title);
  const body = args.snippet ? 0.6 * lexicalScore(args.terms, args.snippet) : 0;
  const signal = Math.min(1, Math.max(0, args.signal));
  return Math.round((0.8 * Math.max(title, body) + 0.2 * signal) * 100) / 100;
}

/** Does this score pass the floor? */
export function passesFloor(score: number): boolean {
  return score >= PALETTE_SCORE_FLOOR;
}
