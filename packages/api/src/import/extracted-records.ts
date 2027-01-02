/**
 * What the AI drew out of an imported note, checked before it becomes a
 * record (dogfood audit 9b1fb0bb, 15 Dec 2026, on the founder's vault).
 *
 * The structuring model is asked for typed records; this is the contract
 * those records must meet, applied after the AI step, whatever the prompt:
 *
 *   1. KIND. A `person` is named like a person ("Paul Ricœur", "Montesquieu"),
 *      a `company` like an organisation ("TrailMate", "Bright Loop"). A concept
 *      typed as one ("Responsible of the baking properties of flours",
 *      "Incubateur de quartier") is retyped `note`. A name written loosely (one
 *      to three words, the first capitalised, none naming a class of thing:
 *      "Spoke cyclery") stays an organisation when its own text is evidence
 *      of one (rule 4; finding 4007fd28, round 20: a company listed among
 *      companies landed as a note on its lowercase second word). A record that is only a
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
 *   4. KIND EVIDENCE (finding 6dfcf36d, round 14 on S3: 5 of 10 "companies"
 *      were products or a group, 19 records typed as a launch sequence were
 *      essays and ideas). Read from the pod's own kinds (`KindShape`), never
 *      from a list of names:
 *      - an organisation needs evidence of one: a legal form in its name, its
 *        own text calling it a company, startup, school, NGO... (one: "a group
 *        of companies" is not one), a line of the note naming it among
 *        organisations, a homepage of its own, or a person working there.
 *        Without it, a product or tool becomes the pod's product kind when it
 *        has one, anything else a note (made only with something of its own);
 *      - a kind MADE of lists (two or more of its list fields named in its
 *        description: "a sequence with stages, gates, tasks and criteria")
 *        needs one of those lists filled; otherwise it is a note;
 *      - a kind that declares no body field (`isFieldKind`: a request, a
 *        campaign, an app) is made of its fields: a record of it needs one
 *        filled with something of its own, not an option picked, a yes/no, a
 *        copy of its title or a list of source files (round 18 on S3: three
 *        tools named in a table typed as requests, three essay ideas typed
 *        as campaigns). Otherwise it is the product kind or a note;
 *      - an organisation word read as evidence must not be about a planned
 *        or imagined one ("planned company project", "a startup idea",
 *        "les sociétés que je veux faire"): round 18 typed two projects of
 *        the author as companies on the model's own "planned company".
 *      A retyped record keeps only the fields its new kind declares.
 *   5. NOISE (finding 122ebfc3, round 14: up to 68 records from one note).
 *      A record whose body was taken out as a copy, with no field of its own
 *      and no link to another record of the note, is not made, even when its
 *      kind makes a title enough (a heading turned into a question). And one
 *      note gives at most one record per WORDS_PER_DRAWN_RECORD words
 *      (`drawnRecordCap`), keeping those with the most of their own. The
 *      people and organisations a note names are not counted
 *      (`countsAgainstNoteCap`): a name is a node other notes link to, not
 *      a section of the note (finding fd7e758c, round 16 on S3: the cap
 *      kept 11 of the 48 people the essays named).
 *   6. RESTATEMENT (finding e05f534c, round 20 on the founder's vault: 18
 *      notes for 13 files). A `note` drawn out of a note, with no body of its
 *      own, that other records of the same note link TO (at least
 *      RESTATEMENT_MIN_INBOUND) and whose title shares a word with the note's
 *      title is the model's stand-in for the note itself ("Lantern white
 *      paper: why and practical approach" for "Lantern white", its four
 *      facts hanging off it). It is not made: its links go to the note, and
 *      its description, when it is its own, is added to the note's
 *      (`describeSourceNote`) if it speaks for the whole note: the note is
 *      short, or the folded passage covers most of it (`summarisesNote`).
 *      What a fragment of a long note says is not the note's description.
 *      An idea of the note that nothing else hangs off ("Winter
 *      damp risk to Lantern storage") is not a restatement.
 *      A record of ANY kind (but a named one: a person, an organisation, a
 *      place, a link is a node others link to) whose passage covers most of
 *      a SHORT file note is folded the same way (`restatesShortFileNote`;
 *      round 21: research "Stiff dough" for a 357-character note,
 *      knowledge "fermentation" for a 2-line one).
 *      A note of ATOMIC_NOTE_MAX_CHARS or less IS the atomic idea: every
 *      record of it that would be made is folded the same way, but a named
 *      one and an act (a task, an event, a decision: each has its own lifecycle),
 *      which restates nothing. Nor is a record the model drew as a person or
 *      an organisation (`IDENTITY_KINDS`, even retyped by rule 4), or whose
 *      passage leaves a question open (`asksOpenQuestion`: "tool : ??"),
 *      ever folded as a restatement (round 29).
 *      ONE RECORD PER SECTION (round 24, founder: "one note, one idea"; a
 *      670-character note of five one-sentence sections gave five records).
 *      Of the records of rule 6's kinds (not a named one, a link or an act),
 *      a section of a note keeps at most one, the one whose passage covers
 *      most of it, and a section of one or two sentences none: the others
 *      are folded into the note (`recordsPastSectionLimit`).
 *      A section starts at a heading, or at an outline line: a list line at
 *      the note's top level that reads as a title and has text under it
 *      ("2. Treasurer" over its points; round 27: a 4,379-character meeting
 *      note of 29 numbered points with no heading was one section, and its
 *      one kept record was a longer quote, not the need and its options).
 *      Within a section and the note's cap, a passage that states a need,
 *      options, a decision, an open question or a strategy point
 *      (`passageSignal`) comes before a merely longer one, and keeps its
 *      record even in a section of one or two sentences.
 *   7. EXCERPT (round 21: 26 of 33 records had no body). The model gives each
 *      record the passage of its note it was drawn from, VERBATIM
 *      (`excerpt`). The code checks it is in the note (whitespace
 *      collapsed, `verifiedExcerpt`); a passage that is not found is dropped,
 *      never kept or repaired. A verified passage is the record's body
 *      (a copy rule 2 would take out is wanted here: the record then holds
 *      its source text). A record with none is "hollow" and counted.
 *      The model's own `content` is a body only when it too is in the note
 *      (`isInNote`): a paraphrase or a translation is not the note's, so
 *      it is left out and, like a description, makes no record by itself.
 *   8. NO INVENTION (round 21: research "concluded / medium", decisions
 *      "accepted", industry "Other"). After the AI, a status, confidence or
 *      verdict field is dropped unless the excerpt states its value, so the
 *      record starts at its kind's own default; a string set to a catch-all
 *      ("Other", "Unknown") is dropped. A field with a closed list of values,
 *      a classification (industry, sector, category) and each tag are kept
 *      only when the WHOLE note says their words; a date only when the note
 *      states that day unambiguously (`statedDates`: "06/09/2023" says
 *      nothing); an empty string is dropped. The dropped fields are named
 *      (`inventedFields`) so the quality report can count them.
 *   9. TYPING (round 24, founder: "code check after the AI"). A `decision`
 *      needs a chosen option in its passage, a `task` an action of the note's
 *      author, a `research` the author's own investigation in the note
 *      (`typingEvidence`); otherwise it is `knowledge`: an open list of
 *      possible solutions is not a decision, a talk's "Needs" list is not the
 *      author's to-do, notes from someone else's talk are not research.
 *      A decision whose passage only weighs options (a topic line over
 *      "+ PROS" and "+ CONS", `weighsOptions`) is a `question` when the pod
 *      has that kind (round 30). A strategy of doing something is a choice.
 *      The kind holds whatever the model first typed (round 31,
 *      `steadyKind`): a note or knowledge whose passage states the option
 *      taken (a cue above, or "runtime: bun" lines, `statesChoice`) is a
 *      decision, one whose passage weighs options a question, and a drawn
 *      note with a passage of its note is knowledge. An organisation listed
 *      among contacts or partners is one (`listedAsContact`, rule 4).
 *      A decision's passage is its whole sentence (`wholeSentence`): the
 *      reason said in it stays with it, as its body and, when the model's
 *      own wording of it was dropped (rule 8), as its rationale.
 *  10. DRAWN BEFORE (round 24, a re-import of a moved vault). A record drawn
 *      again from a note that an earlier import already read is linked to the
 *      older record, not made twice (`drawnBeforeMatch`). Only the records
 *      already drawn from the SAME note are compared, never the pod at large.
 *      An older record that is only a copy of the note (`isNoteStandIn`) is
 *      not linked: an idea that matches it folds into the note.
 *
 * Pure. No I/O.
 */

import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { isGlueWord, STOPWORDS } from "../utils/glue-words.js";
import { noteTags } from "./import-adapters.js";

/**
 * The link from a record drawn out of a note to that note: the record
 * `derived_from` the note (the default relation def). Before round 17 it was
 * the generic `references` from the note, which made three quarters of an
 * import's links read as references and left none for the real ones (round
 * 16 on S3: 77%). Readers that ask "what was drawn out of this note" read
 * this type, in this direction.
 */
export const DRAWN_FROM_NOTE_RELATION = "derived_from";

/** A record as the model returned it, after its title was settled. */
export interface ExtractedRecordInput {
  slug: string;
  title: string;
  content?: string;
  description?: string;
  properties?: Record<string, unknown>;
  /**
   * The passage of the note the record was drawn from, as the model quoted
   * it (rule 7); also read from `properties.excerpt`, which the model fills
   * when its output schema has no such field.
   */
  excerpt?: string;
}

export type ExtractedRecordDropReason =
  | "section-copy"
  | "no-own-content"
  /** Past its note's cap (`drawnRecordCap`): others of the note had more of their own. */
  | "over-note-cap"
  /** The note itself restated (rule 6): its links and description go to the note. */
  | "restates-note"
  /**
   * One record per section (rule 6): another record of its section was kept,
   * or the section is too short to give one. Its links go to the note; its
   * description never does (a part of the note is not the note).
   */
  | "section-limit";

/** A field of a kind, as the pod declares it. */
export interface KindField {
  slug: string;
  displayName?: string;
  /** The property's value type: string, number, boolean, date, entity_id, array, object... */
  valueType?: string;
  required?: boolean;
  /** The values it may take, when it declares a closed list. */
  options?: ReadonlyArray<string>;
}

/** A kind the pod can create, as it declares itself (`buildKindShapes`). */
export interface KindShape {
  slug: string;
  displayName?: string;
  description?: string;
  fields: ReadonlyArray<KindField>;
}

/** What the import knows around one record, beyond the record itself. */
export interface ExtractedRecordContext {
  /** The pod's kinds by slug: what a kind declares (rule 4). Absent: rule 4 reads names only. */
  kinds?: ReadonlyMap<string, KindShape>;
  /**
   * The model linked it to another record of the same note. `false` (known
   * unlinked) lets rule 5 drop a stripped copy; absent, it is not applied.
   */
  linkedToRecord?: boolean;
  /** A person of the same note is linked to it by a typed link (works at, founded...). */
  linkedToPerson?: boolean;
  /**
   * How many OTHER records of the same note link to it (rule 6). Absent:
   * rule 6 is not applied.
   */
  linkedFromRecords?: number;
  /** The title of the note it was drawn out of (rule 6). */
  sourceTitle?: string;
  /** What the note says outside its body: title, tags, frontmatter (rule 8). */
  noteHeader?: string;
  /** The tags the note declares (rule 8): a record has no other tag. */
  noteTags?: ReadonlyArray<string>;
  /**
   * Segment-first import (plan 4ad38d8f, the units engine): the record is the
   * label of one unit of its note, cut by rule. `text` is the unit, its
   * passage as written (absent for a name the unit mentions). The passage is
   * then not searched for, widened or weighed (rules 20 and 21 go), the
   * restatement folds do not run (rules 30 to 32), and fields are checked
   * against the unit only (rule 27, scoped to the unit).
   */
  unit?: { text?: string };
}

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
  /** The passage of the note it was drawn from, found in it (rule 7). */
  excerpt?: string;
  /** The model quoted a passage that is not in the note (dropped). */
  excerptRejected: boolean;
  /** Fields dropped as invented (rule 8), by name. */
  inventedFields: string[];
  /** Fields left out because the record says them already, by name. */
  repeatedFields?: string[];
  properties: Record<string, unknown>;
  /** A URL-only record: the key that makes one record per link. */
  urlKey?: string;
  /** Why it is not made. */
  dropReason?: ExtractedRecordDropReason;
  /**
   * Not made because a description is all it has: still linked when the pod
   * already holds the record.
   */
  describedOnly?: boolean;
  /** A folded record's description may go to the note (rule 6). */
  summarisesNote?: boolean;
  /**
   * The model drew it as a person or an organisation (`IDENTITY_KINDS`),
   * whatever kind it is made as: rule 6 never folds it.
   */
  drawnAsIdentity?: boolean;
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

export const ORGANISATION_KINDS = new Set([
  "company",
  "organization",
  "organisation",
]);

/**
 * Kinds that name someone or an organisation (rule 6): a record the model
 * drew as one is never folded as a restatement of its note, nor limited to
 * one per section, even when rule 4 retyped it for want of evidence.
 */
const IDENTITY_KINDS = new Set(["person", ...ORGANISATION_KINDS]);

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
  BOOKKEEPING_KEYS.has(k) ||
  /status$/i.test(k) ||
  /confidence$/i.test(k) ||
  // The files a record was read from ("tr_sources"): where, not what.
  /sources$/i.test(k);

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

/** Most words a loosely written name has (rule 1): "Spoke cyclery". */
export const LOOSE_NAME_MAX_WORDS = 3;

/**
 * Written loosely like a name (rule 1): one to LOOSE_NAME_MAX_WORDS words,
 * particles aside, the first capitalised, and no word naming a class of thing
 * (an organisation or product noun: "Incubateur de quartier" is a concept).
 * Only read with evidence of an organisation. Pure.
 */
export function isLooseName(title: string): boolean {
  const tokens = title
    .normalize("NFC")
    .trim()
    .split(/\s+/)
    .filter(
      (t) => t && !(PARTICLES.has(t.toLowerCase()) && t === t.toLowerCase())
    );
  if (tokens.length === 0 || tokens.length > LOOSE_NAME_MAX_WORDS) return false;
  if (!startsUpper(stripElision(tokens[0]!).replace(/^[("'“«]+/, "")))
    return false;
  return !foldedWords(title).some(
    (w) =>
      ORGANISATION_NOUNS.has(w) ||
      ORGANISATION_NOUNS.has(singular(w)) ||
      PRODUCT_NOUNS.has(w) ||
      PRODUCT_NOUNS.has(singular(w))
  );
}

/** Other records of a note linking to one that make it a stand-in (rule 6). */
export const RESTATEMENT_MIN_INBOUND = 2;

/** Title words that say nothing of the subject (rule 6). */
const TITLE_FILLER = new Set([
  "the",
  "a",
  "an",
  "of",
  "and",
  "et",
  "le",
  "la",
  "les",
  "un",
  "une",
  "de",
  "du",
  "des",
]);

/**
 * A record drawn out of a note stands in for the note itself (rule 6): a
 * `note` with no body of its own, that RESTATEMENT_MIN_INBOUND or more other
 * records of the note link to, whose title shares a word with the note's.
 * Pure.
 */
export function restatesSourceNote(input: {
  slug: string;
  title: string;
  hasOwnBody: boolean;
  linkedFromRecords?: number;
  sourceTitle?: string;
}): boolean {
  if (input.slug !== "note" || input.hasOwnBody) return false;
  if ((input.linkedFromRecords ?? 0) < RESTATEMENT_MIN_INBOUND) return false;
  if (!input.sourceTitle) return false;
  const noteWords = new Set(
    foldedWords(input.sourceTitle).filter((w) => !TITLE_FILLER.has(w))
  );
  return foldedWords(input.title).some((w) => noteWords.has(w));
}

/**
 * Asked of the structuring model for every record (rules 7 and 8). The code
 * checks the passage is in the note and drops what it does not state, whatever
 * the model answers. Passed to `assembleStructureContext` as an explicit
 * instruction, so it counts inside the IS `instructions` budget; keep it short,
 * every character here is one less for the person's guidelines.
 */
export const EXCERPT_INSTRUCTION = [
  "For EVERY entity, set `excerpt` (else `properties.excerpt`) to the passage of the note it was drawn from, copied VERBATIM: no summary, rewording or ellipsis; the lines that say what it is about.",
  'Never state what the note does not: leave a status, confidence or verdict empty unless the note says it, and never pick "Other" or "Unknown" to fill a list.',
  'A choice the note states ("we opted for", "nous avons opté pour", "Solution:") is a `decision`.',
  "Write `title` and `summary` in the language of that passage.",
].join(" ");

/** An excerpt shorter than this is a word or two, found in any note. */
export const EXCERPT_MIN_CHARS = 10;

/** A passage with fewer content words than this is a label, not a record. */
export const EXCERPT_MIN_WORDS = 2;
/**
 * From this many content words, a passage sharing no word with the record is
 * still kept: notes are French or English and titles often the other, so a
 * whole sentence may share none. Shorter, it is a stray line.
 */
export const UNRELATED_EXCERPT_MIN_WORDS = 6;

/** Folded, singular words that say something (no article, preposition…). */
const contentWords = (text: string): string[] =>
  foldedWords(text)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map(singular);

const isHeadingOnly = (passage: string): boolean =>
  passage
    .split("\n")
    .filter((l) => l.trim())
    .every((l) => HEADING.test(l));

/**
 * Is a passage of headings alone a whole section of the note with no text
 * (`noteSections`): an idea named by its heading alone? Pure.
 */
const isWholeBareSection = (passage: string, source: SourceText): boolean => {
  const flat = collapse(passage);
  return noteSections(source.body).some(
    (s) => s.sentences === 0 && s.collapsed === flat
  );
};

/**
 * A passage of headings alone read with the text they open: through the end
 * of the section it ends in (`noteSections`), as written. A heading names the
 * text under it, and that text is what carries a record drawn from it (round
 * 31: "## Ambitions" and "## Flours: farine/flour => 12" were refused as
 * headings alone, so their sections folded as "no passage carries it"). Any
 * other passage, or one already at its section's end, as it is. Pure.
 */
function withSectionText(passage: string, source: SourceText): string {
  if (!isHeadingOnly(passage)) return passage;
  const flat = collapse(passage);
  const at = source.collapsed.indexOf(flat);
  if (at < 0) return passage;
  // The sections joined by one space are the collapsed note.
  let end = -1;
  for (const s of noteSections(source.body)) {
    if (!s.collapsed) continue;
    end += 1 + s.collapsed.length;
    if (end >= at + flat.length) break;
  }
  if (end <= at + flat.length) return passage;
  const span = passageSpan(source.collapsed.slice(at, end), source);
  return span ? source.body.slice(span.start, span.end) : passage;
}

/**
 * Does a passage of the note carry the record? Not headings alone (unless
 * they are a whole section with no text, `isWholeBareSection`), not a single
 * word, and a short one shares a word with what the record says (`said`: its
 * title and claim), itself or through the heading or table header its first
 * line is read under. Pure.
 */
function carriesRecord(
  passage: string,
  said: string,
  source: SourceText
): boolean {
  if (isHeadingOnly(passage) && !isWholeBareSection(passage, source))
    return false;
  const words = contentWords(passage);
  if (words.length < EXCERPT_MIN_WORDS) return false;
  if (words.length >= UNRELATED_EXCERPT_MIN_WORDS) return true;
  const first = normLine(passage.trim().split("\n")[0]!);
  const above = source.context?.get(first)?.join(" ") ?? "";
  const saidWords = new Set(contentWords(said));
  return [...words, ...contentWords(above)].some((w) => saidWords.has(w));
}

/**
 * The first block of the note (cut at blank lines and headings) that names
 * `title` and says something besides the name, as written. Pure.
 */
function namingPassage(title: string, source: SourceText): string | undefined {
  const named = namesAsWords(title);
  if (!named) return undefined;
  const name = new Set(contentWords(title));
  return source.blocks.find(
    (block) =>
      named(fold(collapse(block))) &&
      !isHeadingOnly(block) &&
      contentWords(block).some((w) => !name.has(w))
  );
}

/** Is `text` the note's own words (whitespace collapsed)? Pure. */
export function isInNote(text: string, source: SourceText): boolean {
  return source.collapsed.includes(collapse(text));
}

/**
 * The model's quoted passage when it IS in the note (whitespace collapsed,
 * otherwise verbatim), else undefined (rule 7). Never repaired: a passage
 * the model changed is not the note's (a decision may still get the note's
 * own sentence, `quotedSentence`). Returns the passage as written, line
 * breaks and markdown kept. Pure.
 */
export function verifiedExcerpt(
  excerpt: unknown,
  source: SourceText
): string | undefined {
  if (typeof excerpt !== "string") return undefined;
  const flat = collapse(excerpt);
  if (flat.length < EXCERPT_MIN_CHARS) return undefined;
  return source.collapsed.includes(flat) ? excerpt.trim() : undefined;
}

/**
 * Where `passage` sits in the note as written, whitespace aside. Pure. One
 * search in the note with its whitespace collapsed, then the offsets walked
 * back to the note as written, so the cost stays linear in the note.
 */
function passageSpan(
  passage: string,
  source: SourceText
): { start: number; end: number } | undefined {
  const flat = collapse(passage);
  if (!flat) return { start: 0, end: 0 };
  const { body } = source;
  // The note as written with only its whitespace collapsed (no other change),
  // so each offset in it maps straight back onto `body`.
  const collapsed = body.replace(/\s+/g, " ").trim();
  const at = collapsed.indexOf(flat);
  if (at === -1) return undefined;
  let b = 0;
  while (b < body.length && /\s/.test(body[b]!)) b++;
  // Each collapsed space stands for a run of whitespace in the note as written.
  const walk = (from: number, to: number): void => {
    for (let c = from; c < to; c++) {
      if (collapsed[c] === " ") while (/\s/.test(body[b]!)) b++;
      else b++;
    }
  };
  walk(0, at);
  const start = b;
  walk(at, at + flat.length - 1);
  const end = b + 1;
  return { start, end };
}

/**
 * A passage widened to the whole sentences it cuts: from the line start or
 * the last full stop before it, to the line end or the next full stop. As
 * it is when only a list marker would be added. Pure.
 */
export function wholeSentence(passage: string, source: SourceText): string {
  const span = passageSpan(passage, source);
  if (!span) return passage;
  let start = 0;
  for (const stop of source.body
    .slice(0, span.start)
    .matchAll(/\n|[.!?\u2026]\s+/g))
    start = (stop.index ?? 0) + stop[0].length;
  let end = span.end;
  if (!/[.!?\u2026]$/.test(passage)) {
    const stop = /[.!?\u2026](?=\s|$)|\n/.exec(source.body.slice(span.end));
    end = stop
      ? span.end + stop.index + (stop[0] === "\n" ? 0 : 1)
      : source.body.length;
  }
  const added =
    source.body.slice(start, span.start) + source.body.slice(span.end, end);
  return /\p{L}/u.test(added) ? source.body.slice(start, end).trim() : passage;
}

/** A run of this many words in a row, found in a sentence, quotes it. */
export const QUOTED_SENTENCE_MIN_WORDS = 8;

/**
 * The sentence of the note a passage quotes without being verbatim: a curly
 * apostrophe for a straight one, a full stop added where the model cut, an
 * ellipsis, two sentences joined over the heading between them. What comes
 * back is the NOTE's sentence, never the model's text: the one holding the
 * most of the passage's runs of QUOTED_SENTENCE_MIN_WORDS words. A reworded
 * or translated passage has no such run and gets none. Pure.
 */
export function quotedSentence(
  excerpt: unknown,
  source: SourceText
): string | undefined {
  if (typeof excerpt !== "string") return undefined;
  const runsOf = (text: string) =>
    wordRuns(wordsOf(text), QUOTED_SENTENCE_MIN_WORDS);
  const quoted = new Set(runsOf(excerpt));
  let best: string | undefined;
  let most = 0;
  for (const sentence of source.body.split(/\n|(?<=[.!?\u2026])\s+/)) {
    const shared = runsOf(sentence).filter((run) => quoted.has(run)).length;
    if (shared > most) {
      most = shared;
      best = sentence.trim();
    }
  }
  return best;
}

/**
 * Does what was said of a folded record speak for the whole note (rule 6)?
 * In a short note, yes. In a longer one only when the record's passage covers
 * most of it: otherwise it is about one part. Pure.
 */
function speaksForNote(
  passage: string | undefined,
  source: SourceText
): boolean {
  const noteLength = source.collapsed.length;
  if (noteLength <= SHORT_FILE_NOTE_MAX_CHARS) return true;
  return (
    collapse(passage ?? "").length / noteLength >= FILE_NOTE_RESTATEMENT_SHARE
  );
}

/**
 * A "short file note" is at most this many characters once collapsed. The
 * restated notes of round 21 were 194, 263 and 357 characters and a 2-line
 * note; a longer note holds several ideas, each of which is a record.
 */
export const SHORT_FILE_NOTE_MAX_CHARS = 1500;
/**
 * The share of a short note's text a record's passage covers to be a
 * restatement of it. 0.6: the model leaves out the heading and a few words
 * ("# Strong force", a trailing link), which is under 15% of such a note,
 * while two or three ideas of one short note each cover well under half of
 * it. Above 0.6 the record IS the note.
 */
export const FILE_NOTE_RESTATEMENT_SHARE = 0.6;

/**
 * A note of at most this many characters once collapsed (frontmatter aside) IS
 * the atomic idea, so splitting it restates it (rule 6): the model rewords, and
 * passage coverage misses it. 600: the restated notes of the reviewed vault
 * imports were 194 to about 400 characters; the notes worth splitting (meeting
 * notes) were over 1,500.
 */
export const ATOMIC_NOTE_MAX_CHARS = 600;

/**
 * Kinds that carry their own lifecycle are acts (something to do, attend or
 * settle), not a restatement of an idea.
 */
const ACT_KINDS = new Set(["task", "event", "decision"]);

/**
 * A record of any kind but a named one (a person, an organisation, a place or
 * a link is a node others link to) restates an atomic note; an act of it
 * (`ACT_KINDS`) does not. Pure.
 */
export function restatesAtomicNote(input: {
  slug: string;
  urlKey?: string;
  source: SourceText;
}): boolean {
  if (input.urlKey || NAMED_KINDS.has(input.slug)) return false;
  if (ACT_KINDS.has(input.slug)) return false;
  const noteLength = input.source.collapsed.length;
  return noteLength > 0 && noteLength <= ATOMIC_NOTE_MAX_CHARS;
}

/**
 * A record of any kind but a named one whose passage covers most of a short
 * file note restates it (rule 6, widened). A person, an organisation, a place
 * or a link is a node others link to, never folded; nor is an act of an atomic
 * note. Pure.
 */
export function restatesShortFileNote(input: {
  slug: string;
  urlKey?: string;
  passage?: string;
  source: SourceText;
}): boolean {
  if (!input.passage || input.urlKey || NAMED_KINDS.has(input.slug))
    return false;
  const noteLength = input.source.collapsed.length;
  if (noteLength === 0 || noteLength > SHORT_FILE_NOTE_MAX_CHARS) return false;
  if (ACT_KINDS.has(input.slug) && noteLength <= ATOMIC_NOTE_MAX_CHARS)
    return false;
  return (
    collapse(input.passage).length / noteLength >= FILE_NOTE_RESTATEMENT_SHARE
  );
}

/** A section of this many sentences or fewer gives no record of its own. */
export const SECTION_FOLD_MAX_SENTENCES = 2;

/**
 * The sentences of one line: a line or bullet with words is at least one, and
 * each ".", "!", "?" or "…" followed by a space starts another.
 */
const sentencesOfLine = (line: string): number =>
  normLine(line)
    .split(/(?<=[.!?…])\s+/)
    .filter((part) => /[\p{L}\p{N}]/u.test(part)).length;

/** A list line at the note's top level (column 0): "2. Treasurer", "- Treasurer". */
const OUTLINE_ITEM = /^(?:\d{1,3}[.)]|[-*+])[ \t]/;
/** A numbered title line, up to 3 spaces in (a deeper indent is a nested item). */
const NUMBERED_TITLE = /^ {0,3}\d{1,3}[.)][ \t]/;
/** A bullet line ("-", "*", "+"), up to 3 spaces in. */
const BULLET_LINE = /^ {0,3}[-*+][ \t]/;
/** An outline line of at most this many words, with no sentence end, is a title. */
export const OUTLINE_TITLE_MAX_WORDS = 8;

/**
 * Does line `i` open a section of an outline? A list line at the note's top
 * level that reads as a title (at most OUTLINE_TITLE_MAX_WORDS words, no
 * sentence end, not a task) and has text under it: its next line with words
 * is not another top-level list line or a heading. A flat list ("- Rye",
 * "- Barley") is items of one section, not sections: no line has text of
 * its own under it. A numbered title ("2. Treasurer", up to 3 spaces in)
 * followed by bullet lines of the other marker kind opens a section too: the
 * bullets are its text; so does a "-", "*" or "+" title ending in ":" followed
 * by bullets of another marker kind at the same level. Pure.
 */
function opensOutlineSection(lines: ReadonlyArray<string>, i: number): boolean {
  const line = lines[i]!;
  const numbered = NUMBERED_TITLE.exec(line);
  const marker = numbered ?? OUTLINE_ITEM.exec(line);
  if (!marker) return false;
  const text = line.slice(marker[0].length).trim();
  if (/^\[[ xX]\]/.test(text)) return false;
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length === 0 || words.length > OUTLINE_TITLE_MAX_WORDS)
    return false;
  if (/[.!?…;,]$/.test(text.replace(/(?<![*_])[*_]+$/, ""))) return false;
  for (let j = i + 1; j < lines.length; j++) {
    const next = lines[j]!;
    if (!next.trim()) continue;
    if (numbered && BULLET_LINE.test(next)) return true;
    // A bullet title ending in ":" over bullets of another marker ("+ Title:",
    // then "- a"): the other marker says they are its text, not siblings.
    // Same marker is a flat list; no colon is a mixed list ("- pro", "+ con").
    if (
      !numbered &&
      text.endsWith(":") &&
      BULLET_LINE.test(next) &&
      next.trim()[0] !== line[0]
    )
      return true;
    return (
      !OUTLINE_ITEM.test(next) &&
      !NUMBERED_TITLE.test(next) &&
      !HEADING.test(next)
    );
  }
  return false;
}

/** A heading line's level: the number of its "#". */
const HEADING_LEVEL = /^\s*(#{1,6})\s/;

/**
 * A note's sections: each heading line, or outline line
 * (`opensOutlineSection`), with the text under it, up to the next one; the
 * whole note when it has none. A heading with no text of its own opens the
 * section below it when that one is deeper ("## Ambitions" over "### Create
 * a platform"): sections are counted at the deepest heading. A heading of the
 * same level or higher after it starts a section of its own: a heading with
 * nothing under it is an idea named by its heading alone (round 31: four
 * "###" ideas with no text were one section). `collapsed` includes the
 * headings; `sentences` counts the text only; `titled` is true when a heading
 * or outline title comes before the section's text (an idea the author
 * named). Pure.
 */
export function noteSections(
  body: string
): Array<{ collapsed: string; sentences: number; titled: boolean }> {
  return walkNoteSections(body).map((s) => ({
    collapsed: collapse(s.lines.join("\n")),
    sentences: s.sentences,
    titled: s.titled,
  }));
}

/** One section of a note as `walkNoteSections` cuts it. */
export interface WalkedSection {
  /** Index of its first line in the note's lines (split at "\n"). */
  first: number;
  lines: string[];
  /**
   * Per line: "heading" for a "#" heading, "outline" for an outline title
   * (`opensOutlineSection`), "text" for any other line.
   */
  roles: Array<"heading" | "outline" | "text">;
  sentences: number;
  titled: boolean;
}

/**
 * Per line: is it part of a fenced code block, the fence lines included? A
 * line starting with ``` or ~~~ (up to 3 spaces in) opens one; a line of the
 * same mark, at least as long and alone, closes it. An unclosed fence runs to
 * the end of the note. A "# comment" or "- flag" in there is code. Pure.
 */
export function fencedLines(lines: ReadonlyArray<string>): boolean[] {
  let open: string | undefined;
  return lines.map((line) => {
    // Backticks after a ``` mark make it inline code, not a fence.
    const [, mark, rest] =
      /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/s.exec(line) ?? [];
    if (open === undefined) {
      open = mark;
      return mark !== undefined;
    }
    if (mark?.startsWith(open) && !rest!.trim()) open = undefined;
    return true;
  });
}

/**
 * The one walk over a note's lines behind its sections: `noteSections`
 * (rule 6) and the import's units (`note-units.ts`) both cut here, so a
 * section is the same thing for both. Every line of the note is in exactly
 * one section, in order. Pure.
 */
export function walkNoteSections(body: string): WalkedSection[] {
  const sections: Array<
    WalkedSection & {
      /** Level of its last "#" heading while it has no text yet, else 0. */
      depth: number;
    }
  > = [
    { first: 0, lines: [], roles: [], sentences: 0, titled: false, depth: 0 },
  ];
  const lines = body.split("\n");
  const fenced = fencedLines(lines);
  for (const [i, line] of lines.entries()) {
    const role = fenced[i]
      ? "text"
      : HEADING.test(line)
        ? "heading"
        : opensOutlineSection(lines, i)
          ? "outline"
          : "text";
    const heading = role !== "text";
    const level = fenced[i] ? 0 : (HEADING_LEVEL.exec(line)?.[1]!.length ?? 0);
    let section = sections[sections.length - 1]!;
    // A "#" heading never joins a section an outline title opened: that
    // title has no level, so the heading is not under it.
    if (
      heading &&
      (section.sentences > 0 ||
        (level > 0 && section.titled && section.depth === 0) ||
        (level > 0 && section.depth > 0 && level <= section.depth))
    ) {
      section = {
        first: i,
        lines: [],
        roles: [],
        sentences: 0,
        titled: false,
        depth: 0,
      };
      sections.push(section);
    }
    if (heading && section.sentences === 0) section.titled = true;
    if (level > 0 && section.sentences === 0) section.depth = level;
    section.lines.push(line);
    section.roles.push(role);
    if (!heading) section.sentences += sentencesOfLine(line);
  }
  return sections.map((s) => ({
    first: s.first,
    lines: s.lines,
    roles: s.roles,
    sentences: s.sentences,
    titled: s.titled,
  }));
}

/**
 * The records of a note past the one-per-section rule (rule 6): the index of
 * each → the index of the record kept in its place, or null when its section
 * is too short to give any.
 * Only a kept record of rule 6's kinds is limited, never one drawn as a
 * person or an organisation (`drawnAsIdentity`). Its section is the one
 * holding most of its verified passage; a record with no such passage is
 * placed only in a note of one section (elsewhere nothing says where it is
 * from, so it stays). The record whose passage carries the most signal
 * (`passageSignal`) is kept, then the one covering most of the section, the
 * first on a tie; an untitled section of SECTION_FOLD_MAX_SENTENCES or
 * fewer keeps only a record with signal (a section that opens with its own
 * heading or outline title is never folded for being short). Pure.
 */
export function recordsPastSectionLimit(
  records: ReadonlyArray<{
    keep: boolean;
    slug: string;
    urlKey?: string;
    excerpt?: unknown;
    drawnAsIdentity?: boolean;
  }>,
  body: string
): Map<number, number | null> {
  const source = sourceText(body);
  const sections = noteSections(body).filter((s) => s.collapsed);
  // The sections joined by one space are the collapsed note.
  let end = -1;
  const spans = sections.map((s) => {
    const start = end + 1;
    end = start + s.collapsed.length;
    return { start, end, sentences: s.sentences, titled: s.titled };
  });
  const short = new Set<number>();
  // Past the section's one record: the record's index → its section.
  const outranked = new Map<number, number>();
  const best = new Map<
    number,
    { index: number; covered: number; signal: number }
  >();
  records.forEach((record, index) => {
    if (!record.keep || record.urlKey || record.drawnAsIdentity) return;
    if (NAMED_KINDS.has(record.slug) || ACT_KINDS.has(record.slug)) return;
    const passage = verifiedExcerpt(record.excerpt, source);
    const signal = passageSignal(passage);
    let section = spans.length === 1 ? 0 : -1;
    let covered = 0;
    if (passage) {
      const flat = collapse(passage);
      const at = source.collapsed.indexOf(flat);
      spans.forEach((span, i) => {
        const overlap =
          Math.min(span.end, at + flat.length) - Math.max(span.start, at);
        if (overlap > covered) {
          covered = overlap;
          section = i;
        }
      });
    }
    if (section < 0) return;
    if (
      spans[section]!.sentences <= SECTION_FOLD_MAX_SENTENCES &&
      !spans[section]!.titled &&
      !signal
    ) {
      short.add(index);
      return;
    }
    const held = best.get(section);
    if (!held) best.set(section, { index, covered, signal });
    else if (
      signal > held.signal ||
      (signal === held.signal && covered > held.covered)
    ) {
      outranked.set(held.index, section);
      best.set(section, { index, covered, signal });
    } else outranked.set(index, section);
  });
  // Read once every record is in: a record kept early may be outranked later.
  const past = new Map<number, number | null>();
  records.forEach((_, index) => {
    const section = outranked.get(index);
    if (section !== undefined) past.set(index, best.get(section)!.index);
    else if (short.has(index)) past.set(index, null);
  });
  return past;
}

/** A pattern of whole words; a cue ending in "*" matches any ending. */
const wordCues = (cues: string): string =>
  `(?<![\\p{L}\\p{N}])(?:${cues.replace(/\*/g, "\\p{L}*")})(?![\\p{L}\\p{N}])`;

/**
 * A sentence that ends in "?", with or without the French space before it.
 * A "?" inside an address or alone in a table cell is not one.
 */
const QUESTION_ASKED =
  /(?<=[\p{L}\p{N})\]"'»”*_%]\s?)\?+(?=["'»”)\]*_]*(?:\s|$))/u;

/** An open question said in words: named as one, or an avowed unknown. */
const OPEN_QUESTION_CUES =
  "open question*|question*|unclear|to be confirmed|tbd|à voir|à confirmer|à clarifier|à définir|à creuser|we don['’]t know|we do not know|no idea|on ne sait pas|je ne sais pas";

/**
 * A slot left open with question marks (round 29: "for the gate : ??
 * (try Elm)"): "??" standing alone, or "?" right after a label's ":" or "=".
 * One "?" alone in a table cell is not one.
 */
const OPEN_SLOT = /(?<![\p{L}\p{N}?])\?{2,}(?!\S)|[:=][ \t]*\?+(?=\s|$)/u;

/** An open question: said in words, asked, or a slot left open. */
const OPEN_QUESTION = new RegExp(
  `${wordCues(OPEN_QUESTION_CUES)}|${QUESTION_ASKED.source}|${OPEN_SLOT.source}`,
  "iu"
);

/**
 * Does a passage leave a question open (`OPEN_QUESTION`)? Such a record is
 * never a restatement of its note (rule 6): the note does not answer it. Pure.
 */
export function asksOpenQuestion(passage: string | undefined): boolean {
  return (
    Boolean(passage) && OPEN_QUESTION.test(collapse(passage!).normalize("NFC"))
  );
}

/**
 * The records of `kept`'s section that would take its place, best first, as
 * `recordsPastSectionLimit` ranks them: each is the one kept when every record
 * before it is set aside. Empty for a record that rule does not limit. A
 * section too short to give a record without signal still gives none. Pure.
 */
export function sectionRunnersUp(
  records: Parameters<typeof recordsPastSectionLimit>[0],
  body: string,
  kept: number
): number[] {
  const first = recordsPastSectionLimit(records, body);
  const aside = new Set([kept]);
  const order: number[] = [];
  for (;;) {
    const past = recordsPastSectionLimit(
      records.map((r, i) => (aside.has(i) ? { ...r, keep: false } : r)),
      body
    );
    // Only the section of what was set aside can give a record back.
    const next = records.findIndex(
      (r, i) => r.keep && first.has(i) && !past.has(i) && !aside.has(i)
    );
    if (next < 0) return order;
    order.push(next);
    aside.add(next);
  }
}

/**
 * What makes a passage a point of its own (round 27, founder default:
 * English and French word lists): a need, options or possible solutions, a
 * decision, an open question, a strategy point. Each matches whole words,
 * any case; a cue ending in "*" matches any ending. A question the note
 * itself asks is an open question too (round 28: "What about gravity, and how
 * to link it to the fermentation theory ?" had no cue word).
 */
const SIGNAL_CUES: ReadonlyArray<RegExp> = [
  // A need.
  wordCues(
    "need|needs|needed|require|requires|required|requirement*|besoin*|nécessaire*|nécessite*|il faut|requis"
  ),
  // Options or possible solutions.
  wordCues("option*|alternative*|solution*|piste*|possibilité*"),
  // A decision.
  wordCues(
    "decide|decided|decision*|agreed|we chose|décid*|décision*|validé*|retenu*"
  ),
  // An open question: in words, asked, or a slot left open. One kind,
  // counted once.
  OPEN_QUESTION.source,
  // A strategy point.
  wordCues(
    "strategy|strategies|strategic|priority|priorities|roadmap|stratégi*|priorité*"
  ),
].map((pattern) => new RegExp(pattern, "iu"));

/**
 * How many kinds of point a passage states (`SIGNAL_CUES`): 0 for none or no
 * passage. A need and its options is 2. Pure.
 */
export function passageSignal(passage: string | undefined): number {
  if (!passage) return 0;
  const text = collapse(passage).normalize("NFC");
  return SIGNAL_CUES.filter((cue) => cue.test(text)).length;
}

/** Values that say "no answer" in a closed list (rule 8), folded. */
const CATCH_ALL_VALUES = new Set([
  "other",
  "others",
  "unknown",
  "n/a",
  "misc",
  "miscellaneous",
  "unspecified",
  "tbd",
  "autre",
  "autres",
  "inconnu",
]);

/** A field that judges (rule 8): a status, a confidence, a verdict. */
const isJudgementKey = (k: string): boolean =>
  /(status|confidence|verdict)$/i.test(k);

/** A text as compared for an alias: case, accents, spacing and final stop aside. */
const aliasKey = (text: string): string =>
  fold(text)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?<![.!\u2026])[.!\u2026]+$/, "");

const NEVER_CATCH_ALL = new Set(["title", "content", "description", "tags"]);

/** Keys of the record itself: a model copy of one is not a field (rule 8). */
const SYSTEM_KEYS = new Set([
  "id",
  "entityid",
  "userid",
  "workspaceid",
  "projectid",
  "profileid",
  "profileslug",
  "title",
  "content",
]);
const isSystemKey = (k: string): boolean =>
  SYSTEM_KEYS.has(k.toLowerCase().replace(/[^a-z]/g, ""));

/** A field that explains (rule 8): free text that says why, or what. */
const isExplanationKey = (k: string): boolean =>
  /^(ek_why|why|rationale|reason|description)$/i.test(k);

/**
 * The share of an explanation's content words the note has for it to be the
 * note's. On the reviewed vault import the invented explanations scored 0 to
 * 0.67 (they reuse the subject's own words: "Basic structure of the Standard
 * Model of particle physics") and the ones taken from the note 0.83 to 1.
 */
export const STATED_EXPLANATION_SHARE = 0.75;

/** The field that states a claim (rule 8). */
const isClaimKey = (k: string): boolean => /^(ek_)?claim$/i.test(k);

/**
 * Number words, English and French, by value. "one", "un" and "une" are left
 * out: they are mostly articles and pronouns.
 */
const NUMBER_WORDS = new Map<string, number>([
  ...[
    "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty",
    "deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize",
  ].flatMap((list) =>
    list.split(" ").map((word, i): [string, number] => [word, i + 2])
  ),
  ...Object.entries({
    thirty: 30,
    forty: 40,
    fifty: 50,
    sixty: 60,
    seventy: 70,
    eighty: 80,
    ninety: 90,
    hundred: 100,
    thousand: 1000,
    million: 1000000,
    vingt: 20,
    trente: 30,
    quarante: 40,
    cinquante: 50,
    soixante: 60,
    cent: 100,
    mille: 1000,
  }),
]);

/** The numbers a text states, in digits or words. Pure. */
function statedNumbers(text: string): string[] {
  const digits =
    text
      // "1,000" and "1 000" are one number.
      .replace(/(\d)[ ,\u00a0\u202f](?=\d{3}(?!\d))/g, "$1")
      .match(/\d+(?:[.,]\d+)?/g) ?? [];
  return [
    ...digits.map((d) => d.replace(",", ".")),
    ...foldedWords(text).flatMap((w) => {
      const n = NUMBER_WORDS.get(w);
      return n ? [String(n)] : [];
    }),
  ];
}

/**
 * Words that frame a `description` and assert nothing of their own: "these",
 * "their", "working on". Folded.
 */
const FRAMING_WORDS = new Set(
  (
    "their its these those they them " +
    "doing work works working offer offers offering provide provides providing " +
    "develop develops developing focus focuses focused focusing " +
    "aim aims aiming specialised specialized specialises specializes " +
    "specialising specializing " +
    "leur leurs propose proposant developpe developpant travaille travaillant " +
    "specialise specialisee"
  ).split(" ")
);

/** On an organisation's record these only say its kind again. Folded. */
const ORGANISATION_KIND_WORDS = new Set(
  "company startup firm organisation organization entreprise societe".split(" ")
);

/**
 * `noteWords` are folded and singular. With `kind` (a `description` of a
 * record of that kind), a framing word the note does not have counts neither
 * for nor against: a note of three words is not outvoted by the sentence put
 * around them ("A company working on tandem"). Pure.
 */
function mostlyStated(
  value: unknown,
  noteWords: Set<string>,
  kind?: string
): boolean {
  const frames = (w: string): boolean =>
    kind !== undefined &&
    (FRAMING_WORDS.has(w) ||
      (ORGANISATION_KINDS.has(kind) && ORGANISATION_KIND_WORDS.has(w)));
  const words = foldedWords(String(value)).filter(
    (w) =>
      w.length > 1 &&
      !isGlueWord(w) &&
      (noteWords.has(singular(w)) || !frames(w))
  );
  const said = words.filter((w) => noteWords.has(singular(w)));
  return (
    words.length > 0 && said.length / words.length >= STATED_EXPLANATION_SHARE
  );
}

/** A tag as compared: case, accents, spaces, `_` and `-` aside. */
const tagKey = (tag: string): string => fold(tag).replace(/[\s_-]+/g, "");

/**
 * A field that classifies (rule 8). Declared as free text on the pod's kinds,
 * so no option list says it is a pick.
 */
const isClassificationKey = (k: string): boolean =>
  /(industry|sector|category)$/i.test(k);

/**
 * Rule 8. A status, confidence or verdict field is kept only when its value
 * is stated by the excerpt (every word of it is a word of the excerpt); a
 * string that is a catch-all is dropped whatever the field; an empty string
 * is dropped. With `note` (the whole note's text, the kind's fields and the
 * note's declared tags), a claim states no number its passage does not, an
 * option or classification value needs its words in the note, an explanation most of its words (`STATED_EXPLANATION_SHARE`; a
 * `description` only when the record has a body of its own), a
 * date field a day the note states unambiguously, a knowledge form one the
 * passage states (as a status), and tags are only those the
 * note declares, in its spelling. Pure.
 */
export function withoutInvention(
  properties: Record<string, unknown>,
  excerpt: string | undefined,
  note?: {
    text: string;
    fields: ReadonlyArray<KindField>;
    tags?: ReadonlyArray<string>;
    /** The record's kind. */
    kind?: string;
    /** The record has a body of its own: a `description` is then extra. */
    hasBody?: boolean;
    /** What the record already says: its title, body and description. */
    says?: ReadonlyArray<string | undefined>;
  }
): {
  properties: Record<string, unknown>;
  dropped: string[];
  /** Fields left out because the record says them already. */
  repeated: string[];
} {
  const stated = new Set(foldedWords(excerpt ?? ""));
  const kept: Record<string, unknown> = {};
  const dropped: string[] = [];
  const repeated: string[] = [];
  const noteWords = new Set(foldedWords(note?.text ?? "").map(singular));
  const noteDates = new Set(statedDates(note?.text ?? ""));
  const passageNumbers = new Set(statedNumbers(excerpt ?? ""));
  const saidByNote = (value: unknown): boolean => {
    const words = foldedWords(String(value));
    return words.length > 0 && words.every((w) => noteWords.has(singular(w)));
  };
  const fieldsBySlug = new Map(
    (note?.fields ?? []).map((f) => [f.slug.toLowerCase(), f] as const)
  );
  for (const [k, v] of Object.entries(properties)) {
    if (typeof v === "string" && v.trim() === "") {
      dropped.push(k);
      continue;
    }
    if (isEmptyValue(v)) {
      kept[k] = v;
      continue;
    }
    const field = fieldsBySlug.get(k.toLowerCase());
    // The knowledge form classifies the record: found anywhere in the note
    // ("+ FACT" under another heading), it says nothing about this record.
    if (
      isJudgementKey(k) ||
      (k === "knowledgeForm" && field?.options?.length)
    ) {
      const words = foldedWords(String(v));
      if (words.length === 0 || !words.every((w) => stated.has(w))) {
        dropped.push(k);
        continue;
      }
    }
    if (
      typeof v === "string" &&
      !NEVER_CATCH_ALL.has(k) &&
      CATCH_ALL_VALUES.has(fold(v).trim())
    ) {
      dropped.push(k);
      continue;
    }
    // A count or figure the passage does not give is not the note's.
    if (
      note &&
      isClaimKey(k) &&
      statedNumbers(String(v)).some((n) => !passageNumbers.has(n))
    ) {
      dropped.push(k);
      continue;
    }
    if (note && /^(ek_)?tags?$/i.test(k)) {
      const claimed = new Set(noteTags({ tags: v }, []).map(tagKey));
      const declared = note.tags ?? [];
      const own = declared.filter((t) => claimed.has(tagKey(t)));
      const ownKeys = new Set(own.map(tagKey));
      if ([...claimed].some((t) => !ownKeys.has(t))) dropped.push(k);
      if (own.length > 0) kept[k] = own;
      continue;
    }
    // A `description` that is all a record says is its paraphrase of the
    // note, as a summary is; beside a body it is padding unless stated.
    if (
      note &&
      isExplanationKey(k) &&
      (k.toLowerCase() !== "description" || note.hasBody) &&
      !mostlyStated(
        v,
        noteWords,
        k.toLowerCase() === "description" ? note.kind : undefined
      )
    ) {
      dropped.push(k);
      continue;
    }
    if (note && field?.valueType === "date") {
      const [day] = statedDates(String(v));
      if (!day || !noteDates.has(day)) {
        dropped.push(k);
        continue;
      }
    } else if (note && (isClassificationKey(k) || field?.options?.length)) {
      const values = Array.isArray(v) ? v : [v];
      const said = values.filter(saidByNote);
      if (said.length < values.length) {
        dropped.push(k);
        if (said.length === 0) continue;
        kept[k] = said;
        continue;
      }
    }
    kept[k] = v;
  }
  // A `statement` beside a claim is a second wording of it, whatever its
  // words and whether or not the kind (or its field list) declares it.
  if (
    note &&
    Object.entries(kept).some(([k, v]) => isClaimKey(k) && hasText(v))
  ) {
    for (const k of Object.keys(kept)) {
      if (!/^(ek_)?statement$/i.test(k)) continue;
      delete kept[k];
      repeated.push(k);
    }
  }
  // An alias: a field the kind does not declare that only says again what the
  // record already says. Declared fields, the claim among them, always stay.
  if (note && fieldsBySlug.size > 0) {
    const isUndeclared = (k: string) =>
      !fieldsBySlug.has(k.toLowerCase()) && !isBookkeepingKey(k);
    const said = new Set(
      [
        ...(note.says ?? []),
        ...Object.entries(kept)
          .filter(([k]) => !isUndeclared(k))
          .map(([, v]) => v),
      ]
        .filter(hasText)
        .map(aliasKey)
    );
    for (const [k, v] of Object.entries(kept)) {
      if (!isUndeclared(k) || !hasText(v)) continue;
      const key = aliasKey(v);
      if (!said.has(key)) said.add(key);
      else {
        delete kept[k];
        repeated.push(k);
      }
    }
  }
  return { properties: kept, dropped, repeated };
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
  const path = url.pathname.replace(/(?<!\/)\/+$/, "");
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

/** Whitespace of any kind is one space: how an excerpt is found in its note. */
export const collapse = (text: string): string =>
  text.normalize("NFC").replace(/\s+/g, " ").trim();

/** The source note as compared for copying (built once per note). */
export interface SourceText {
  flat: string;
  /** The note with every run of whitespace one space (rules 6 and 7). */
  collapsed: string;
  lines: Set<string>;
  /** The note as written (NFC): where a passage sits in it. */
  body: string;
  /** Its blocks as written, cut at blank lines and before headings. */
  blocks: string[];
  /** Its runs of NEAR_COPY_RUN words (`wordRuns`). */
  runs: Set<string>;
  /**
   * What a line is read under: the heading above it and, for a row of a
   * table, the table's header row (`lineContexts`). A name in a table row
   * says nothing by itself; "## Full backend services" and "| Name |
   * Self-Hosted | API |" say what it is.
   */
  context?: Map<string, string[]>;
}

/** A row of a Markdown table. */
const TABLE_ROW = /^\s*\|/;
/** Only what a separator row is made of: spaces, colons, pipes, dashes. */
const SEPARATOR_CHARS = /^[\s:|-]*$/;

/**
 * A table's separator row ("| --- | :-: |"): only spaces, colons, pipes and
 * dashes, with a pipe after its first character. Linear (security review,
 * 24 Dec 2026): the pattern it replaces, `^\s*\|?[\s:|-]+\|[\s:|-]*$`, tried
 * every split of a run of pipes, so one line of 50,000 "|" and an "x" held
 * the API for about 10 s. Pure.
 */
export const isTableSeparator = (line: string): boolean =>
  SEPARATOR_CHARS.test(line) && line.indexOf("|", 1) !== -1;
const HEADING = /^\s*#{1,6}\s/;

/** Each line's heading and table header row, keyed by its normalised line. Pure. */
function lineContexts(body: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let heading: string | undefined;
  let header: string | undefined;
  let inTable = false;
  for (const raw of body.split("\n")) {
    const line = normLine(raw);
    if (!line) {
      inTable = false;
      continue;
    }
    if (HEADING.test(raw)) {
      heading = line;
      inTable = false;
      continue;
    }
    const row = TABLE_ROW.test(raw);
    if (row && !inTable) header = line;
    inTable = row;
    if (row && isTableSeparator(raw)) continue;
    const context = [
      ...(heading ? [heading] : []),
      ...(row && header !== line ? [header as string] : []),
    ];
    if (context.length > 0 && !out.has(line)) out.set(line, context);
  }
  return out;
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

function wordRuns(words: string[], size = NEAR_COPY_RUN): string[] {
  const runs: string[] = [];
  for (let i = 0; i + size <= words.length; i++)
    runs.push(words.slice(i, i + size).join(" "));
  return runs;
}

export function sourceText(body: string): SourceText {
  const lines = body.split("\n").map(normLine).filter(Boolean);
  return {
    flat: lines.join(" "),
    collapsed: collapse(body),
    lines: new Set(lines),
    body: body.normalize("NFC"),
    blocks: body
      .split(/\n\s*\n|\n(?=\s*#{1,6}\s)/)
      .map((b) => b.trim())
      .filter(Boolean),
    runs: new Set(wordRuns(wordsOf(body))),
    context: lineContexts(body),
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

/** Lower case, accents off: "Société" and "societe" are one word. */
export const fold = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Folded words; "start-up" is one word. */
const foldedWords = (text: string): string[] =>
  fold(text)
    .replace(/start-up/g, "startup")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** A word, or its plural (one trailing s or x). */
const singular = (word: string): string => word.replace(/[sx]$/, "");

/** English and French month names and short forms, folded, to their number. */
const MONTHS = new Map(
  ["en", "fr"].flatMap((locale) =>
    (["long", "short"] as const).flatMap((month) => {
      const format = new Intl.DateTimeFormat(locale, {
        month,
        timeZone: "UTC",
      });
      return Array.from(
        { length: 12 },
        (_, i) =>
          [
            fold(format.format(Date.UTC(2000, i, 15))).replace(/\./g, ""),
            i + 1,
          ] as const
      );
    })
  )
);

/**
 * A month name of MONTHS, whole (security review B, 23 Dec 2026): a bare
 * `[a-z]+` before "day, year" rescans every run of letters from each of its
 * letters, so 200,000 letters in one note held the API for about a minute.
 * Longest first, so "september" is tried before "sept".
 */
const MONTH_WORD = `(?<![a-z])(${[...MONTHS.keys()]
  .sort((x, y) => y.length - x.length)
  .join("|")})`;
const DAY_MONTH_YEAR = new RegExp(
  `(?<!\\d)(\\d{1,2})(?:er|st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_WORD}\\.?,?\\s+(\\d{4})(?!\\d)`,
  "g"
);
const MONTH_DAY_YEAR = new RegExp(
  `${MONTH_WORD}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`,
  "g"
);

/**
 * The days `text` states without doubt, as YYYY-MM-DD: an ISO date, a month
 * written as a word with its day and year, or a numeric date that reads one
 * way only (a part over 12, or both parts the same). Pure.
 */
export function statedDates(text: string): string[] {
  const said = fold(text);
  const out: string[] = [];
  const add = (year: string, month: number | undefined, day: number) => {
    if (!month || month > 12 || day < 1 || day > 31) return;
    const full = year.length === 2 ? `20${year}` : year;
    out.push(
      `${full}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    );
  };
  for (const [, y, , m, d] of said.matchAll(
    /(?<!\d)(\d{4})([-/])(\d{2})\2(\d{2})(?!\d)/g
  ))
    add(y, Number(m), Number(d));
  for (const [, a, , b, y] of said.matchAll(
    /(?<!\d)(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/g
  )) {
    const first = Number(a);
    const second = Number(b);
    if (first > 12 || first === second) add(y, second, first);
    else if (second > 12) add(y, first, second);
  }
  for (const [, d, month, y] of said.matchAll(DAY_MONTH_YEAR))
    add(y, MONTHS.get(month), Number(d));
  for (const [, month, d, y] of said.matchAll(MONTH_DAY_YEAR))
    add(y, MONTHS.get(month), Number(d));
  return out;
}

/**
 * Nouns that say a thing IS an organisation (English and French, accents
 * folded). Singular in the record's own text: "a group of companies" is not
 * a company.
 */
const ORGANISATION_NOUNS = new Set([
  "company",
  "corporation",
  "firm",
  "startup",
  "agency",
  "incubator",
  "accelerator",
  "enterprise",
  "nonprofit",
  "ngo",
  "charity",
  "foundation",
  "association",
  "organisation",
  "organization",
  "institute",
  "institution",
  "university",
  "school",
  "college",
  "laboratory",
  "cooperative",
  "publisher",
  "employer",
  "partner",
  "subsidiary",
  "entreprise",
  "societe",
  "agence",
  "cabinet",
  "incubateur",
  "accelerateur",
  "fondation",
  "ong",
  "organisme",
  "institut",
  "universite",
  "ecole",
  "laboratoire",
  "employeur",
  "partenaire",
  "filiale",
  "mutuelle",
]);

/** Legal forms in a name ("Acme SAS", "Globex Inc."). */
const LEGAL_FORM_IN_NAME =
  /(?:^|[\s,(])(?:Inc\.?|Ltd\.?|LLC|LLP|PLC|GmbH|AG|SA|S\.A\.|SAS|SASU|SARL|EURL|SCOP|BV|NV|SpA|Corp\.?)(?=$|[\s,).])/;
/** Legal forms read in running text: the two-letter ones are other words there. */
const LEGAL_FORM_IN_TEXT =
  /(?:^|[\s,(])(?:Inc\.|Ltd\.?|LLC|LLP|PLC|GmbH|SAS|SASU|SARL|EURL|Corp\.)(?=$|[\s,).])/;

/**
 * Nouns that say a thing is a product, a tool or a model (English and French,
 * accents folded): where an "organisation" without evidence goes.
 */
const PRODUCT_NOUNS = new Set([
  "product",
  "produit",
  "software",
  "logiciel",
  "tool",
  "outil",
  "app",
  "application",
  "platform",
  "plateforme",
  "ide",
  "editor",
  "framework",
  "library",
  "librairie",
  "sdk",
  "api",
  "plugin",
  "extension",
  "assistant",
  "chatbot",
  "model",
  "modele",
  "saas",
  "protocol",
  "protocole",
  "blockchain",
  "browser",
  "navigateur",
  "engine",
  "cloud",
  "service",
  "backend",
  "database",
  "baas",
  "paas",
  "opensource",
  "selfhosted",
]);

/** Words as read for a product: "open source" and "self-hosted" are one word. */
const productWordsOf = (text: string): string[] =>
  foldedWords(
    fold(text).replace(/\b(open|self)[\s-]+(source|hosted)\b/g, "$1$2")
  );

/** The head nouns of a kind that holds products or tools. */
const PRODUCT_KIND_NOUNS = new Set([
  "product",
  "produit",
  "software",
  "logiciel",
  "tool",
  "outil",
]);

/** Fields every kind may require that a title fills. */
const TITLE_FIELDS = new Set(["title", "name"]);

/** Is `title` named, as whole words, in a folded text? Undefined: too short. */
export function namesAsWords(
  title: string
): ((text: string) => boolean) | undefined {
  const t = fold(title.normalize("NFC")).trim();
  if (t.length < 2) return undefined;
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u");
  return (text) => re.test(text);
}

/**
 * The lines of the note that name `title` (as whole words), folded; with
 * `withContext`, each followed by what it is read under (`SourceText.context`).
 */
function linesNaming(
  title: string,
  source: SourceText,
  withContext = false
): string[] {
  const named = namesAsWords(title);
  if (!named) return [];
  const out: string[] = [];
  for (const line of source.lines) {
    const folded = fold(line);
    if (!named(folded)) continue;
    out.push(folded);
    if (withContext)
      for (const c of source.context?.get(line) ?? []) out.push(fold(c));
  }
  return out;
}

/** A string property that is a homepage: an http(s) URL with no path. */
const isHomepage = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  try {
    const url = new URL(v.trim());
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.pathname === "" || url.pathname === "/") &&
      !url.search
    );
  } catch {
    return false;
  }
};

/** The record's own words: title, body, description, its text fields. */
function ownText(
  title: string,
  content: string | undefined,
  description: string | undefined,
  properties: Record<string, unknown>
): string {
  const parts = [title, content ?? "", description ?? ""];
  for (const v of Object.values(properties))
    if (typeof v === "string" && !isHomepage(v)) parts.push(v);
  return parts.join("\n");
}

/**
 * Evidence that a record typed as an organisation is one (rule 4): a legal
 * form in its name or text, its own text calling it one (singular), a line of
 * the note naming it beside the word (plural too: "NGOs such as X"), a
 * homepage of its own, or a person of the note linked to it. Pure.
 */
export function hasOrganisationEvidence(
  title: string,
  text: string,
  properties: Record<string, unknown>,
  source: SourceText,
  linkedToPerson = false
): boolean {
  if (linkedToPerson) return true;
  if (LEGAL_FORM_IN_NAME.test(title) || LEGAL_FORM_IN_TEXT.test(text))
    return true;
  if (callsItAnOrganisation(foldedWords(text), false)) return true;
  // A homepage says someone publishes it, not that it is an organisation:
  // a product has one too ("AppWrite", https://appwrite.io/, named in a
  // table of backend services: round 19 on S3).
  if (
    Object.values(properties).some(isHomepage) &&
    !hasProductEvidence(title, text, source)
  )
    return true;
  return linesNaming(title, source).some((line) =>
    callsItAnOrganisation(foldedWords(line), true)
  );
}

/**
 * Words that make an organisation word about one that does not exist yet:
 * planned, a project, an idea, imagined, wanted (English and French, accents
 * folded, read with their plural).
 */
const PLANNED_WORDS = new Set([
  "planned",
  "project",
  "projet",
  "idea",
  "idee",
  "concept",
  "future",
  "futur",
  "imaginary",
  "imaginaire",
  "fictional",
  "fictive",
  "fictif",
  "hypothetical",
  "hypothetique",
  "envisioned",
  "envisaged",
  "envisage",
  "envisagee",
  "want",
  "veux",
  "voudrais",
  "would",
  "dream",
  "reve",
]);

/**
 * Words read on each side of an organisation word for a planned one:
 * "Planned company project", "une idée de startup", "les sociétés que je
 * veux faire" all fall within three words.
 */
export const PLANNED_WINDOW = 3;

/**
 * An organisation word in `words` that is not about a planned or imagined
 * one (`PLANNED_WORDS` within PLANNED_WINDOW words). `plural`: a line of the
 * note may name it among organisations ("NGOs such as X"). Pure.
 */
function callsItAnOrganisation(words: string[], plural: boolean): boolean {
  const planned = (w: string) =>
    PLANNED_WORDS.has(w) || PLANNED_WORDS.has(singular(w));
  return words.some((w, i) => {
    const noun =
      ORGANISATION_NOUNS.has(w) ||
      (plural && ORGANISATION_NOUNS.has(singular(w)));
    if (!noun) return false;
    return !words
      .slice(Math.max(0, i - PLANNED_WINDOW), i + PLANNED_WINDOW + 1)
      .some(planned);
  });
}

/** Fields that hold a record's text. */
const BODY_FIELDS = new Set(["content", "description", "body"]);

/**
 * A kind made of its fields: it declares no body field, so a record of it
 * is what its fields say (a request, a campaign, an app), never its text
 * alone. A kind declaring a body (a note, a research, an issue) stands on its
 * text. Pure.
 */
export function isFieldKind(kind: KindShape): boolean {
  return !kind.fields.some((f) => BODY_FIELDS.has(f.slug.toLowerCase()));
}

/** Letters and digits only, lower case: "AppWrite" and "appwrite" are one. */
const bare = (v: string): string => fold(v).replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Does a record carry a field of its own (rule 4)? A filled field that is
 * not bookkeeping, not a yes/no, not one of the field's declared options (a
 * pick the model makes for any record), and not a copy of the title. Pure.
 */
export function hasFieldEvidence(
  properties: Record<string, unknown>,
  kind: KindShape,
  title: string
): boolean {
  const optionsOf = new Map(
    kind.fields.map((f) => [f.slug.toLowerCase(), f.options ?? []] as const)
  );
  const titleBare = bare(title);
  return Object.entries(properties).some(([k, v]) => {
    if (isBookkeepingKey(k) || isEmptyValue(v) || typeof v === "boolean")
      return false;
    if (typeof v === "string") {
      if ((optionsOf.get(k.toLowerCase()) ?? []).includes(v)) return false;
      if (bare(v) === titleBare) return false;
    }
    return true;
  });
}

/**
 * The record's text, or a line of the note naming it (with the heading it
 * sits under and, in a table, the table's header row), calls it a product
 * or tool. Pure.
 */
export function hasProductEvidence(
  title: string,
  text: string,
  source: SourceText
): boolean {
  const isProductWord = (w: string) =>
    PRODUCT_NOUNS.has(w) || PRODUCT_NOUNS.has(singular(w));
  const naming = linesNaming(title, source, true);
  return (
    productWordsOf(text).some(isProductWord) ||
    naming.some((line) => productWordsOf(line).some(isProductWord))
  );
}

/** A kind's head noun: the last word of its slug or of its name. */
const headNouns = (kind: KindShape): string[] => {
  const last = (words: string[]) => words[words.length - 1];
  const nouns = [last(foldedWords(kind.slug))];
  if (kind.displayName) nouns.push(last(foldedWords(kind.displayName)));
  return nouns.filter((n): n is string => Boolean(n)).map(singular);
};

/**
 * The pod's kind for products and tools, if it has one: its head noun is
 * product, software or tool, and it requires nothing a title does not fill.
 * The first by slug when several. Pure.
 */
export function productKindOf(
  kinds: ReadonlyMap<string, KindShape> | undefined,
  validSlugs: ReadonlySet<string>
): string | undefined {
  if (!kinds) return undefined;
  return [...kinds.values()]
    .filter(
      (k) =>
        validSlugs.has(k.slug) &&
        !ORGANISATION_KINDS.has(k.slug) &&
        headNouns(k).some((n) => PRODUCT_KIND_NOUNS.has(n)) &&
        k.fields.every((f) => !f.required || TITLE_FIELDS.has(f.slug))
    )
    .map((k) => k.slug)
    .sort()[0];
}

/**
 * A kind is MADE of lists when its description names this many of its list
 * fields: "a launch sequence with stages, gates, tasks and criteria" says
 * what a record of it is. One named list is a detail ("an evening with its
 * genres"), not what the kind is made of.
 */
export const STRUCTURE_MIN_NAMED_LISTS = 2;

/**
 * The list fields a kind is made of (rule 4): its array or object fields,
 * not required, whose slug or name is a word of its description, when there
 * are STRUCTURE_MIN_NAMED_LISTS or more. Empty otherwise. Pure.
 */
export function structureFields(kind: KindShape): string[] {
  const words = new Set(foldedWords(kind.description ?? "").map(singular));
  if (words.size === 0) return [];
  const named = kind.fields.filter((f) => {
    if (f.required) return false;
    if (f.valueType !== "array" && f.valueType !== "object") return false;
    const names = [
      ...foldedWords(f.slug),
      ...(f.displayName ? foldedWords(f.displayName).slice(-1) : []),
      fold(f.slug).replace(/[^\p{L}\p{N}]/gu, ""),
    ];
    return names.some((n) => words.has(singular(n)));
  });
  return named.length >= STRUCTURE_MIN_NAMED_LISTS
    ? named.map((f) => f.slug)
    : [];
}

/**
 * An option taken, said in words (EN, FR; accents kept, lower case). A
 * strategy of doing something is one (round 30: "Strategy of maintaining a
 * public paper" was made knowledge); a strategy named by a noun is not.
 */
const CHOSEN_OPTION =
  /(?<!\p{L})(?:decided|chose|chosen|opted|we will|we'll|we use|going with|we go with|we thought of|that(?: is|'s) why we|(?:a|ont|avons) opté|opté pour|(?:a|ont|avons) choisi|choisie?s? de|(?:a|ont|avons) décidé|décidé de|on part sur|retenue?s?|c'est pourquoi nous|nous allons utiliser|on va utiliser|strategy (?:of \p{L}+ing|to (?!be )\p{L}+)|stratégie (?:de |d['’])\p{L}+(?:er|ir|re))(?!\p{L})|→ *(?:chosen|retenu|choisi)/u;

/** A line that states the option taken ("Solution: ...", "Status: accepted"). */
const CHOSEN_LINE =
  /^(?:solution|decision|décision|choice|choix) *:|(?<!\p{L})(?:status|statut) *: *(?:accepted|decided|approved|acceptée?|validée?)(?!\p{L})/u;

/**
 * A passage that is one filled slot, "runtime: bun": one value picked, not a
 * question, not an alternative.
 */
const FILLED_SLOT =
  /^[\p{L} ]{2,24} ?: ?(?!(?:or|ou) )[^\s:?/,;]+(?: [^\s:?/,;]+)?$/u;

/** An action the author gives themself: a checkbox, a to-do mark. */
const TODO_MARK = /^\[[ x]?\]|(?<!\p{L})(?:todo|to-do|à faire)(?!\p{L})/u;

/** ... or says they owe ("I need to", "je dois"). */
const OWN_OBLIGATION =
  /(?<!\p{L})(?:(?:i|we) (?:need to|have to|must|should|will)|remember to|don't forget|je dois|je vais|il faut que (?:je|j'|nous|on)|nous devons|on doit|ne pas oublier)/u;

/**
 * ... or an order written to themself: a line starting with one of these.
 * Short on purpose: a verb missed makes knowledge, which loses nothing.
 */
const IMPERATIVE_START =
  /^(?:add|ask|book|build|buy|call|check|clean|contact|create|draft|email|finish|fix|implement|make|pay|plan|prepare|publish|read|register|reply|review|schedule|send|set up|test|try|update|write|acheter|ajouter|appeler|contacter|corriger|créer|envoyer|écrire|faire|finir|lire|payer|préparer|publier|relancer|réserver|tester|vérifier)(?!\p{L})/u;

/** A label of one side of options weighed against each other. */
const PROS_CONS_LINE = /^(?:pros|cons|avantages|inconvénients)(?!\p{L})/u;

/**
 * Does a decision's passage only open a comparison (round 30: "Making
 * vouchers:" over its "+ PROS" and "+ CONS")? It holds a pros or cons label, or
 * the note's next line is one. Pure.
 */
export function weighsOptions(passage: string, source: SourceText): boolean {
  const span = passageSpan(passage, source);
  const next = span
    ? source.body.slice(span.end).split("\n").map(normLine).find(Boolean)
    : undefined;
  // Any bullet layout: "+ PROS", "• Pros", "✅ Cons" (round 31).
  return [...passage.split("\n"), next ?? ""].some((l) =>
    PROS_CONS_LINE.test(
      normLine(l)
        .toLowerCase()
        .replace(/^[^\p{L}]+/u, "")
    )
  );
}

/** A heading that lists the author's own actions. */
const ACTION_HEADING =
  /^(?:to-?dos?|à faire|next steps|prochaines étapes|actions?|tasks?|tâches)(?!\p{L})/u;

/** A heading that lists what a talk, or someone, says is needed or wrong. */
const NOT_OWN_ACTION_HEADING =
  /^(?:needs?|besoins?|problems?|problèmes?|challenges?|défis?)(?!\p{L})/u;

/** The author says they looked into it themself (EN, FR; lower case). */
const OWN_INVESTIGATION =
  /(?<!\p{L})(?:(?:i|we)(?: have|'ve)? (?:looked into|investigated|researched|tested|compared|benchmarked|analy[sz]ed|measured|surveyed|evaluated|explored|experimented|studied|reviewed)|(?:j'ai|nous avons|on a) (?:testé|comparé|cherché|étudié|analysé|mesuré|exploré|évalué|vérifié))(?!\p{L})/u;

/** A heading or label of an investigation's own parts ("Findings: ..."). */
const INVESTIGATION_LINE =
  /^(?:findings|method|methodology|hypothes[ie]s|research question|experiments?|benchmark|investigation|méthode|méthodologie|hypothèses?|résultats|constats|question de recherche)(?![\p{L}_])/u;

/** A note its author titled as an investigation. */
const INVESTIGATION_TITLE =
  /(?<![\p{L}_])(?:research|investigation|benchmark|comparison|experiment|study|recherche|comparatif|comparaison|étude|expérience)(?![\p{L}_])/u;

/** A line that gives a reason: where the rationale of a decision starts. */
const REASON =
  /(?<!\p{L})(?:because|so that|in order to|so as to|to (?:allow|let|enable|avoid)|afin (?:de|d'|que|qu')|parce qu|pour (?:permettre|éviter|que)|dans le but)/iu;

/**
 * A sentence that states the reason of what is decided, by an explicit cue
 * (English and French); a looser verb is not one. "since" (a time word) and
 * "car" (an English noun) are left out: a wrong reason is worse than none.
 */
const STATED_REASON =
  /(?<!\p{L})(?:the problem is|le probl[èe]me|because|so that|afin (?:de|d'|que|qu')|parce qu|pour que)(?!\p{L})/iu;

/**
 * The reason the note itself states next to a decision's passage: the nearest
 * block before it, else the nearest after it (a heading is no reason), read
 * for the first sentence with a reason cue, taken with the sentence that
 * follows it. The NOTE's words, never the model's; undefined when no such
 * sentence is there. Pure.
 */
export function statedReason(
  passage: string,
  source: SourceText
): string | undefined {
  const span = passageSpan(passage, source);
  if (!span) return undefined;
  const blocks = [
    source.body
      .slice(0, span.start)
      .trimEnd()
      .split(/\n\s*\n/)
      .pop(),
    source.body
      .slice(span.end)
      .trimStart()
      .split(/\n\s*\n/)[0],
  ];
  for (const block of blocks) {
    if (!block || /^\s*#/.test(block)) continue;
    const sentences = block
      .split(/(?<=[.!?\u2026])\s+|\n/)
      .map(normLine)
      .filter((x) => x.length > 0);
    const at = sentences.findIndex((x) => STATED_REASON.test(x));
    if (at >= 0) return sentences.slice(at, at + 2).join(" ");
  }
  return undefined;
}

/**
 * Does the note bear out the model's `decision`, `task` or `research` (rule
 * 9)? A record with no passage is not judged, nor is any other kind. A
 * decision or task is read in its passage; a research in the whole note and
 * its title, since the investigation is the note's. Pure.
 */
export function typingEvidence(
  slug: string,
  passage: string | undefined,
  source: SourceText,
  noteTitle?: string
): boolean {
  if (!passage) return true;
  if (slug === "research")
    return (
      INVESTIGATION_TITLE.test((noteTitle ?? "").toLowerCase()) ||
      [...source.lines].some((line) => {
        const l = line.toLowerCase();
        return OWN_INVESTIGATION.test(l) || INVESTIGATION_LINE.test(l);
      })
    );
  if (slug !== "decision" && slug !== "task") return true;
  const lines = passage
    .split("\n")
    .map((l) => normLine(l).toLowerCase())
    .filter(Boolean);
  if (slug === "decision")
    return (
      lines.some((l) => CHOSEN_OPTION.test(l) || CHOSEN_LINE.test(l)) ||
      (lines.length === 1 && FILLED_SLOT.test(lines[0]))
    );
  // The note's own lines holding the passage: the quote may have left the
  // checkbox off, and the heading is only known from the note.
  const inNote = [...source.lines].filter((noteLine) =>
    lines.some((l) => noteLine.toLowerCase().includes(l))
  );
  const all = [...lines, ...inNote.map((l) => l.toLowerCase())];
  if (all.some((l) => TODO_MARK.test(l))) return true;
  const headings = inNote.map((l) =>
    (source.context?.get(l)?.[0] ?? "").toLowerCase()
  );
  if (headings.some((h) => NOT_OWN_ACTION_HEADING.test(h))) return false;
  return (
    headings.some((h) => ACTION_HEADING.test(h)) ||
    lines.some((l) => OWN_OBLIGATION.test(l) || IMPERATIVE_START.test(l))
  );
}

/** An order to oneself ("Build the page"), not a label ("Plan: ..."). */
const orders = (line: string): boolean => {
  const verb = IMPERATIVE_START.exec(line);
  return verb !== null && !/^[ \t]*[:-]/.test(line.slice(verb[0].length));
};

/** A line that opens with the author's plan or debt (EN, FR; lower case). */
const OWN_PLAN_START =
  /^(?:planning to|plans? to|(?:i|we)(?: am| are|'m|'re)? (?:plan|planning) to|(?:i|we) (?:need to|have to|must|should)|remember to|don't forget|je dois|je vais|je prévois|on prévoit|nous devons|on doit|reste à|ne pas oublier)(?!\p{L})/u;

/** A thing said to be unfinished (EN, FR; lower case). */
const UNFINISHED =
  /(?<!\p{L})(?:not (?:yet )?(?:finished|done|completed?)|(?:still|needs?) to be (?:finished|done|completed)|pas (?:encore )?(?:fini|terminé)e?|à (?:finir|terminer))(?!\p{L})/u;

/** A passage of more lines than this is a section, not one point. */
export const ACTION_POINT_MAX_LINES = 3;

/**
 * Does the note state an action of the author's own here (round 31: no task
 * came out of a note of plan points)? One point of at most
 * ACTION_POINT_MAX_LINES lines that is a checkbox or under an action heading,
 * opens with the author's plan, or calls unfinished what the title orders. A
 * bare order is not enough: feature specs are written that way ("- Créer un
 * compte"). Never under a needs or problems heading; what someone else was
 * asked to do carries none of these. Pure.
 */
export function statesOwnAction(
  title: string,
  passage: string,
  source: SourceText
): boolean {
  const lines = passage
    .split("\n")
    .filter((l) => !HEADING.test(l))
    .map((l) => normLine(l).toLowerCase())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > ACTION_POINT_MAX_LINES) return false;
  const inNote = [...source.lines].filter((noteLine) =>
    lines.some((l) => noteLine.toLowerCase().includes(l))
  );
  const headings = inNote.map((l) =>
    (source.context?.get(l)?.[0] ?? "").toLowerCase()
  );
  if (headings.some((h) => NOT_OWN_ACTION_HEADING.test(h))) return false;
  if (headings.some((h) => ACTION_HEADING.test(h))) return true;
  if (inNote.some((l) => TODO_MARK.test(l.toLowerCase()))) return true;
  const ordered = orders(normLine(title).toLowerCase());
  return lines.some(
    (l) =>
      TODO_MARK.test(l) ||
      OWN_PLAN_START.test(l) ||
      (ordered && UNFINISHED.test(l))
  );
}

/** A claim is a sentence: fewer words than this is a label. */
export const CLAIM_SENTENCE_MIN_WORDS = 4;

/** Two wordings that differ only in case and the final period are one. */
const sameWording = (a: string, b: string): boolean => {
  const key = (x: string) =>
    collapse(x)
      .toLowerCase()
      .replace(/(?<![.\s])[.\s]+$/, "");
  return key(a) === key(b);
};

/**
 * A claim that only repeats its title says nothing (round 31: two thirds of a
 * run's claims). It becomes the note's own whole sentence from the record's
 * verified passage: the one sharing the most words with the title, the fuller
 * one on a tie; never a label, a heading or other text than the note's. With no
 * passage, or none that says more, the claim stays. Pure.
 */
export function claimFromPassage(
  properties: Record<string, unknown>,
  title: string,
  passage: string | undefined,
  source: SourceText
): Record<string, unknown> {
  const claim = properties.ek_claim;
  if (!passage || !hasText(claim) || !sameWording(claim, title))
    return properties;
  const named = new Set(contentWords(title));
  let best: string | undefined;
  let most = -1;
  let length = 0;
  for (const raw of passage.split(/\n|(?<=[.!?\u2026])\s+/)) {
    const part = normLine(raw);
    if (!part || HEADING.test(raw) || part.endsWith(":")) continue;
    if (wordsOf(part).length < CLAIM_SENTENCE_MIN_WORDS) continue;
    const sentence = normLine(wholeSentence(raw.trim(), source));
    if (sameWording(sentence, title)) continue;
    const words = contentWords(sentence);
    const shared = words.filter((w) => named.has(w)).length;
    if (shared > most || (shared === most && words.length > length)) {
      most = shared;
      length = words.length;
      best = sentence;
    }
  }
  return best ? { ...properties, ek_claim: best } : properties;
}

/**
 * The keys of a stack line that name the role a tool fills ("runtime: bun",
 * "framework: NextJS"; lower case). Short on purpose: "date: Monday" or
 * "owner: Sam" fills a slot but picks no tool.
 */
const STACK_SLOT_KEYS = new Set([
  "runtime",
  "framework",
  "language",
  "langage",
  "database",
  "db",
  "orm",
  "frontend",
  "front",
  "backend",
  "back",
  "api",
  "library",
  "lib",
  "bundler",
  "hosting",
  "host",
  "hébergement",
  "cloud",
  "server",
  "serveur",
  "auth",
  "cms",
  "css",
  "styling",
  "testing",
  "tests",
  "deployment",
  "déploiement",
  "infra",
  "infrastructure",
  "package manager",
  "stack",
]);

/**
 * Does a passage state the option taken (rule 9, round 31)? A chosen option
 * said in words or on a "Solution:" line (the cues a `decision` is held to),
 * or each of its lines, headings aside, a filled stack slot ("runtime: bun").
 * Pure.
 */
export function statesChoice(passage: string): boolean {
  const lines = passage
    .split("\n")
    .filter((l) => !HEADING.test(l))
    .map((l) => normLine(l).toLowerCase())
    .filter(Boolean);
  if (lines.some((l) => CHOSEN_OPTION.test(l) || CHOSEN_LINE.test(l)))
    return true;
  return (
    lines.length > 0 &&
    lines.every(
      (l) => FILLED_SLOT.test(l) && STACK_SLOT_KEYS.has(l.split(":")[0]!.trim())
    )
  );
}

/** A word that makes a list one of contacts or partners (EN, FR; folded). */
const CONTACT_LIST =
  /(?<!\p{L})(?:contacts?|partners?|partnerships?|partenaires?|partenariats?)(?!\p{L})/u;

/**
 * Is an organisation named in a list of contacts or partners (rule 4, round
 * 31: "Contacts from veloExpo" lists the organisations met)? The note's
 * title, a line naming it or the heading that line is read under says so,
 * and the note says something of it besides its name (on the line naming it,
 * or under its own heading): a plain list of words is not one of
 * organisations. Pure.
 */
export function listedAsContact(
  title: string,
  source: SourceText,
  noteTitle?: string
): boolean {
  const named = namesAsWords(title);
  if (!named) return false;
  const nameWords = new Set(foldedWords(title));
  const saysMore = (line: string) =>
    foldedWords(line).some((w) => !nameWords.has(w));
  let listed = CONTACT_LIST.test(fold(noteTitle ?? ""));
  let said = false;
  for (const line of source.lines) {
    const context = source.context?.get(line) ?? [];
    if (named(fold(line))) {
      if (saysMore(line)) said = true;
      if ([line, ...context].some((l) => CONTACT_LIST.test(fold(l))))
        listed = true;
    } else if (context.some((c) => named(fold(c))) && saysMore(line))
      said = true;
  }
  return listed && said;
}

/** The kinds a drawn idea may land in when nothing says more (round 31). */
const IDEA_KINDS = new Set(["note", "knowledge"]);

/**
 * The kind of a drawn idea, whatever the model first typed it as (rule 9,
 * round 31: two imports of one vault typed one passage a note, then a
 * decision). A `note` or `knowledge` whose passage states the option taken
 * (`statesChoice`, and no question left open) is a `decision`; one whose
 * passage weighs options (`weighsOptions`) a `question`. A drawn note is an
 * organisation when the identity rules say so (`isOrganisation`); one with a
 * passage verified in its note (`quoted`) is an idea, never a plain `note`:
 * `knowledge`. A note with nothing of its own stays one (rule 4 retypes such a
 * record and rule 5 drops it). Each only when the pod has the kind. Pure.
 */
export function steadyKind(input: {
  slug: string;
  passage?: string;
  source: SourceText;
  validSlugs: ReadonlySet<string>;
  quoted?: boolean;
  isOrganisation?: () => boolean;
}): string {
  const { slug, passage, source, validSlugs } = input;
  if (!IDEA_KINDS.has(slug)) return slug;
  if (
    passage &&
    validSlugs.has("decision") &&
    !asksOpenQuestion(passage) &&
    statesChoice(passage)
  )
    return "decision";
  if (passage && validSlugs.has("question") && weighsOptions(passage, source))
    return "question";
  if (slug !== "note") return slug;
  if (validSlugs.has("company") && input.isOrganisation?.()) return "company";
  return input.quoted && validSlugs.has("knowledge") ? "knowledge" : slug;
}

/**
 * The fields a record keeps when it is retyped to `kind`: those the kind
 * declares, and bookkeeping. A `description` the kind does not declare is
 * handed back as the record's description. A choice of the old kind (`from`,
 * a field with options) is not kept by a loose free-text field of the same
 * name on the new one. Pure.
 */
function fieldsForKind(
  properties: Record<string, unknown>,
  kind: KindShape,
  from?: KindShape
): { properties: Record<string, unknown>; description?: string } {
  const choices = new Set(
    (from?.fields ?? [])
      .filter((f) => f.options?.length)
      .map((f) => f.slug.toLowerCase())
  );
  const declared = new Set(
    kind.fields
      .filter((f) => f.options?.length || !choices.has(f.slug.toLowerCase()))
      .map((f) => f.slug.toLowerCase())
  );
  const kept: Record<string, unknown> = {};
  let description: string | undefined;
  for (const [k, v] of Object.entries(properties)) {
    if (declared.has(k.toLowerCase())) kept[k] = v;
    else if (k === "description") {
      if (hasText(v)) description = v;
    } else if (BOOKKEEPING_KEYS.has(k)) kept[k] = v;
    // A status or source list of the old kind ("appStatus", "tr_sources")
    // is that kind's field: it does not ride on the new one.
  }
  return { properties: kept, ...(description ? { description } : {}) };
}

/**
 * The verdict on one record drawn out of a note: its kind, what of its body
 * is its own, and whether it is made at all. `validSlugs` is what the pod can
 * create (a retype only targets a kind it has); `context` adds the pod's kinds
 * and the record's links in its note (rules 4 and 5). Pure.
 */
export function reviewExtractedRecord(
  record: ExtractedRecordInput,
  source: SourceText,
  validSlugs: ReadonlySet<string>,
  context: ExtractedRecordContext = {}
): ExtractedRecordVerdict {
  let slug = record.slug;
  let retypedFrom: string | undefined;
  const retype = (to: string) => {
    if (to === slug || !validSlugs.has(to)) return;
    retypedFrom = retypedFrom ?? slug;
    slug = to;
  };

  // 3. Provenance: the model's guess is never kept.
  let properties: Record<string, unknown> = { ...(record.properties ?? {}) };
  if ("provenance" in properties) properties.provenance = "import";
  // The record's own keys are not fields; a body filed as one is the body.
  const claimedContent = hasText(record.content)
    ? record.content
    : properties.content;
  for (const k of Object.keys(properties))
    if (isSystemKey(k)) delete properties[k];
  // 7. The passage the record was drawn from: found in the note or dropped.
  // The model may carry it as a property when its schema has no such field.
  const claimedExcerpt = record.excerpt ?? properties.excerpt;
  delete properties.excerpt;
  const said = [record.title, properties.ek_claim, properties.claim]
    .filter(hasText)
    .join(" ");
  const carries = (passage: string) => carriesRecord(passage, said, source);
  // A decision whose quote is not verbatim gets the note's sentence it
  // quotes: without it, its body and its stated reason are both lost.
  // A passage of headings alone is read with the text they open.
  // Units engine: the passage is the unit, cut by rule, never searched for.
  const unitText = context.unit?.text?.trim() || undefined;
  const verified = context.unit
    ? unitText
    : verifiedExcerpt(claimedExcerpt, source);
  const found = context.unit
    ? unitText
    : ((verified && withSectionText(verified, source)) ??
      (record.slug === "decision"
        ? quotedSentence(claimedExcerpt, source)
        : undefined));
  const carried = found && (context.unit || carries(found)) ? found : undefined;
  const excerpt =
    carried && record.slug === "decision"
      ? wholeSentence(carried, source)
      : carried;
  const excerptRejected = hasText(claimedExcerpt) && !excerpt;

  // 2. What of its body is a copy of the source. A description the model
  // filed as a field is read like one: a copy is taken out.
  const contentCopied =
    hasText(claimedContent) && copiesSource(claimedContent, source);
  const descriptionCopied = copiesSource(record.description, source);
  const fieldDescriptionCopied =
    hasText(properties.description) &&
    copiesSource(properties.description, source);
  if (fieldDescriptionCopied) delete properties.description;
  // A body lifted from the note is held to what an excerpt is.
  const liftedBody = verifiedExcerpt(claimedContent, source);
  let content =
    hasText(claimedContent) &&
    !contentCopied &&
    !(liftedBody && !carries(liftedBody))
      ? claimedContent
      : undefined;
  let description =
    hasText(record.description) && !descriptionCopied
      ? record.description
      : undefined;
  const copiedSection =
    contentCopied || descriptionCopied || fieldDescriptionCopied;

  // 1 and 4. Kind.
  const text = () => ownText(record.title, content, description, properties);
  // Round 31: an organisation listed among contacts or partners is one.
  const evidence = () =>
    hasOrganisationEvidence(
      record.title,
      text(),
      properties,
      source,
      context.linkedToPerson
    ) || listedAsContact(record.title, source, context.sourceTitle);
  if (slug === "person" && !isPersonalName(record.title)) retype("note");
  else if (ORGANISATION_KINDS.has(slug)) {
    if (!isOrganisationName(record.title)) {
      // A loosely written name is still one when its text says it is an
      // organisation (finding 4007fd28).
      if (!(isLooseName(record.title) && evidence())) retype("note");
    } else if (!evidence()) {
      const product = hasProductEvidence(record.title, text(), source)
        ? productKindOf(context.kinds, validSlugs)
        : undefined;
      retype(product ?? "note");
    }
  }
  const declared = context.kinds?.get(slug);
  if (declared) {
    const lists = structureFields(declared);
    if (lists.length > 0 && lists.every((f) => isEmptyValue(properties[f])))
      retype("note");
    else if (
      !retypedFrom &&
      slug !== "note" &&
      !TITLE_IS_CONTENT.has(slug) &&
      !NAMED_KINDS.has(slug) &&
      !URL_KINDS.has(slug) &&
      isFieldKind(declared) &&
      !hasFieldEvidence(properties, declared, record.title)
    ) {
      const product = hasProductEvidence(record.title, text(), source)
        ? productKindOf(context.kinds, validSlugs)
        : undefined;
      retype(product ?? "note");
    }
  }
  // 9. A decision without a chosen option, a task without an action of the
  // author, a research without their own investigation, is knowledge. A
  // decision whose passage only weighs options is still open: a question.
  const typed = excerpt ?? content;
  // An action of the author's own makes a task, whatever the model called it.
  const acts =
    typed !== undefined && statesOwnAction(record.title, typed, source);
  if (
    !(acts && slug === "task") &&
    !typingEvidence(slug, typed, source, context.sourceTitle)
  )
    retype(
      slug === "decision" &&
        typed &&
        validSlugs.has("question") &&
        weighsOptions(typed, source)
        ? "question"
        : validSlugs.has("knowledge")
          ? "knowledge"
          : "note"
    );
  if (acts && !retypedFrom && (slug === "knowledge" || slug === "note"))
    retype("task");
  // 9, round 31: the same passage gets the same kind whatever the model
  // first typed. A drawn note the model typed as one may be an organisation
  // by the identity rules (rule 4); one rule 4 retyped was already asked.
  const fromNote = slug === "note";
  const steady = steadyKind({
    slug,
    ...(typed ? { passage: typed } : {}),
    source,
    validSlugs,
    // A unit's excerpt is its own text, always found: not evidence that the
    // unit is an idea, so under the units engine it never retypes a note.
    quoted: !context.unit && Boolean(excerpt),
    isOrganisation: () =>
      record.slug === "note" &&
      (isOrganisationName(record.title) || isLooseName(record.title)) &&
      evidence(),
  });
  if (steady !== slug) {
    retype(steady);
    // Back to the model's own kind: nothing was corrected.
    if (slug === record.slug) retypedFrom = undefined;
  }
  // Rule 8 reads the whole note, what it says outside its body included;
  // under the units engine, its unit (and what it says outside its body).
  const noteText = `${context.noteHeader ?? ""}\n${
    context.unit ? collapse(unitText ?? "") : source.collapsed
  }`;
  // A retyped record keeps what its new kind declares.
  let lifted: string | undefined;
  const target = retypedFrom ? context.kinds?.get(slug) : undefined;
  if (target) {
    const fitted = fieldsForKind(
      properties,
      target,
      context.kinds?.get(record.slug)
    );
    properties = fitted.properties;
    if (!description) description = lifted = fitted.description;
  }
  // 7. A body drawn out of a note is the note's words. One the model wrote
  // (a paraphrase, a translation) is left out; the verified passage then
  // takes its place. Without a note made here it may be the only copy.
  const bodyRewritten =
    context.sourceTitle !== undefined &&
    content !== undefined &&
    !isInNote(content, source);
  if (bodyRewritten) content = undefined;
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
  // 7. The verified passage is the body of a record that has none of its own
  // (never of a link-only record: its link is all it is).
  if (excerpt && !content && !urlKey && !URL_KINDS.has(slug)) content = excerpt;
  // A decision's body that is a piece of its sentence is the whole sentence.
  if (
    excerpt &&
    content &&
    slug === "decision" &&
    collapse(excerpt).includes(collapse(content))
  )
    content = excerpt;
  // A person or an organisation with no passage gets the one naming it.
  if (!content && (slug === "person" || ORGANISATION_KINDS.has(slug)))
    content = namingPassage(record.title, source);
  // 8. No status, confidence or verdict the excerpt does not state, no
  // catch-all, no pick, tag or date the note does not state: the record
  // starts at its kind's own default.
  const invention = withoutInvention(properties, excerpt, {
    text: noteText,
    fields: context.kinds?.get(slug)?.fields ?? [],
    tags: context.noteTags ?? [],
    hasBody: Boolean(content),
    kind: slug,
    says: [record.title, content, description],
  });
  properties = invention.properties;
  let inventedFields = invention.dropped;
  const repeatedFields = invention.repeated;
  // The model's wording of a reason is dropped, yet the decision's own
  // sentence states one: the note's words are the rationale.
  const reason = slug === "decision" && excerpt ? REASON.exec(excerpt) : null;
  if (reason) {
    const isRationale = (k: string) => /^(ek_why|why|rationale)$/i.test(k);
    for (const k of inventedFields.filter(isRationale))
      properties[k] = collapse(excerpt!.slice(reason.index));
    inventedFields = inventedFields.filter((k) => !isRationale(k));
  }
  const declaredFields: ReadonlyArray<{ slug: string }> = context.kinds?.get(
    slug
  )?.fields ?? [{ slug: "rationale" }];
  const declaresRationale = declaredFields.some((f) => f.slug === "rationale");
  // No reason of the model's in the note, none in the passage: the note may
  // state it in the sentences beside the passage.
  if (
    slug === "decision" &&
    excerpt &&
    !Object.entries(properties).some(
      ([k, v]) => /^(ek_why|why|rationale)$/i.test(k) && hasText(v)
    ) &&
    declaresRationale
  ) {
    const beside = statedReason(excerpt, source);
    if (beside) properties.rationale = beside;
  }
  // A `description` field lifted off the properties by a retype meets the same
  // rule as one that stayed: beside a body, only when the note states it.
  if (
    lifted &&
    content &&
    !mostlyStated(lifted, new Set(foldedWords(noteText).map(singular)), slug)
  ) {
    description = undefined;
    inventedFields.push("description");
  }

  const ownFields = Object.entries(properties).some(
    ([k, v]) => !isBookkeepingKey(k) && !isEmptyValue(v)
  );
  const ownDescription =
    Boolean(description) || hasText(properties.description);
  // 5. A copy taken out leaves a title: with no field and no link to another
  // record of the note, the heading it was drawn from is all it is.
  const strippedCopy =
    copiedSection &&
    !content &&
    !ownDescription &&
    !ownFields &&
    !urlKey &&
    context.linkedToRecord === false &&
    !NAMED_KINDS.has(slug);
  // 6. The note itself restated: not made, its links and description go to
  // the note (`import-deep.ts`).
  // 6, widened: a record whose VERIFIED passage covers most of a short note.
  // Only the excerpt counts: a body that copies the note is rule 2's (a
  // section copy, dropped and counted as such, which stays the more specific
  // verdict).
  const passage = excerpt;
  // Never a restatement (round 29): a person or an organisation the model
  // drew, even retyped (a company of four in a contact note was folded as
  // the note), nor a record whose passage leaves a question open ("for the
  // gate : ?? (try Elm)"): the note does not answer it.
  const drawnAsIdentity =
    IDENTITY_KINDS.has(record.slug) || IDENTITY_KINDS.has(slug);
  const restatable =
    !context.unit && !drawnAsIdentity && !asksOpenQuestion(passage);
  if (
    restatable &&
    ((context.sourceTitle !== undefined &&
      restatesShortFileNote({
        slug,
        ...(urlKey ? { urlKey } : {}),
        ...(passage ? { passage } : {}),
        source,
      })) ||
      restatesSourceNote({
        // A note made knowledge by round 31 is still the model's stand-in.
        slug: fromNote && slug === "knowledge" ? "note" : slug,
        title: record.title,
        // The quoted passage is not a body of its own: a stand-in has one too.
        hasOwnBody: Boolean(content) && content !== excerpt,
        ...(context.linkedFromRecords !== undefined
          ? { linkedFromRecords: context.linkedFromRecords }
          : {}),
        ...(context.sourceTitle !== undefined
          ? { sourceTitle: context.sourceTitle }
          : {}),
      }))
  ) {
    return {
      slug,
      ...(retypedFrom ? { retypedFrom } : {}),
      ...(description ? { description } : {}),
      ...(speaksForNote(passage, source) ? { summarisesNote: true } : {}),
      excerptRejected,
      inventedFields,
      repeatedFields,
      properties,
      copiedSection,
      keep: false,
      dropReason: "restates-note",
    };
  }
  // A description is the AI's text, not the note's: alone it makes no record
  // out of a note, and neither does a body the AI wrote.
  // Not the product rule 4 made of a company: the note names it.
  const namedProduct =
    slug !== "note" &&
    !fromNote &&
    retypedFrom !== undefined &&
    ORGANISATION_KINDS.has(retypedFrom);
  const describedOnly =
    (ownDescription || bodyRewritten) &&
    context.sourceTitle !== undefined &&
    !namedProduct;
  const own =
    !strippedCopy &&
    (Boolean(content) ||
      (ownDescription && !describedOnly) ||
      ownFields ||
      Boolean(urlKey) ||
      TITLE_IS_CONTENT.has(slug) ||
      NAMED_KINDS.has(slug));

  const base = {
    slug,
    ...(retypedFrom ? { retypedFrom } : {}),
    ...(content ? { content } : {}),
    ...(description ? { description } : {}),
    ...(excerpt && content === excerpt ? { excerpt } : {}),
    excerptRejected,
    inventedFields,
    repeatedFields,
    properties,
    ...(urlKey ? { urlKey } : {}),
    ...(drawnAsIdentity ? { drawnAsIdentity } : {}),
    copiedSection,
  };
  // 6, atomic note: asked of a record that would be kept, a description alone
  // included (it folds into the note, it is not "nothing of its own"), so a
  // section copy stays a section copy.
  if (
    restatable &&
    (own || (describedOnly && !copiedSection)) &&
    context.sourceTitle !== undefined &&
    restatesAtomicNote({ slug, ...(urlKey ? { urlKey } : {}), source })
  ) {
    // Its description does not go to the note: the note already is the record,
    // and a rewording may say what the note does not.
    const { description: _restated, ...rest } = base;
    return { ...rest, keep: false, dropReason: "restates-note" };
  }
  if (!own) {
    return {
      ...base,
      keep: false,
      dropReason: copiedSection ? "section-copy" : "no-own-content",
      ...(describedOnly ? { describedOnly } : {}),
    };
  }
  return { ...base, keep: true };
}

/**
 * Words of a note per record drawn out of it. The founder's vault (round 14,
 * S3) drew a median of 2 records from a 212-word note but 68 from one essay
 * of 12,873 words (one per 190 words), most of them headings: one per 400
 * words keeps about one record per section of an essay.
 */
export const WORDS_PER_DRAWN_RECORD = 400;
/**
 * A short note still gives this many: a daily note's people and tasks. On S3
 * a note under 2,000 words gave a median of 2 records, so the cap bounds the
 * essays, not the short notes.
 */
export const MIN_DRAWN_RECORDS_PER_NOTE = 5;

/**
 * The most records one note gives (rule 5): one per WORDS_PER_DRAWN_RECORD
 * words, at least MIN_DRAWN_RECORDS_PER_NOTE; a note of several sections
 * (`noteSections`) gives at least one per section, as rule 6 already bounds
 * it to one record per section (a 732-word meeting note of 29 numbered points
 * lost 4 real ideas to the word limit). A note of one section keeps the word
 * limit. Pure.
 */
export function drawnRecordCap(body: string): number {
  const sections = noteSections(body).filter((s) => s.collapsed).length;
  return Math.max(
    MIN_DRAWN_RECORDS_PER_NOTE,
    Math.ceil(wordsOf(body).length / WORDS_PER_DRAWN_RECORD),
    sections > 1 ? sections : 0
  );
}

/**
 * How much of its own a kept record carries, to choose which a note keeps
 * past its cap: each field of its own, each link to another record of the
 * note, and its body (2) or description (1). Pure.
 */
export function ownContentWeight(
  verdict: Pick<
    ExtractedRecordVerdict,
    "properties" | "content" | "description"
  >,
  linksToRecords: number
): number {
  const fields = Object.entries(verdict.properties).filter(
    ([k, v]) => !isBookkeepingKey(k) && !isEmptyValue(v)
  ).length;
  return (
    fields +
    linksToRecords +
    (verdict.content ? 2 : verdict.description ? 1 : 0)
  );
}

/**
 * Does a kept record count against its note's cap (rule 5)? A link record is
 * the note's own link, and a person or an organisation is a name the note
 * gives, a node other notes link to (finding fd7e758c): neither is counted.
 * Read on the KEPT kind, so a "company" retyped as a note by rule 4 counts.
 * Pure.
 */
export function countsAgainstNoteCap(
  verdict: Pick<ExtractedRecordVerdict, "keep" | "slug" | "urlKey">
): boolean {
  return (
    verdict.keep &&
    !verdict.urlKey &&
    verdict.slug !== "person" &&
    !ORGANISATION_KINDS.has(verdict.slug)
  );
}

/**
 * Which of a note's kept records are past its cap: the counted ones
 * (`countsAgainstNoteCap`) ranked by the signal of their passage
 * (`passageSignal`: a need, options, a decision... before a longer quote),
 * then by weight, the model's order breaking ties; the indices beyond `cap`.
 * Pure.
 */
export function recordsOverCap(
  records: ReadonlyArray<{ weight: number; counted: boolean; signal?: number }>,
  cap: number
): Set<number> {
  const ranked = records
    .map((r, index) => ({ ...r, index }))
    .filter((r) => r.counted)
    .sort(
      (a, b) =>
        (b.signal ?? 0) - (a.signal ?? 0) ||
        b.weight - a.weight ||
        a.index - b.index
    );
  return new Set(ranked.slice(cap).map((r) => r.index));
}

/**
 * The pod's kinds as rule 4 reads them, from the profiles the import offers
 * the model (with their effective properties). Pure.
 */
export function buildKindShapes(
  profiles: ReadonlyArray<{
    slug: string;
    displayName?: string | null;
    uiHints?: Record<string, unknown> | null;
    effectiveProperties?: ReadonlyArray<{
      slug: string;
      valueType?: string;
      required?: boolean;
      uiHints?: Record<string, unknown> | null;
      constraints?: { enum?: unknown[] } | null;
    }>;
  }>
): Map<string, KindShape> {
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const out = new Map<string, KindShape>();
  for (const p of profiles) {
    const displayName = text(p.displayName);
    const description = text(p.uiHints?.description);
    out.set(p.slug, {
      slug: p.slug,
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
      fields: (p.effectiveProperties ?? []).map((f) => {
        const name = text(f.uiHints?.displayName) ?? text(f.uiHints?.label);
        const options = (f.constraints?.enum ?? []).filter(
          (o): o is string => typeof o === "string"
        );
        return {
          slug: f.slug,
          ...(name ? { displayName: name } : {}),
          ...(f.valueType ? { valueType: f.valueType } : {}),
          ...(f.required ? { required: true } : {}),
          ...(options.length > 0 ? { options } : {}),
        };
      }),
    });
  }
  return out;
}

/** A title with fewer words than this is never matched by its words (rule 10). */
export const DRAWN_BEFORE_MIN_WORDS = 4;
/** The share of a record's title words an older record says to be the same. */
export const DRAWN_BEFORE_TITLE_SHARE = 0.8;
/**
 * The share of a passage's content words that ONE line of an older record's
 * body says to already hold it. An older body often rewords the note ("The 2nd
 * and 3rd generations are unstable…" for "But the other 2 generations of
 * particles are unstable…": 10 words of 14), so runs of four words
 * (`copiedShare`) miss it. Lines of that note the body does not hold reach two
 * words of three at most.
 */
export const DRAWN_BEFORE_PASSAGE_SHARE = 0.7;

/**
 * The share of content words a note and an older record's text have in common,
 * each way, for that record to be a copy of the note.
 */
export const NOTE_STAND_IN_SHARE = 0.75;

/** A named node or an act: a record of its own, whatever a note's text says. */
export const isNamedOrActKind = (kind: string): boolean =>
  NAMED_KINDS.has(kind) || ACT_KINDS.has(kind);

/**
 * Is the older record only a stand-in for the note (rule 10)? Its text says
 * most of what the note says and little else, reworded or partly translated as
 * an older import wrote it, so runs of four words miss it. Pure.
 */
export function isNoteStandIn(
  candidate: DrawnBeforeRecord & { kind: string },
  noteText: string | undefined
): boolean {
  if (!noteText || isNamedOrActKind(candidate.kind)) return false;
  const note = new Set(contentWords(noteText));
  return [candidate.properties.content, candidate.body?.content]
    .filter(hasText)
    .some((text) => {
      const said = new Set(contentWords(text));
      const shared = [...said].filter((w) => note.has(w)).length;
      return (
        shared / said.size >= NOTE_STAND_IN_SHARE &&
        shared / note.size >= NOTE_STAND_IN_SHARE
      );
    });
}

/** A record an earlier import drew from the same note (rule 10). */
export interface DrawnBeforeRecord {
  title: string | null;
  properties: Record<string, unknown>;
  /** The text of its body document, when it has one. */
  body?: { content: string };
}

const titleWords = (text: string): string[] =>
  foldedWords(text)
    .filter((w) => w.length > 1 && !TITLE_FILLER.has(w))
    .map(singular);

/**
 * The first of `candidates` (oldest first) that the record repeats (rule 10):
 * the same title whatever its kind, its title said by the candidate's title
 * and text, the same passage of the note, or a passage one line of the
 * candidate's body already holds in other words. A candidate text that holds most
 * of the note (`noteText`; a stand-in made before rules 2 and 6) says
 * everything the note says, so it is evidence of no one record: it is not
 * read. Pure.
 */
export function drawnBeforeMatch<T extends DrawnBeforeRecord>(
  record: { title: string; excerpt?: string },
  candidates: ReadonlyArray<T>,
  {
    titleKey,
    noteText,
  }: {
    /** The key that makes two drawn records one (`variantTitleKey`). */
    titleKey: (title: string) => string;
    noteText?: string;
  }
): T | undefined {
  const key = titleKey(record.title);
  const words = [...new Set(titleWords(record.title))];
  const passage = [...new Set(contentWords(record.excerpt ?? ""))];
  return candidates.find((c) => {
    if (c.title && titleKey(c.title) === key) return true;
    const texts = [
      c.properties.content,
      c.properties.description,
      c.body?.content,
    ]
      .filter(hasText)
      .filter(
        (t) =>
          (copiedShare(noteText, sourceText(t)) ?? 0) <
          FILE_NOTE_RESTATEMENT_SHARE
      );
    if (words.length >= DRAWN_BEFORE_MIN_WORDS) {
      const said = new Set(titleWords([c.title ?? "", ...texts].join(" ")));
      const found = words.filter((w) => said.has(w)).length;
      if (found / words.length >= DRAWN_BEFORE_TITLE_SHARE) return true;
    }
    if (
      texts.some(
        (t) =>
          (copiedShare(record.excerpt, sourceText(t)) ?? 0) >= NEAR_COPY_SHARE
      )
    )
      return true;
    const body = c.body?.content;
    if (passage.length < DRAWN_BEFORE_MIN_WORDS) return false;
    if (!body || !texts.includes(body)) return false;
    return body.split("\n").some((line) => {
      const said = new Set(contentWords(line));
      const found = passage.filter((w) => said.has(w)).length;
      return found / passage.length >= DRAWN_BEFORE_PASSAGE_SHARE;
    });
  });
}

/** Most `mentions` links one record gets by rule (`namedRecordLinks`). */
export const NAMED_RECORD_LINKS_MAX = 5;

/** The relation a record gets to another record its passage names. */
export const NAMED_RECORD_RELATION = "mentions";

/**
 * NAMED RECORDS (round 32; founder, 27 Dec 2026). A record drawn out of a
 * note whose passage names another record of the same run `mentions` it: the
 * link follows the note's own text, made by rule. The links the AI proposes
 * stay dropped (decision 7bb56f4d). The passage is the record's body, and
 * only when it is the words of a note it is drawn from (`derived_from`):
 * each of its blank-line-separated parts in that note, so a units-engine
 * record whose body joined passages apart in the note (round 37) is read
 * too.
 * "Names": the other record's title as whole words, folded (`namesAsWords`),
 * and that title is specific: a person or an organisation, a file's own note
 * (`fileNotes`: the person named the file, like a wikilink target; founder,
 * 27 Dec 2026), or two content words or more. A title two records of the run
 * share names neither. Never
 * to itself, never to a note it is drawn from, never a second link between
 * the same two records whichever way it points (one of the run's, or one the
 * pod holds: `edges`, by pod id), at most NAMED_RECORD_LINKS_MAX per record,
 * in the run's order. A record linked to a pod record may be named. Run once
 * the records are settled (folds, identities). Returns only the new links.
 * Pure.
 */
export function namedRecordLinks(
  operations: ReadonlyArray<CompositeProposalOperation>,
  edges: ReadonlyArray<{ sourceEntityId: string; targetEntityId: string }> = [],
  fileNotes: ReadonlySet<string> = new Set()
): Array<Extract<CompositeProposalOperation, { op: "create_relation" }>> {
  type CreateEntity = Extract<
    CompositeProposalOperation,
    { op: "create_entity" }
  >;
  const records = operations.filter(
    (op): op is CreateEntity & { ref: string } =>
      op.op === "create_entity" && !!op.ref
  );
  const byRef = new Map(records.map((op) => [op.ref, op]));
  /** A row's record: the pod's when it is linked to one. */
  const idOf = (ref: string): string => byRef.get(ref)?.existingEntityId ?? ref;
  const pairOf = (a: string, b: string): string => [a, b].sort().join("|");
  const linked = new Set(
    edges.map((e) => pairOf(e.sourceEntityId, e.targetEntityId))
  );
  const notesOf = new Map<string, string[]>();
  for (const op of operations) {
    if (op.op !== "create_relation") continue;
    linked.add(pairOf(idOf(op.sourceRef), idOf(op.targetRef)));
    if (op.type === DRAWN_FROM_NOTE_RELATION)
      notesOf.set(op.sourceRef, [
        ...(notesOf.get(op.sourceRef) ?? []),
        op.targetRef,
      ]);
  }
  // The records a title can name: specific, and held by one record only.
  const holders = new Map<string, Set<string>>();
  for (const op of records) {
    const title = op.title?.trim() ?? "";
    const specific =
      IDENTITY_KINDS.has(op.profileSlug) ||
      fileNotes.has(op.ref) ||
      contentWords(title).length >= 2;
    if (!specific || !namesAsWords(title)) continue;
    const key = fold(collapse(title));
    holders.set(key, (holders.get(key) ?? new Set<string>()).add(idOf(op.ref)));
  }
  const targets = records.flatMap((op) => {
    const named = namesAsWords(op.title?.trim() ?? "");
    const key = fold(collapse(op.title?.trim() ?? ""));
    return named && holders.get(key)?.size === 1 ? [{ op, named }] : [];
  });
  const out: Array<
    Extract<CompositeProposalOperation, { op: "create_relation" }>
  > = [];
  for (const record of records) {
    const passage = record.content;
    const notes = notesOf.get(record.ref) ?? [];
    if (!passage || notes.length === 0) continue;
    const flat = collapse(passage);
    const parts = passage
      .split(/\n[ \t]*\n/)
      .map(collapse)
      .filter((p) => p.length > 0);
    const ownWords = notes.some((ref) => {
      const text = byRef.get(ref)?.content;
      if (!text) return false;
      const said = collapse(text);
      return said.includes(flat) || parts.every((p) => said.includes(p));
    });
    if (!ownWords) continue;
    const folded = fold(flat);
    const self = idOf(record.ref);
    const ownNotes = new Set(notes.map(idOf));
    let made = 0;
    for (const { op, named } of targets) {
      if (made >= NAMED_RECORD_LINKS_MAX) break;
      const other = idOf(op.ref);
      if (other === self || ownNotes.has(other)) continue;
      const pair = pairOf(self, other);
      if (linked.has(pair) || !named(folded)) continue;
      linked.add(pair);
      made++;
      out.push({
        op: "create_relation",
        type: NAMED_RECORD_RELATION,
        sourceRef: record.ref,
        targetRef: op.ref,
      });
    }
  }
  return out;
}
