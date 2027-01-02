/**
 * WHAT A MADE PAGE REMEMBERS IT SHOWS (`documents.follows`, 0618).
 *
 * A page or deck made from a document holds, beside its structure, which
 * paragraph of the document each of its texts shows, by the paragraph's lasting
 * name (`document_block_names`), and the document versions the words come from.
 * No text is in it, and it never leaves the pod: no read answers it, no event,
 * search index, export or linked pod carries it (tripwire `page-follows-stays-home`).
 * Nothing reads it yet.
 *
 * Working it out NEVER fails a save and never makes one a conflict. It runs
 * before the page's transaction and is caught: a failure is logged and the
 * record is NULL (the page follows nothing). A record whose `page` is not the
 * page's own revision, or whose `source` is not the page's, is not trusted.
 * Doubt is "only here", never a guess.
 *
 * Written only by `claimDocumentRevision`, which stamps `page`.
 */

import { createHash } from "node:crypto";
import { createLogger } from "@synap-core/core";
import {
  db,
  documentBlockNames,
  documents,
  eq,
  nameTextAsItStands,
} from "@synap/database";
import {
  blocksOf,
  pageFromMade,
  type PageLayout,
} from "@synap-core/markdown-core/page-layout";
import { deckFromMade, type Deck } from "@synap-core/markdown-core/slides";
import {
  linesKey,
  tableKey,
  tieParagraphs,
  type PageLanguage,
  type PageRecipe,
  type PageText,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";
import { checkpointDraftBase } from "../document-patch/draft-merge.js";
import {
  canEditDocument,
  isReleasedOnlyReader,
  loadReadableDocument,
  type DocumentRow,
} from "../../utils/document-edit-access.js";

const logger = createLogger({ module: "page-follows" });

/**
 * What identifies a failure, and nothing it carries: a failed Drizzle query
 * holds its parameters in its message, and a save's parameters hold the
 * document's text. The error's name and the database code of its cause only.
 */
export function failureOf(error: unknown): { name: string; code?: string } {
  const name = error instanceof Error ? error.name : typeof error;
  const cause = error instanceof Error ? error.cause : undefined;
  const code = [error, cause]
    .map((e) => (e as { code?: unknown } | null | undefined)?.code)
    .find((c): c is string => typeof c === "string");
  return code ? { name, code } : { name };
}

/** The version of the document a page was saved against. */
export interface Seen {
  revision: number;
  /** The document's version holding that text; null when none is kept. */
  version: string | null;
}

/**
 * One paragraph inside one text. The entries of a text are in the order of the
 * document; `l` lines of the text are the words they cover.
 */
export interface FollowsPara {
  /** The paragraph's lasting name. */
  n: string;
  /** Its fingerprint (`document_block_names`): the text it stood for. */
  h: string;
  /** What the page shows of it, hashed (`hashWords`). "" for a later member of a group. */
  d: string;
  /** How many lines of the text it covers; 0 for a later member of a group. */
  l: number;
  /** `f`: the page shows the document's words. `o`: only here (typed on the page). */
  s: "f" | "o";
  /** Which entry of `from` its words come from. */
  from: number;
  /** Read right only with the paragraph before it (a loose list): one group. */
  g?: true;
}

export interface PageFollows {
  v: 1;
  /** The document. */
  source: string;
  /** The page revision this record describes; stamped by the claim. */
  page: number;
  /** The document's revision and version the last saver had on screen. */
  seen: Seen;
  /** The document versions the stored words come from. */
  from: Seen[];
  /** Names of the paragraphs already handled for this page. */
  known: string[];
  /** Per text (`at`): the paragraphs it shows, in order. */
  places: Record<string, FollowsPara[]>;
}

/** What the writer hands to the claim: the door adds `page`. */
export type NewFollows = Omit<PageFollows, "page">;

const isSeen = (raw: unknown): raw is Seen =>
  typeof raw === "object" &&
  raw !== null &&
  Number.isInteger((raw as Seen).revision) &&
  (typeof (raw as Seen).version === "string" || (raw as Seen).version === null);

const isPara = (raw: unknown): raw is FollowsPara => {
  const p = raw as Partial<FollowsPara> | null;
  return (
    typeof p === "object" &&
    p !== null &&
    typeof p.n === "string" &&
    typeof p.h === "string" &&
    typeof p.d === "string" &&
    Number.isInteger(p.l) &&
    p.l! >= 0 &&
    (p.s === "f" || p.s === "o") &&
    Number.isInteger(p.from) &&
    (p.g === undefined || p.g === true)
  );
};

/** The record as stored, read strictly; null when it is anything else. */
export function readFollows(raw: unknown): PageFollows | null {
  const r = raw as Partial<PageFollows> | null;
  if (typeof r !== "object" || r === null || r.v !== 1) return null;
  if (
    typeof r.source !== "string" ||
    !Number.isInteger(r.page) ||
    !isSeen(r.seen) ||
    !Array.isArray(r.from) ||
    !r.from.every(isSeen) ||
    !Array.isArray(r.known) ||
    !r.known.every((n) => typeof n === "string") ||
    typeof r.places !== "object" ||
    r.places === null ||
    !Object.values(r.places).every(
      (paras) => Array.isArray(paras) && paras.every(isPara)
    )
  )
    return null;
  return r as PageFollows;
}

/** What the page shows of a paragraph, as a short fingerprint. */
export const hashWords = (words: string): string =>
  createHash("sha256").update(words).digest("base64url").slice(0, 22);

// ---------------------------------------------------------------------------
// The texts of a structure
// ---------------------------------------------------------------------------

/** Every text and table of a deck, where it stands (`slide id/object id`). */
export function textsOfDeck(deck: Deck): PageText[] {
  return deck.slides.flatMap((slide) =>
    slide.objects.flatMap((o): PageText[] => {
      const at = `${slide.id}/${o.id}`;
      if (o.kind === "text") return [{ at, source: o.source, lines: o.lines }];
      if (o.kind === "table") return [{ at, source: o.source, table: o }];
      return [];
    })
  );
}

/** The same for a page (`block id`). */
export function textsOfPage(page: PageLayout): PageText[] {
  return blocksOf(page).flatMap((b): PageText[] => {
    if (b.kind === "text" || b.kind === "quote")
      return [{ at: b.id, source: b.source, lines: b.lines }];
    if (b.kind === "table") return [{ at: b.id, source: b.source, table: b }];
    return [];
  });
}

const wantOf = (text: PageText): string[] =>
  text.lines
    ? text.lines.map((l) => linesKey([l]))
    : text.table
      ? [tableKey(text.table)]
      : [];

// ---------------------------------------------------------------------------
// A page just made
// ---------------------------------------------------------------------------

/**
 * The record of a page just drawn from a document's text. Null when it cannot
 * be worked out (the text is not the document's working text, it has no names,
 * anything fails): the page then follows nothing.
 */
export async function followsOfNewPage(input: {
  source: {
    id: string;
    title: string;
    contentRevision: number;
    variables: PageVariables;
  };
  /** The text the page was drawn from, and how a paragraph of it is read. */
  stored: { text: string; readable: (markdown: string) => string };
  baseVersionId: string | null;
  html: string;
  recipe: PageRecipe;
  lang: PageLanguage;
}): Promise<NewFollows | null> {
  const { source, stored, recipe, lang } = input;
  try {
    const paragraphs = await nameTextAsItStands(db, {
      documentId: source.id,
      revision: source.contentRevision,
      content: stored.text,
    });
    if (!paragraphs) return null;
    const made = { html: input.html, title: source.title, recipe, lang };
    const structure =
      recipe.type === "slides" ? deckFromMade(made) : pageFromMade(made);
    const texts = !structure
      ? []
      : "slides" in structure
        ? textsOfDeck(structure)
        : textsOfPage(structure);
    const tied = tieParagraphs({
      blocks: paragraphs.map((p) => stored.readable(p.text)),
      draw: {
        title: source.title,
        recipe,
        variables: source.variables,
        lang,
      },
      texts,
    });
    const seen: Seen = {
      revision: source.contentRevision,
      version: input.baseVersionId,
    };
    const places: NewFollows["places"] = {};
    for (const { at, units } of tied)
      places[at] = units.map((u): FollowsPara => {
        const p = paragraphs[u.block]!;
        return {
          n: p.n,
          h: p.h,
          d: u.joined ? "" : hashWords(u.words),
          l: u.lines,
          s: "f",
          from: 0,
          ...(u.joined ? { g: true as const } : {}),
        };
      });
    return {
      v: 1,
      source: source.id,
      seen,
      from: [seen],
      known: paragraphs.map((p) => p.n),
      places,
    };
  } catch (error) {
    logger.error(
      { failure: failureOf(error), documentId: source.id },
      "A page's record could not be worked out: it follows nothing"
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// A page saved
// ---------------------------------------------------------------------------

/** The words a text shows, counted as a reader would. */
const wordsIn = (text: PageText): number =>
  (text.lines
    ? text.lines.map((l) => l.runs.map((r) => r.text).join("")).join(" ")
    : text.table
      ? tableKey(text.table)
      : ""
  )
    .split(/\s+/)
    .filter(Boolean).length;

/** Words from which a text that repeats a followed one follows it too. */
export const COPY_MIN_WORDS = 6;

/** The paragraphs of a followed text whose words are exactly `want`, or null. */
function copyOf(
  old: PageFollows["places"],
  want: readonly string[]
): { at: string; paras: FollowsPara[] } | null {
  if (want.length === 0) return null;
  for (const [from, paras] of Object.entries(old)) {
    let at = 0;
    const whole = paras.every((p, i) => {
      if (p.g && i > 0) return true;
      if (p.s !== "f" || p.l <= 0 || at + p.l > want.length) return false;
      const same = hashWords(want.slice(at, at + p.l).join("")) === p.d;
      at += p.l;
      return same;
    });
    if (whole && at === want.length)
      return { at: from, paras: paras.map((p) => ({ ...p })) };
  }
  return null;
}

/**
 * The places after a save: each text the record knew keeps its paragraphs
 * while the page still shows their words. Compared from both ends, paragraph
 * by paragraph, with the words the page last showed (`d`): equal, it follows;
 * what lies between is typed on the page, so `only here`, its names kept.
 * A text the record did not know is not followed; one that is gone is dropped.
 */
export function carryPlaces(
  old: PageFollows["places"],
  texts: readonly PageText[]
): PageFollows["places"] {
  const places: PageFollows["places"] = {};
  for (const text of texts) {
    const paras = old[text.at];
    if (!paras || paras.length === 0) continue;
    const want = wantOf(text);
    const units: FollowsPara[][] = [];
    for (const p of paras)
      if (p.g && units.length > 0) units.at(-1)!.push(p);
      else units.push([p]);
    const same = (unit: FollowsPara[], from: number, to: number) => {
      const lead = unit[0]!;
      return (
        lead.s === "f" &&
        lead.l > 0 &&
        to <= want.length &&
        hashWords(want.slice(from, to).join("")) === lead.d
      );
    };
    let front = 0;
    let at = 0;
    while (
      front < units.length &&
      same(units[front]!, at, at + units[front]![0]!.l)
    ) {
      at += units[front]![0]!.l;
      front += 1;
    }
    let back = units.length;
    let end = want.length;
    while (back > front && end - units[back - 1]![0]!.l >= at) {
      const lead = units[back - 1]![0]!;
      if (!same(units[back - 1]!, end - lead.l, end)) break;
      end -= lead.l;
      back -= 1;
    }
    let middle = true;
    places[text.at] = units.flatMap((unit, i) => {
      if (i < front || i >= back) return unit;
      // The words between the two ends are the first changed unit's; the
      // others keep their names and no lines.
      const lines = middle ? end - at : 0;
      middle = false;
      return unit.map((p, k) => ({
        ...p,
        s: "o" as const,
        l: k === 0 ? lines : 0,
        d: k === 0 && lines > 0 ? hashWords(want.slice(at, end).join("")) : "",
      }));
    });
  }
  // A text the record did not know that shows, word for word, a followed text
  // follows the same paragraphs, when it is a copy and not a coincidence: six
  // words or more, or every text of its slide is a copy of a text of one other
  // slide under the very same object (a duplicated slide). A short text typed
  // on a new slide stays the person's own.
  const copies = new Map<string, { at: string; paras: FollowsPara[] }>();
  for (const text of texts) {
    const paras = old[text.at];
    if (paras && paras.length > 0) continue;
    const found = copyOf(old, wantOf(text));
    if (found) copies.set(text.at, found);
  }
  const slideOf = (at: string) => at.slice(0, at.indexOf("/"));
  const objectOf = (at: string) => at.slice(at.indexOf("/") + 1);
  const wholeSlide = (at: string): boolean => {
    if (!at.includes("/")) return false;
    const slide = slideOf(at);
    const mine = texts.filter((t) => t.at.startsWith(`${slide}/`));
    const from = copies.get(at)!.at;
    return mine.every((t) => {
      const c = copies.get(t.at);
      return (
        !!c &&
        c.at.includes("/") &&
        slideOf(c.at) === slideOf(from) &&
        objectOf(c.at) === objectOf(t.at)
      );
    });
  };
  for (const text of texts) {
    const found = copies.get(text.at);
    if (found && (wordsIn(text) >= COPY_MIN_WORDS || wholeSlide(text.at)))
      places[text.at] = found.paras;
  }
  return places;
}

/** What the history of the document says of a version kept with a saved page. */
export const PAGE_SEEN_MESSAGE = {
  en: "Kept with a saved page",
  fr: "Gardé avec une page enregistrée",
} as const;

/**
 * Does the document still hold exactly the paragraphs the page handled, with
 * the words the page shows for each one it follows? No new name, no removed
 * name, no followed paragraph with another fingerprint.
 */
export function inStep(
  blocks: readonly { n: string; h: string }[],
  record: Pick<PageFollows, "known" | "places">
): boolean {
  const now = new Map(blocks.map((b) => [b.n, b.h]));
  if (now.size !== blocks.length || now.size !== record.known.length)
    return false;
  if (!record.known.every((n) => now.has(n))) return false;
  return Object.values(record.places).every((paras) =>
    paras.every((p) => p.s !== "f" || now.get(p.n) === p.h)
  );
}

/**
 * The document as the saver had it: its revision, and its version when one is
 * kept. Only while the page is in step with the document (`inStep`) is the
 * document's current revision what the saver saw: the editors show the page's
 * STORED words, so a document that moved on was not on screen. (A later step
 * opens pages with today's words, and changes this.) The revision is the names
 * row's own, so the two can never disagree; a row behind the text, or one that
 * cannot be read, keeps what the page had.
 */
async function seenAtSave(input: {
  userId: string;
  sourceId: string;
  lang: PageLanguage;
  old: Seen;
  record: Pick<PageFollows, "known" | "places">;
  /** The page cuts a step of its history with this save. */
  step: boolean;
}): Promise<Seen> {
  try {
    const document = await loadReadableDocument(input.userId, input.sourceId);
    // Who reads releases only never had the working text on screen.
    if (await isReleasedOnlyReader(input.userId, document)) return input.old;
    const [names] = await db
      .select({
        revision: documentBlockNames.contentRevision,
        blocks: documentBlockNames.blocks,
      })
      .from(documentBlockNames)
      .where(eq(documentBlockNames.documentId, input.sourceId));
    if (
      !names ||
      names.revision !== document.contentRevision ||
      !inStep(names.blocks, input.record)
    )
      return input.old;
    const { revision } = names;
    let version = input.old.revision === revision ? input.old.version : null;
    // As today, a person who may not edit the document leaves no trace in its
    // history: then only the revision is kept.
    if (input.step && (await canEditDocument(input.userId, document)).allowed) {
      version =
        (await checkpointDraftBase(
          document,
          revision,
          PAGE_SEEN_MESSAGE[input.lang]
        )) ?? version;
    }
    return { revision, version };
  } catch (error) {
    logger.warn(
      { failure: failureOf(error), documentId: input.sourceId },
      "The document a page was saved against could not be read: its record keeps the version it had"
    );
    return input.old;
  }
}

/**
 * The record of a page as it is about to be saved. Null (the page follows
 * nothing) when the page has no trusted record, or anything fails. Never
 * throws. Reads only, except when the save cuts a history step (`step`): then
 * it may cut a version of the document first (`checkpointDraftBase`).
 */
export async function followsAfterSave(input: {
  userId: string;
  page: DocumentRow;
  /** What the page was made from (`readMadeFrom`); null: it was not made from a document. */
  madeFrom: { documentId: string; lang: PageLanguage } | null;
  /** The revision the editor read: the record must describe it. */
  baseRevision: number;
  /** The texts being saved, with the places they stand at. */
  texts: readonly PageText[];
  step: boolean;
}): Promise<NewFollows | null> {
  const { page, madeFrom } = input;
  try {
    if (!madeFrom) return null;
    const [row] = await db
      .select({ follows: documents.follows })
      .from(documents)
      .where(eq(documents.id, page.id));
    const old = readFollows(row?.follows);
    if (
      !old ||
      old.source !== madeFrom.documentId ||
      old.page !== input.baseRevision
    )
      return null;
    const places = carryPlaces(old.places, input.texts);
    return {
      v: 1,
      source: old.source,
      seen: await seenAtSave({
        userId: input.userId,
        sourceId: old.source,
        lang: madeFrom.lang,
        old: old.seen,
        record: { known: old.known, places },
        step: input.step,
      }),
      from: old.from,
      known: old.known,
      places,
    };
  } catch (error) {
    logger.error(
      { failure: failureOf(error), documentId: page.id },
      "A page's record could not be worked out for its save: it follows nothing"
    );
    return null;
  }
}
