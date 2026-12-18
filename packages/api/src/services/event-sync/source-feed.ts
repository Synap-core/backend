/**
 * The feed of ONE source connection: one row per incoming item — what it was,
 * what it became (created, updated, merged into a record already in the pod,
 * waits for review, skipped by which rule) and where it landed — and a row's
 * trail: the item's own record, then what was extracted from it (Sources
 * design be766def §3, slice S4). Read-only; the doors are
 * `connectors.sourceFeed` and `connectors.sourceFeedTrail`.
 *
 * WHERE EACH ROW IS READ (never `event_outbox`: a delivered outbox row is
 * pruned after 7 days, so it is not the history):
 *   - created / updated / merged by a sync run: the `events` row its write
 *     owed (S2): `data.sync` = { connectionId, kind, runId, externalId,
 *     externalProvider, match?, extractedFrom?, chainId? }. A row is an item's
 *     OWN record (no `extractedFrom`); an extraction whose item has no record
 *     in the pod (`chainId` null) is a row too, named by the item it came from.
 *   - created by the approved FIRST import: its approval writes through the
 *     import proposal, so those events carry no `data.sync`; they carry the
 *     proposal on `events.proposal_id`, and the proposal names the connection
 *     (`data.connectionSync`).
 *   - waits for review: the connection's pending import proposal, one row per
 *     proposal (its items are reviewed together), with its item count.
 *   - skipped: the newest 20 skipped items per rule kept on the run state
 *     (`skip-samples.ts`), each named by its subject or title and sender when
 *     its sample kept them (the owner's own record: this feed is owner-only);
 *     every skip is counted per rule on the kind's last run
 *     (`kinds[].skippedBy`, counts without rows).
 * Where it landed: the record (one IN read), its provider link from the
 * external link the sync wrote for this connection (one IN read).
 *
 * READ RULES (rules/read-performance): every `events` read has a constant
 * lower time bound (`since`, at most {@link SOURCE_FEED_MAX_DAYS} back) and
 * the owner's `user_id` (a sync write is owed as its connection's owner), so
 * it is served by `idx_events_user_type`; it projects the keys it reads,
 * never the whole payload; one IN read per page for the records and links; a
 * page is a keyset cursor over (time, id), newest first, the same order in
 * every stream so the streams merge into one page.
 *
 * ACCESS: only the connection's owner reads its feed (checked by the caller,
 * `ownedSyncConnection`), and each read also ANDs the caller's visibility
 * predicate from the access layer (`feedVisibility`, connection-intake.ts).
 */

import { createHash } from "node:crypto";
import type { AnyColumn, SQL } from "drizzle-orm";
import {
  db,
  events,
  proposals,
  entities,
  channels,
  entityExternalLinks,
  and,
  eq,
  inArray,
  gte,
  lt,
  isNull,
  drizzleSql,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { IMPORT_GRAPH_PROPOSAL_TYPES } from "../import/import-graph-proposal-types.js";
import type { KindSyncState } from "./sync-state-store.js";
import type { SkipSample } from "./skip-samples.js";
import type { SyncSkipCounts } from "./sync-skips.js";
import { DAY_MS } from "@synap-core/types/time";

/** How far back a feed reads when `since` is not given. */
export const SOURCE_FEED_DEFAULT_DAYS = 7;
/** The earliest a feed reads: `since` is clamped to this many days back. */
export const SOURCE_FEED_MAX_DAYS = 90;
export const SOURCE_FEED_DEFAULT_LIMIT = 50;
export const SOURCE_FEED_MAX_LIMIT = 100;
/** A trail reads what was extracted from an item within this long after it. */
export const SOURCE_FEED_TRAIL_WINDOW_MS = 6 * 60 * 60 * 1000;
/** The most extractions and edges one trail returns. */
export const SOURCE_FEED_TRAIL_MAX = 100;
/** Approved first imports of one connection the feed reads the items of. */
const FIRST_IMPORTS_MAX = 20;

export const SOURCE_FEED_OUTCOMES = [
  "created",
  "updated",
  "merged",
  "waiting",
  "skipped",
] as const;
export type SourceFeedOutcome = (typeof SOURCE_FEED_OUTCOMES)[number];

/** The facts a sync write owes, by what the item became. */
const TYPES_BY_OUTCOME = {
  created: ["entity.create.completed", "message.received", "message.sent"],
  updated: ["entity.update.completed"],
  merged: ["entity.match.completed"],
} as const satisfies Partial<Record<SourceFeedOutcome, readonly string[]>>;

function outcomeOfType(type: string): "created" | "updated" | "merged" {
  if ((TYPES_BY_OUTCOME.updated as readonly string[]).includes(type)) {
    return "updated";
  }
  if ((TYPES_BY_OUTCOME.merged as readonly string[]).includes(type)) {
    return "merged";
  }
  return "created";
}

/** The connection whose feed is read: the caller owns it (checked before). */
export interface FeedConnection {
  connectionId: string;
  /** The owner: every sync write of this connection is owed as them. */
  userId: string;
  provider: string;
  /**
   * This connection's run state per kind, from its private record
   * (`connection_sync_state`, `readConnectionSync`), never the tool row.
   */
  states: ReadonlyMap<string, KindSyncState>;
  /** The kinds the provider brings. */
  kinds: string[];
}

/** The caller's visibility predicates, ANDed onto each read (access layer). */
export interface FeedVisibility {
  events?: SQL;
  proposals?: SQL;
  /** Entities opened by id (a row's trail). */
  entities?: SQL;
  /** Entities a page LISTS: the access floor and the listing rule. */
  listedEntities?: SQL;
  channels?: SQL;
}

export interface FeedItem {
  /** The provider the item is named in (`gmail`, `google`, `email`…). */
  provider: string | null;
  /** The item's id in that provider. */
  externalId: string | null;
  /** A door back to it in the provider, when the sync kept one. */
  url: string | null;
  /**
   * skipped: what names it, kept with its sample (a thread's subject, an
   * event's title, a contact's name). Absent on a sample stored before
   * samples carried it: the row is then named by `externalId`.
   */
  title?: string;
  /** skipped: who it is from (a thread's first sender, an event's organiser). */
  from?: string;
}

export interface FeedLanding {
  type: "entity" | "channel";
  id: string;
  title: string | null;
  profileSlug: string | null;
  workspaceId: string | null;
  /** The record is no longer in the pod (deleted, or not visible to you). */
  gone?: true;
}

export interface SourceFeedRow {
  /** The event, proposal or sample id: with `at`, the row's place in the feed. */
  id: string;
  /** When it came in (ISO). */
  at: string;
  kind: string | null;
  outcome: SourceFeedOutcome;
  item: FeedItem;
  landed: FeedLanding | null;
  /**
   * How it came in: a sync run; the approved first import; a run held for
   * review; the reader that skipped it.
   */
  via: "sync" | "first_import" | "review" | "intake";
  /** `landed` is extracted from the item, whose own record is not in the pod. */
  extractedFrom?: true;
  /** skipped: the reason it is counted under (`intake_rule:<key>`, …). */
  reason?: string;
  /** waiting, first import: the proposal. */
  proposalId?: string;
  /** waiting: the items the proposal would create. */
  waitingItems?: number;
}

export interface SourceFeedKindSummary {
  kind: string;
  phase: string | null;
  lastRunAt: string | null;
  error: string | null;
  /** The import waiting for review, if any. */
  proposalId: string | null;
  /** The last run's skips, per reason (counts without rows). */
  skippedBy: SyncSkipCounts;
}

export interface SourceFeedPage {
  rows: SourceFeedRow[];
  /** Pass back as `cursor` for the next (older) page; null when none. */
  nextCursor: string | null;
  /** The window read: from `since` (ISO) to now. */
  since: string;
  kinds: SourceFeedKindSummary[];
}

// ── The cursor: (time in microseconds, id), newest first ────────────────────────

interface Key {
  /** Microseconds since the epoch: `events.timestamp` keeps microseconds. */
  us: bigint;
  id: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function encodeFeedCursor(key: Key): string {
  return Buffer.from(`${key.us}.${key.id}`, "utf8").toString("base64url");
}

/** The key a cursor names; null when it is not one this door wrote. */
export function decodeFeedCursor(cursor: string): Key | null {
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const dot = raw.indexOf(".");
  const us = raw.slice(0, dot);
  const id = raw.slice(dot + 1);
  if (dot < 1 || !/^\d{1,20}$/.test(us) || !UUID_RE.test(id)) return null;
  return { us: BigInt(us), id };
}

/** Newest first: a before b. */
function newerFirst(a: Key, b: Key): number {
  if (a.us !== b.us) return a.us > b.us ? -1 : 1;
  return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
}

/** `a` comes after the cursor `c` in a newest-first feed. */
function olderThan(a: Key, c: Key): boolean {
  return newerFirst(a, c) > 0;
}

/** Microseconds of a column, as text (a bigint keeps them exact). */
function usOf(column: AnyColumn): SQL<string> {
  return drizzleSql<string>`(floor(extract(epoch from ${column}) * 1000000))::bigint::text`;
}

/** `(time, id) < cursor` for a stream ordered newest first. */
function beforeCursor(
  time: typeof events.timestamp | typeof proposals.createdAt,
  id: typeof events.id | typeof proposals.id,
  cursor: Key | null
): SQL | undefined {
  if (!cursor) return undefined;
  return drizzleSql`(${time}, ${id}) < (timestamptz 'epoch' + ${cursor.us.toString()}::bigint * interval '1 microsecond', ${cursor.id}::uuid)`;
}

function usFromIso(iso: string): bigint {
  return BigInt(new Date(iso).getTime()) * 1000n;
}

function isoFromUs(us: bigint): string {
  return new Date(Number(us / 1000n)).toISOString();
}

/** A stable uuid for a sample row (it has no row of its own). */
function sampleRowId(parts: string[]): string {
  const h = createHash("sha1").update(parts.join("\u0000")).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ── The streams ─────────────────────────────────────────────────────────────────

/** One candidate row, before its record and link are read. */
interface Candidate extends Key {
  row: Omit<SourceFeedRow, "id" | "at" | "item" | "landed"> & {
    item: Omit<FeedItem, "url">;
  };
  /** The record it landed as, read after the page is cut. */
  landing: {
    type: "entity" | "channel";
    id: string;
    profileSlug: string | null;
  } | null;
}

interface StreamArgs {
  conn: FeedConnection;
  kind: string | undefined;
  since: Date;
  cursor: Key | null;
  take: number;
  visible: FeedVisibility;
}

interface SyncEventRow {
  id: string;
  us: string;
  type: string;
  subjectId: string;
  subjectType: string;
  profileSlug: string | null;
  sync: {
    kind?: string;
    externalId?: string;
    externalProvider?: string;
    extractedFrom?: { externalProvider?: string; externalId?: string };
  } | null;
}

/** What a sync run wrote: an item's own record, or an extraction with no item record. */
async function syncWriteStream(
  a: StreamArgs,
  types: readonly string[]
): Promise<Candidate[]> {
  if (types.length === 0) return [];
  const sync = drizzleSql`${events.data} -> 'sync'`;
  const rows = (await db
    .select({
      id: events.id,
      us: usOf(events.timestamp),
      type: events.type,
      subjectId: events.subjectId,
      subjectType: events.subjectType,
      profileSlug: drizzleSql<string | null>`${events.data} ->> 'profileSlug'`,
      sync: drizzleSql<SyncEventRow["sync"]>`${events.data} -> 'sync'`,
    })
    .from(events)
    .where(
      and(
        gte(events.timestamp, a.since),
        eq(events.userId, a.conn.userId),
        inArray(events.type, [...types]),
        drizzleSql`${sync} ->> 'connectionId' = ${a.conn.connectionId}`,
        a.kind ? drizzleSql`${sync} ->> 'kind' = ${a.kind}` : undefined,
        // An item's own record, or an extraction whose item has no record.
        drizzleSql`(${sync} -> 'extractedFrom' IS NULL OR ${sync} ->> 'chainId' IS NULL)`,
        beforeCursor(events.timestamp, events.id, a.cursor),
        a.visible.events
      )
    )
    .orderBy(drizzleSql`${events.timestamp} desc, ${events.id} desc`)
    .limit(a.take)) as SyncEventRow[];
  return rows.map((r) => {
    const from = r.sync?.extractedFrom;
    const item = from
      ? {
          provider: from.externalProvider ?? null,
          externalId: from.externalId ?? null,
        }
      : {
          provider: r.sync?.externalProvider ?? null,
          externalId: r.sync?.externalId ?? null,
        };
    return {
      us: BigInt(r.us),
      id: r.id,
      row: {
        kind: r.sync?.kind ?? null,
        outcome: outcomeOfType(r.type),
        item,
        via: "sync" as const,
        ...(from ? { extractedFrom: true as const } : {}),
      },
      landing: {
        type: r.subjectType === "channel" ? "channel" : "entity",
        id: r.subjectId,
        profileSlug: r.subjectType === "channel" ? null : r.profileSlug,
      },
    };
  });
}

interface ImportProposalRow {
  id: string;
  us: string;
  kinds: string[] | null;
  items: number | null;
}

/** The connection's import proposals with `status`, newest first. */
async function importProposals(
  a: StreamArgs,
  statuses: Array<(typeof proposals.$inferSelect)["status"]>,
  opts: { cursor: boolean; take: number }
): Promise<ImportProposalRow[]> {
  const connectionSync = drizzleSql`${proposals.data} -> 'connectionSync'`;
  return (await db
    .select({
      id: proposals.id,
      us: usOf(proposals.createdAt),
      kinds: drizzleSql<string[] | null>`${connectionSync} -> 'kinds'`,
      // The records the review would create: its entity operations.
      items: drizzleSql<
        number | null
      >`(SELECT count(*)::int FROM jsonb_array_elements(COALESCE("proposals"."data" -> 'operations', '[]'::jsonb)) AS op WHERE op ->> 'op' = 'create_entity')`,
    })
    .from(proposals)
    .where(
      and(
        inArray(proposals.proposalType, [...IMPORT_GRAPH_PROPOSAL_TYPES]),
        inArray(proposals.status, statuses),
        drizzleSql`${connectionSync} ->> 'connectionId' = ${a.conn.connectionId}`,
        a.kind
          ? drizzleSql`${connectionSync} -> 'kinds' @> ${JSON.stringify([a.kind])}::jsonb`
          : undefined,
        opts.cursor
          ? and(
              gte(proposals.createdAt, a.since),
              beforeCursor(proposals.createdAt, proposals.id, a.cursor)
            )
          : undefined,
        a.visible.proposals
      )
    )
    .orderBy(drizzleSql`${proposals.createdAt} desc, ${proposals.id} desc`)
    .limit(opts.take)) as ImportProposalRow[];
}

/** One kind when a proposal covers exactly one; null when it covers several. */
function soleKind(kinds: string[] | null, filter: string | undefined) {
  if (filter) return filter;
  return Array.isArray(kinds) && kinds.length === 1 ? kinds[0]! : null;
}

/** The import proposals still waiting for the person: one row each. */
async function waitingStream(a: StreamArgs): Promise<Candidate[]> {
  const rows = await importProposals(a, [ProposalStatus.PENDING], {
    cursor: true,
    take: a.take,
  });
  return rows.map((p) => ({
    us: BigInt(p.us),
    id: p.id,
    row: {
      kind: soleKind(p.kinds, a.kind),
      outcome: "waiting" as const,
      item: { provider: null, externalId: null },
      via: "review" as const,
      proposalId: p.id,
      waitingItems: p.items ?? 0,
    },
    landing: null,
  }));
}

/** The records the approved first import created (their events name the proposal). */
async function firstImportStream(a: StreamArgs): Promise<Candidate[]> {
  const approved = await importProposals(
    a,
    [ProposalStatus.APPROVED, ProposalStatus.AUTO_APPROVED],
    {
      cursor: false,
      take: FIRST_IMPORTS_MAX,
    }
  );
  if (approved.length === 0) return [];
  const kindOf = new Map(
    approved.map((p) => [p.id, soleKind(p.kinds, a.kind)])
  );
  const rows = (await db
    .select({
      id: events.id,
      us: usOf(events.timestamp),
      subjectId: events.subjectId,
      proposalId: events.proposalId,
      profileSlug: drizzleSql<string | null>`${events.data} ->> 'profileSlug'`,
    })
    .from(events)
    .where(
      and(
        gte(events.timestamp, a.since),
        eq(events.userId, a.conn.userId),
        eq(events.type, "entity.create.completed"),
        eq(events.subjectType, "entity"),
        inArray(
          events.proposalId,
          approved.map((p) => p.id)
        ),
        beforeCursor(events.timestamp, events.id, a.cursor),
        a.visible.events
      )
    )
    .orderBy(drizzleSql`${events.timestamp} desc, ${events.id} desc`)
    .limit(a.take)) as Array<{
    id: string;
    us: string;
    subjectId: string;
    proposalId: string | null;
    profileSlug: string | null;
  }>;
  return rows.map((r) => ({
    us: BigInt(r.us),
    id: r.id,
    row: {
      kind: r.proposalId ? (kindOf.get(r.proposalId) ?? null) : null,
      outcome: "created" as const,
      item: { provider: null, externalId: null },
      via: "first_import" as const,
      ...(r.proposalId ? { proposalId: r.proposalId } : {}),
    },
    landing: {
      type: "entity" as const,
      id: r.subjectId,
      profileSlug: r.profileSlug,
    },
  }));
}

/** The skipped items kept on each kind's run state, as rows. */
function skippedStream(a: StreamArgs, kinds: string[]): Candidate[] {
  const floor = BigInt(a.since.getTime()) * 1000n;
  const out: Candidate[] = [];
  for (const kind of kinds) {
    const state: KindSyncState = a.conn.states.get(kind) ?? {};
    for (const [reason, list] of Object.entries(state.skipSamples ?? {})) {
      if (!Array.isArray(list)) continue;
      for (const s of list as SkipSample[]) {
        if (typeof s?.externalId !== "string" || typeof s.at !== "string") {
          continue;
        }
        const us = usFromIso(s.at);
        if (us < floor) continue;
        const key = {
          us,
          id: sampleRowId([a.conn.connectionId, kind, reason, s.externalId]),
        };
        if (a.cursor && !olderThan(key, a.cursor)) continue;
        out.push({
          ...key,
          row: {
            kind,
            outcome: "skipped",
            item: {
              provider: a.conn.provider,
              externalId: s.externalId,
              ...(typeof s.title === "string" ? { title: s.title } : {}),
              ...(typeof s.from === "string" ? { from: s.from } : {}),
            },
            via: "intake",
            reason,
          },
          landing: null,
        });
      }
    }
  }
  return out.sort(newerFirst).slice(0, a.take);
}

// ── Where it landed ─────────────────────────────────────────────────────────────

interface NamedRow {
  id: string;
  title: string | null;
  workspaceId: string | null;
}

interface LinkRow {
  entityId: string;
  provider: string;
  externalId: string;
  url: string | null;
}

/** A read that has nothing to ask: no query is sent. */
function none<T>(): Promise<T[]> {
  return Promise.resolve([]);
}

async function readLandings(
  page: Candidate[],
  conn: FeedConnection,
  /** The entity predicate: the listing one for a page, the by-id one for a trail. */
  entityWhere: SQL | undefined,
  visible: FeedVisibility
): Promise<{
  entityById: Map<string, { title: string | null; workspaceId: string | null }>;
  channelById: Map<
    string,
    { title: string | null; workspaceId: string | null }
  >;
  linksByEntity: Map<
    string,
    Array<{ provider: string; externalId: string; url: string | null }>
  >;
}> {
  const entityIds = [
    ...new Set(
      page
        .filter(
          (c) => c.landing?.type === "entity" && UUID_RE.test(c.landing.id)
        )
        .map((c) => c.landing!.id)
    ),
  ];
  const channelIds = [
    ...new Set(
      page
        .filter(
          (c) => c.landing?.type === "channel" && UUID_RE.test(c.landing.id)
        )
        .map((c) => c.landing!.id)
    ),
  ];
  const [entityRows, channelRows, linkRows] = await Promise.all([
    entityIds.length
      ? db
          .select({
            id: entities.id,
            title: entities.title,
            workspaceId: entities.workspaceId,
          })
          .from(entities)
          .where(
            and(
              inArray(entities.id, entityIds),
              isNull(entities.deletedAt),
              entityWhere
            )
          )
      : none<NamedRow>(),
    channelIds.length
      ? db
          .select({
            id: channels.id,
            title: channels.title,
            workspaceId: channels.workspaceId,
          })
          .from(channels)
          .where(and(inArray(channels.id, channelIds), visible.channels))
      : none<NamedRow>(),
    // The provider link this connection's sync wrote for the record (a link
    // row is its connection's: the caller owns this one).
    entityIds.length
      ? db
          .select({
            entityId: entityExternalLinks.entityId,
            provider: entityExternalLinks.provider,
            externalId: entityExternalLinks.externalId,
            url: entityExternalLinks.url,
          })
          .from(entityExternalLinks)
          .where(
            and(
              eq(entityExternalLinks.nangoConnectionId, conn.connectionId),
              inArray(entityExternalLinks.entityId, entityIds)
            )
          )
      : none<LinkRow>(),
  ]);
  const linksByEntity = new Map<
    string,
    Array<{ provider: string; externalId: string; url: string | null }>
  >();
  for (const l of linkRows) {
    const list = linksByEntity.get(l.entityId) ?? [];
    list.push({ provider: l.provider, externalId: l.externalId, url: l.url });
    linksByEntity.set(l.entityId, list);
  }
  return {
    entityById: new Map(
      entityRows.map((e) => [
        e.id,
        { title: e.title, workspaceId: e.workspaceId },
      ])
    ),
    channelById: new Map(
      channelRows.map((c) => [
        c.id,
        { title: c.title, workspaceId: c.workspaceId as string | null },
      ])
    ),
    linksByEntity,
  };
}

function landingOf(
  c: Candidate,
  read: Awaited<ReturnType<typeof readLandings>>
): FeedLanding | null {
  if (!c.landing) return null;
  const found =
    c.landing.type === "entity"
      ? read.entityById.get(c.landing.id)
      : read.channelById.get(c.landing.id);
  return {
    type: c.landing.type,
    id: c.landing.id,
    title: found?.title ?? null,
    profileSlug: c.landing.profileSlug,
    workspaceId: found?.workspaceId ?? null,
    ...(found ? {} : { gone: true as const }),
  };
}

/** The item, with its provider door: the link that names it, else the record's own link. */
function itemOf(
  c: Candidate,
  read: Awaited<ReturnType<typeof readLandings>>
): FeedItem {
  const links =
    c.landing?.type === "entity"
      ? (read.linksByEntity.get(c.landing.id) ?? [])
      : [];
  const named = links.find(
    (l) =>
      l.externalId === c.row.item.externalId &&
      (c.row.item.provider === null || l.provider === c.row.item.provider)
  );
  // A first-import record carries no `data.sync`: its link names the item.
  const link = named ?? (c.row.item.externalId === null ? links[0] : undefined);
  return {
    provider: c.row.item.provider ?? link?.provider ?? null,
    externalId: c.row.item.externalId ?? link?.externalId ?? null,
    url: link?.url ?? null,
    ...(c.row.item.title !== undefined ? { title: c.row.item.title } : {}),
    ...(c.row.item.from !== undefined ? { from: c.row.item.from } : {}),
  };
}

// ── The door ────────────────────────────────────────────────────────────────────

export type SourceFeedInput = {
  conn: FeedConnection;
  kind?: string;
  outcome?: SourceFeedOutcome;
  since?: Date;
  cursor?: string;
  limit?: number;
  visible?: FeedVisibility;
  now?: Date;
};

export type SourceFeedOutcomeResult =
  | ({ ok: true } & SourceFeedPage)
  | { ok: false; reason: "unknown_kind" | "bad_cursor"; error: string };

/** The window a feed reads: `since`, clamped to {@link SOURCE_FEED_MAX_DAYS} back. */
export function feedSince(since: Date | undefined, now: Date): Date {
  const floor = now.getTime() - SOURCE_FEED_MAX_DAYS * DAY_MS;
  const asked =
    since?.getTime() ?? now.getTime() - SOURCE_FEED_DEFAULT_DAYS * DAY_MS;
  return new Date(Math.max(floor, Math.min(asked, now.getTime())));
}

export async function readSourceFeed(
  input: SourceFeedInput
): Promise<SourceFeedOutcomeResult> {
  const { conn } = input;
  if (input.kind && !conn.kinds.includes(input.kind)) {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `This connection brings no "${input.kind}"`,
    };
  }
  const cursor = input.cursor ? decodeFeedCursor(input.cursor) : null;
  if (input.cursor && !cursor) {
    return {
      ok: false,
      reason: "bad_cursor",
      error: "This cursor is not valid",
    };
  }
  const now = input.now ?? new Date();
  const since = feedSince(input.since, now);
  const limit = Math.max(
    1,
    Math.min(input.limit ?? SOURCE_FEED_DEFAULT_LIMIT, SOURCE_FEED_MAX_LIMIT)
  );
  const kinds = input.kind ? [input.kind] : conn.kinds;
  const args: StreamArgs = {
    conn,
    kind: input.kind,
    since,
    cursor,
    take: limit + 1,
    visible: input.visible ?? {},
  };
  const want = (o: SourceFeedOutcome) => !input.outcome || input.outcome === o;
  const syncTypes = (["created", "updated", "merged"] as const)
    .filter(want)
    .flatMap((o) => TYPES_BY_OUTCOME[o]);

  // Independent reads run together; one failure fails the page.
  const streams = await Promise.all([
    syncWriteStream(args, syncTypes),
    want("created") ? firstImportStream(args) : none<Candidate>(),
    want("waiting") ? waitingStream(args) : none<Candidate>(),
    Promise.resolve(want("skipped") ? skippedStream(args, kinds) : []),
  ]);
  const merged = streams.flat().sort(newerFirst);
  const page = merged.slice(0, limit);
  const last = page[page.length - 1];
  const read = await readLandings(
    page,
    conn,
    args.visible.listedEntities,
    args.visible
  );

  return {
    ok: true,
    rows: page.map((c) => ({
      ...c.row,
      id: c.id,
      at: isoFromUs(c.us),
      item: itemOf(c, read),
      landed: landingOf(c, read),
    })),
    nextCursor: merged.length > limit && last ? encodeFeedCursor(last) : null,
    since: since.toISOString(),
    kinds: kinds.map((kind) => {
      const state: KindSyncState = conn.states.get(kind) ?? {};
      return {
        kind,
        phase: state.phase ?? null,
        lastRunAt: state.lastRunAt ?? null,
        error: state.error ?? null,
        proposalId: state.proposalId ?? null,
        skippedBy: state.counts?.skippedBy ?? {},
      };
    }),
  };
}

// ── The trail ───────────────────────────────────────────────────────────────────

export interface FeedTrailStep {
  eventId: string;
  at: string;
  outcome: "created" | "updated" | "merged";
  landed: FeedLanding;
}

export interface FeedTrailEdge {
  eventId: string;
  at: string;
  relationType: string | null;
  fromEntityId: string | null;
  toEntityId: string | null;
}

export interface SourceFeedTrail {
  /** The item's own record. */
  record: FeedTrailStep;
  /** What was extracted from the item, oldest first. */
  extracted: FeedTrailStep[];
  /** The links the sync drew from those records. */
  edges: FeedTrailEdge[];
  /** More were extracted than one trail returns ({@link SOURCE_FEED_TRAIL_MAX}). */
  truncated: boolean;
}

export type SourceFeedTrailResult =
  | ({ ok: true } & SourceFeedTrail)
  | { ok: false; reason: "not_found"; error: string };

const TRAIL_NOT_FOUND = {
  ok: false as const,
  reason: "not_found" as const,
  error: "This item is not in the feed",
};

/**
 * The trail of ONE row the sync wrote (a row with `via: "sync"`): the item's
 * own record, then every record extracted from it and the links between them
 * (each carries the item's chain id, `data.sync.chainId` = the record's event
 * id). `at` is the row's time: the reads are bounded to the item's run.
 */
export async function readSourceFeedTrail(input: {
  conn: FeedConnection;
  eventId: string;
  at: Date;
  visible?: FeedVisibility;
}): Promise<SourceFeedTrailResult> {
  const { conn } = input;
  const visible = input.visible ?? {};
  if (!UUID_RE.test(input.eventId) || Number.isNaN(input.at.getTime())) {
    return TRAIL_NOT_FOUND;
  }
  // The row's `at` lost the event's microseconds: the window opens 1 ms early.
  const from = new Date(input.at.getTime() - 1);
  const until = new Date(input.at.getTime() + SOURCE_FEED_TRAIL_WINDOW_MS);
  const sync = drizzleSql`${events.data} -> 'sync'`;
  const ofConnection = and(
    gte(events.timestamp, from),
    lt(events.timestamp, until),
    eq(events.userId, conn.userId),
    drizzleSql`${sync} ->> 'connectionId' = ${conn.connectionId}`,
    visible.events
  );
  const columns = {
    id: events.id,
    us: usOf(events.timestamp),
    type: events.type,
    subjectId: events.subjectId,
    subjectType: events.subjectType,
    profileSlug: drizzleSql<string | null>`${events.data} ->> 'profileSlug'`,
  };
  const [head] = await db
    .select(columns)
    .from(events)
    .where(and(ofConnection, eq(events.id, input.eventId)))
    .limit(1);
  if (!head) return TRAIL_NOT_FOUND;

  const chained = (await db
    .select({
      ...columns,
      relationType: drizzleSql<
        string | null
      >`COALESCE(${events.data} ->> 'relationType', ${events.data} ->> 'type')`,
      fromEntityId: drizzleSql<
        string | null
      >`COALESCE(${events.data} ->> 'fromEntityId', ${events.data} ->> 'sourceEntityId')`,
      toEntityId: drizzleSql<
        string | null
      >`COALESCE(${events.data} ->> 'toEntityId', ${events.data} ->> 'targetEntityId')`,
    })
    .from(events)
    .where(
      and(
        ofConnection,
        drizzleSql`${sync} ->> 'chainId' = ${input.eventId}`,
        inArray(events.type, [
          ...TYPES_BY_OUTCOME.created,
          ...TYPES_BY_OUTCOME.updated,
          ...TYPES_BY_OUTCOME.merged,
          "relation.create.completed",
        ])
      )
    )
    .orderBy(drizzleSql`${events.timestamp} asc, ${events.id} asc`)
    .limit(SOURCE_FEED_TRAIL_MAX + 1)) as Array<
    typeof head & {
      relationType: string | null;
      fromEntityId: string | null;
      toEntityId: string | null;
    }
  >;
  const truncated = chained.length > SOURCE_FEED_TRAIL_MAX;
  const kept = chained.slice(0, SOURCE_FEED_TRAIL_MAX);
  const edgesRows = kept.filter((r) => r.type === "relation.create.completed");
  const stepRows = [
    head,
    ...kept.filter((r) => r.type !== "relation.create.completed"),
  ];

  const asCandidate = (r: typeof head): Candidate => ({
    us: BigInt(r.us),
    id: r.id,
    row: {
      kind: null,
      outcome: outcomeOfType(r.type),
      item: { provider: null, externalId: null },
      via: "sync",
    },
    landing: {
      type: r.subjectType === "channel" ? "channel" : "entity",
      id: r.subjectId,
      profileSlug: r.subjectType === "channel" ? null : r.profileSlug,
    },
  });
  const candidates = stepRows.map(asCandidate);
  const read = await readLandings(candidates, conn, visible.entities, visible);
  const steps = candidates.map((c): FeedTrailStep => ({
    eventId: c.id,
    at: isoFromUs(c.us),
    outcome: c.row.outcome as FeedTrailStep["outcome"],
    landed: landingOf(c, read)!,
  }));
  return {
    ok: true,
    record: steps[0]!,
    extracted: steps.slice(1),
    edges: edgesRows.map((r) => ({
      eventId: r.id,
      at: isoFromUs(BigInt(r.us)),
      relationType: r.relationType,
      fromEntityId: r.fromEntityId,
      toEntityId: r.toEntityId,
    })),
    truncated,
  };
}
