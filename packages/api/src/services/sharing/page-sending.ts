/**
 * WHAT GOES OUT when a web page is sent to a person or published, as Share says
 * it BEFORE anything is sent (`shares.pageSending`). It sends nothing and
 * decides nothing: who may is each door's own answer (`listPageShares`,
 * `publicCopy`), and what is frozen is `buildPublishedPage`'s.
 *
 *   partOf     the page is the look (or Home) an object wears, so it is not
 *              sent on its own. One merely attached to an object, or put on a
 *              board, is a page like any other; and one already sent or
 *              published keeps its Share: that is where it is stopped.
 *   reads      the data a copy will hold, and what will be left out of it, by
 *              the rules the copy is made with (`publishedReadsPlan`).
 *   versions   which text each door sends (a person: the newest version; the
 *              public: the release, else the newest) and whether that is the
 *              page as it is now.
 *   pageFingerprint  its name, its space and its reads as one value: the press
 *              hands it back with the version, and the door refuses when either
 *              moved (`sharePage`, `publish`).
 *
 * Told only to a signed-in person who may edit the page: nobody else sends it,
 * a guest reads releases only, and an agent asks by a request of its own.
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
  documentVersions,
  links,
  resourceShares,
} from "@synap/database/schema";
import { checksumMatchesContent } from "@synap/storage/checksum";
import {
  canEditDocument,
  loadReadableDocument,
} from "../../utils/document-edit-access.js";
import { readCurrentDocumentBody } from "../document-patch/read-document-at.js";
import { isFramePage } from "../surfaces/frame-read.js";
import { publishPinId } from "./publish-service.js";
import {
  pageFingerprint,
  publishedReadsPlan,
  type PublishedReadPlan,
} from "./published-page.js";
import { isHumanSession, type ShareActor } from "./share-service.js";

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
  partOf: "look" | null;
  /** Null: the page never said what it reads, so a copy of it holds no data. */
  reads: PublishedReadPlan[] | null;
  /** Null, like the rest, for whoever does not send the page. */
  versions: {
    /** The page's text as it is now, counted by its writes. */
    revision: number;
    /** What a person is sent. Null: the page has no version yet. */
    newest: PageSendingVersion | null;
    /** What the public is sent instead, when the page has a release. */
    released: (PageSendingVersion & { releaseNumber: number }) | null;
  } | null;
  pageFingerprint: string | null;
}

async function partOf(
  database: Db,
  documentId: string
): Promise<PageSending["partOf"]> {
  const [[look], [out]] = await Promise.all([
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
  return look && !out ? "look" : null;
}

export async function pageSending(
  actor: ShareActor,
  documentId: string
): Promise<PageSending> {
  const { userId } = actor;
  const page = await loadReadableDocument(userId, documentId);
  if (!isFramePage(page)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only a web page is sent this way.",
    });
  }
  const database = await getDb();
  if (
    !isHumanSession(actor) ||
    !(await canEditDocument(userId, page)).allowed
  ) {
    return { partOf: null, reads: null, versions: null, pageFingerprint: null };
  }
  const [part, reads, versions] = await Promise.all([
    partOf(database, page.id),
    publishedReadsPlan(database, page),
    versionsSent(database, page),
  ]);
  return {
    partOf: part,
    reads,
    versions,
    pageFingerprint: pageFingerprint(page.title, page),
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
  const revision = page.contentRevision;
  if (!newest) return { revision, newest: null, released: null };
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
    revision,
    newest: await sent(newest),
    released:
      pinned?.releaseNumber != null
        ? { ...(await sent(pinned)), releaseNumber: pinned.releaseNumber }
        : null,
  };
}
