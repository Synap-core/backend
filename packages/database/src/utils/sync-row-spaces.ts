/**
 * The space of rows that already exist on this pod, read ONCE per batch, for
 * the sync receive screen (sync-replica-scope.ts `screenForPeer`, finding
 * eb7f77eb). A peer's update or delete touches the row it names, whatever
 * space the peer claims, so that row's own space is checked too.
 *
 * One `IN (...)` read per kind and batch, never one per row. Only called for a
 * scoped peer: a whole-pod peer is admitted without any read.
 */
import { inArray, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { isUuid } from "@synap-core/types/property-render";
import { db } from "../client-pg.js";
import { entities } from "../schema/entities.js";
import { views } from "../schema/views.js";
import { documents } from "../schema/documents.js";
import { relations } from "../schema/relations.js";
import { profiles } from "../schema/profiles.js";
import { workspaces, workspaceMembers } from "../schema/workspaces.js";
import { channels } from "../schema/channels.js";
import { messages } from "../schema/messages.js";
import { automations, automationRuns } from "../schema/automations.js";
import { intelligenceCommands } from "../schema/intelligence-commands.js";
import { intelligenceServices } from "../schema/intelligence-services.js";
import { proposals } from "../schema/proposals.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { widgetDefinitions } from "../schema/widget-definitions.js";
import { propertyDefs } from "../schema/property-defs.js";
import { screenForPeer, type PeerScopeRefusal } from "./sync-replica-scope.js";
import { parseEventType, type SyncEvent } from "./sync-materializer.js";

/** Every kind of row a sync peer can write, by its replication name. */
export const SYNC_ROW_KINDS = [
  // event lane (`<subject>.<action>.completed`)
  "entity",
  "view",
  "document",
  "relation",
  "profile",
  // supplementary tables
  "workspaces",
  "workspace_members",
  "channels",
  "messages",
  "automations",
  "automation_runs",
  "intelligence_services",
  "intelligence_commands",
  "proposals",
  "focus_sessions",
  "widget_definitions",
  "property_defs",
] as const;
export type SyncRowKind = (typeof SYNC_ROW_KINDS)[number];

/** Ids that can name a row here (every synced table keys on a uuid). */
export function isRowId(id: unknown): id is string {
  return isUuid(id);
}

/** id → the row's space (null = a row in no space), for the rows that exist. */
export type RowSpaces = Map<string, string | null>;

/** A synced table keyed on `id` with its own `workspace_id` column. */
type SpacedTable = PgTable & { id: AnyPgColumn; workspaceId: AnyPgColumn };

async function idWorkspace(
  table: SpacedTable,
  ids: string[]
): Promise<RowSpaces> {
  const rows = (await db
    .select({ id: table.id, workspaceId: table.workspaceId })
    .from(table)
    .where(inArray(table.id, ids))) as Array<{
    id: unknown;
    workspaceId: unknown;
  }>;
  return new Map(
    rows.map((r) => [
      String(r.id),
      r.workspaceId == null ? null : String(r.workspaceId),
    ])
  );
}

/**
 * The space of each EXISTING row of `kind` among `ids` (ids that are not
 * uuids are skipped: they name no row here). A row that does not exist is
 * absent from the map.
 */
export async function readRowSpaces(
  kind: SyncRowKind,
  ids: readonly string[]
): Promise<RowSpaces> {
  const wanted = [...new Set(ids.filter(isRowId))];
  if (wanted.length === 0) return new Map();
  switch (kind) {
    case "entity":
      return idWorkspace(entities, wanted);
    case "view":
      return idWorkspace(views, wanted);
    case "document":
      return idWorkspace(documents, wanted);
    case "relation":
      return idWorkspace(relations, wanted);
    case "profile":
      return idWorkspace(profiles, wanted);
    case "workspace_members":
      return idWorkspace(workspaceMembers, wanted);
    case "channels":
      return idWorkspace(channels, wanted);
    case "automations":
      return idWorkspace(automations, wanted);
    case "automation_runs":
      return idWorkspace(automationRuns, wanted);
    case "intelligence_commands":
      return idWorkspace(intelligenceCommands, wanted);
    case "widget_definitions":
      return idWorkspace(widgetDefinitions, wanted);
    case "property_defs":
      return idWorkspace(propertyDefs, wanted);
    case "workspaces": {
      // A space IS its own space.
      const rows = await db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(inArray(workspaces.id, wanted));
      return new Map(rows.map((r) => [r.id, r.id]));
    }
    case "messages": {
      // A message lives in its channel's space.
      const rows = await db
        .select({ id: messages.id, workspaceId: channels.workspaceId })
        .from(messages)
        .leftJoin(channels, sql`${channels.id} = ${messages.channelId}`)
        .where(inArray(messages.id, wanted));
      return new Map(rows.map((r) => [r.id, r.workspaceId ?? null]));
    }
    case "proposals":
      return idWorkspace(proposals, wanted);
    case "focus_sessions":
      return idWorkspace(focusSessions, wanted);
    case "intelligence_services": {
      // Pod-wide registrations: no space.
      const rows = await db
        .select({ id: intelligenceServices.id })
        .from(intelligenceServices)
        .where(inArray(intelligenceServices.id, wanted));
      return new Map(rows.map((r) => [r.id, null]));
    }
  }
}

const EVENT_ROW_KINDS = new Set<SyncRowKind>([
  "entity",
  "view",
  "document",
  "relation",
  "profile",
]);

type Screened<T> = { admitted: T[]; refused: PeerScopeRefusal[] };

const isScoped = (
  scope: readonly string[] | null
): scope is readonly string[] => !!scope && scope.length > 0;

/** The space a peer's payload claims, when it names one (`null` = no space). */
function claimedSpace(
  payload: Record<string, unknown>,
  key = "workspaceId"
): string | null | undefined {
  if (!(key in payload)) return undefined;
  const v = payload[key];
  return v == null ? null : String(v);
}

function spacesTouched(
  claimed: string | null | undefined,
  ...existing: Array<string | null | undefined>
): Array<string | null> {
  const out: Array<string | null> = [];
  if (claimed !== undefined) out.push(claimed);
  for (const e of existing) if (e !== undefined) out.push(e);
  return out;
}

/** What the event screen reads of an event: a received one or a local row. */
type ScreenedEvent = Pick<SyncEvent, "id" | "type" | "subjectId" | "data">;

/**
 * The events a scoped peer may exchange with this pod, BOTH ways (founder,
 * 9 Dec 2026: one rule both ways). An event touches the space its data claims,
 * the space of the row it names here (an update or delete changes THAT row,
 * whatever the event claims) and, for a relation, the spaces of the two
 * entities it joins.
 *   - receive (`/receive`): refused events are neither materialized nor stored;
 *   - send (`/pull`, the push worker, the realtime push): refused events are
 *     not shipped, so a scoped peer never gets a space-less (pod-wide,
 *     personal) row or a row of a space it was not granted.
 */
export async function screenSyncEventsForPeer<E extends ScreenedEvent>(
  events: readonly E[],
  peerWorkspaceIds: readonly string[] | null
): Promise<Screened<E>> {
  if (!isScoped(peerWorkspaceIds))
    return { admitted: [...events], refused: [] };
  const idsByKind = new Map<SyncRowKind, string[]>();
  const want = (kind: SyncRowKind, id: unknown) => {
    if (!isRowId(id)) return;
    const list = idsByKind.get(kind) ?? [];
    list.push(id);
    idsByKind.set(kind, list);
  };
  for (const e of events) {
    const subject = parseEventType(e.type)?.subject as SyncRowKind | undefined;
    if (subject && EVENT_ROW_KINDS.has(subject)) want(subject, e.subjectId);
    if (subject === "relation") {
      const d = (e.data ?? {}) as Record<string, unknown>;
      want("entity", d.sourceEntityId);
      want("entity", d.targetEntityId);
    }
  }
  const spaces = new Map<SyncRowKind, RowSpaces>(
    await Promise.all(
      [...idsByKind].map(
        async ([kind, ids]) => [kind, await readRowSpaces(kind, ids)] as const
      )
    )
  );
  const spaceOf = (kind: SyncRowKind, id: unknown) =>
    isRowId(id) && spaces.get(kind)?.has(id)
      ? (spaces.get(kind)!.get(id) ?? null)
      : undefined;
  return screenForPeer(events, peerWorkspaceIds, (e) => {
    const data = (e.data ?? {}) as Record<string, unknown>;
    const subject = parseEventType(e.type)?.subject as SyncRowKind | undefined;
    const known = subject && EVENT_ROW_KINDS.has(subject) ? subject : null;
    return {
      id: e.id,
      spaces: spacesTouched(
        claimedSpace(data),
        known ? spaceOf(known, e.subjectId) : undefined,
        known === "relation"
          ? spaceOf("entity", data.sourceEntityId)
          : undefined,
        known === "relation"
          ? spaceOf("entity", data.targetEntityId)
          : undefined
      ),
    };
  });
}

/**
 * The rows of `table` a scoped peer may exchange, BOTH ways: the rows it may
 * upsert here (`/receive-supplementary`) and the rows the supplementary push
 * ships to it. A row
 * touches the space it claims (a space row IS its space; a message claims its
 * channel's space; an intelligence service is pod-wide) and the space of the
 * row with the same id here, which the upsert would overwrite.
 */
export async function screenSupplementaryRowsForPeer(
  table: SyncRowKind,
  rows: readonly Record<string, unknown>[],
  peerWorkspaceIds: readonly string[] | null
): Promise<Screened<Record<string, unknown>>> {
  if (!isScoped(peerWorkspaceIds)) return { admitted: [...rows], refused: [] };
  const [existing, channelSpaces] = await Promise.all([
    readRowSpaces(
      table,
      rows.map((r) => r.id as string)
    ),
    table === "messages"
      ? readRowSpaces(
          "channels",
          rows.map((r) => r.channelId as string)
        )
      : Promise.resolve<RowSpaces>(new Map()),
  ]);
  const claimed = (row: Record<string, unknown>): string | null | undefined => {
    switch (table) {
      case "workspaces":
        return isRowId(row.id) ? row.id : null;
      case "intelligence_services":
        return null;
      case "messages":
        return isRowId(row.channelId) && channelSpaces.has(row.channelId)
          ? (channelSpaces.get(row.channelId) ?? null)
          : undefined;
      default:
        return claimedSpace(row);
    }
  };
  return screenForPeer(rows, peerWorkspaceIds, (row) => ({
    id: String(row.id ?? ""),
    spaces: spacesTouched(
      claimed(row),
      isRowId(row.id) && existing.has(row.id)
        ? (existing.get(row.id) ?? null)
        : undefined
    ),
  }));
}
