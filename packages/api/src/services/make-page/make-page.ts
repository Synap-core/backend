/**
 * MAKE A PAGE FROM A DOCUMENT: the write.
 *
 * The page is an ordinary html document written through the ONE html page
 * door (`createHtmlPage`, via `assertHtmlPage` first), so it is checked,
 * sized and stored like every other page. What makes it "made from" a
 * document is `documents.metadata.madeFrom` (no new column, no new table):
 *
 *   madeFrom: { documentId, revision, bases, recipe, lang, pageRevision }
 *   (recipe: { type, template, settings })
 *
 * `revision` is the source's `contentRevision` the page was drawn from. The
 * page is out of date ("source changed") exactly when the source's current
 * `contentRevision` is greater than it (`isSourceChanged`).
 *
 * An ordinary save keeps no version, so the document's text at that revision
 * would be gone with the next one: it is kept before the page is drawn, and
 * `bases` names it. With the page's own version as it was made, whose texts
 * have an id and a place in that text, a text changed by hand since can still
 * be traced to the words it was made from.
 *
 * (A page made before recipes stored one `look`; it reads as its recipe.)
 *
 * Making a page again from the same document in the same type and template is
 * a NEW VERSION of that page, whatever its settings, never a second page and never an overwrite: the body
 * goes through the one content-write door (`claimDocumentRevision`) with a
 * checkpoint, which cuts a row for the page as it stood (a hand edit is in
 * the history, restorable) and one for the regenerated body. A page changed
 * by hand is not replaced until the person says so (`PageEditedError`). Another type or
 * template is another page.
 *
 * Either way the page is written with what it remembers it shows
 * (`documents.follows`, `./follows.ts`): worked out before anything is
 * written, and never failing the make (without it the page follows nothing).
 */

import {
  and,
  claimDocumentRevision,
  createHtmlPage,
  db,
  desc,
  documents,
  documentVersions,
  drizzleSql,
  eq,
  isNull,
  or,
  users,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  isPageLanguage,
  isPdfRecipe,
  lookOfRecipe,
  paperOfPdf,
  parsePaper,
  parseRecipe,
  recipeKey,
  recipeOfLook,
  renderPage,
  type PageLanguage,
  type PageRecipe,
  type PageSettings,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import { auditLog } from "../../utils/audit-log.js";
import { createDocumentOwingFact } from "../entity-body/create-document-fact.js";
import { followsOfNewPage } from "./follows.js";

/** `documents.content_revision` of a row just written. */
const FIRST_REVISION = 1;
/** And its version: the create door cuts it. */
const FIRST_VERSION = 1;

/**
 * From the page's version `page` on, until the next one here, what stands on
 * the page was drawn from the document's version `document` (null: it was not
 * kept), as `recipe` says (null: this pod no longer knows it). Its html is read
 * back with that very recipe. Never the text itself. A page restored to an
 * older version is that version again.
 */
export interface PageBase {
  page: number;
  document: string | null;
  recipe: PageRecipe | null;
}

/** About 300 characters each: past this many, the oldest are let go. */
export const MAX_BASES = 50;

/** What the document's history says of the text kept for a page. */
export const PAGE_BASE_MESSAGE = {
  page: { en: "Before a page was made", fr: "Avant la création d’une page" },
  slides: {
    en: "Before slides were made",
    fr: "Avant la création d’un diaporama",
  },
} as const;

/**
 * What the page's history says of the version a make wrote. The one line of
 * it, read back by `base-text-backfill.ts` to find the page as it was made.
 */
export const MADE_AGAIN_PREFIX = "Made again from the document (revision ";
export const madeAgainMessage = (revision: number): string =>
  `${MADE_AGAIN_PREFIX}${revision})`;

/** The same text made the same way is the same base: ten times over, it is named once. */
export const withBase = (
  bases: PageBase[],
  next: PageBase & { recipe: PageRecipe }
): PageBase[] => {
  const last = bases[bases.length - 1];
  const same =
    last?.page === next.page ||
    (last?.document === next.document &&
      last.recipe !== null &&
      recipeKey(last.recipe) === recipeKey(next.recipe));
  return same ? bases : [...bases, next].slice(-MAX_BASES);
};

const readBases = (raw: unknown): PageBase[] =>
  (Array.isArray(raw) ? raw : []).flatMap((b: Partial<PageBase> | null) => {
    if (typeof b?.page !== "number") return [];
    const read = parseRecipe(b.recipe);
    return [
      {
        page: b.page,
        document: typeof b.document === "string" ? b.document : null,
        recipe: read.ok ? read.recipe : null,
      },
    ];
  });

/** What a made page remembers of its source (`documents.metadata.madeFrom`). */
export interface MadeFrom {
  documentId: string;
  /** The source's `contentRevision` the page was drawn from. */
  revision: number;
  /** The document's text behind each version of the page; empty on a page made before it was kept. */
  bases: PageBase[];
  recipe: PageRecipe;
  /** The language of the template's own words. */
  lang: PageLanguage;
  /**
   * The page's own `contentRevision` once made: past it, somebody changed the
   * page by hand ({@link isPageEdited}). Null for a page made before this was
   * kept.
   */
  pageRevision: number | null;
  /** The paper it was laid out for while a PDF was a type (Dec 2026). */
  paper?: PageSettings;
}

/** A page of the time a PDF was a type: it reads as a page now. */
export function wasMadeAsPdf(metadata: unknown): boolean {
  return isPdfRecipe(
    (metadata as { madeFrom?: { recipe?: unknown } } | null)?.madeFrom?.recipe
  );
}

/** The stored link, or null for a page that was not made from a document. */
export function readMadeFrom(metadata: unknown): MadeFrom | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const raw = (metadata as Record<string, unknown>).madeFrom;
  if (typeof raw !== "object" || raw === null) return null;
  const {
    documentId,
    revision,
    bases,
    recipe,
    look,
    lang,
    pageRevision,
    paper,
  } = raw as Record<string, unknown>;
  if (typeof documentId !== "string" || typeof revision !== "number") {
    return null;
  }
  const parsed = parseRecipe(recipe);
  const read = parsed.ok ? parsed.recipe : recipeOfLook(look);
  // Kept once the page is made again as a page: offered first for its PDF.
  const onPaper = paper ? parsePaper(paper) : paperOfPdf(recipe);
  return (
    read && {
      documentId,
      revision,
      bases: readBases(bases),
      recipe: read,
      lang: isPageLanguage(lang) ? lang : "en",
      pageRevision: typeof pageRevision === "number" ? pageRevision : null,
      ...(onPaper ? { paper: onPaper } : {}),
    }
  );
}

/**
 * True when the page was changed since it was made, so making it again would
 * replace someone's words. A page that never recorded it counts as changed
 * once it has a second revision: asked for nothing beats replaced unsaid.
 */
export function isPageEdited(
  madeFrom: Pick<MadeFrom, "pageRevision">,
  pageRevision: number
): boolean {
  return pageRevision > (madeFrom.pageRevision ?? FIRST_REVISION);
}

/** True when the source moved past the revision the page was made from. */
export function isSourceChanged(
  madeFromRevision: number,
  sourceRevision: number
): boolean {
  return sourceRevision > madeFromRevision;
}

/**
 * For who reads releases only: the newest release they can open is newer than
 * the version the page was made from. A page with no version named is not.
 */
export async function isNewerRelease(
  release: number,
  bases: readonly PageBase[]
): Promise<boolean> {
  const made = bases.at(-1)?.document;
  if (!made) return false;
  const [row] = await db
    .select({ version: documentVersions.version })
    .from(documentVersions)
    .where(eq(documentVersions.id, made));
  return row ? release > row.version : false;
}

export interface MakePageSource {
  id: string;
  title: string;
  /** Where its page is kept (`homeOfMadeFrom`). */
  workspaceId: string | null;
  /** A session's document: a page of it kept in a space leaves that space. */
  ownOnly: boolean;
  contentRevision: number;
  variables: PageVariables;
}

/**
 * What a document says about itself for a page (`{{title}}` is its title).
 * The panel's preview and the maker read it here, so they draw the same.
 */
export async function pageVariables(document: {
  userId: string;
  updatedAt: Date;
}): Promise<PageVariables> {
  const [owner] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, document.userId));
  return {
    // A person who set no name is not named: a page may go public.
    owner: owner?.name?.trim() || null,
    date: document.updatedAt.toISOString(),
  };
}

export interface MakePageResult {
  pageId: string;
  /** "created" = a new page; "regenerated" = a new version of the page made before. */
  outcome: "created" | "regenerated";
}

/** The page was changed by hand, and the caller did not say to replace that. */
export class PageEditedError extends Error {
  constructor() {
    super(
      "This page was changed since it was made. Making it again replaces those changes; send replaceEdits to do it. The earlier version stays in its history."
    );
    this.name = "PageEditedError";
  }
}

/** The page to renew is gone, or is not the caller's page of this document. */
export class PageNotFoundError extends Error {
  constructor() {
    super("That page is not one of yours made from this document.");
    this.name = "PageNotFoundError";
  }
}

export async function makePageFromDocument(input: {
  userId: string;
  sessionId?: string | null;
  source: MakePageSource;
  /** The document's version that holds this very text; null when it is not kept. */
  baseVersionId: string | null;
  /** READABLE markdown of the source (embeds already replaced). */
  markdown: string;
  /**
   * The document's working text as stored, and how one paragraph of it is
   * read as the page reads it. Left out when the page is drawn from anything
   * else (a release): it then follows nothing.
   */
  stored?: { text: string; readable: (markdown: string) => string };
  recipe: PageRecipe;
  lang: PageLanguage;
  /** Replace changes made to the page by hand; without it they refuse the make. */
  replaceEdits: boolean;
  /**
   * The very page to renew, whatever its type and template were. Left out, the
   * person's own of the same type and template is renewed, else one is made.
   */
  pageId?: string;
}): Promise<MakePageResult> {
  const { userId, source, recipe, lang } = input;
  const content = renderPage({
    title: source.title,
    markdown: input.markdown,
    recipe,
    variables: source.variables,
    lang,
  });
  // The size cap and the door's refusals, BEFORE anything is written.
  assertHtmlPage({ content });
  const follows = input.stored
    ? await followsOfNewPage({
        source,
        stored: input.stored,
        baseVersionId: input.baseVersionId,
        html: content,
        recipe,
        lang,
      })
    : null;
  const madeAt = (pageRevision: number, bases: PageBase[]): MadeFrom => ({
    documentId: source.id,
    revision: source.contentRevision,
    bases,
    recipe,
    lang,
    pageRevision,
  });
  // A page made before recipes is found by the look it stored.
  const look = lookOfRecipe(recipe);

  const [existing] = await db
    .select({
      id: documents.id,
      title: documents.title,
      workspaceId: documents.workspaceId,
    })
    .from(documents)
    .where(
      and(
        eq(documents.userId, userId),
        eq(documents.type, "html"),
        isNull(documents.deletedAt),
        drizzleSql`${documents.metadata}->'madeFrom'->>'documentId' = ${source.id}`,
        input.pageId
          ? eq(documents.id, input.pageId)
          : or(
              and(
                drizzleSql`${documents.metadata}->'madeFrom'->'recipe'->>'type' = ${recipe.type}`,
                drizzleSql`${documents.metadata}->'madeFrom'->'recipe'->>'template' = ${recipe.template}`
              ),
              look
                ? drizzleSql`${documents.metadata}->'madeFrom'->>'look' = ${look}`
                : undefined
            )
      )
    )
    .orderBy(desc(documents.createdAt))
    .limit(1);

  if (!existing && input.pageId) throw new PageNotFoundError();
  if (!existing) {
    const page = await createDocumentOwingFact(
      db,
      {
        userId,
        workspaceId: source.workspaceId,
        sessionId: input.sessionId ?? null,
      },
      (tx, events) =>
        createHtmlPage(tx, events, {
          ownerUserId: userId,
          workspaceId: source.workspaceId,
          title: source.title,
          content,
          ...(follows ? { follows } : {}),
          metadata: {
            madeFrom: madeAt(FIRST_REVISION, [
              { page: FIRST_VERSION, document: input.baseVersionId, recipe },
            ]),
          },
          provenance: { createdByKind: "human" },
        }),
      (doc) => doc.id
    );
    return { pageId: page.id, outcome: "created" };
  }

  const keptIn = source.ownOnly ? null : existing.workspaceId;
  // A NEW VERSION of the page made before: the metadata, the owed fact and
  // the content claim (with a checkpoint) commit together, as `documents.update`.
  const { owed } = await db.transaction(async (tx) => {
    // Locked, so an edit saved meanwhile is seen here or waits for this.
    const [page] = await tx
      .select({
        revision: documents.contentRevision,
        metadata: documents.metadata,
      })
      .from(documents)
      .where(eq(documents.id, existing.id))
      .for("update");
    const before = readMadeFrom(page?.metadata);
    if (
      !input.replaceEdits &&
      page &&
      before &&
      isPageEdited(before, page.revision)
    ) {
      throw new PageEditedError();
    }
    const owedUpdate = await oweEvent(tx, {
      subjectType: "document",
      action: "update",
      subjectId: existing.id,
      userId,
      workspaceId: keptIn,
      sessionId: input.sessionId ?? null,
      data: { id: existing.id, title: existing.title },
      delivery: "full",
    });
    const claimed = await claimDocumentRevision(
      tx,
      existing.id,
      undefined,
      { authorKind: "user", authorId: userId },
      {
        content,
        // Made anew, it is the template's page: slides edited by hand are in
        // the version this checkpoint keeps, and `replaceEdits` said so.
        structure: null,
        ...(follows ? { follows } : {}),
        checkpoint: {
          message: madeAgainMessage(source.contentRevision),
        },
      }
    );
    const bases = withBase(before?.bases ?? [], {
      page: claimed.currentVersion,
      document: input.baseVersionId,
      recipe,
    });
    await tx
      .update(documents)
      .set({
        updatedAt: new Date(),
        workspaceId: keptIn,
        metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify({ madeFrom: { ...madeAt(claimed.revision, bases), ...(before?.paper ? { paper: before.paper } : {}) } })}::jsonb`,
      })
      .where(eq(documents.id, existing.id));
    return { owed: owedUpdate };
  });
  await auditLog({
    subjectType: "document",
    action: "update",
    phase: "completed",
    subjectId: existing.id,
    userId,
    workspaceId: keptIn,
    sessionId: input.sessionId ?? null,
    data: { id: existing.id, title: existing.title },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { pageId: existing.id, outcome: "regenerated" };
}
