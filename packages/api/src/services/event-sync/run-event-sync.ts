/**
 * Event Sync — mirror upcoming Synap events into NATIVE Discord scheduled events.
 *
 * Runs on a schedule: the jobs `event-sync-cron` worker invokes this in-process
 * via the `registerEventSyncRunner` IoC slot. For the pod's Discord tool with a
 * `metadata.discord.eventSync` config it collects upcoming events from two
 * sources and creates one native Discord "external" scheduled event per new item:
 *   A. `event` entities             — Synap-native events (properties.startDate…)
 *   B. Stellar grant deadlines      — the SAME `type='event'` rows tagged
 *                                     `properties.source==='stellar'`
 *
 * Google Calendar events reach Discord only as Synap `event` entities: the
 * connection sync imports them first, so they mirror through source A like any
 * other event.
 *
 * WHICH events: an event is published where its readers are (`publishableWhere`).
 * WHAT of it: title, time and place; its description and link only when it was
 * made in the space (`madeInSpaceWhere`).
 *
 * Each event's location is the Google Meet link (when present) else the physical
 * address; the full address / details ride in the Discord event `description`.
 *
 * Idempotency is migration-free (mirrors the mail-feed watermark): a `synced`
 * dedup map (`sourceKey → discordEventId`) lives in the Discord tool metadata.
 * Keys of past / out-of-window events are pruned each run, so the map never
 * grows unbounded.
 *
 * Lives in `@synap/api` because the jobs `event-sync-cron` worker invokes it
 * in-process via the `registerEventSyncRunner` IoC slot (jobs can't import
 * @synap/api).
 */

import {
  db,
  tools,
  entities,
  entityExternalLinks,
  workspaces,
  eq,
  and,
  or,
  inArray,
  isNull,
  drizzleSql,
  homeSpaceInSpacesWhere,
  podVisibleSettingWhere,
  enqueueChannelEgress,
  insertChannelMessage,
  MessageAuthorType,
  mirrorMessageToBoundExternal,
  outsideChannelRef,
  ownExternalChannel,
} from "@synap/database";
import { notExists, type SQL } from "drizzle-orm";
import { recordChannelOrigin } from "../channels/channel-origin.js";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { resolveTool } from "../tools/resolve-tool.js";
import { isDiscordEventSyncEnabled } from "./discord-metadata.js";

const logger = createLogger({ module: "event-sync" });

const DEFAULT_WINDOW_DAYS = 60;
const ALL_SOURCES = ["event", "deadline"] as const;
const HOUR_MS = 3_600_000;

// ── Config + wire types ────────────────────────────────────────────────────────

export interface EventSyncConfig {
  enabled?: boolean;
  /** Which sources to mirror. Subset of 'event' | 'calendar' | 'deadline'. */
  sources?: string[];
  /** Look-ahead window in days (default 60). */
  windowDays?: number;
  /** Optional Discord channel id to post a short card per created event. */
  announceChannelId?: string;
  /** Dedup map: sourceKey → created Discord scheduled-event id. */
  synced?: Record<string, string>;
}

interface DiscordToolMetadata {
  discord?: { eventSync?: EventSyncConfig } & Record<string, unknown>;
  [k: string]: unknown;
}

export type EventSourceType = "synap_event" | "deadline";

/** One upcoming event normalized across all sources. */
export interface UpcomingEvent {
  sourceType: EventSourceType;
  sourceId: string;
  title: string;
  /** ISO8601 start. */
  startsAt: string;
  /** ISO8601 end (optional — synthesized as +1h when absent). */
  endsAt?: string;
  /** Physical address / venue. */
  location?: string;
  /** Meet / video link (preferred Discord location when present). */
  url?: string;
  description?: string;
  /** The Synap entity this event came from, when applicable. */
  linkedEntityId?: string;
}

export interface RunEventSyncResult {
  skipped?: boolean;
  reason?: string;
  processed?: number;
  created?: number;
  skippedExisting?: number;
}

// ── Pure helpers (unit-tested) ─────────────────────────────────────────────────

/** Stable dedup key for an event. */
export function sourceKey(
  sourceType: EventSourceType,
  sourceId: string
): string {
  return `${sourceType}:${sourceId}`;
}

/**
 * EXTERNAL Discord events REQUIRE an end time — synthesize `start + 1h` when the
 * source has none. Returns the given `endsAt` untouched when present.
 */
export function synthesizeEndTime(startsAt: string, endsAt?: string): string {
  if (endsAt) return endsAt;
  const startMs = Date.parse(startsAt);
  if (Number.isNaN(startMs)) return startsAt; // caller validates start separately
  return new Date(startMs + HOUR_MS).toISOString();
}

/**
 * Keep predicate for an `event` entity row given the config sources. A row is a
 * Stellar deadline when `properties.source === 'stellar'`, else a native event.
 * `sources` excluding 'deadline' drops stellar rows; excluding 'event' keeps only
 * stellar rows.
 */
export function keepEntityRow(isStellar: boolean, sources: string[]): boolean {
  return isStellar ? sources.includes("deadline") : sources.includes("event");
}

/**
 * Decide the Discord `location` (a free-text string, capped at 100 chars by
 * Discord) and the `description`. Prefer the meet link as the location; when it's
 * used, surface the physical address in the description. When only an address
 * exists, use it as the location — and if it's long, keep the full text in the
 * description too (since Discord truncates the location).
 */
export function buildEventLocation(evt: UpcomingEvent): {
  location: string;
  description?: string;
} {
  const meet = evt.url?.trim();
  const address = evt.location?.trim();
  const descParts: string[] = [];
  if (evt.description?.trim()) descParts.push(evt.description.trim());

  let location: string;
  if (meet) {
    location = meet;
    if (address) descParts.push(`Location: ${address}`);
  } else if (address) {
    location = address;
    if (address.length > 100) descParts.push(`Location: ${address}`);
  } else {
    location = evt.title;
  }

  return {
    location,
    description: descParts.length > 0 ? descParts.join("\n\n") : undefined,
  };
}

interface EntityRow {
  id: string;
  title: string | null;
  properties: Record<string, unknown> | null;
}

/** Normalize one `event` entity row → UpcomingEvent (null when no start). */
export function normalizeEntity(row: EntityRow): UpcomingEvent | null {
  const props = (row.properties ?? {}) as Record<string, unknown>;
  const startsAt =
    typeof props.startDate === "string" ? props.startDate.trim() : "";
  if (!startsAt) return null;

  const isStellar = props.source === "stellar";
  const title =
    (typeof props.title === "string" && props.title.trim()) ||
    row.title?.trim() ||
    "(untitled event)";

  return {
    sourceType: isStellar ? "deadline" : "synap_event",
    sourceId: row.id,
    title,
    startsAt,
    endsAt: typeof props.endDate === "string" ? props.endDate : undefined,
    location: typeof props.location === "string" ? props.location : undefined,
    url:
      typeof props.calendarLink === "string" ? props.calendarLink : undefined,
    description:
      typeof props.description === "string" ? props.description : undefined,
    linkedEntityId: row.id,
  };
}

/** Compact one-line-per-field announcement card for a newly-created event. */
export function buildEventAnnouncement(evt: UpcomingEvent): string {
  const when = new Date(Date.parse(evt.startsAt)).toISOString();
  const lines = [`**${evt.title}**`, `🗓️ ${when}`];
  if (evt.url) lines.push(`🔗 ${evt.url}`);
  else if (evt.location) lines.push(`📍 ${evt.location}`);
  lines.push("_Added to the Discord events calendar._");
  return lines.join("\n");
}

// ── Metadata persistence (read-modify-write, clobber-safe) ─────────────────────

// ATOMIC single-leaf write on `{discord,eventSync,synced}` only — NOT a full
// metadata overwrite. Prevents this cron from clobbering the mail-feed watermark
// or an operator's config change (they touch other leaves). runEventSync only
// runs when metadata.discord.eventSync exists, so the path is present.
async function persistSynced(
  toolId: string,
  nextSynced: Record<string, string>
): Promise<void> {
  await db
    .update(tools)
    .set({
      metadata: drizzleSql`jsonb_set(COALESCE(${tools.metadata}, '{}'::jsonb), '{discord,eventSync,synced}', ${JSON.stringify(nextSynced)}::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(eq(tools.id, toolId));
}

// ── Source fetchers ─────────────────────────────────────────────────────────────

/** `event` records starting between now and the end of the window. */
function inWindowWhere(windowDays: number): SQL {
  const now = new Date();
  const windowEnd = new Date(now.getTime() + windowDays * 24 * HOUR_MS);
  return and(
    eq(entities.type, "event"),
    drizzleSql`${entities.properties}->>'startDate' IS NOT NULL`,
    drizzleSql`(${entities.properties}->>'startDate')::timestamptz >= ${now.toISOString()}`,
    drizzleSql`(${entities.properties}->>'startDate')::timestamptz <= ${windowEnd.toISOString()}`
  )!;
}

/**
 * The events a Discord tool publishes: those its server's people read in Synap.
 *
 *   tool in a space  the space's events: stamped with it, or filed for it
 *                    (`home_workspace_id`: `event` is a pod-level kind, so this
 *                    is how one written from a space lands). Everybody in the
 *                    space reads both, by the entity read floor
 *                    (`userVisibleWhere`, `homeSpaceSharedWhere`).
 *   tool in no space the events stamped with a space open to the whole pod. One
 *                    filed for a space is read by that space's people only.
 *
 * An event kept in no space is its owner's alone and is never published.
 */
function publishableWhere(toolWorkspaceId: string | null): SQL {
  const placed = toolWorkspaceId
    ? or(
        eq(entities.workspaceId, toolWorkspaceId),
        homeSpaceInSpacesWhere(entities.workspaceId, entities.homeWorkspaceId, [
          toolWorkspaceId,
        ])
      )
    : inArray(
        entities.workspaceId,
        db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(podVisibleSettingWhere())
      );
  return and(isNull(entities.deletedAt), placed)!;
}

/**
 * The record was made in the space by a person, as far as the record can say:
 * nothing on it names another source (`properties.source`, an external link),
 * an agent, a system write or an approved request. `created_by_kind` alone
 * cannot tell: "human" is also its default.
 */
function madeInSpaceWhere(): SQL {
  return and(
    eq(entities.createdByKind, "human"),
    isNull(entities.agentUserId),
    isNull(entities.sourceProposalId),
    drizzleSql`COALESCE(${entities.properties}->>'source', '') = ''`,
    notExists(
      db
        .select({ id: entityExternalLinks.id })
        .from(entityExternalLinks)
        .where(eq(entityExternalLinks.entityId, entities.id))
    )
  )!;
}

/** Title, time and place only; a place that holds a link is not a place. */
function withoutDetails(evt: UpcomingEvent): UpcomingEvent {
  return {
    ...evt,
    url: undefined,
    description: undefined,
    location: /https?:\/\//i.test(evt.location ?? "")
      ? undefined
      : evt.location,
  };
}

/** Sources A/B — `event` entities (+ Stellar deadlines) inside the window. */
async function fetchEntityEvents(
  toolWorkspaceId: string | null,
  windowDays: number,
  sources: string[]
): Promise<UpcomingEvent[]> {
  const publishable = and(
    inWindowWhere(windowDays),
    publishableWhere(toolWorkspaceId)
  );
  const rows = await db
    .select({
      id: entities.id,
      title: entities.title,
      properties: entities.properties,
    })
    .from(entities)
    .where(publishable);
  const madeInSpace = new Set(
    (
      await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(publishable, madeInSpaceWhere()))
    ).map((r) => r.id)
  );

  const out: UpcomingEvent[] = [];
  for (const row of rows) {
    const props = (row.properties ?? {}) as Record<string, unknown>;
    if (!keepEntityRow(props.source === "stellar", sources)) continue;
    const evt = normalizeEntity(row as EntityRow);
    if (evt) out.push(madeInSpace.has(row.id) ? evt : withoutDetails(evt));
  }
  return out;
}

/**
 * The entries of the `synced` map whose event is upcoming, whether or not this
 * run publishes it: the map is the one record of what is on Discord, so an
 * entry leaves it only when its event is past or out of the window.
 */
async function stillUpcoming(
  synced: Record<string, string>,
  windowDays: number
): Promise<Record<string, string>> {
  const idOf = (key: string) => key.slice(key.indexOf(":") + 1);
  const ids = Object.keys(synced).map(idOf).filter(isUuid);
  if (ids.length === 0) return {};
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(inWindowWhere(windowDays), inArray(entities.id, ids)));
  const upcoming = new Set(rows.map((r) => r.id));
  return Object.fromEntries(
    Object.entries(synced).filter(([key]) => upcoming.has(idOf(key)))
  );
}

// ── Main ────────────────────────────────────────────────────────────────────────

export async function runEventSync(
  callerWorkspaceId?: string | null
): Promise<RunEventSyncResult> {
  // Resolve the pod's Discord tool + its event-sync config. Scoped to the
  // caller's workspace when known — an unscoped findFirst read a DIFFERENT
  // workspace's row than the bridge writes, so "on" ran as "disabled".
  const discordTool = await resolveTool(
    "discord",
    isDiscordEventSyncEnabled,
    callerWorkspaceId
  );

  if (!discordTool) {
    return { skipped: true, reason: "no_discord_tool" };
  }

  const metadata = (discordTool.metadata ?? {}) as DiscordToolMetadata;
  const eventSync = metadata.discord?.eventSync;

  if (!eventSync?.enabled) {
    return { skipped: true, reason: "event_sync_disabled" };
  }

  const owner = discordTool.createdBy;
  const workspaceId = discordTool.workspaceId ?? null;
  const sources =
    Array.isArray(eventSync.sources) && eventSync.sources.length > 0
      ? eventSync.sources
      : [...ALL_SOURCES];
  const windowDays = eventSync.windowDays ?? DEFAULT_WINDOW_DAYS;
  const existingSynced = eventSync.synced ?? {};

  // Collect + normalize upcoming events. Google events are already Synap `event`
  // entities by now (run-gcal-import ran first this tick), so source A covers them.
  const events: UpcomingEvent[] = [];
  events.push(...(await fetchEntityEvents(workspaceId, windowDays, sources)));

  const now = Date.now();
  const nextSynced = await stillUpcoming(existingSynced, windowDays);
  let created = 0;
  let skippedExisting = 0;

  for (const evt of events) {
    const key = sourceKey(evt.sourceType, evt.sourceId);

    // Already mirrored — its key is carried forward (`stillUpcoming`).
    const existingId = existingSynced[key];
    if (existingId) {
      nextSynced[key] = existingId;
      skippedExisting += 1;
      continue;
    }

    // Validate the start is a parseable future time before hitting Discord.
    const startMs = Date.parse(evt.startsAt);
    if (Number.isNaN(startMs) || startMs < now) continue;
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(
      Date.parse(synthesizeEndTime(evt.startsAt, evt.endsAt))
    ).toISOString();

    const { location, description } = buildEventLocation(evt);

    try {
      // Enqueue an agnostic `scheduled_event` intent — the bridge resolves its
      // own guild and creates the native event. The dedup map now carries the
      // egress row id so a re-run doesn't re-enqueue the same event.
      const enq = await enqueueChannelEgress({
        externalSource: "discord",
        externalId: "",
        kind: "scheduled_event",
        payload: {
          name: evt.title,
          description,
          startTime: startIso,
          endTime: endIso,
          location,
        },
        workspaceId,
      });
      nextSynced[key] = enq.id;
      created += 1;

      // Optional announce card into the bound Synap channel (auto-mirrors).
      if (eventSync.announceChannelId) {
        const announceArgs = {
          provider: "discord",
          externalId: eventSync.announceChannelId,
          userId: owner,
          workspaceId,
          title: "Events",
          branchPurpose: "team",
        };
        const own = await ownExternalChannel(announceArgs);
        if (!own) {
          // Another account's row holds this channel: the card goes out,
          // nothing is kept on the pod.
          await mirrorMessageToBoundExternal({
            channel: outsideChannelRef(announceArgs),
            content: buildEventAnnouncement(evt),
            authorType: MessageAuthorType.BOT,
          }).catch((err) =>
            logger.warn({ err, key }, "event announce post failed")
          );
          continue;
        }
        const { channelId, created } = own;
        // ORIGIN at birth (see run-mail-feed for why the CALLER stamps it).
        if (created) {
          await recordChannelOrigin({
            channelId,
            workspaceId: workspaceId ?? null,
            origin: {
              producerType: "source",
              producerId: "event-sync",
              producerName: "Event sync",
            },
          });
        }
        await insertChannelMessage({
          channelId,
          content: buildEventAnnouncement(evt),
          userId: owner,
          metadata: {
            eventSync: true,
            egressId: enq.id,
            sourceType: evt.sourceType,
          },
        }).catch((err) =>
          logger.warn({ err, key }, "event announce post failed")
        );
      }
    } catch (err) {
      logger.warn(
        { err, key },
        "scheduled_event egress enqueue failed — skipping"
      );
      continue;
    }
  }

  // Persist the pruned + updated dedup map (atomic single-leaf jsonb_set).
  await persistSynced(discordTool.id, nextSynced).catch((err) =>
    logger.warn({ err }, "event-sync synced-map persist failed")
  );

  logger.info(
    { processed: events.length, created, skippedExisting },
    "event sync run complete"
  );

  return { processed: events.length, created, skippedExisting };
}
