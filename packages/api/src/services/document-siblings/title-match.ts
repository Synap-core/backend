/**
 * Is a new document's title another VERSION of an existing one's? Pure.
 *
 * Agents wrote each version of a document as a new document ("Plan v2: …",
 * "Plan v3: … (extends plan v2)", "… act 1 revised", "… act 1 v3"). A new
 * version is an edit of the one document (`synap_update_document`), so the
 * create door asks this file (`find-siblings.ts`) before it writes.
 *
 * The title's KEY is its words without what a version changes: `vN`, `rN`,
 * "revised", "final", "extends plan …", a trailing parenthesis, a date, case
 * and accents. Every other word and NUMBER stays: "act 1" is not "act 2".
 *
 *   - `same`: equal keys, in the same session or the same space. Refused.
 *   - `similar`: worth naming, never refused. Equal keys but the dates differ
 *     (a weekly report is a new report), or the trailing parentheses do with no
 *     version mark, or another space, or a title made of general words only
 *     ("Plan v2") outside the session, or most words shared, or the version
 *     of an API or SDK differs ("Migrate to API v3" / "… API v2").
 *
 * Known false positive: the version of any OTHER product reads as the
 * document's ("Migrate to Tailwind v4" / "… v3" is refused). `whyNew` passes.
 */

const MONTH =
  "(?:jan(?:uary|vier)?|feb(?:ruary)?|fev(?:r(?:ier)?)?|mar(?:ch|s)?|apr(?:il)?|avr(?:il)?|may|mai|june?|juin|july?|juil(?:let)?|aug(?:ust)?|aout|sept?(?:ember|embre)?|oct(?:ober|obre)?|nov(?:ember|embre)?|dec(?:ember|embre)?)";

const DATES = new RegExp(
  [
    "\\b20\\d{2}-\\d{2}(?:-\\d{2})?\\b",
    "\\b\\d{1,2}[/.]\\d{1,2}[/.](?:20)?\\d{2}\\b",
    `\\b\\d{1,2}(?:\\s*[-\\u2013]\\s*\\d{1,2})?\\s+${MONTH}\\b\\.?(?:,?\\s+20\\d{2}\\b)?`,
    `\\b${MONTH}\\s+\\d{1,2}\\b(?:,?\\s+20\\d{2}\\b)?`,
  ].join("|"),
  "gi"
);

/** What says "this is a version of something". `rN` is lower case: "R5" names. */
const VERSION_MARKS = [
  /\bv(?:er(?:sion)?)?\.?\s?\d{1,3}(?:\.\d{1,3})*\b/gi,
  /\br\d{1,2}\b/g,
  /\b(?:revised|final)(?:\s+(?:version|draft))?\b/gi,
];
/** A version that belongs to the API or SDK named, not to the document. */
const PRODUCT_VERSION = /\b(?:api|sdk)s?\s+v\.?\s?(\d{1,3}(?:\.\d{1,3})*)\b/gi;
/** "extends plan v2" and what follows it: which document this one continues. */
const CONTINUES =
  /\b(?:extends|supersedes|replaces)\s+(?:the\s+)?(?:plan|report|doc(?:ument)?|version|v\d+)\b.*$/i;

/** Words that name a sort of document, not its subject. */
const GENERAL_WORDS = new Set(
  (
    "a an and as at by for from in is it of on or the to with " +
    "au aux d de des du en et l la le les pour sur un une " +
    "analysis audit brief checklist design doc document draft list log meeting " +
    "memo note notes overview plan proposal recap report research review " +
    "session spec status summary todo untitled update " +
    "compte rendu rapport resume"
  ).split(" ")
);

export interface TitleKey {
  /** The words left, joined: equal keys = the same document's name. */
  key: string;
  words: string[];
  /** The whole title, folded: equal = the very same title. */
  whole: string;
  /** It carries a version mark. */
  versioned: boolean;
  /** Dates outside a trailing parenthesis, folded. */
  dates: string;
  /** The trailing parentheses' words, version marks left out. */
  aside: string;
  /** The versions of the APIs and SDKs it names: "API v3" → "3". */
  productVersions: string;
  /** Nothing but general words: "Plan v2", "Meeting notes". */
  general: boolean;
}

const wordsOf = (s: string): string[] =>
  s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Case kept (`rN` reads it), accents dropped, a file extension dropped. */
const foldAccents = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/\.(?:md|markdown|txt)\s*$/i, "")
    .trim();

function takeVersionMarks(text: string): { rest: string; found: boolean } {
  let rest = text.replace(CONTINUES, " ");
  for (const mark of VERSION_MARKS) rest = rest.replace(mark, " ");
  return { rest, found: rest !== text };
}

export function titleKey(title: string): TitleKey {
  const folded = foldAccents(title);
  let main = folded;
  let asides = "";
  for (;;) {
    const m = /^(.*\S)\s*[([]([^()[\]]*)[)\]]\s*$/su.exec(main);
    if (!m) break;
    main = m[1]!;
    asides = `${m[2]} ${asides}`;
  }
  const dates = (main.match(DATES) ?? []).map((d) => wordsOf(d).join(" "));
  const body = takeVersionMarks(main.replace(DATES, " "));
  const aside = takeVersionMarks(asides);
  const words = wordsOf(body.rest);
  return {
    key: words.join(" "),
    words,
    whole: wordsOf(folded).join(" "),
    versioned: body.found || aside.found,
    dates: dates.join(" "),
    aside: wordsOf(aside.rest).join(" "),
    productVersions: [...folded.matchAll(PRODUCT_VERSION)]
      .map((m) => m[1])
      .join(" "),
    general: words.every((w) => GENERAL_WORDS.has(w) || /^\d+$/.test(w)),
  };
}

export interface SiblingPlace {
  sameSession: boolean;
  sameSpace: boolean;
  /**
   * The new document is made for one object (an entity's body, `attachTo`):
   * two objects may each have their "Brief", so only a version mark counts.
   */
  forAnObject: boolean;
}

const hasDigit = (w: string) => /\d/.test(w);

/** Most of the subject's words shared, and the same numbers ("act 1", "S11"). */
function mostWordsShared(a: TitleKey, b: TitleKey): boolean {
  const subject = (k: TitleKey) =>
    new Set(k.words.filter((w) => !GENERAL_WORDS.has(w)));
  const [x, y] = [subject(a), subject(b)];
  const numbers = (s: Set<string>) => [...s].filter(hasDigit).sort().join(" ");
  if (numbers(x) !== numbers(y)) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared >= 3 && shared / (x.size + y.size - shared) >= 0.6;
}

export function siblingMatch(
  created: TitleKey,
  existing: TitleKey,
  place: SiblingPlace
): "same" | "similar" | null {
  if (!created.key || !existing.key) return null;
  if (created.key !== existing.key)
    return mostWordsShared(created, existing) ? "similar" : null;
  const near = place.sameSession || (place.sameSpace && !created.general);
  const versioned = created.versioned || existing.versioned;
  const sameName =
    versioned || (!place.forAnObject && created.aside === existing.aside);
  // Both name an API's version, and not the same one: two subjects.
  const sameProduct =
    !created.productVersions ||
    !existing.productVersions ||
    created.productVersions === existing.productVersions;
  return near && sameName && sameProduct && created.dates === existing.dates
    ? "same"
    : "similar";
}

/**
 * The word to look the title up by: its longest subject word written as is in
 * the title (an accented word is folded in the key, so SQL would miss it).
 */
export function lookupWord(title: string, key: TitleKey): string | null {
  const raw = new Set(wordsOf(title.normalize("NFC")));
  const usable = key.words.filter((w) => raw.has(w) && /^[a-z0-9]+$/.test(w));
  const subject = usable.filter((w) => !GENERAL_WORDS.has(w));
  return (
    [...(subject.length > 0 ? subject : usable)].sort(
      (a, b) => b.length - a.length
    )[0] ?? null
  );
}
