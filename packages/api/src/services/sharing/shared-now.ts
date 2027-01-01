/**
 * WHAT IS SHARED OF A DOCUMENT NOW, for its Share button (`shares.sharedNow`):
 * asked each time the document opens, before anybody opens Share, so it is two
 * facts and nothing else. No name, address, link or id.
 *
 * Each fact is told only to who the panel itself tells it to, by the same
 * gates: a public link to whoever may stop it ({@link loadManagedRecord}), the
 * people to whoever may share the page with one ({@link loadSharablePage}).
 * `null` = not this person's to know, never "nobody". A failed read throws.
 */

import {
  and,
  desc,
  drizzleSql,
  eq,
  getDb,
  gt,
  isNull,
  or,
} from "@synap/database";
import { resourceShares } from "@synap/database/schema";
import { isPublicationLive } from "./publication-live.js";
import { loadManagedRecord } from "./publish-service.js";
import { loadSharablePage } from "./page-share.js";
import {
  isHumanSession,
  isShareRefusal,
  type ShareActor,
} from "./share-service.js";

type Db = Awaited<ReturnType<typeof getDb>>;

export interface SharedNow {
  /** A public link works now. */
  publicLink: boolean | null;
  /** How many people have it by name; one whose access ended is not counted. */
  people: number | null;
}

/** A refusal is an answer: this is not theirs to know. */
async function theirs<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (err) {
    if (isShareRefusal(err)) return null;
    throw err;
  }
}

async function hasPublicLink(
  database: Db,
  userId: string,
  documentId: string
): Promise<boolean | null> {
  const record = await theirs(
    loadManagedRecord(database, userId, {
      resourceType: "document",
      resourceId: documentId,
    })
  );
  if (!record) return null;
  const [row] = await database
    .select({
      audience: resourceShares.audience,
      resourceType: resourceShares.resourceType,
      state: resourceShares.state,
      revokedAt: resourceShares.revokedAt,
      expiresAt: resourceShares.expiresAt,
      publishedAt: resourceShares.publishedAt,
      siteShareId: resourceShares.siteShareId,
      hasToken: drizzleSql<boolean>`${resourceShares.tokenHash} is not null`,
    })
    .from(resourceShares)
    .where(
      and(
        eq(resourceShares.resourceType, record.kind),
        eq(resourceShares.resourceId, record.id),
        eq(resourceShares.audience, "public"),
        isNull(resourceShares.revokedAt),
        isNull(resourceShares.siteShareId)
      )
    )
    .orderBy(desc(resourceShares.createdAt))
    .limit(1);
  return !!row && isPublicationLive(row);
}

async function countPeople(
  database: Db,
  userId: string,
  documentId: string
): Promise<number | null> {
  const page = await theirs(loadSharablePage(database, userId, documentId));
  if (!page) return null;
  const [row] = await database
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(resourceShares)
    .where(
      and(
        eq(resourceShares.audience, "person"),
        eq(resourceShares.resourceType, "document"),
        eq(resourceShares.resourceId, page.id),
        isNull(resourceShares.revokedAt),
        or(
          isNull(resourceShares.expiresAt),
          gt(resourceShares.expiresAt, new Date())
        )
      )
    );
  return row?.n ?? 0;
}

export async function sharedNow(
  actor: ShareActor,
  documentId: string
): Promise<SharedNow> {
  if (!isHumanSession(actor)) return { publicLink: null, people: null };
  const database = await getDb();
  const [publicLink, people] = await Promise.all([
    hasPublicLink(database, actor.userId, documentId),
    countPeople(database, actor.userId, documentId),
  ]);
  return { publicLink, people };
}
