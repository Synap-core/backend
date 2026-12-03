/**
 * Which DECLARED request of a space a person's words land on — the intent half
 * of `find`'s spaces catalog (space contract lot L3, plan 97135f3c §5).
 *
 * A space declares the requests it takes as short phrases in its brief
 * (`intents[]`, `@synap-core/types/space-brief`), in whatever language its
 * owner writes. This module compares a request with those phrases and says
 * WHICH phrase matched and HOW (the "why" the AI and the person can read).
 *
 * LEXICAL, on purpose (decision 3 and the plan's "routing is lexical"): no
 * embeddings, no translation. A request in French reaches a space that
 * declared the phrase in French; a space serving both languages declares both
 * (a phrase carries an optional locale). What this module adds over the shared
 * term matcher (`utils/term-match.ts`) is exactly what a French request needs
 * and that matcher lacks: accents folded ("rédiger" = "rediger"), French
 * stopwords and elisions ("j'aimerais écrire l'article" = write the article),
 * and a word-ORDER-aware match for a whole phrase.
 *
 * Two kinds of match, in this order:
 *   phrase  every meaningful word of the declared phrase appears in the
 *           request, in the same order and next to each other;
 *   words   at least half of the declared phrase's meaningful words appear in
 *           the request, in any order (coverage = the share found).
 * A request that shares nothing with any phrase has no intent match; the
 * caller then ranks as it always did.
 *
 * PURE: no I/O, no pod read. Nothing here knows a space or a kind by name.
 */
import type { SpaceBriefIntent } from "@synap-core/types/space-brief";

/** Words that carry no request: English and French, small talk and glue. */
const STOPWORDS: ReadonlySet<string> = new Set([
  // English
  "a",
  "about",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "could",
  "do",
  "does",
  "for",
  "from",
  "help",
  "how",
  "i",
  "in",
  "into",
  "is",
  "it",
  "like",
  "me",
  "my",
  "need",
  "of",
  "on",
  "or",
  "our",
  "please",
  "should",
  "some",
  "that",
  "the",
  "this",
  "to",
  "us",
  "want",
  "we",
  "what",
  "when",
  "where",
  "which",
  "with",
  "would",
  "you",
  "your",
  // French (accents already folded)
  "au",
  "aux",
  "avec",
  "ce",
  "ces",
  "cet",
  "cette",
  "ci",
  "comment",
  "dans",
  "de",
  "des",
  "du",
  "elle",
  "en",
  "es",
  "est",
  "et",
  "il",
  "ils",
  "j",
  "je",
  "l",
  "la",
  "le",
  "les",
  "leur",
  "leurs",
  "ma",
  "mes",
  "merci",
  "mon",
  "n",
  "nos",
  "notre",
  "nous",
  "on",
  "ou",
  "par",
  "peut",
  "peux",
  "peuvent",
  "plait",
  "pour",
  "qu",
  "que",
  "qui",
  "s",
  "sa",
  "ses",
  "son",
  "stp",
  "sur",
  "svp",
  "t",
  "ta",
  "te",
  "tes",
  "toi",
  "ton",
  "tu",
  "un",
  "une",
  "voudrais",
  "veux",
  "votre",
  "vos",
  "vous",
  "y",
  "aimerais",
  "aimerai",
  "faut",
  "falloir",
  "besoin",
  "aide",
  "moi",
  "pouvez",
  "pourrais",
  "pourriez",
]);

/** Longest first: one suffix goes, never two. A stem keeps at least 3 letters. */
const SUFFIXES = [
  "ations",
  "ation",
  "ements",
  "ement",
  "ings",
  "ing",
  "ers",
  "er",
  "ez",
  "ent",
  "es",
  "ed",
  "e",
  "s",
  "x",
] as const;

/** A word reduced to a form both "rédiger" and "rédige", "posts" and "post" share. */
function stem(word: string): string {
  if (!/^[a-z]+$/.test(word)) return word;
  for (const suffix of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

/** Lower case, accents folded, every non-letter/digit a separator. */
function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * The meaningful, stemmed words of a text, in order. A text made only of
 * stopwords keeps them (it still says something); empty text has none.
 */
export function meaningfulWords(text: string): string[] {
  const all = words(text);
  const kept = all.filter((w) => !STOPWORDS.has(w));
  return (kept.length > 0 ? kept : all).map(stem);
}

export type SpaceIntentMatchKind = "phrase" | "words";

/** The declared request a person's words landed on, and how. */
export interface IntentHit {
  /** The declared phrase, as the owner wrote it. */
  phrase: string;
  locale?: string;
  match: SpaceIntentMatchKind;
  /** The share of the phrase's meaningful words the request contains (0..1). */
  coverage: number;
  /** The request's words (stemmed) the phrase matched on. */
  words: string[];
}

/** At least this share of a phrase's words must be in the request. */
export const INTENT_MIN_COVERAGE = 0.5;

function containsInOrder(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((w, k) => haystack[i + k] === w)) return true;
  }
  return false;
}

/**
 * Does the request land on one of the declared phrases? Returns the BEST one:
 * a phrase match over a words match, then the larger coverage, then the more
 * words shared, then the earlier declared. `null` = none (never an error: a
 * space with no declared request simply has no intent match).
 */
export function matchIntents(
  query: string,
  intents: readonly SpaceBriefIntent[] | undefined
): IntentHit | null {
  if (!intents || intents.length === 0) return null;
  const q = meaningfulWords(query);
  if (q.length === 0) return null;
  const qSet = new Set(q);
  let best: (IntentHit & { shared: number }) | null = null;
  for (const intent of intents) {
    const own = meaningfulWords(intent.phrase);
    if (own.length === 0) continue;
    const shared = [...new Set(own)].filter((w) => qSet.has(w));
    const coverage = shared.length / new Set(own).size;
    const isPhrase = containsInOrder(q, own);
    if (!isPhrase && coverage < INTENT_MIN_COVERAGE) continue;
    const hit: IntentHit & { shared: number } = {
      phrase: intent.phrase,
      ...(intent.locale ? { locale: intent.locale } : {}),
      match: isPhrase ? "phrase" : "words",
      coverage: isPhrase ? 1 : Math.round(coverage * 100) / 100,
      words: isPhrase ? [...new Set(own)] : shared,
      shared: shared.length,
    };
    if (
      !best ||
      (hit.match === "phrase" && best.match !== "phrase") ||
      (hit.match === best.match &&
        (hit.coverage > best.coverage ||
          (hit.coverage === best.coverage && hit.shared > best.shared)))
    ) {
      best = hit;
    }
  }
  if (!best) return null;
  const { shared: _shared, ...hit } = best;
  void _shared;
  return hit;
}

/** Two hits are the same strength when the router cannot tell them apart. */
export function sameStrength(a: IntentHit, b: IntentHit): boolean {
  return a.match === b.match && a.coverage === b.coverage;
}
