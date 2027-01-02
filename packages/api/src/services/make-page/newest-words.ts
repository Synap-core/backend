/**
 * "USE THE NEWEST WORDS": how many texts of a page that follows its document
 * changed in the document, and the one press that brings them in.
 *
 * Read (`readNewest`): who may read the document's working text (never one who
 * reads releases only), a record that describes the page as it stands (its
 * `page` is the page's own revision), and names that describe exactly the
 * document's text (its fingerprint is checked before anything is drawn). A
 * paragraph the page follows is CHANGED when the document holds its name with
 * another fingerprint; paragraphs the page never handled are ADDED, and ones
 * of the page that are gone are REMOVED. Here they are only counted.
 *
 * Press (`useNewestWords`): the words go in with the look kept.
 *   - A page edited by hand (it has a structure): the lines of each changed
 *     paragraph are drawn again and replace theirs INSIDE their text
 *     (`compose-words.ts`); place, size, colour and order do not move; a text
 *     typed on the page is never replaced.
 *   - A page never edited: its text, as the page shows it (today's words for
 *     each paragraph it has, the page's own for one the document lost, none for
 *     one it never handled), is drawn again with the same recipe.
 * Either way it is a new revision of the page with a step of its history, and
 * what it brought is recorded in `follows`. Inside the write, the page's
 * revision and the document's text are checked once more: if either moved,
 * nothing is written.
 *
 * Nothing is guessed: when a text cannot be read, or a change cannot be put
 * in with certainty, the answer is `unavailable` and nothing is written.
 */

import {
  claimDocumentRevision,
  db,
  documents,
  drizzleSql,
  eq,
  namesOfText,
  namesRowOf,
  splitNamedBlocks,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { fileChecksum } from "@synap/storage/checksum";
import { TRPCError } from "@trpc/server";
import {
  deckFromMade,
  readDeck,
  renderDeck,
  type Deck,
} from "@synap-core/markdown-core/slides";
import {
  readPage,
  renderLayout,
  updateBlocks,
  pageFromMade,
  type PageLayout,
} from "@synap-core/markdown-core/page-layout";
import {
  renderPage,
  tieParagraphs,
  type PageText,
} from "@synap-core/markdown-core/made-page";
import { auditLog } from "../../utils/audit-log.js";
import {
  canEditDocument,
  isReleasedOnlyReader,
  loadReadableDocument,
  type DocumentRow,
} from "../../utils/document-edit-access.js";
import { checkpointDraftBase } from "../document-patch/draft-merge.js";
import {
  readableMarkdown,
  readsAsMarkdown,
} from "../document-patch/read-document.js";
import {
  readCurrentDocumentBody,
  readDocumentAt,
} from "../document-patch/read-document-at.js";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import {
  bringWords,
  changedNames,
  type CurrentParagraph,
} from "./compose-words.js";
import {
  failureOf,
  hashWords,
  inStep,
  readFollows,
  textsOfDeck,
  textsOfPage,
  type FollowsPara,
  type NewFollows,
  type PageFollows,
} from "./follows.js";
import {
  isPageEdited,
  pageVariables,
  readMadeFrom,
  withBase,
  type MadeFrom,
} from "./make-page.js";
import { createLogger } from "@synap-core/core";
import { isDeckPage } from "./deck.js";
import { isLayoutPage } from "./page-layout.js";
import { readStructure, storeBroughtStructure } from "./structure.js";

const logger = createLogger({ module: "newest-words" });

/** What the line over the page says. */
export type NewestWords =
  | {
      state: "ready";
      /** The page revision this was counted at: what a press is against. */
      page: number;
      /** Texts the press would change. */
      texts: number;
      /** Texts with a changed paragraph the press could not bring: they stay as they are. */
      left: number;
      added: number;
      removed: number;
      /** Whether THIS caller's press would be accepted (same checks as the press). */
      mayPress: boolean;
    }
  | { state: "unavailable" };

/** The press cannot go on for this caller, whatever the document holds. */
export class NewestWordsRefusedError extends Error {
  /** Duck-typed as a SynapError, as `DocumentRevisionConflictError` is. */
  readonly code = "FORBIDDEN";
  readonly statusCode = 403;
  constructor() {
    super("The newest words cannot be brought into this page for you.");
    this.name = "NewestWordsRefusedError";
  }
}

/** The page or the document moved while the press was worked out. */
export class NewestWordsConflictError extends Error {
  readonly code = "CONFLICT";
  readonly statusCode = 409;
  constructor() {
    super(
      "The page or its document changed meanwhile, so nothing was brought. Look at it again."
    );
    this.name = "NewestWordsConflictError";
  }
}

export const PAGE_NEWEST_MESSAGE = {
  en: "Before the newest words of the document",
  fr: "Avant les derniers mots du document",
} as const;

export const NEWEST_KEPT_MESSAGE = {
  en: "Kept with the newest words of a page",
  fr: "Gardé avec les derniers mots d’une page",
} as const;

/** What a reading found, shared by the count and the press. */
interface Read {
  page: DocumentRow;
  madeFrom: MadeFrom;
  record: PageFollows;
  source: DocumentRow;
  /** The document's working text, its revision and fingerprint. */
  text: string;
  revision: number;
  checksum: string;
  names: { n: string; h: string; text: string }[];
  current: Map<string, CurrentParagraph>;
  added: string[];
  removed: string[];
  changed: Set<string>;
  /** The page has a structure (edited by hand) when set. */
  structure: unknown;
}

/**
 * What the caller may be told: `none` (say nothing: not a followed page, or
 * not theirs to know), `unavailable`, or the reading.
 */
interface Gate {
  page: DocumentRow;
  madeFrom: MadeFrom;
  record: PageFollows;
  source: DocumentRow;
  structure: unknown;
}

/** Who may be told anything at all: the page follows, and the caller reads the words. */
async function gateFor(
  userId: string,
  page: DocumentRow
): Promise<Gate | "none"> {
  const madeFrom = readMadeFrom(page.metadata);
  if (!madeFrom) return "none";
  const [row] = await db
    .select({ follows: documents.follows, structure: documents.structure })
    .from(documents)
    .where(eq(documents.id, page.id));
  const record = readFollows(row?.follows);
  // A record that does not describe the page as it stands is not trusted.
  if (
    !record ||
    record.source !== madeFrom.documentId ||
    record.page !== page.contentRevision
  )
    return "none";
  let source: DocumentRow;
  try {
    source = await loadReadableDocument(userId, madeFrom.documentId);
  } catch (error) {
    if (error instanceof TRPCError && error.code === "NOT_FOUND") return "none";
    throw error;
  }
  // Who reads releases only knows nothing of the working text.
  if (source.type !== "markdown") return "none";
  if (await isReleasedOnlyReader(userId, source)) return "none";
  return { page, madeFrom, record, source, structure: row?.structure ?? null };
}

/**
 * How long after the names were written the document's own row may have been
 * touched before the names are not taken on trust (clocks of one save differ
 * by milliseconds; a linked pod's copy comes much later).
 */
const QUIET_MS = 5_000;

/**
 * The line's answer when nothing of what the page follows changed, from the
 * names row alone: no text is read and nothing is drawn. Null when it cannot
 * be sure (the names are behind, or the document's row moved after them) or
 * when something changed: the full reading then decides.
 */
async function nothingChanged(
  g: Gate
): Promise<Omit<Extract<NewestWords, { state: "ready" }>, "mayPress"> | null> {
  const names = await namesRowOf(db, g.source.id);
  if (!names) return null;
  const [doc] = await db
    .select({
      revision: documents.contentRevision,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(eq(documents.id, g.source.id));
  if (!doc || names.revision !== doc.revision) return null;
  // A copy from another pod replaces a text without a revision, but it always
  // moves the row: then the text is read, as before.
  if (
    doc.updatedAt &&
    doc.updatedAt.getTime() - names.writtenAt.getTime() > QUIET_MS
  )
    return null;
  const now = new Map(
    names.blocks.map((b): [string, CurrentParagraph] => [
      b.n,
      { n: b.n, h: b.h, markdown: "" },
    ])
  );
  if (changedNames(g.record.places, now).size > 0) return null;
  const known = new Set(g.record.known);
  return {
    state: "ready",
    page: g.page.contentRevision,
    texts: 0,
    left: 0,
    added: names.blocks.filter((b) => !known.has(b.n)).length,
    removed: g.record.known.filter((n) => !now.has(n)).length,
  };
}

/**
 * What the caller may be told: `none` (say nothing: not a followed page, or
 * not theirs to know), `unavailable`, or the reading.
 */
async function readFor(
  userId: string,
  page: DocumentRow
): Promise<Read | "none" | "unavailable"> {
  const g = await gateFor(userId, page);
  return g === "none" ? g : readWith(g);
}

/** The full reading: the text, its names, and what changed. */
async function readWith(g: Gate): Promise<Read | "unavailable" | "none"> {
  const { page, madeFrom, record, source } = g;
  const body = await readCurrentDocumentBody(source);
  // The gate of every parse of a stored text (`read-never-parses-unbounded-content`).
  if (body.omitted || !readsAsMarkdown(source, body.content)) return "none";
  const named = await namesOfText(db, {
    documentId: source.id,
    content: body.content,
  });
  // The names do not describe this text (a copy replaced it, or they fell
  // behind): nothing is drawn from them.
  if (!named || named.revision !== source.contentRevision) {
    logger.info(
      { documentId: page.id, why: named ? "names-behind" : "names-unreadable" },
      "Newest words: the names do not describe the document"
    );
    return "unavailable";
  }
  const current = new Map<string, CurrentParagraph>(
    named.paragraphs.map((p) => [
      p.n,
      { n: p.n, h: p.h, markdown: readableMarkdown(p.text) },
    ])
  );
  const known = new Set(record.known);
  return {
    page,
    madeFrom,
    record,
    source,
    text: body.content,
    revision: named.revision,
    checksum: named.checksum,
    names: named.paragraphs,
    current,
    added: named.paragraphs.filter((p) => !known.has(p.n)).map((p) => p.n),
    removed: record.known.filter((n) => !current.has(n)),
    changed: changedNames(record.places, current),
    structure: g.structure,
  };
}

/** The structure of a page edited by hand, read as its kind reads it. */
async function editedStructure(
  page: DocumentRow
): Promise<
  { kind: "slides"; deck: Deck } | { kind: "page"; layout: PageLayout } | null
> {
  const slides = isDeckPage(page);
  if (!slides && !isLayoutPage(page)) return null;
  const saved = slides
    ? await readStructure(page.id, "slides", (raw) => {
        const r = readDeck(raw);
        return r.ok ? { value: r.deck } : r;
      })
    : await readStructure(page.id, "page", (raw) => {
        const r = readPage(raw);
        return r.ok ? { value: r.page } : r;
      });
  if (
    !saved ||
    saved.state !== "read" ||
    saved.revision !== page.contentRevision
  )
    return null;
  return slides
    ? { kind: "slides", deck: saved.value as Deck }
    : { kind: "page", layout: saved.value as PageLayout };
}

/** The words of a removed paragraph, from the document version its words come from. */
async function oldBlockText(
  userId: string,
  read: Read,
  para: FollowsPara
): Promise<string | null> {
  const seen = read.record.from[para.from];
  if (!seen?.version) return null;
  try {
    const old = await readDocumentAt(userId, read.source.id, seen.version);
    if (old.omitted) return null;
    return (
      splitNamedBlocks(old.content).find((b) => b.hash === para.h)?.text ?? null
    );
  } catch (error) {
    logger.warn(
      { failure: failureOf(error), documentId: read.source.id },
      "A version holding a paragraph the page shows could not be read"
    );
    return null;
  }
}

/** One paragraph of the text a never-edited page is drawn from. */
interface Segment {
  n: string;
  h: string;
  text: string;
  /** Which entry of `from` the words come from. */
  from: number;
}

/**
 * The paragraphs a never-edited page shows, in the page's order: each one it
 * has, with today's words; the ones the document lost, with their own words;
 * none of the ones it never handled. Null when a lost paragraph's words
 * cannot be read: nothing is guessed.
 */
async function segmentsOf(
  userId: string,
  read: Read,
  fromIndex: number
): Promise<Segment[] | null> {
  const fromOf = new Map<string, FollowsPara>();
  for (const paras of Object.values(read.record.places))
    for (const p of paras) if (!fromOf.has(p.n)) fromOf.set(p.n, p);
  const out: Segment[] = [];
  const now = new Map(read.names.map((p) => [p.n, p]));
  for (const n of read.record.known) {
    const p = now.get(n);
    if (p) {
      const was = fromOf.get(n);
      out.push({
        n,
        h: p.h,
        text: p.text,
        from: was && was.h === p.h ? was.from : fromIndex,
      });
      continue;
    }
    const was = fromOf.get(n);
    // A paragraph the page did not show (a note, a line across) has nothing to keep.
    if (!was) continue;
    const text = await oldBlockText(userId, read, was);
    if (text === null) return null;
    out.push({ n, h: was.h, text, from: was.from });
  }
  return out;
}

/**
 * The document's raw text with the page's own paragraphs: today's text when
 * nothing was added or removed, else the segments spliced into it so that
 * every fence and container around them stays. Null when it cannot be done.
 */
function textOf(read: Read, segments: readonly Segment[]): string | null {
  if (read.added.length === 0 && read.removed.length === 0) return read.text;
  const text = read.text.replace(/\r\n?/g, "\n");
  const spots: { n: string; at: number; end: number }[] = [];
  let cursor = 0;
  for (const p of read.names) {
    const at = text.indexOf(p.text, cursor);
    if (at < 0) return null;
    spots.push({ n: p.n, at, end: at + p.text.length });
    cursor = at + p.text.length;
  }
  const lost = new Map<string, string[]>();
  let before: string | null = null;
  for (const n of read.record.known) {
    const seg = segments.find((s) => s.n === n);
    if (seg && !read.current.has(n)) {
      const list = lost.get(before ?? "") ?? [];
      list.push(seg.text);
      lost.set(before ?? "", list);
    } else if (read.current.has(n)) before = n;
  }
  const addedSet = new Set(read.added);
  let out = "";
  let at = 0;
  const lead = lost.get("");
  if (lead) out += lead.join("\n\n") + "\n\n";
  for (const s of spots) {
    if (addedSet.has(s.n)) {
      out += text.slice(at, s.at);
      // The separator after a dropped paragraph goes with it.
      at = s.end;
      if (text.startsWith("\n\n", at)) at += 2;
    } else {
      out += text.slice(at, s.end);
      at = s.end;
    }
    const after = lost.get(s.n);
    if (after) out += "\n\n" + after.join("\n\n");
  }
  return out + text.slice(at);
}

/** The count of what a page's line says, or why there is nothing to say. */
export async function readNewestWords(
  userId: string,
  page: DocumentRow,
  /** Asked only for a reading that is ready. */
  mayPress: () => Promise<boolean>
): Promise<NewestWords | null> {
  const g = await gateFor(userId, page);
  if (g === "none") return null;
  const quick = await nothingChanged(g);
  if (quick) return { ...quick, mayPress: await mayPress() };
  const found = await readWith(g);
  if (found === "none") return null;
  if (found === "unavailable") return { state: "unavailable" };
  try {
    const plan = await planOf(userId, found, found.record.from.length);
    if (plan === null) return { state: "unavailable" };
    return {
      state: "ready",
      page: page.contentRevision,
      texts: plan.texts,
      left: plan.left,
      added: found.added.length,
      removed: found.removed.length,
      mayPress: await mayPress(),
    };
  } catch (error) {
    logger.error(
      { failure: failureOf(error), documentId: page.id },
      "The newest words of a page could not be worked out"
    );
    return { state: "unavailable" };
  }
}

type Plan =
  | {
      kind: "edited";
      texts: number;
      left: number;
      structure: Deck | PageLayout;
      content: string;
      places: PageFollows["places"];
    }
  | {
      kind: "unedited";
      texts: number;
      left: number;
      content: string;
      places: PageFollows["places"];
      segments: Segment[];
    };

/** What the press would store, or null when it cannot be done with certainty. */
async function planOf(
  userId: string,
  found: Read,
  fromIndex: number
): Promise<Plan | null> {
  const { record, madeFrom, page } = found;
  const fail = (why: string): null => {
    logger.info(
      { documentId: page.id, why },
      "Newest words: nothing can be brought with certainty"
    );
    return null;
  };
  if (!readsAsMarkdown(found.source, found.text)) return fail("not-markdown");
  // Texts with a changed paragraph: all of them, for a page drawn again.
  const changedTexts = Object.entries(record.places).filter(([, paras]) =>
    paras.some((p) => p.s === "f" && found.changed.has(p.n))
  ).length;
  const variables = await pageVariables(found.source);
  const draw = {
    title: found.source.title,
    recipe: madeFrom.recipe,
    variables,
    lang: madeFrom.lang,
  };
  if (found.structure !== null) {
    const edited = await editedStructure(page);
    if (!edited) return fail("structure-unreadable");
    const list: PageText[] =
      edited.kind === "slides"
        ? textsOfDeck(edited.deck)
        : textsOfPage(edited.layout);
    const brought = bringWords({
      places: record.places,
      texts: list,
      current: found.current,
      draw,
      fromIndex,
    });
    if (!brought) return fail("words-not-placeable");
    if (edited.kind === "slides") {
      const deck = structuredClone(edited.deck);
      for (const [at, words] of brought.texts) {
        const [slideId, objectId] = at.split("/") as [string, string];
        const object = deck.slides
          .find((s) => s.id === slideId)
          ?.objects.find((o) => o.id === objectId);
        if (object?.kind === "text" && words.lines) object.lines = words.lines;
        else if (object?.kind === "table" && words.table)
          Object.assign(object, words.table);
        else return fail("object-missing");
      }
      const read = readDeck({ ...deck, title: page.title });
      if (!read.ok) return fail("deck-refused");
      return {
        kind: "edited",
        texts: brought.texts.size,
        left: brought.left,
        structure: read.deck,
        content: renderDeck(read.deck),
        places: brought.places,
      };
    }
    let layout = edited.layout;
    for (const [at, words] of brought.texts) {
      layout = updateBlocks(layout, [at], (b) => {
        if ((b.kind === "text" || b.kind === "quote") && words.lines)
          return { ...b, lines: words.lines };
        if (b.kind === "table" && words.table) return { ...b, ...words.table };
        return b;
      });
    }
    const read = readPage({ ...layout, title: page.title });
    if (!read.ok) return fail("page-refused");
    return {
      kind: "edited",
      texts: brought.texts.size,
      left: brought.left,
      structure: read.page,
      content: renderLayout(read.page),
      places: brought.places,
    };
  }
  // A page never edited: its html is the template's, drawn again.
  if (isPageEdited(madeFrom, page.contentRevision))
    return fail("edited-without-structure");
  const segments = await segmentsOf(userId, found, fromIndex);
  if (!segments) return fail("lost-words-unreadable");
  const raw = textOf(found, segments);
  if (raw === null) return fail("text-not-spliced");
  const content = renderPage({
    title: found.source.title,
    markdown: readableMarkdown(raw),
    recipe: madeFrom.recipe,
    variables,
    lang: madeFrom.lang,
  });
  const body = {
    html: content,
    title: found.source.title,
    recipe: madeFrom.recipe,
    lang: madeFrom.lang,
  };
  const structure =
    madeFrom.recipe.type === "slides" ? deckFromMade(body) : pageFromMade(body);
  if (!structure) return fail("page-not-read-back");
  const list =
    "slides" in structure ? textsOfDeck(structure) : textsOfPage(structure);
  const tied = tieParagraphs({
    blocks: segments.map((s) => readableMarkdown(s.text)),
    draw,
    texts: list,
  });
  const places: PageFollows["places"] = {};
  for (const { at, units } of tied)
    places[at] = units.map((u): FollowsPara => {
      const s = segments[u.block]!;
      return {
        n: s.n,
        h: s.h,
        d: u.joined ? "" : hashWords(u.words),
        l: u.lines,
        s: "f",
        from: s.from,
        ...(u.joined ? { g: true as const } : {}),
      };
    });
  // A paragraph the page can no longer be tied to would stop following.
  if (Object.keys(places).length < Object.keys(record.places).length)
    return fail("places-lost");
  return {
    kind: "unedited",
    texts: changedTexts,
    left: 0,
    content,
    places,
    segments,
  };
}

/** What the document's row says of its content, read together with the body. */
interface Stamp {
  updatedAt: number;
  size: number;
  currentVersion: number;
  storageKey: string | null;
}

const stampColumns = {
  revision: documents.contentRevision,
  updatedAt: documents.updatedAt,
  size: documents.size,
  currentVersion: documents.currentVersion,
  storageKey: documents.storageKey,
};

const stampOf = (row: {
  updatedAt: Date | null;
  size: number;
  currentVersion: number;
  storageKey: string | null;
}): Stamp => ({
  updatedAt: row.updatedAt?.getTime() ?? 0,
  size: row.size,
  currentVersion: row.currentVersion,
  storageKey: row.storageKey,
});

/**
 * The document is still the text the words were drawn from, and the stamp of
 * its row is taken with it. A linked pod's copy replaces a text without a new
 * revision, but it always moves the row's stamp (`updated_at`, and the size,
 * version and key it carries): the write compares the stamp again inside its
 * transaction (`unmoved`), so a copy landing after this read is a conflict.
 * The row is read BEFORE the body: a copy between the two shows in the body.
 * (The body is read outside the transaction: a single-connection database
 * would wait on itself, and a stored body is only ever replaced whole.)
 */
async function unchanged(found: Read): Promise<Stamp> {
  const [row] = await db
    .select(stampColumns)
    .from(documents)
    .where(eq(documents.id, found.source.id));
  if (!row || row.revision !== found.revision)
    throw new NewestWordsConflictError();
  const now = await readCurrentDocumentBody(found.source);
  if (now.omitted || fileChecksum(now.content) !== found.checksum)
    throw new NewestWordsConflictError();
  return stampOf(row);
}

/**
 * Inside the write: no save of the document can land between this and the
 * claim (the row is locked for share), and no copy either: what the row says
 * of its content is what `unchanged` saw.
 */
function unmoved(found: Read, stamp: Stamp) {
  return async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
    const [row] = await tx
      .select(stampColumns)
      .from(documents)
      .where(eq(documents.id, found.source.id))
      .for("share");
    if (
      !row ||
      row.revision !== found.revision ||
      JSON.stringify(stampOf(row)) !== JSON.stringify(stamp)
    )
      throw new NewestWordsConflictError();
  };
}

/** The press. Throws `NewestWordsRefusedError`, `NewestWordsConflictError` or a TRPCError. */
export async function useNewestWords(input: {
  userId: string;
  sessionId: string | null;
  /** The page, as its editor may load it. */
  page: DocumentRow;
  /** The revision the person's page stood at when they looked. */
  baseRevision: number;
}): Promise<{ revision: number; texts: number; left: number }> {
  const { userId, page } = input;
  if (page.contentRevision !== input.baseRevision)
    throw new NewestWordsConflictError();
  const found = await readFor(userId, page);
  // The same refusal whatever the document holds: it says nothing of it.
  if (found === "none") throw new NewestWordsRefusedError();
  if (found === "unavailable") throw new NewestWordsConflictError();
  const fromIndex = found.record.from.length;
  const plan = await planOf(userId, found, fromIndex);
  if (!plan) throw new NewestWordsConflictError();
  // Nothing of the page follows a changed paragraph: nothing to store.
  if (plan.texts === 0)
    return { revision: page.contentRevision, texts: 0, left: plan.left };
  // A version of the document at this text, kept when the person may keep one:
  // a later press may need the words of a paragraph the document loses.
  let version: string | null = null;
  if ((await canEditDocument(userId, found.source)).allowed)
    version =
      (await checkpointDraftBase(
        found.source,
        found.revision,
        NEWEST_KEPT_MESSAGE[found.madeFrom.lang]
      )) ?? null;
  const entry = { revision: found.revision, version };
  const places = plan.places;
  const next: NewFollows = {
    v: 1,
    source: found.record.source,
    seen: inStep(found.names, { known: found.record.known, places })
      ? entry
      : found.record.seen,
    from: [...found.record.from, entry],
    known: found.record.known,
    places,
  };
  const guard = unmoved(found, await unchanged(found));
  if (plan.kind === "edited") {
    const saved = await storeBroughtStructure({
      userId,
      sessionId: input.sessionId,
      page,
      structure: plan.structure,
      content: plan.content,
      baseRevision: input.baseRevision,
      step: PAGE_NEWEST_MESSAGE[found.madeFrom.lang],
      follows: next,
      guard,
    });
    return { revision: saved.revision, texts: plan.texts, left: plan.left };
  }
  assertHtmlPage({ content: plan.content });
  const event = {
    subjectType: "document",
    action: "update",
    subjectId: page.id,
    userId,
    workspaceId: page.workspaceId ?? null,
    sessionId: input.sessionId,
    data: { id: page.id, title: page.title },
  } as const;
  const { revision, owed } = await db.transaction(async (tx) => {
    await guard(tx);
    const owedUpdate = await oweEvent(tx, { ...event, delivery: "full" });
    const claimed = await claimDocumentRevision(
      tx,
      page.id,
      input.baseRevision,
      { authorKind: "user", authorId: userId },
      {
        content: plan.content,
        structure: null,
        follows: next,
        checkpoint: { message: PAGE_NEWEST_MESSAGE[found.madeFrom.lang] },
      }
    );
    const bases = withBase(found.madeFrom.bases, {
      page: claimed.currentVersion,
      document: version,
      recipe: found.madeFrom.recipe,
    });
    const madeFrom = {
      ...found.madeFrom,
      revision: found.revision,
      bases,
      pageRevision: claimed.revision,
    };
    await tx
      .update(documents)
      .set({
        updatedAt: new Date(),
        metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify({ madeFrom })}::jsonb`,
      })
      .where(eq(documents.id, page.id));
    return { revision: claimed.revision, owed: owedUpdate };
  });
  await auditLog({
    ...event,
    phase: "completed",
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { revision, texts: plan.texts, left: plan.left };
}
