/**
 * `connectors.liveRecords`: the list of a LIVE source (`mode: "live"`, see
 * `sync-mapping.ts`), read on demand for the person and kept nowhere. A service
 * may forbid permanent copies, analysis and giving its content to an AI, so
 * nothing here writes an entity, a proposal, a fact, an event payload or an
 * index: the page goes back to the caller as it came, shaped to a few fields,
 * and sits in a small in-memory cache for a minute (never in the database).
 *
 * The read goes through the declared verbs as the live read (`liveRead`): the
 * only run those verbs allow (`event-sync/live-verbs.ts`). The caller is a
 * person's session (the router checks it): never an agent, an API key or an app.
 *
 * A failed read is a failure with its remedy, never an empty list.
 */

import { and, db, desc, eq, isNull, secrets } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { DAY_MS, MINUTE_MS } from "@synap-core/types/time";
import {
  classifyKindFailure,
  resolveKindConfig,
  statusFailure,
  type ConnectionSyncStatusDraft,
  type ProviderSyncConfig,
} from "../event-sync/connection-sync.js";
import { syncKindsFor } from "../event-sync/declared-record-kinds.js";
import { fetchListPage } from "../event-sync/declared-sync-kind.js";
import type { SyncKindContext } from "../event-sync/sync-kind-registry.js";
import {
  DECLARED_RECORD_LIMITS,
  readKindMapping,
  readPropertyValue,
  readText,
  readUsesSources,
  type PropertySource,
  type SyncKindMapping,
} from "../event-sync/sync-mapping.js";
import { resolveRowSyncProvider } from "./capability-nango-sync.js";
import { NOT_FOUND, ownedSyncConnection } from "./connection-intake.js";
import { readConnectionSync } from "../event-sync/sync-state-store.js";

/** The most records one live page holds. */
export const LIVE_PAGE_MAX = 50;
const CACHE_MS = 60_000;
const CACHE_MAX = 100;
const FIELD_CHARS = 300;
/** A record id the person's screen sends back to read its items: never a path. */
const PARENT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

export interface LiveItem {
  id: string;
  title: string;
  url: string | null;
  image: string | null;
  fields: Record<string, string | number | boolean>;
}

export type LiveRecordsOutcome =
  | { ok: true; items: LiveItem[]; nextCursor: string | null }
  | {
      ok: false;
      reason: "failed";
      failure: NonNullable<ConnectionSyncStatusDraft["failure"]>;
    }
  | typeof NOT_FOUND
  | {
      ok: false;
      reason: "unknown_kind" | "not_live" | "paused" | "invalid";
      error: string;
    };

const cache = new Map<string, { at: number; page: LiveRecordsPage }>();
type LiveRecordsPage = { items: LiveItem[]; nextCursor: string | null };

/**
 * The picture addresses the pod listed for each person, by item, for a few
 * minutes and in memory only: the ONLY addresses `source.image` fetches. A
 * page names an item, never an address. Longer than a page's own minute: a
 * picture is asked when it scrolls into view.
 */
const LISTED_IMAGE_MS = 10 * MINUTE_MS;
const LISTED_IMAGE_MAX = 5_000;
const listedImages = new Map<string, { at: number; url: string }>();

interface LiveLevel {
  userId: string;
  connectionId: string;
  provider: string;
  kind: string;
  parentId?: string;
}

const levelKey = (l: LiveLevel, last: string): string =>
  [l.userId, l.connectionId, l.provider, l.kind, l.parentId ?? "", last].join(
    "\u0000"
  );

function noteListedImages(level: LiveLevel, items: readonly LiveItem[]): void {
  const at = Date.now();
  for (const item of items) {
    const key = levelKey(level, item.id);
    listedImages.delete(key);
    if (item.image) listedImages.set(key, { at, url: item.image });
  }
  while (listedImages.size > LISTED_IMAGE_MAX) {
    listedImages.delete(listedImages.keys().next().value as string);
  }
}

/** The picture address the pod just listed for this person's item, or null. */
export function listedImageUrl(level: LiveLevel, id: string): string | null {
  const hit = listedImages.get(levelKey(level, id));
  return hit && Date.now() - hit.at < LISTED_IMAGE_MS ? hit.url : null;
}

/** For tests: forget every cached page and listed picture. */
export function clearLiveRecordsCache(): void {
  cache.clear();
  listedImages.clear();
}

/**
 * The person's OWN connection of `provider` a live read of `kind` uses: one
 * that reads it live and is not paused (their default first, then the newest),
 * else a paused one, else one whose tool does not read it live (its read says
 * why). Null: they have not connected this service.
 */
export async function liveConnectionFor(
  userId: string,
  provider: string,
  kind: string
): Promise<{
  connectionId: string;
  state: "live" | "paused" | "not_live";
} | null> {
  const rows = await db
    .select({ id: secrets.id, capabilityId: secrets.capabilityId })
    .from(secrets)
    .where(and(eq(secrets.userId, userId), isNull(secrets.deletedAt)))
    .orderBy(desc(secrets.isDefault), desc(secrets.createdAt));
  let paused: string | null = null;
  let other: string | null = null;
  for (const row of rows) {
    if (!row.capabilityId) continue;
    const synced = await resolveRowSyncProvider(
      row.capabilityId,
      row.id,
      provider
    );
    if (!synced) continue;
    const live = syncKindsFor(
      synced.provider,
      (synced.tool.metadata ?? {}) as Record<string, unknown>
    ).some((h) => h.kind === kind && h.live);
    if (!live) {
      other ??= row.id;
      continue;
    }
    const records = await readConnectionSync(synced.tool.id, row.id);
    if (records.get(kind)?.state.paused !== true) {
      return { connectionId: row.id, state: "live" };
    }
    paused ??= row.id;
  }
  if (paused) return { connectionId: paused, state: "paused" };
  return other ? { connectionId: other, state: "not_live" } : null;
}

/** An https url, else nothing: a link or a picture is never another scheme. */
function httpsOnly(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function shapeItem(
  raw: unknown,
  record: {
    id: string;
    title: string;
    url?: string;
    image?: string;
    properties: Record<string, PropertySource>;
  }
): LiveItem | null {
  const id = readText(raw, record.id);
  if (!id) return null;
  const fields: LiveItem["fields"] = {};
  for (const [slug, source] of Object.entries(record.properties)) {
    const v = readPropertyValue(raw, source);
    if (typeof v === "string" && v.trim()) {
      fields[slug] = v.trim().slice(0, FIELD_CHARS);
    } else if (typeof v === "number" && Number.isFinite(v)) {
      fields[slug] = v;
    } else if (typeof v === "boolean") {
      fields[slug] = v;
    }
  }
  return {
    id: id.slice(0, DECLARED_RECORD_LIMITS.idChars),
    title: (readText(raw, record.title) ?? "").slice(
      0,
      DECLARED_RECORD_LIMITS.titleChars
    ),
    url: httpsOnly(readText(raw, record.url)),
    image: httpsOnly(readText(raw, record.image)),
    fields,
  };
}

/**
 * One page of a live kind of the caller's connection: the kind's list, or with
 * `parentId` the items of one of its records (`read.items`, one level).
 *
 * The service takes the viewer's user id and checks no session: the caller must
 * have proven a PERSON session (`isPersonSession`), as `connectors.liveRecords`
 * does. A second door (a space's page reading through the frame door) calls it
 * the same way.
 */
export async function readConnectionLive(input: {
  userId: string;
  connectionId: string;
  /** The provider to read, when the caller chose the connection by it. */
  provider?: string;
  kind: string;
  parentId?: string;
  cursor?: string;
}): Promise<LiveRecordsOutcome> {
  const owned = await ownedSyncConnection(
    input.userId,
    input.connectionId,
    input.provider
  );
  if (!owned) return NOT_FOUND;
  const handler = syncKindsFor(owned.provider, owned.metadata).find(
    (h) => h.kind === input.kind
  );
  if (!handler) {
    return {
      ok: false,
      reason: "unknown_kind",
      error: `This connection brings no ${input.kind}`,
    };
  }
  if (!handler.live) {
    return {
      ok: false,
      reason: "not_live",
      error: `${input.kind} is kept in the pod: read it there, not live`,
    };
  }
  if (owned.records.get(input.kind)?.state.paused === true) {
    return {
      ok: false,
      reason: "paused",
      error: "This source is paused: resume it to read it",
    };
  }
  const read = readKindMapping(owned.provider, input.kind, owned.metadata);
  if (
    read.status !== "declared" ||
    read.mapping.form !== "declared" ||
    read.mapping.mode !== "live"
  ) {
    return {
      ok: false,
      reason: "invalid",
      error:
        read.status === "invalid"
          ? read.message
          : `The mapping of ${input.kind} is not a live one`,
    };
  }
  const mapping = read.mapping;
  const items = mapping.read.items;
  if (input.parentId !== undefined && !items) {
    return {
      ok: false,
      reason: "invalid",
      error: `${input.kind} lists no items under a record`,
    };
  }
  if (input.parentId !== undefined && !PARENT_ID.test(input.parentId)) {
    return { ok: false, reason: "invalid", error: "Not a record id" };
  }
  // The level read: the kind's own list, or the items of one record.
  const level: {
    mapping: SyncKindMapping;
    record: Parameters<typeof shapeItem>[1];
  } =
    input.parentId !== undefined && items
      ? {
          mapping: { ...mapping, read: items.read },
          record: items.record,
        }
      : { mapping, record: mapping.record };
  if (
    input.cursor !== undefined &&
    level.mapping.read.pageBy === "offset" &&
    !/^\d{1,15}$/.test(input.cursor)
  ) {
    return { ok: false, reason: "invalid", error: "Not a page cursor" };
  }

  const listed: LiveLevel = {
    userId: input.userId,
    connectionId: input.connectionId,
    provider: owned.provider,
    kind: input.kind,
    ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
  };
  const key = levelKey(listed, input.cursor ?? "");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    noteListedImages(listed, hit.page.items);
    return { ok: true, ...hit.page };
  }

  const sync = owned.metadata.sync as ProviderSyncConfig | undefined;
  const kindConfig = resolveKindConfig(handler, sync);
  const ctx: SyncKindContext = {
    provider: owned.provider,
    kind: input.kind,
    owner: input.userId,
    workspaceId: owned.tool.workspaceId ?? null,
    connectionId: owned.connectionId,
    kindConfig,
    toolId: owned.tool.id,
    toolMetadata: owned.metadata,
    connectionSync: owned.records.get(input.kind),
  };
  const now = Date.now();
  const span = kindConfig.windowDays * DAY_MS;
  try {
    const page = await fetchListPage(
      ctx,
      {
        mode: "initial",
        since: null,
        windowStart: new Date(now - span).toISOString(),
        windowEnd: new Date(now + span).toISOString(),
        pageToken: input.cursor ?? null,
        pageSize: LIVE_PAGE_MAX,
      },
      level.mapping,
      input.parentId
    );
    const shaped: LiveRecordsPage = {
      items: page.items
        .map((raw) => shapeItem(raw, level.record))
        .filter((i): i is LiveItem => i !== null),
      nextCursor: page.nextPageToken,
    };
    if (cache.size >= CACHE_MAX) {
      cache.delete(cache.keys().next().value as string);
    }
    cache.set(key, { at: Date.now(), page: shaped });
    noteListedImages(listed, shaped.items);
    return { ok: true, ...shaped };
  } catch (err) {
    // A cursor a source-paged read cannot parse is the caller's, not a failure.
    if (err instanceof SyntaxError && readUsesSources(level.mapping.read)) {
      return { ok: false, reason: "invalid", error: "Not a page cursor" };
    }
    // The classified failure (its remedy, retry time, setup link), never the
    // raw message (it may quote the service's content). Not retried here:
    // a rate limit waits for the person's next read.
    return {
      ok: false,
      reason: "failed",
      failure: statusFailure(classifyKindFailure(err).failure),
    };
  }
}

/**
 * The kinds of a pending import (`data.connectionSync`) that are read live now.
 * A source switched from keep to live after its first import was filed must not
 * copy that import if it is approved later: the approval refuses it
 * (`assertImportNotLive`) and the person rejects it. A connection that is gone
 * has none. A failed lookup throws.
 */
export async function liveKindsOfImport(
  proposalData: unknown
): Promise<string[]> {
  const sync = (proposalData as { connectionSync?: unknown } | null)
    ?.connectionSync as { connectionId?: unknown; kinds?: unknown } | undefined;
  if (
    !sync ||
    // An id that is no uuid names no stored connection, so no live one.
    !isUuid(sync.connectionId) ||
    !Array.isArray(sync.kinds)
  ) {
    return [];
  }
  const [row] = await db
    .select({ id: secrets.id, capabilityId: secrets.capabilityId })
    .from(secrets)
    .where(eq(secrets.id, sync.connectionId))
    .limit(1);
  if (!row?.capabilityId) return [];
  const synced = await resolveRowSyncProvider(row.capabilityId, row.id);
  if (!synced) return [];
  const kinds = new Set(sync.kinds.filter((k) => typeof k === "string"));
  return syncKindsFor(
    synced.provider,
    (synced.tool.metadata ?? {}) as Record<string, unknown>
  )
    .filter((h) => h.live && kinds.has(h.kind))
    .map((h) => h.kind);
}
