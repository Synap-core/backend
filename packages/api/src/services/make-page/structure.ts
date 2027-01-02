/**
 * A page edited by hand as a structure, whatever kind it is (slides:
 * `./deck.ts`; a page: `./page-layout.ts`): how it is found, and the one way
 * it is saved. The body is always the structure's printed result, written by
 * the pod in the same claim: a caller never sends HTML.
 */

import {
  claimDocumentRevision,
  db,
  desc,
  documents,
  documentVersions,
  eq,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  isPageLanguage,
  recipeKey,
  renderPage,
  type PageLanguage,
  type PageRecipe,
  type PageText,
} from "@synap-core/markdown-core/made-page";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import { readCurrentDocumentBody } from "../document-patch/read-document-at.js";
import { auditLog } from "../../utils/audit-log.js";
import type { DocumentRow } from "../../utils/document-edit-access.js";
import { followsAfterSave, type NewFollows } from "./follows.js";
import { isPageEdited, readMadeFrom, type MadeFrom } from "./make-page.js";

const logger = createLogger({ module: "page-structure" });

/** What tells one structure from another: a deck says "slides", a page "page". */
export type StructureKind = "slides" | "page";

/**
 * What a document's structure is, as the reader of its kind gives it back,
 * with the revision it stands at; null when it has none. `unreadable`: it is
 * another kind's, or no reader of this pod knows it. The document still reads
 * as a page, and nothing is written over it.
 */
export async function readStructure<T>(
  documentId: string,
  kind: StructureKind,
  reader: (raw: unknown) => { value: T } | { problem: string }
): Promise<
  | { state: "read"; value: T; revision: number }
  | { state: "unreadable"; revision: number }
  | null
> {
  const [row] = await db
    .select({
      structure: documents.structure,
      revision: documents.contentRevision,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!row?.structure) return null;
  const { structure, revision } = row;
  const read = reader(structure);
  if ("value" in read) return { state: "read", value: read.value, revision };
  logger.error(
    { documentId, kind, problem: read.problem },
    "A document's structure cannot be read; it opens as a page"
  );
  return { state: "unreadable", revision };
}

/** A page's own style, which says how it looks beyond its words. */
function styleOf(html: string): string | null {
  const from = html.indexOf("<style>");
  const to = from < 0 ? -1 : html.indexOf("</style>", from);
  return to < 0 ? null : html.slice(from + "<style>".length, to);
}

export interface MadeBody {
  html: string;
  title: string;
  recipe: PageRecipe;
  lang: PageLanguage;
}

/**
 * The recipe a page's body was drawn from: the latest one, or, when an earlier
 * version was restored, the last one before it that gives this very style.
 * Null when none does: the page was changed by something else.
 */
function recipeOfBody(
  { recipe, bases, lang }: MadeFrom,
  page: { title: string; html: string }
): PageRecipe | null {
  const style = styleOf(page.html);
  const tried = new Set<string>();
  for (const one of [recipe, ...bases.map((b) => b.recipe).reverse()]) {
    if (!one || one.type !== recipe.type || tried.has(recipeKey(one))) continue;
    tried.add(recipeKey(one));
    const drawn = renderPage({
      title: page.title,
      markdown: "",
      recipe: one,
      lang,
    });
    if (styleOf(drawn) === style) return one;
  }
  return null;
}

/**
 * The language the page itself says (`<html lang>`), when it is one this pod
 * writes. A page restored to an earlier version says the language of THAT
 * make, which `madeFrom.lang` (the latest make) no longer does.
 */
function languageOf(html: string): PageLanguage | null {
  const lang = /^\s*<!doctype html>\s*<html lang="([^"]*)"/i.exec(
    html.slice(0, 200)
  )?.[1];
  return isPageLanguage(lang) ? lang : null;
}

/**
 * The body of a page made from a document, to be read as a structure; null
 * when it cannot be. Written since it was made (an earlier version restored, a
 * word replaced), it still can while its style is that of a recipe it was made
 * with, and the reader knows every tag in it. Anything else would be lost, so
 * it is left alone.
 */
export async function readMadeBody(
  page: DocumentRow
): Promise<MadeBody | null> {
  const madeFrom = readMadeFrom(page.metadata);
  if (!madeFrom) return null;
  const { title } = page;
  const body = await readCurrentDocumentBody(page);
  if (body.omitted) return null;
  const html = body.content;
  const recipe = isPageEdited(madeFrom, page.contentRevision)
    ? recipeOfBody(madeFrom, { title, html })
    : madeFrom.recipe;
  return (
    recipe && {
      html,
      title,
      recipe,
      lang: languageOf(html) ?? madeFrom.lang,
    }
  );
}

/** At most one step of the history in this time, for one person's edits. */
const STEP_MS = 10 * 60_000;

/** What the person sent is not something this pod can store. */
export class StructureRefusedError extends Error {
  constructor(problem: string) {
    super(problem);
    this.name = "StructureRefusedError";
  }
}

interface StructureSave {
  userId: string;
  sessionId: string | null;
  page: DocumentRow;
  /** As its own strict reader gave it back, never as it was sent. */
  structure: object;
  /** Its printed result. */
  content: string;
  /** The revision the person's editor read: a page changed since is refused. */
  baseRevision: number;
  /** What the history calls a step of it. */
  step: string;
}

export async function saveStructure(
  input: StructureSave & {
    /** Its texts and tables, each with the place it stands at (`follows.ts`). */
    texts: readonly PageText[];
  }
): Promise<{ revision: number }> {
  const { page, userId } = input;
  // The editor saves every few seconds. The history keeps a step to go back
  // to, never every save: the page as it stood, once the last step is
  // old enough.
  const [last] = await db
    .select({ at: documentVersions.createdAt })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, page.id))
    .orderBy(desc(documentVersions.version))
    .limit(1);
  const step = !last || Date.now() - last.at.getTime() > STEP_MS;
  // What the page remembers it shows: worked out here, before the page's
  // transaction, and never failing it (null: the page follows nothing).
  const follows = await followsAfterSave({
    userId,
    page,
    madeFrom: readMadeFrom(page.metadata),
    baseRevision: input.baseRevision,
    texts: input.texts,
    step,
  });
  return writeStructure(input, follows, step);
}

/**
 * The write of "use the newest words" (`newest-words.ts`), and only of it: the
 * record it stores says which words follow the document, so no editor route
 * may pass one (pinned by `page-follows-stays-home`). Always cuts a step of
 * the history, and runs `guard` inside the transaction, before the claim.
 */
export async function storeBroughtStructure(
  input: StructureSave & {
    follows: NewFollows;
    guard: (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
    ) => Promise<void>;
  }
): Promise<{ revision: number }> {
  return writeStructure(input, input.follows, true, input.guard);
}

async function writeStructure(
  input: StructureSave,
  follows: NewFollows | null,
  step: boolean,
  guard?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
  ) => Promise<void>
): Promise<{ revision: number }> {
  const { page, userId, content } = input;
  assertHtmlPage({ content });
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
    await guard?.(tx);
    // Owed before the claim, whose upload is the last step.
    const owedUpdate = await oweEvent(tx, { ...event, delivery: "full" });
    const claimed = await claimDocumentRevision(
      tx,
      page.id,
      input.baseRevision,
      { authorKind: "user", authorId: userId },
      {
        content,
        structure: input.structure as Record<string, unknown>,
        ...(follows ? { follows } : {}),
        ...(step ? { checkpoint: { message: input.step } } : {}),
      }
    );
    return { revision: claimed.revision, owed: owedUpdate };
  });
  await auditLog({
    ...event,
    phase: "completed",
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { revision };
}
