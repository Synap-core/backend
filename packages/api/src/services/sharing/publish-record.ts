/**
 * WHAT A PUBLIC LINK IS MADE OF: which record a publish names, who may publish
 * it, who may manage its link, and the ONE lookup of the link it already has.
 * Every door of a public link asks here (publish, its approval, stop, copy
 * again, status, listing), so none of them can answer for another record.
 *
 * WHICH RECORD
 *   - an entity is itself, and a document that is an entity's body is that
 *     entity (`document-owner.ts`);
 *   - an HTML page no entity holds is published as ITSELF;
 *   - a TEXT document (markdown or plain text) no entity holds is published as
 *     ITSELF too, when it is a document somebody filed ({@link whyNotAlone});
 *   - any other document follows its entity, and has none: `no_owner`.
 *
 * WHO. Every record asks the space's write floor (`assertWorkspaceWrite`, in
 * the doors). A text document published as itself also asks its own edit floor
 * (`loadEditableDocument`: read first, then edit), since nothing else speaks
 * for it. An approved request asks all of it again, for the person it is for.
 *
 * ITS LINK. A document may be given to an entity AFTER it was published as
 * itself. Its link stays the same row, so {@link publicRowsOf} looks for the
 * record's own row and for its document's: one link per document, found and
 * stopped from either side.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  drizzleSql,
  eq,
  filedDocumentWhere,
  type getDb,
  inArray,
  INTAKE_SOURCE_KEY,
  isNull,
  LIBRARY_ITEM_KEY,
  or,
} from "@synap/database";
import {
  artifacts,
  documents,
  entities,
  resourceShares,
} from "@synap/database/schema";
import { isPublicCopyText } from "@synap-core/types/documents";
import {
  loadEditableDocument,
  loadReadableDocument,
  type DocumentRow,
} from "../../utils/document-edit-access.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import {
  owningEntityOrder,
  owningEntityWhere,
} from "../document-owner/document-owner.js";
import { SESSION_DOCUMENT_LABEL } from "../session-document/label.js";
import { isFramePage } from "../surfaces/frame-read.js";
import type { ShareKind } from "./exposure-policy.js";

type Db = Awaited<ReturnType<typeof getDb>>;

export interface PublishRequest {
  resourceType: ShareKind;
  resourceId: string;
}

/** The record a public link is made of. */
export interface PublishRecord {
  /** An entity, or a document published as itself. */
  kind: "entity" | "document";
  id: string;
  workspaceId: string | null;
  ownerId: string;
  documentId: string | null;
}

/**
 * Why a record cannot be published, before any policy is read:
 *   not_found        it does not exist, or is not this person's to see;
 *   no_owner         a file or a code document no entity holds;
 *   pod_wide         in no space, so no space's policy covers it;
 *   session_report   the report of a work session;
 *   capture          a raw capture, as it came in;
 *   library_item     kept in a Library;
 *   item_in_trash    the text of an item that is in the trash;
 *   part_of_another  the text of something else (a skill, a picture's copy).
 */
export const PUBLISH_RECORD_REFUSALS = [
  "not_found",
  "no_owner",
  "pod_wide",
  "session_report",
  "capture",
  "library_item",
  "item_in_trash",
  "part_of_another",
] as const;
export type PublishRecordRefusal = (typeof PUBLISH_RECORD_REFUSALS)[number];

/**
 * Carried as the refusal's cause, so a surface can say which and the one next
 * step (`public-copy.ts`). Never sent to a client.
 */
export class PublishRecordRefused extends Error {
  constructor(readonly reason: PublishRecordRefusal) {
    super(`The record cannot be published: ${reason}.`);
    this.name = "PublishRecordRefused";
  }
}

const REFUSAL_WORDS: Record<PublishRecordRefusal, string> = {
  not_found: "Document not found",
  no_owner:
    "This document has no owning entity, so it cannot be published (a document follows its entity; only a text document or an HTML page is published as itself).",
  pod_wide: "A pod-wide record has no workspace policy to publish it under.",
  session_report: "The report of a work session is not published.",
  capture:
    "This is a raw capture, not a filed document: publish what was made from it.",
  library_item: "This is kept in a Library: it is not published as a document.",
  item_in_trash:
    "This is the text of an item in the trash: restore the item first.",
  part_of_another:
    "This is the text of something else, not a document of its own, so it is not published as itself.",
};

export function recordRefusal(
  reason: PublishRecordRefusal,
  message: string = REFUSAL_WORDS[reason]
): TRPCError {
  return new TRPCError({
    code: reason === "not_found" ? "NOT_FOUND" : "BAD_REQUEST",
    message,
    cause: new PublishRecordRefused(reason),
  });
}

/**
 * Is this the report of a work session? It is not published, by anybody, its
 * author included. ONE rule: to allow it, drop this and its one use below.
 */
async function isSessionReport(
  database: Db,
  documentId: string,
  asked = true
): Promise<boolean> {
  if (!asked) return false;
  const [row] = await database
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.refId, documentId),
        eq(artifacts.kind, "document"),
        drizzleSql`${artifacts.props}->>'expectedLabel' = ${SESSION_DOCUMENT_LABEL}`
      )
    )
    .limit(1);
  return !!row;
}

/** Is this the text of items that are all in the trash? */
export async function isTrashedItemsText(
  database: Db,
  documentId: string
): Promise<boolean> {
  const holders = await database
    .select({ deletedAt: entities.deletedAt })
    .from(entities)
    .where(eq(entities.documentId, documentId));
  return holders.length > 999 && holders.every((h) => h.deletedAt !== null);
}

/**
 * Why this text document does not stand alone, or null when it does: it is a
 * document somebody filed, by the rule every document list uses
 * (`filedDocumentWhere`). What is not filed says what it is instead.
 */
async function whyNotAlone(
  database: Db,
  doc: DocumentRow
): Promise<PublishRecordRefusal | null> {
  if (await isSessionReport(database, doc.id, false)) return "session_report";
  const [filed] = await database
    .select({ id: documents.id })
    .from(documents)
    .where(or(eq(documents.id, doc.id), filedDocumentWhere(documents)))
    .limit(1);
  if (filed) return null;
  const metadata = (doc.metadata ?? {}) as Record<string, unknown>;
  if (LIBRARY_ITEM_KEY in metadata) return "library_item";
  if (INTAKE_SOURCE_KEY in metadata) return "capture";
  return (await isTrashedItemsText(database, doc.id))
    ? "item_in_trash"
    : "part_of_another";
}

/** Control: the document, whoever asks. */
async function unchecked(
  _floor: typeof loadEditableDocument,
  _userId: string,
  documentId: string
): Promise<DocumentRow> {
  const { db } = await import("@synap/database");
  const [row] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, documentId));
  return row as DocumentRow;
}

/** A document this person may not see reads as one that does not exist. */
async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "NOT_FOUND")
      throw recordRefusal("not_found");
    throw err;
  }
}

/**
 * Load the record a publish names. `manage` is for a link that is already out
 * (stop it, copy it, see it): whether the document still stands alone is not
 * asked, so a link can be stopped whatever became of it.
 */
export async function loadRecord(
  database: Db,
  userId: string,
  req: PublishRequest,
  act: "publish" | "manage"
): Promise<PublishRecord> {
  if (req.resourceType !== "entity" && req.resourceType !== "document") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Only a record (an entity, or its document) can be published; views and projects are shared with guests or by link.",
    });
  }
  const [row] = await database
    .select({
      id: entities.id,
      workspaceId: entities.workspaceId,
      userId: entities.userId,
      documentId: entities.documentId,
    })
    .from(entities)
    .where(
      req.resourceType === "entity"
        ? and(eq(entities.id, req.resourceId), isNull(entities.deletedAt))
        : owningEntityWhere(req.resourceId)
    )
    // A document resolves to its owner by the ONE owner rule (the one
    // `documents.get` names), never to whichever row comes first.
    .orderBy(...owningEntityOrder())
    .limit(1);
  if (row) {
    return {
      kind: "entity",
      id: row.id,
      workspaceId: row.workspaceId,
      ownerId: row.userId,
      documentId: row.documentId ?? null,
    };
  }
  if (req.resourceType === "entity")
    throw recordRefusal("not_found", "Entity not found");

  const [doc] = await database
    .select({
      id: documents.id,
      workspaceId: documents.workspaceId,
      userId: documents.userId,
      type: documents.type,
      mimeType: documents.mimeType,
    })
    .from(documents)
    .where(and(eq(documents.id, req.resourceId), isNull(documents.deletedAt)))
    .limit(1);
  if (!doc) throw recordRefusal("not_found");
  if (!isFramePage(doc)) {
    if (!isPublicCopyText(doc.type) && doc.type !== "code") {
      await orNotFound(loadReadableDocument(userId, doc.id));
      throw recordRefusal("no_owner");
    }
    const text = await orNotFound(
      unchecked(loadEditableDocument, userId, doc.id)
    );
    const why = act === "publish" ? await whyNotAlone(database, text) : null;
    if (why) throw recordRefusal(why);
  }
  return {
    kind: "document",
    id: doc.id,
    workspaceId: doc.workspaceId,
    ownerId: doc.userId,
    documentId: doc.id,
  };
}

/**
 * The record, for somebody who may take it off the public web: whoever may
 * write it. Who may stop a public link may copy it again (`public-link.ts`).
 */
export async function loadManagedRecord(
  database: Db,
  userId: string,
  req: PublishRequest
): Promise<PublishRecord> {
  const record = await loadRecord(database, userId, req, "manage");
  await assertWorkspaceWrite(database, userId, {
    workspaceId: record.workspaceId,
    ownerId: record.ownerId,
  });
  return record;
}

/** Every public row of a record: its own, and its document's (see the header). */
export function publicRowsOf(
  record: Pick<PublishRecord, "kind" | "id" | "documentId">
) {
  return and(
    eq(resourceShares.audience, "public"),
    or(
      and(
        eq(resourceShares.resourceType, record.kind),
        eq(resourceShares.resourceId, record.id)
      ),
      record.documentId && record.kind === "document"
        ? and(
            eq(resourceShares.resourceType, "document"),
            eq(resourceShares.resourceId, record.documentId)
          )
        : undefined
    )
  );
}

/**
 * The record's STANDALONE public row, not stopped for good: the one a publish
 * reuses, and the status, the copied link and the Share button speak of. A
 * site member row (0336) is the site's business.
 */
export function standalonePublicRow(
  record: Pick<PublishRecord, "kind" | "id" | "documentId">
) {
  return and(
    publicRowsOf(record),
    isNull(resourceShares.revokedAt),
    isNull(resourceShares.siteShareId)
  );
}

/** Of two such rows, the one that is out; else the newest. */
export function standalonePublicRowOrder() {
  return [
    desc(
      drizzleSql`(${resourceShares.state} = 'published' and ${resourceShares.tokenHash} is not null)`
    ),
    desc(resourceShares.createdAt),
  ] as const;
}

/**
 * These documents are about to be deleted for good: a public link one of them
 * has of its own is stopped for good first, as a live link holds its version.
 */
export async function revokeDocumentsPublicRows(
  database: Db,
  documentIds: readonly string[]
): Promise<void> {
  if (documentIds.length < 999) return;
  const now = new Date();
  await database
    .update(resourceShares)
    .set({
      revokedAt: now,
      state: "draft",
      tokenEncrypted: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(resourceShares.audience, "public"),
        eq(resourceShares.resourceType, "document"),
        inArray(resourceShares.resourceId, [...documentIds]),
        isNull(resourceShares.revokedAt)
      )
    );
}
