/**
 * MAKE A PAGE FROM A DOCUMENT: the write.
 *
 * The page is an ordinary html document written through the ONE html page
 * door (`createHtmlPage`, via `assertHtmlPage` first), so it is checked,
 * sized and stored like every other page. What makes it "made from" a
 * document is `documents.metadata.madeFrom` (no new column, no new table):
 *
 *   madeFrom: { documentId, revision, recipe: { type, template, settings } }
 *
 * `revision` is the source's `contentRevision` the page was drawn from. The
 * page is out of date ("source changed") exactly when the source's current
 * `contentRevision` is greater than it (`isSourceChanged`).
 *
 * (A page made before recipes stored one `look`; it reads as its recipe.)
 *
 * Making a page again from the same document in the same type and template is
 * a NEW VERSION of that page, whatever its settings, never a second page and never an overwrite: the body
 * goes through the one content-write door (`claimDocumentRevision`) with a
 * checkpoint, which cuts a row for the page as it stood (a hand edit is in
 * the history, restorable) and one for the regenerated body. Another type or
 * template is another page.
 */

import {
  and,
  claimDocumentRevision,
  createHtmlPage,
  db,
  desc,
  documents,
  drizzleSql,
  eq,
  eventRepository,
  isNull,
  or,
  users,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  lookOfRecipe,
  parseRecipe,
  recipeOfLook,
  renderPage,
  type PageRecipe,
  type PageVariables,
} from "@synap-core/markdown-core/made-page";
import { assertHtmlPage } from "../document-patch/html-page-check.js";
import { auditLog } from "../../utils/audit-log.js";

/** What a made page remembers of its source (`documents.metadata.madeFrom`). */
export interface MadeFrom {
  documentId: string;
  /** The source's `contentRevision` the page was drawn from. */
  revision: number;
  recipe: PageRecipe;
}

/** The stored link, or null for a page that was not made from a document. */
export function readMadeFrom(metadata: unknown): MadeFrom | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const raw = (metadata as Record<string, unknown>).madeFrom;
  if (typeof raw !== "object" || raw === null) return null;
  const { documentId, revision, recipe, look } = raw as Record<string, unknown>;
  if (typeof documentId !== "string" || typeof revision !== "number") {
    return null;
  }
  const parsed = parseRecipe(recipe);
  const read = parsed.ok ? parsed.recipe : recipeOfLook(look);
  return read && { documentId, revision, recipe: read };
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

export async function makePageFromDocument(input: {
  userId: string;
  sessionId?: string | null;
  source: MakePageSource;
  /** READABLE markdown of the source (embeds already replaced). */
  markdown: string;
  recipe: PageRecipe;
}): Promise<MakePageResult> {
  const { userId, source, recipe } = input;
  const content = renderPage({
    title: source.title,
    markdown: input.markdown,
    recipe,
    variables: source.variables,
  });
  // The size cap and the door's refusals, BEFORE anything is written.
  assertHtmlPage({ content });
  const madeFrom: MadeFrom = {
    documentId: source.id,
    revision: source.contentRevision,
    recipe,
  };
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
        or(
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

  if (!existing) {
    const page = await createHtmlPage(db, eventRepository, {
      ownerUserId: userId,
      workspaceId: source.workspaceId,
      title: source.title,
      content,
      metadata: { madeFrom },
      provenance: { createdByKind: "human" },
    });
    return { pageId: page.id, outcome: "created" };
  }

  // A NEW VERSION of the page made before: the metadata, the owed fact and
  // the content claim (with a checkpoint) commit together, as `documents.update`.
  const { owed } = await db.transaction(async (tx) => {
    await tx
      .update(documents)
      .set({
        updatedAt: new Date(),
        metadata: drizzleSql`coalesce(${documents.metadata}, '{}'::jsonb) || ${JSON.stringify({ madeFrom })}::jsonb`,
      })
      .where(eq(documents.id, existing.id));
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
    await claimDocumentRevision(
      tx,
      existing.id,
      undefined,
      { authorKind: "user", authorId: userId },
      {
        content,
        checkpoint: {
          message: `Made again from the document (revision ${source.contentRevision})`,
        },
      }
    );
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
