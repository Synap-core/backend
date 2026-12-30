/**
 * MAKE A PAGE FROM A DOCUMENT: the write.
 *
 * The page is an ordinary html document written through the ONE html page
 * door (`createHtmlPage`, via `assertHtmlPage` first), so it is checked,
 * sized and stored like every other page. What makes it "made from" a
 * document is `documents.metadata.madeFrom` (no new column, no new table):
 *
 *   madeFrom: { documentId, revision, versionId, recipe, lang, pageRevision }
 *   (recipe: { type, template, settings })
 *
 * `revision` is the source's `contentRevision` the page was drawn from. The
 * page is out of date ("source changed") exactly when the source's current
 * `contentRevision` is greater than it (`isSourceChanged`).
 *
 * An ordinary save keeps no version, so the source's text at that revision
 * would be gone with the next one: it is kept as a version when the page is
 * made (`keepSource`), and `versionId` names it.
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
 */

import {
  DocumentRevisionConflictError,
  DocumentWriteTargetError,
  INHERIT_LAST_AUTHOR,
  and,
  claimDocumentRevision,
  createHtmlPage,
  db,
  desc,
  documents,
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

/** `documents.content_revision` of a row just written. */
const FIRST_REVISION = 1;

/** What a made page remembers of its source (`documents.metadata.madeFrom`). */
export interface MadeFrom {
  documentId: string;
  /** The source's `contentRevision` the page was drawn from. */
  revision: number;
  /**
   * The source's version that holds the text the page was drawn from. Null
   * for a page made before this was kept, or when the source moved meanwhile.
   */
  versionId: string | null;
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
    versionId,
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
      versionId: typeof versionId === "string" ? versionId : null,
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

export interface MakePageSource {
  id: string;
  title: string;
  workspaceId: string | null;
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

/** What the source's history says of a version kept for a page. */
const SOURCE_KEPT_MESSAGE = "Kept when a page was made from it";

/**
 * The source's text as the page is drawn from it, kept in its history: the
 * last version when nothing was saved since, else a new one, under the name of
 * who wrote it. No content is written and the revision does not move. Null
 * when it cannot be (the source moved meanwhile, or its text is stored
 * elsewhere): the page is made all the same.
 */
async function keepSource(
  tx: Parameters<typeof claimDocumentRevision>[0],
  source: Pick<MakePageSource, "id" | "contentRevision">
): Promise<string | null> {
  try {
    const kept = await claimDocumentRevision(
      tx,
      source.id,
      source.contentRevision,
      INHERIT_LAST_AUTHOR,
      { checkpoint: { message: SOURCE_KEPT_MESSAGE }, skipIfUnchanged: true }
    );
    return kept.contentVersionId;
  } catch (error) {
    if (
      error instanceof DocumentRevisionConflictError ||
      error instanceof DocumentWriteTargetError
    )
      return null;
    throw error;
  }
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
  /** READABLE markdown of the source (embeds already replaced). */
  markdown: string;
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
  const madeAt = (
    pageRevision: number,
    versionId: string | null
  ): MadeFrom => ({
    documentId: source.id,
    revision: source.contentRevision,
    versionId,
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
    const versionId = await db.transaction((tx) => keepSource(tx, source));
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
          metadata: { madeFrom: madeAt(FIRST_REVISION, versionId) },
          provenance: { createdByKind: "human" },
        }),
      (doc) => doc.id
    );
    return { pageId: page.id, outcome: "created" };
  }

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
    const versionId = await keepSource(tx, source);
    const owedUpdate = await oweEvent(tx, {
      subjectType: "document",
      action: "update",
      subjectId: existing.id,
      userId,
      workspaceId: existing.workspaceId ?? null,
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
        checkpoint: {
          message: `Made again from the document (revision ${source.contentRevision})`,
        },
      }
    );
    await tx
      .update(documents)
      .set({
        updatedAt: new Date(),
        metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify({ madeFrom: { ...madeAt(claimed.revision, versionId), ...(before?.paper ? { paper: before.paper } : {}) } })}::jsonb`,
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
    workspaceId: existing.workspaceId ?? null,
    sessionId: input.sessionId ?? null,
    data: { id: existing.id, title: existing.title },
    id: owed.id,
    timestamp: owed.at,
  });
  await dispatchOwed(owed);
  return { pageId: existing.id, outcome: "regenerated" };
}
