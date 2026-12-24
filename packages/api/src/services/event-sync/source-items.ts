/**
 * What ONE source brought since an agent last read it (Sources slice S6b).
 * The door is `GET /api/hub/connectors/sources/{id}/items`.
 *
 * A fetched feed item lands as an `entities` row and, with it, one `events`
 * row of type `feed.new_item.completed` (`entity-extract-worker.ts`): its
 * `subjectId` is the entity, its `data.subscriptionId` the subscription that
 * fetched it. This reads those events, keyed on the subscription (resolved
 * through `source_subscriptions.source_config_id`, indexed), NEVER on
 * `entities.properties.source` (unindexed JSONB, wrong once identity dedup
 * merged the item into an older record).
 *
 * "Last read" is STATELESS: nothing is stored per reader. The first page
 * returns `readThrough`; the agent passes it back as `since` next time.
 *
 * Read budget (`read-performance.md`): the `events` read is bounded in time
 * (`since` clamped to {@link SOURCE_FEED_MAX_DAYS}) and by `limit`, on
 * `(user_id, type)`; the source and its subscriptions are one read each, the
 * entities (with their profile slug) ONE IN read; columns are projected, a
 * payload is never read whole.
 */
import {
  db,
  events,
  entities,
  profiles,
  and,
  eq,
  inArray,
  isNull,
  drizzleSql,
  isCpRelayCredentialRow,
  listableEntityWhere,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { sourceConfigs, sourceSubscriptions } from "@synap/database/schema";
import { scopedDb, type AccessContext } from "../../access/index.js";
import {
  SOURCE_FEED_DEFAULT_LIMIT,
  SOURCE_FEED_MAX_LIMIT,
  UUID_RE,
  type Key,
  beforeCursor,
  decodeFeedCursor,
  encodeFeedCursor,
  feedSince,
  isoFromUs,
  usOf,
} from "./source-feed.js";

/** The event a fetched feed item writes. */
export const SOURCE_ITEM_EVENT_TYPE = "feed.new_item.completed";

export interface SourceItem {
  entityId: string;
  title: string;
  url: string | null;
  profileSlug: string | null;
  relevanceScore: number | null;
  /** When the item arrived (ISO). */
  at: string;
}

export interface SourceItemsPage {
  items: SourceItem[];
  /** Pass back as `cursor` for the next (older) page; null when none. */
  nextCursor: string | null;
  /**
   * The newest arrival on the FIRST page (ISO, rounded up to the millisecond
   * so passing it back as `since` returns nothing already read); null on a
   * later page or when the window holds none.
   */
  readThrough: string | null;
}

export type SourceItemsResult =
  | ({ ok: true } & SourceItemsPage)
  | { ok: false; reason: "not_found" | "bad_cursor"; error: string };

/**
 * The cursor: the feed's (time, id) key plus the window's `since` (ms), as
 * `<feed cursor>.<since ms>` (base64url holds no dot). A cursor without the
 * suffix (written before it existed) reads the default window.
 */
export function encodeItemsCursor(key: Key, since: Date): string {
  return `${encodeFeedCursor(key)}.${since.getTime()}`;
}

export function decodeItemsCursor(
  cursor: string
): { key: Key; sinceMs: number | null } | null {
  const dot = cursor.lastIndexOf(".");
  if (dot < 0) {
    const key = decodeFeedCursor(cursor);
    return key ? { key, sinceMs: null } : null;
  }
  const ms = cursor.slice(dot + 1);
  const key = decodeFeedCursor(cursor.slice(0, dot));
  if (!key || !/^\d{1,15}$/.test(ms)) return null;
  return { key, sinceMs: Number(ms) };
}

export async function readSourceItems(input: {
  sourceConfigId: string;
  access: AccessContext;
  since?: Date;
  cursor?: string;
  limit?: number;
  now?: Date;
}): Promise<SourceItemsResult> {
  const notFound = {
    ok: false,
    reason: "not_found",
    error: "Source not found",
  } as const;
  if (!UUID_RE.test(input.sourceConfigId)) return notFound;
  const now = input.now ?? new Date();
  const paged = input.cursor ? decodeItemsCursor(input.cursor) : null;
  if (input.cursor && !paged) {
    return {
      ok: false,
      reason: "bad_cursor",
      error: "This cursor is not valid",
    };
  }
  const cursor = paged?.key ?? null;
  // A later page reads the window its first page read: the cursor carries
  // `since`, so a cursor alone never widens it, and a `since` that disagrees
  // with it is refused (the pages would not be one list).
  if (paged?.sinceMs != null && input.since) {
    const asked = input.since.getTime();
    if (
      asked !== paged.sinceMs &&
      feedSince(input.since, now).getTime() !== paged.sinceMs
    ) {
      return {
        ok: false,
        reason: "bad_cursor",
        error: "This cursor was issued for a different `since`",
      };
    }
  }
  const sdb = scopedDb(input.access);

  // (1) The source, through the access layer: missing and not visible look alike.
  const [source] = await db
    .select({
      id: sourceConfigs.id,
      providerType: sourceConfigs.providerType,
      name: sourceConfigs.name,
    })
    .from(sourceConfigs)
    .where(
      and(
        eq(sourceConfigs.id, input.sourceConfigId),
        sdb.predicate(sourceConfigs)
      )
    )
    .limit(1);
  // The relay credential is not a source (the Sources list leaves it out).
  if (!source || isCpRelayCredentialRow(source)) return notFound;

  // (2) Its subscriptions: the ids the items name, and who they run as.
  const subs = await db
    .select({ id: sourceSubscriptions.id, userId: sourceSubscriptions.userId })
    .from(sourceSubscriptions)
    .where(eq(sourceSubscriptions.sourceConfigId, source.id));
  if (subs.length === 0) {
    return { ok: true, items: [], nextCursor: null, readThrough: null };
  }

  // (3) The items' events, bounded in time, newest first, keyset-paged.
  const since =
    paged?.sinceMs != null
      ? new Date(paged.sinceMs)
      : feedSince(input.since, now);
  const limit = Math.max(
    1,
    Math.min(input.limit ?? SOURCE_FEED_DEFAULT_LIMIT, SOURCE_FEED_MAX_LIMIT)
  );
  // The events log is read through its one door: the window and the type are
  // the door's; the rest (subscription, cursor, visibility) is this reader's.
  const rows = await readEvents(
    { since, types: [SOURCE_ITEM_EVENT_TYPE] },
    (ev) =>
      db
        .select({
          id: ev.c.id,
          us: usOf(ev.c.timestamp),
          entityId: ev.c.subjectId,
          url: drizzleSql<string | null>`${ev.c.data} ->> 'url'`,
          title: drizzleSql<string | null>`${ev.c.data} ->> 'title'`,
          relevance: drizzleSql<
            string | null
          >`${ev.c.data} ->> 'relevanceScore'`,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            inArray(ev.c.userId, [...new Set(subs.map((s) => s.userId))]),
            // Strictly after `since`: `since = readThrough` returns nothing new.
            drizzleSql`${ev.c.timestamp} > ${since}`,
            drizzleSql`${ev.c.data} ->> 'subscriptionId' IN (${drizzleSql.join(
              subs.map((s) => drizzleSql`${s.id}`),
              drizzleSql`, `
            )})`,
            beforeCursor(ev.c.timestamp, ev.c.id, cursor),
            sdb.predicate(events)
          )
        )
        .orderBy(drizzleSql`${ev.c.timestamp} desc, ${ev.c.id} desc`)
        .limit(limit + 1)
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last
      ? encodeItemsCursor({ us: BigInt(last.us), id: last.id }, since)
      : null;

  // (4) The entities in ONE read, what the caller may list; the rest is left out.
  const entityIds = [
    ...new Set(page.map((r) => r.entityId).filter((i) => UUID_RE.test(i))),
  ];
  const landed = entityIds.length
    ? await db
        .select({
          id: entities.id,
          title: entities.title,
          profileSlug: profiles.slug,
        })
        .from(entities)
        .leftJoin(profiles, eq(profiles.id, entities.profileId))
        .where(
          and(
            inArray(entities.id, entityIds),
            isNull(entities.deletedAt),
            sdb.predicate(entities),
            listableEntityWhere()
          )
        )
    : [];
  const byId = new Map(landed.map((e) => [e.id, e]));
  const items = page.flatMap((r): SourceItem[] => {
    const e = byId.get(r.entityId);
    if (!e) return [];
    const score = r.relevance === null ? NaN : Number(r.relevance);
    return [
      {
        entityId: e.id,
        title: e.title ?? r.title ?? "",
        url: r.url,
        profileSlug: e.profileSlug ?? null,
        relevanceScore: Number.isFinite(score) ? score : null,
        at: isoFromUs(BigInt(r.us)),
      },
    ];
  });
  // The newest EVENT of the first page, not the newest visible item: an
  // omitted item must not make the agent re-read the window. Rounded UP to
  // the millisecond (events keep microseconds; `since` compares strictly).
  const first = rows[0];
  const readThrough =
    !cursor && first
      ? isoFromUs(((BigInt(first.us) + 999n) / 1000n) * 1000n)
      : null;
  return { ok: true, items, nextCursor, readThrough };
}
