/**
 * WHAT GOES OUT when a web page is sent to a person or published, as Share says
 * it BEFORE anything is sent (`shares.pageSending`). It sends nothing and
 * decides nothing: who may is each door's own answer (`listPageShares`,
 * `publicCopy`), and what is frozen is `buildPublishedPage`'s.
 *
 *   partOf     the page is a part of something else, so it is not sent on its
 *              own: the look (or Home) an object wears, or what a cell draws.
 *              A page merely attached to an object is a page like any other,
 *              and one already sent or published keeps its Share: that is where
 *              it is stopped.
 *   reads      the data a copy will hold, and what will be left out of it, by
 *              the rules the copy is made with (`publishedReadsPlan`).
 *   versions   which text each door sends (a person: the newest version; the
 *              public: the release, else the newest) and whether that is the
 *              page as it is now. Only for who may edit the page: nobody else
 *              sends it, and a guest reads releases only.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  drizzleSql,
  eq,
  getDb,
  inArray,
  isNull,
  liveLinkWhere,
  readDocumentVersionContent,
} from "@synap/database";
import {
  cellInstances,
  documentVersions,
  links,
  resourceShares,
} from "@synap/database/schema";
import { checksumMatchesContent } from "@synap/storage/checksum";
import { HTML_CELL_KEY } from "@synap-core/types/whiteboard";
import {
  canEditDocument,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import { readCurrentDocumentBody } from "../document-patch/read-document-at.js";
import { isFramePage } from "../surfaces/frame-read.js";
import { publishPinId } from "./publish-service.js";
import {
  publishedReadsPlan,
  type PublishedReadPlan,
} from "./published-page.js";

type Db = Awaited<ReturnType<typeof getDb>>;

export interface PageSendingVersion {
  id: string;
  /** Its place in the page's history. */
  number: number;
  createdAt: Date;
  /** It holds the page exactly as it is now. */
  isCurrent: boolean;
}

export interface PageSending {
  /** What it is a part of, so it is not sent on its own; null = a page to send. */
  partOf: "look" | "cell" | null;
  /** Null: the page never said what it reads, so a copy of it holds no data. */
  reads: PublishedReadPlan[] | null;
  /** Null for whoever may not edit the page. */
  versions: {
    /** What a person is sent. Null: the page has no version yet. */
    newest: PageSendingVersion | null;
    /** What the public is sent instead, when the page has a release. */
    released: (PageSendingVersion & { releaseNumber: number }) | null;
  } | null;
}

async function partOf(
  database: Db,
  documentId: string
): Promise<PageSending["partOf"]> {
  const [[look], [cell], [out]] = await Promise.all([
    database
      .select({ id: links.id })
      .from(links)
      .where(
        and(
          eq(links.linkType, "attaches"),
          eq(links.toType, "document"),
          eq(links.toId, documentId),
          drizzleSql`${links.metadata}->>'slot' is not null`,
          liveLinkWhere()
        )
      )
      .limit(1),
    database
      .select({ id: cellInstances.id })
      .from(cellInstances)
      .where(
        and(
          eq(cellInstances.sourceDocumentId, documentId),
          eq(cellInstances.cellType, HTML_CELL_KEY)
        )
      )
      .limit(1),
    database
      .select({ id: resourceShares.id })
      .from(resourceShares)
      .where(
        and(
          eq(resourceShares.resourceType, "document"),
          eq(resourceShares.resourceId, documentId),
          inArray(resourceShares.audience, ["person", "public"]),
          isNull(resourceShares.siteShareId),
          isNull(resourceShares.revokedAt)
        )
      )
      .limit(1),
  ]);
  if (out) return null;
  return look ? "look" : cell ? "cell" : null;
}

export async function pageSending(
  userId: string,
  documentId: string
): Promise<PageSending> {
  const page = await loadReadableDocument(userId, documentId);
  if (!isFramePage(page)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only a web page is sent this way.",
    });
  }
  const database = await getDb();
  const [part, reads, { allowed }] = await Promise.all([
    partOf(database, page.id),
    publishedReadsPlan(database, page),
    canEditDocument(userId, page),
  ]);
  return {
    partOf: part,
    reads,
    versions: allowed ? await versionsSent(database, page) : null,
  };
}

async function versionsSent(
  database: Db,
  page: Awaited<ReturnType<typeof loadReadableDocument>>
): Promise<NonNullable<PageSending["versions"]>> {
  const [[newest], pinId, body] = await Promise.all([
    database
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, page.id))
      .orderBy(desc(documentVersions.version), desc(documentVersions.createdAt))
      .limit(1),
    publishPinId(database, page.id),
    readCurrentDocumentBody(page),
  ]);
  if (!newest) return { newest: null, released: null };
  const sent = async (row: typeof newest): Promise<PageSendingVersion> => ({
    id: row.id,
    number: row.version,
    createdAt: row.createdAt,
    isCurrent: row.checksum
      ? checksumMatchesContent(row.checksum, body.content)
      : (await readDocumentVersionContent(row)) === body.content,
  });
  const [pinned] =
    pinId && pinId === page.releasedVersionId
      ? await database
          .select()
          .from(documentVersions)
          .where(eq(documentVersions.id, pinId))
          .limit(1)
      : [];
  return {
    newest: await sent(newest),
    released:
      pinned?.releaseNumber != null
        ? { ...(await sent(pinned)), releaseNumber: pinned.releaseNumber }
        : null,
  };
}
