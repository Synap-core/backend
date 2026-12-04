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
 *   phrase  a declared phrase of two or more words appears whole in the
 *           request, in the same order and next to each other (a one-word
 *           phrase only when the request IS that word);
 *   words   at least two words AND half of the declared phrase's meaningful
 *           words appear in the request, in any order (coverage = the share
 *           found). One shared word routes nothing.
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
  // French (accents already folded). "comment" (how) is NOT here: it is also
  // the English noun a space may declare ("add a comment").
  "au",
  "aux",
  "avec",
  "ce",
  "ces",
  "cet",
  "cette",
  "ci",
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
  "c",
  "d",
  "j",
  "je",
  "m",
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

/**
 * Is this ONE word glue (an English or French stopword, accents folded, case
 * ignored)? The ONE list: the lexical scorer (`utils/term-match.ts`) drops the
 * same words from its terms, so the declared-intent pass and the older scorer
 * never disagree about what carries no request.
 */
export function isGlueWord(word: string): boolean {
  return STOPWORDS.has(folded(word));
}

/**
 * Derivational endings, longest first: at most ONE goes, AFTER the plural. The
 * plural -s / -x is stripped first (`stem`), so "client" and "clients" meet
 * ("clients" -> "client" -> "cli"; stripping only one of the two, as a single
 * longest-suffix pass did, left "client" -> "cli" beside "clients" -> "client").
 */
const SUFFIXES = [
  "ations",
  "ation",
  "ements",
  "ement",
  "ing",
  "er",
  "ez",
  "ent",
  "ed",
  "e",
] as const;

/** A stem keeps at least this many letters. */
const MIN_STEM = 3;

/** A word reduced to a form both "rédiger" and "rédige", "client" and "clients" share. */
function stem(word: string): string {
  if (!/^[a-z]+$/.test(word)) return word;
  let w = word;
  // The plural first ("process", "class" keep their double s).
  if (/[sx]$/.test(w) && !w.endsWith("ss") && w.length - 1 >= MIN_STEM) {
    w = w.slice(0, -1);
  }
  for (const suffix of SUFFIXES) {
    if (w.endsWith(suffix) && w.length - suffix.length >= MIN_STEM) {
      return w.slice(0, -suffix.length);
    }
  }
  return w;
}

/** Lower case, accents folded, every non-letter/digit a separator. */
function folded(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae");
}

/** The words of a text as written (lower case) with their folded form, in order. */
function tokens(text: string): Array<{ surface: string; word: string }> {
  return text
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter(Boolean)
    .map((surface) => ({
      surface: surface.toLowerCase(),
      word: folded(surface),
    }));
}

interface Meaningful {
  stems: string[];
  /** The words as the person wrote them, same order as `stems`. */
  surface: string[];
}

function contentOf(text: string): Meaningful {
  const kept = tokens(text).filter((t) => !STOPWORDS.has(t.word));
  return {
    stems: kept.map((t) => stem(t.word)),
    surface: kept.map((t) => t.surface),
  };
}

/**
 * The meaningful, stemmed words of a text, in order. A text made only of glue
 * words ("how do I") has NONE: it must not match a phrase made only of glue
 * words either.
 */
export function meaningfulWords(text: string): string[] {
  return contentOf(text).stems;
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
  /** The request's own words (as written) that the phrase matched on. */
  words: string[];
  /** How many distinct meaningful words the request has (the `of` of its coverage). */
  requestWords: number;
}

/** At least this share of a phrase's words must be in the request... */
export const INTENT_MIN_COVERAGE = 0.5;
/** ...and at least this many words: one shared word routes nothing. */
export const INTENT_MIN_SHARED = 2;

function containsInOrder(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((w, k) => haystack[i + k] === w)) return true;
  }
  return false;
}

/**
 * Does the request land on one of the declared phrases? Returns the BEST one.
 *
 *   phrase  a phrase of two or more words appears whole, in order, in the
 *           request; or a ONE-word phrase IS the request (plus glue words): a
 *           declared "post" never routes "post a bug in the tracker".
 *   words   at least INTENT_MIN_SHARED words AND half of the phrase's words are
 *           in the request, in any order: "list my clients" shares one word
 *           with "add a client" and does not match it.
 *
 * Best = a phrase over a words match, then more shared words, then the larger
 * coverage, then the earlier declared. `null` = none (never an error).
 */
export function matchIntents(
  query: string,
  intents: readonly SpaceBriefIntent[] | undefined
): IntentHit | null {
  if (!intents || intents.length === 0) return null;
  const q = contentOf(query);
  if (q.stems.length === 0) return null;
  const qSet = new Set(q.stems);
  let best: IntentHit | null = null;
  for (const intent of intents) {
    const own = contentOf(intent.phrase).stems;
    if (own.length === 0) continue;
    const ownSet = new Set(own);
    const sharedStems = [...ownSet].filter((w) => qSet.has(w));
    const coverage = sharedStems.length / ownSet.size;
    const isPhrase =
      own.length === 1
        ? qSet.size === 1 && sharedStems.length === 1
        : containsInOrder(q.stems, own);
    if (
      !isPhrase &&
      (sharedStems.length < INTENT_MIN_SHARED || coverage < INTENT_MIN_COVERAGE)
    ) {
      continue;
    }
    const matched = new Set(isPhrase ? [...ownSet] : sharedStems);
    // One surface word per matched stem ("client" and "clients" count once).
    const surfaceOf = new Map<string, string>();
    q.stems.forEach((st, i) => {
      if (matched.has(st) && !surfaceOf.has(st))
        surfaceOf.set(st, q.surface[i]!);
    });
    const words = [...surfaceOf.values()];
    const hit: IntentHit = {
      phrase: intent.phrase,
      ...(intent.locale ? { locale: intent.locale } : {}),
      match: isPhrase ? "phrase" : "words",
      coverage: isPhrase ? 1 : Math.round(coverage * 100) / 100,
      words,
      requestWords: qSet.size,
    };
    if (!best || stronger(hit, best)) best = hit;
  }
  return best;
}

/** Phrase over words, then more words matched, then the larger coverage. */
export function stronger(a: IntentHit, b: IntentHit): boolean {
  if ((a.match === "phrase") !== (b.match === "phrase")) {
    return a.match === "phrase";
  }
  if (a.words.length !== b.words.length) return a.words.length > b.words.length;
  return a.coverage > b.coverage;
}

/** Two hits are the same strength when the router cannot tell them apart. */
export function sameStrength(a: IntentHit, b: IntentHit): boolean {
  return !stronger(a, b) && !stronger(b, a);
}
