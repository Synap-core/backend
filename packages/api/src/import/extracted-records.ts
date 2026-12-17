/**
 * What the AI drew out of an imported note, checked before it becomes a
 * record (dogfood audit 9b1fb0bb, 15 Dec 2026, on the founder's vault).
 *
 * The structuring model is asked for typed records; this is the contract
 * those records must meet, applied after the AI step, whatever the prompt:
 *
 *   1. KIND. A `person` is named like a person ("Paul Ricœur", "Montesquieu"),
 *      a `company` like an organisation ("WineSafe", "Smart Chain"). A concept
 *      typed as one ("Responsible of the chemical properties of elements",
 *      "Incubateur de startup") is retyped `note`. A record that is only a
 *      link (a URL and no text of its own) is ONE kind, `bookmark`, whatever
 *      the model called it (website, item, article), and one record per URL.
 *   2. OWN CONTENT. A body that copies a section of its source note, word for
 *      word or mostly (half its four-word runs are the note's), is not the
 *      record's: the source note already holds it (and links
 *      to the record), so the copy is dropped. A record keeps its place only
 *      with something of its own: a body or description that is not a copy,
 *      a field that is not bookkeeping, or a title that IS the content (a
 *      task, a question, an idea), or a name (a person, an organisation, a
 *      link). Otherwise it is not made: its links go to its source note.
 *      Measured on S3 (239 files): 82 extracted notes copied a section; 21
 *      had nothing at all.
 *   3. PROVENANCE. An imported record never says `provenance: manual` (the
 *      model's guess): when the model fills `provenance`, it is `import`.
 *
 * Pure. No I/O.
 */

/** A record as the model returned it, after its title was settled. */
export interface ExtractedRecordInput {
  slug: string;
  title: string;
  content?: string;
  description?: string;
  properties?: Record<string, unknown>;
}

export type ExtractedRecordDropReason = "section-copy" | "no-own-content";

export interface ExtractedRecordVerdict {
  /** false: no record; its links go to the note it was drawn from. */
  keep: boolean;
  /** The kind to make it (may differ from the model's). */
  slug: string;
  /** The model's kind, when it was corrected. */
  retypedFrom?: string;
  /** Its body, without a copied section. */
  content?: string;
  /** Its description, without a copied section. */
  description?: string;
  properties: Record<string, unknown>;
  /** A URL-only record: the key that makes one record per link. */
  urlKey?: string;
  /** Why it is not made. */
  dropReason?: ExtractedRecordDropReason;
  /** Its body or description copied a section of the source (dropped). */
  copiedSection: boolean;
}

/** Kinds whose name alone is worth a record (a node others link to). */
const NAMED_KINDS = new Set([
  "person",
  "company",
  "organization",
  "organisation",
  "bookmark",
  "place",
  "book",
]);

/** Kinds whose title is their content (a sentence, not a label). */
const TITLE_IS_CONTENT = new Set([
  "task",
  "question",
  "idea",
  "thought",
  "decision",
  "event",
]);

/** Kinds a link-only record may be typed as; all become `bookmark`. */
const URL_KINDS = new Set([
  "bookmark",
  "website",
  "item",
  "article",
  "link",
  "resource",
  "video",
]);

const ORGANISATION_KINDS = new Set(["company", "organization", "organisation"]);

/** Bookkeeping fields: a record holding only these has nothing of its own. */
const BOOKKEEPING_KEYS = new Set([
  "title",
  "provenance",
  "tags",
  "folder",
  "source",
  "status",
  "content",
  "description",
]);
const isBookkeepingKey = (k: string): boolean =>
  BOOKKEEPING_KEYS.has(k) || /status$/i.test(k) || /confidence$/i.test(k);

/** Name particles written in lower case inside a proper name. */
const PARTICLES = new Set([
  "de",
  "du",
  "des",
  "la",
  "le",
  "les",
  "van",
  "von",
  "der",
  "den",
  "da",
  "di",
  "dos",
  "das",
  "del",
  "della",
  "bin",
  "ibn",
  "al",
  "el",
  "y",
  "e",
  "ter",
  "ten",
  "of",
  "the",
  "and",
  "et",
  "for",
  "&",
]);

/** A token's own word: an elided particle (d', l', d’) does not count. */
const stripElision = (token: string): string =>
  token.replace(/^(?:d|l|D|L)['’]/, "");

const startsUpper = (token: string): boolean => /^\p{Lu}/u.test(token);

/**
 * Named like a person: one to five words, letters only (accents, hyphens,
 * apostrophes, initials), every word but a particle capitalised. Pure.
 */
export function isPersonalName(title: string): boolean {
  const t = title.normalize("NFC").trim();
  if (!t || t.length > 60) return false;
  if (!/^[\p{L}\p{M}'’.\- ]+$/u.test(t)) return false;
  const tokens = t.split(/\s+/);
  if (tokens.length > 5) return false;
  let named = 0;
  for (const raw of tokens) {
    if (PARTICLES.has(raw.toLowerCase()) && raw === raw.toLowerCase()) continue;
    const token = stripElision(raw);
    if (!token || !startsUpper(token)) return false;
    named++;
  }
  return named > 0;
}

/**
 * Named like an organisation: one to six words, every word but a particle
 * capitalised, a number, or carrying a capital ("eBay", "iRobot"). Pure.
 */
export function isOrganisationName(title: string): boolean {
  const t = title.normalize("NFC").trim();
  if (!t || t.length > 80) return false;
  const tokens = t.split(/\s+/);
  if (tokens.length > 6) return false;
  let named = 0;
  for (const raw of tokens) {
    if (PARTICLES.has(raw.toLowerCase()) && raw === raw.toLowerCase()) continue;
    const token = stripElision(raw).replace(/^[("'“«]+/, "");
    if (!token) return false;
    if (startsUpper(token) || /^\d/.test(token) || /\p{Lu}/u.test(token)) {
      named++;
      continue;
    }
    return false;
  }
  return named > 0;
}

/**
 * One key per link: YouTube's long and short forms are one video; case of
 * the host, a trailing slash, a fragment and a timestamp do not make another
 * link. Undefined when `value` is not an http(s) URL. Pure.
 */
export function urlRecordKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const host = url.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0];
    if (id) return `youtube:${id}`;
  }
  if (host === "youtube.com" && url.searchParams.get("v")) {
    return `youtube:${url.searchParams.get("v")}`;
  }
  url.hash = "";
  url.searchParams.delete("t");
  const path = url.pathname.replace(/\/+$/, "");
  const query = url.searchParams.toString();
  return `${host}${path}${query ? `?${query}` : ""}`;
}

/** A line as compared for copying: no list/heading marker, spaces collapsed. */
const normLine = (line: string): string =>
  line
    .normalize("NFC")
    .replace(/^\s*(?:[#>*+-]+|\d+[.)])\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

/** The source note as compared for copying (built once per note). */
export interface SourceText {
  flat: string;
  lines: Set<string>;
  /** Its runs of NEAR_COPY_RUN words (`wordRuns`). */
  runs: Set<string>;
}

/**
 * Words as compared for a near-copy: letters and digits only, lower case.
 * Markdown (`**bold**`, `[[links]]`, list markers), punctuation and line
 * breaks the model drops or adds when it re-pastes a passage do not count.
 */
const wordsOf = (text: string): string[] =>
  text
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Words per run: a run found in the note is a phrase taken from it. */
export const NEAR_COPY_RUN = 4;
/** A text with fewer runs than this is too short to judge as a near-copy. */
export const NEAR_COPY_MIN_RUNS = 8;
/** From this share of runs found in the note, the text is mostly a copy. */
export const NEAR_COPY_SHARE = 0.5;

function wordRuns(words: string[]): string[] {
  const runs: string[] = [];
  for (let i = 0; i + NEAR_COPY_RUN <= words.length; i++)
    runs.push(words.slice(i, i + NEAR_COPY_RUN).join(" "));
  return runs;
}

export function sourceText(body: string): SourceText {
  const lines = body.split("\n").map(normLine).filter(Boolean);
  return {
    flat: lines.join(" "),
    lines: new Set(lines),
    runs: new Set(wordRuns(wordsOf(body))),
  };
}

/**
 * The share of `text`'s runs of four words that are also in the source note,
 * or undefined when it has fewer than NEAR_COPY_MIN_RUNS runs (about eleven
 * words). A text in its own words shares few runs; a passage pasted with a
 * word changed, its emphasis dropped or its lines joined shares most. Pure.
 */
export function copiedShare(
  text: string | undefined,
  source: SourceText
): number | undefined {
  if (!text) return undefined;
  const runs = wordRuns(wordsOf(text));
  if (runs.length < NEAR_COPY_MIN_RUNS) return undefined;
  return runs.filter((r) => source.runs.has(r)).length / runs.length;
}

/**
 * Does `text` copy a section of the source note? Its whole text found in the
 * note (40 characters or more); most of its lines (80%, two or more lines of
 * 15+ characters) found as lines of the note; or MOSTLY a copy: half or more
 * of its runs of four words found in the note (`copiedShare`), whatever its
 * markdown, punctuation or line breaks (finding 122ebfc3: two thirds of the
 * bodies drawn out of the founder's vault were re-pasted passages the exact
 * match missed). Pure.
 */
export function copiesSource(
  text: string | undefined,
  source: SourceText
): boolean {
  if (!text) return false;
  const lines = text.split("\n").map(normLine).filter(Boolean);
  const flat = lines.join(" ");
  if (flat.length >= 40 && source.flat.includes(flat)) return true;
  const share = copiedShare(text, source);
  if (share !== undefined && share >= NEAR_COPY_SHARE) return true;
  const long = lines.filter((l) => l.length >= 15);
  if (long.length < 2) return false;
  const found = long.filter(
    (l) => source.lines.has(l) || source.flat.includes(l)
  ).length;
  return found / long.length >= 0.8;
}

const hasText = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

const isEmptyValue = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === "object" &&
    !Array.isArray(v) &&
    Object.keys(v as object).length === 0);

/**
 * The verdict on one record drawn out of a note: its kind, what of its body
 * is its own, and whether it is made at all. `validSlugs` is what the pod can
 * create (a retype only targets a kind it has). Pure.
 */
export function reviewExtractedRecord(
  record: ExtractedRecordInput,
  source: SourceText,
  validSlugs: ReadonlySet<string>
): ExtractedRecordVerdict {
  let slug = record.slug;
  let retypedFrom: string | undefined;
  const retype = (to: string) => {
    if (to === slug || !validSlugs.has(to)) return;
    retypedFrom = retypedFrom ?? slug;
    slug = to;
  };

  // 3. Provenance: the model's guess is never kept.
  const properties: Record<string, unknown> = { ...(record.properties ?? {}) };
  if ("provenance" in properties) properties.provenance = "import";

  // 2. What of its body is a copy of the source.
  const contentCopied = copiesSource(record.content, source);
  const descriptionCopied = copiesSource(record.description, source);
  const content =
    hasText(record.content) && !contentCopied ? record.content : undefined;
  const description =
    hasText(record.description) && !descriptionCopied
      ? record.description
      : undefined;
  const copiedSection = contentCopied || descriptionCopied;

  // 1. Kind.
  if (slug === "person" && !isPersonalName(record.title)) retype("note");
  else if (ORGANISATION_KINDS.has(slug) && !isOrganisationName(record.title))
    retype("note");
  let urlKey: string | undefined;
  if (URL_KINDS.has(slug)) {
    const key = urlRecordKey(properties.url) ?? urlRecordKey(properties.link);
    // Link-only: nothing of its own but the link (a short description is a
    // caption, not a body).
    if (key && !content && (description?.length ?? 0) <= 280) {
      urlKey = key;
      retype("bookmark");
    }
  }

  const ownFields = Object.entries(properties).some(
    ([k, v]) => !isBookkeepingKey(k) && !isEmptyValue(v)
  );
  const own =
    Boolean(content) ||
    Boolean(description) ||
    ownFields ||
    Boolean(urlKey) ||
    TITLE_IS_CONTENT.has(slug) ||
    NAMED_KINDS.has(slug);

  const base = {
    slug,
    ...(retypedFrom ? { retypedFrom } : {}),
    ...(content ? { content } : {}),
    ...(description ? { description } : {}),
    properties,
    ...(urlKey ? { urlKey } : {}),
    copiedSection,
  };
  if (!own) {
    return {
      ...base,
      keep: false,
      dropReason: copiedSection ? "section-copy" : "no-own-content",
    };
  }
  return { ...base, keep: true };
}
