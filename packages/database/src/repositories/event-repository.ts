/**
 * Event Repository - Event Sourcing Abstraction
 *
 * Phase 1: Event Store Foundation
 *
 * This repository is the single point of entry for all events.
 * It validates events against the SynapEvent v1 schema before insertion.
 *
 * Features:
 * - Schema validation at insertion (Zod)
 * - Append events with optimistic locking
 * - Event replay (get aggregate stream)
 * - User event streams
 * - Correlation tracking
 * - Row-Level Security integration
 * - Event hooks for real-time broadcasting
 */

import type postgres from "postgres";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { SynapEventSchema, type SynapEvent } from "@synap-core/core";
import { reportedModelColumns } from "../utils/request-write-context.js";
import { getTableName } from "drizzle-orm";
import { DAY_MS } from "@synap-core/types/time";
import {
  EVENTS_EPOCH,
  OWN_READER_EVENT_TYPES,
  readEvents,
  type EventsRead,
} from "../events/read-events.js";

/**
 * Event Hook Callback Type
 *
 * Functions that want to be notified when events are appended
 * can register a hook using EventRepository.addEventHook()
 */
export type EventHook = (event: EventRecord) => void | Promise<void>;

// ============================================================================
// LEGACY TYPES (for backward compatibility during migration)
// ============================================================================

export type subjectType = string;
// export enum subjectType {
//   ENTITY = "entity",
//   RELATION = "relation",
//   USER = "user",
//   SYSTEM = "system",
// }

export enum EventSource {
  API = "api",
  AUTOMATION = "automation",
  SYNC = "sync",
  MIGRATION = "migration",
  SYSTEM = "system",
}

/**
 * EventRecord - Database representation of an event
 *
 * This is the format returned from the database.
 * It maps directly to the events table structure.
 */
export interface EventRecord {
  id: string;
  timestamp: Date;
  subjectId: string;
  subjectType: string;
  eventType: string;
  userId: string;
  data: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  version: number;
  causationId?: string;
  correlationId?: string;
  source: string;

  // ── Agent-run observability telemetry (0131) ──────────────────────────────
  // Populated from the events table's real columns. Undefined for events that
  // do not carry telemetry (the vast majority). cost is null when the provider
  // reported no price.
  isAgent?: boolean;
  agentUserId?: string;
  agentType?: string;
  model?: string;
  provider?: string;
  costUsd?: number | null;
  tokensIn?: number;
  tokensOut?: number;
  tokensTotal?: number;
  latencyMs?: number;
  toolCount?: number;
  runStatus?: string;
  finishReason?: string;

  // ── Workspace context (0223) ────────────────────────────────────────────────
  // Populated from the events table's real `workspace_id` column. Undefined for
  // pod-wide / hydration events and for rows written before the column existed.
  workspaceId?: string;

  // ── Governance linkage (0231) ───────────────────────────────────────────────
  // The proposal an AGENT write went through (auto-approved OR pending→approved).
  // Undefined when the write executed with no proposal — an "ungoverned AI write"
  // is `isAgent && proposalId == null` on the `.completed` event.
  proposalId?: string;

  // ── Temporal spine (0241) ───────────────────────────────────────────────────
  // The focus session this write belongs to. Undefined for a write that
  // happened outside any session and for rows written before the column existed.
  sessionId?: string;

  // ── App attribution (0310) ──────────────────────────────────────────────────
  // The APPLICATION (`app_<uuid>` public_id) whose key produced this write,
  // recorded beside `userId` (the connecting human). Undefined for a bare/human
  // write and for rows written before the column existed.
  appId?: string;

  // ── Daily-ceiling bookkeeping exemption (0365) ──────────────────────────────
  // TRUE when this agent write is its bookkeeping of its OWN session (proven by
  // the writer through `isOwnSessionBookkeeping`); the daily write count skips
  // it. Undefined (stored NULL) on every other event: counted.
  ceilingExempt?: boolean;

  // ── Keyset position (a `searchEvents({ lean: true })` read only) ────────────
  // The row's timestamp at MICROSECOND precision, as UTC ISO text: what a
  // keyset cursor carries, since `timestamp` (a JS Date) keeps milliseconds
  // and two rows of one millisecond would otherwise be skipped or repeated.
  cursorAt?: string;
}

// ============================================================================
// EVENT REPOSITORY
// ============================================================================

/**
 * When `events.proposal_id` began recording (migration 0231). Rows older than
 * this carry NULL because the COLUMN did not exist, not because the write was
 * ungoverned — so the "ungoverned AI write" read floors here and states that
 * scope rather than indicting unmeasured history. Move this ONLY if the column
 * is ever re-instrumented; never widen it to claim coverage we do not have.
 */
export const UNGOVERNED_INSTRUMENTATION_EPOCH = new Date(
  "2026-08-05T00:00:00.000Z"
);

const visibilityDialect = new PgDialect();

/**
 * The read door's source and window for a RAW SQL read: the table to select
 * FROM, and the window's predicate as text whose `$n` placeholders start at
 * `firstParam` (its values come back in `params`, in order). The columns are
 * written bare, so the text works against an aliased or a plain `FROM`. A
 * raw reader names no `events` table itself; it takes both from here.
 */
function doorRead(
  read: EventsRead,
  firstParam: number
): { from: string; where: string; params: unknown[] } {
  const door = readEvents(read, (ev) => ({
    from: getTableName(ev.from),
    where: ev.where,
  }));
  // A window from the epoch with no end and no selector cuts nothing: no
  // predicate (and no parameter) rather than `timestamp >= 1970-01-01`.
  if (!read.until && !read.types && !read.streams && +read.since === 0) {
    return { from: door.from, where: "true", params: [] };
  }
  const compiled = visibilityDialect.sqlToQuery(door.where);
  return {
    from: door.from,
    where: compiled.sql
      .split('"events".')
      .join("")
      .replace(/\$(\d+)/g, (_m, n: string) => `$${Number(n) + firstParam - 1}`),
    params: [...compiled.params],
  };
}

/**
 * A SET of things and sessions an events read is narrowed to, resolved by the
 * caller ONCE (a project's filed records and its sessions, `events.window`
 * `projectId`): an event belongs to it when its subject is one of
 * `subjectIds` (of one of `subjectTypes`), or it was recorded inside one of
 * `sessionIds`, or it is about one of them (subject `focus_session`). Each list is bound as ONE array parameter into a MATERIALIZED
 * CTE, so it is read once per query whatever its size; the caller bounds the
 * lists ({@link EVENTS_SCOPE_MAX_IDS}).
 */
export interface EventsScope {
  subjectIds: readonly string[];
  subjectTypes: readonly string[];
  sessionIds: readonly string[];
}

/** The most ids one scope list may carry (a caller cuts and says so). */
export const EVENTS_SCOPE_MAX_IDS = 2000;

/**
 * Whether an identity narrows a `searchEvents` read: then its rows are found
 * through that identity's index, and the page keeps its full
 * `(timestamp, id)` order (see `orderByTimestampOnly`).
 */
export function narrowedRead(filters: {
  subjectId?: string;
  subjectIds?: readonly string[];
  scope?: EventsScope;
  sessionId?: string;
  userId?: string;
  correlationId?: string;
  appId?: string;
  agentUserId?: string;
  dataEquals?: unknown;
  ungoverned?: boolean;
}): boolean {
  return Boolean(
    filters.subjectId ||
    filters.subjectIds?.length ||
    filters.scope ||
    filters.sessionId ||
    filters.userId ||
    filters.correlationId ||
    filters.appId ||
    filters.agentUserId ||
    filters.dataEquals ||
    filters.ungoverned
  );
}

/**
 * The columns of a LEAN `searchEvents` read: never `data` or `metadata` (a
 * payload can be kilobytes; a list never ships it), plus `cursor_at`, the
 * row's timestamp at microsecond precision for a keyset cursor.
 */
const LEAN_EVENT_COLUMNS =
  "id, timestamp, type, subject_type, subject_id, user_id, source, " +
  "is_agent, agent_user_id, workspace_id, session_id, " +
  `to_char(timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`;

/**
 * The keys `searchEvents({ dataEquals })` may read from `data`: a plain
 * identifier. The key is also sent as a bound parameter; the pattern refuses
 * anything else before a query is built.
 */
const DATA_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * Open a raw `events` WHERE with a caller-supplied VISIBILITY floor.
 *
 * The floor is a Drizzle predicate built by the access layer (the `events`
 * VisibilityRule, `eventVisibleWhere` in `@synap/api`), so this repository
 * never re-derives who may see what. It is compiled FIRST, so its `$1..$n`
 * placeholders stay valid and every filter after it numbers from `n + 1`.
 */
/**
 * The slug a JSONB record names, in SQL: its `profileSlug`, else
 * `profile_slug`, else `type` (JSON null counts as absent), when that is a
 * string; else the same on its `entity`. The SQL twin of the chart door's
 * `recordProfileSlug` (`routers/events.ts`).
 */
function profileSlugOfSql(column: "data" | "metadata"): string {
  const pick = (o: string) =>
    `COALESCE(NULLIF(${o}->'profileSlug', 'null'::jsonb), NULLIF(${o}->'profile_slug', 'null'::jsonb), NULLIF(${o}->'type', 'null'::jsonb))`;
  const direct = pick(column);
  const nested = pick(`(${column}->'entity')`);
  return `(CASE WHEN jsonb_typeof(${direct}) = 'string' THEN ${direct} #>> '{}' WHEN jsonb_typeof(${nested}) = 'string' THEN ${nested} #>> '{}' END)`;
}

const isOwnReaderEvent = (type: string) =>
  (OWN_READER_EVENT_TYPES as readonly string[]).includes(type);

/** The records with a reader of their own ({@link OWN_READER_EVENT_TYPES}). */
const NOT_FOR_OTHERS = `type NOT IN (${OWN_READER_EVENT_TYPES.map((t) => `'${t}'`).join(", ")})`;

function openEventsWhere(
  select: string,
  visibleWhere: SQL | undefined
): { query: string; params: unknown[]; paramIndex: number } {
  if (!visibleWhere) {
    return {
      query: `${select} WHERE ${NOT_FOR_OTHERS}`,
      params: [],
      paramIndex: 1,
    };
  }
  const compiled = visibilityDialect.sqlToQuery(visibleWhere);
  return {
    query: `${select} WHERE ${NOT_FOR_OTHERS} AND (${compiled.sql})`,
    params: [...compiled.params],
    paramIndex: compiled.params.length + 1,
  };
}

export class EventRepository {
  private eventHooks: EventHook[] = [];

  // Accept postgres.js Sql instance
  constructor(private sql: ReturnType<typeof postgres>) {}

  /**
   * Query wrapper for postgres.js
   * Converts .query(sqlString, params[]) to postgres.js template literal format
   * This maintains compatibility with existing query code
   */
  private async query(
    sqlString: string,
    params?: any[]
  ): Promise<{ rows: any[] }> {
    // Convert to safe postgres.js query
    const rows = await this.sql.unsafe(sqlString, params || []);
    return { rows };
  }

  /**
   * Add an event hook
   *
   * Hooks are called after an event is successfully appended to the store.
   * Useful for real-time broadcasting, analytics, etc.
   *
   * @param hook - Callback function to be called on each event
   */
  addEventHook(hook: EventHook): void {
    this.eventHooks.push(hook);
  }

  /**
   * Remove an event hook
   *
   * @param hook - The hook function to remove
   */
  removeEventHook(hook: EventHook): void {
    this.eventHooks = this.eventHooks.filter((h) => h !== hook);
  }

  /**
   * Notify all event hooks
   *
   * @param event - The event record to broadcast
   */
  private async notifyHooks(event: EventRecord): Promise<void> {
    // Fire all hooks in parallel
    await Promise.allSettled(
      this.eventHooks.map((hook) => Promise.resolve(hook(event)))
    );
  }

  /**
   * Get event by ID
   */
  async findById(id: string): Promise<EventRecord | null> {
    /* read-guard: a lookup by id alone; its callers (the event stream relay, a subscription's source) hold the id and no instant to bound it by. */
    const door = doorRead({ since: EVENTS_EPOCH }, 2);
    const result = await this.query(
      `
      SELECT * FROM ${door.from}
      WHERE id = $1
      AND ${NOT_FOR_OTHERS}
      AND ${door.where}
    `,
      [id, ...door.params]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return this.mapRow(result.rows[0]);
  }

  /**
   * Append event to stream
   *
   * Phase 1: This is the single validation point for all events.
   * Events are validated against SynapEvent v1 schema before insertion.
   *
   * Includes optimistic concurrency check for aggregates.
   *
   * @param event - SynapEvent to append (validated against schema)
   * @returns EventRecord (database representation)
   * @throws Error if event is invalid or version conflict detected
   */
  async append(event: SynapEvent): Promise<EventRecord> {
    // PHASE 1: Validate event against SynapEvent schema
    // This is the single point of validation - all events must pass this check
    const validated = SynapEventSchema.parse(event);

    // Map SynapEvent to database structure
    // Use provided subjectType or infer from event type pattern
    const subjectType =
      validated.subjectType || this.infersubjectType(validated.type);

    // Store version and requestId in metadata
    const metadata = {
      version: validated.version,
      requestId: validated.requestId,
    };
    // 0389: the model and provider the request's client reported, unless the
    // event carries its own pair (a Hub agent run, a metered capability run).
    const run = reportedModelColumns(validated);

    try {
      const result = await this.query(
        `
        INSERT INTO events (
          id,
          subject_id,
          subject_type,
          type,
          user_id,
          data,
          metadata,
          source,
          correlation_id,
          timestamp,
          is_agent,
          agent_user_id,
          agent_type,
          model,
          provider,
          cost_usd,
          tokens_in,
          tokens_out,
          tokens_total,
          latency_ms,
          tool_count,
          run_status,
          finish_reason,
          workspace_id,
          proposal_id,
          session_id,
          app_id,
          ceiling_exempt
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
          $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25,
          $26, $27, $28
        )
        RETURNING *
      `,
        [
          validated.id,
          validated.subjectId || validated.id, // Use event ID as subject if not provided
          subjectType,
          validated.type,
          validated.userId,
          JSON.stringify(validated.data),
          JSON.stringify(metadata),
          validated.source,
          validated.correlationId || null,
          validated.timestamp instanceof Date
            ? validated.timestamp.toISOString()
            : validated.timestamp,
          // Agent-run observability telemetry (nullable; absent on most events)
          validated.isAgent ?? null,
          validated.agentUserId ?? null,
          validated.agentType ?? null,
          run.model,
          run.provider,
          validated.costUsd ?? null,
          validated.tokensIn ?? null,
          validated.tokensOut ?? null,
          validated.tokensTotal ?? null,
          validated.latencyMs ?? null,
          validated.toolCount ?? null,
          validated.runStatus ?? null,
          validated.finishReason ?? null,
          // Workspace context as a real column (0223). Nullable for pod-wide /
          // hydration events. Still folded into `data` by the writer for
          // back-compat, so readers COALESCE the two.
          validated.workspaceId ?? null,
          // Governance linkage (0231). The proposal an agent write went through;
          // null for a direct/ungoverned write or any human write.
          validated.proposalId ?? null,
          // Temporal spine (0241). The focus session that produced this write;
          // null when it happened outside any session.
          validated.sessionId ?? null,
          // App attribution (0310). The application whose key produced this
          // write; null for a bare/human write (and on rows written before the
          // column existed — the schema field is optional and coerced here).
          validated.appId ?? null,
          // Daily-ceiling bookkeeping exemption (0365): TRUE only for an agent's
          // own-session bookkeeping; NULL otherwise (counted).
          validated.ceilingExempt ? true : null,
        ]
      );

      const eventRecord = this.mapRow(result.rows[0]);

      // Notify hooks (real-time broadcasting, etc.)
      // Fire and forget - don't block the response
      // A record with a reader of its own is nobody else's: no hook hears it.
      if (!isOwnReaderEvent(eventRecord.eventType)) {
        this.notifyHooks(eventRecord).catch((err) => {
          // Log but don't throw - hooks failing shouldn't break event storage
          console.error("Event hook error:", err);
        });
      }

      return eventRecord;
    } catch (error) {
      // Detailed error logging for debugging
      // Cast to any to access all possible error properties
      const err = error as Error & {
        code?: string;
        detail?: string;
        constraint?: string;
        table?: string;
        severity?: string;
        hint?: string;
        where?: string;
        schema?: string;
        column?: string;
      };
      console.error("❌ Event append failed:", {
        eventId: validated.id,
        eventType: validated.type,
        userId: validated.userId,
        subjectId: validated.subjectId,
        error: {
          name: err?.name || "Unknown",
          message: err?.message || "No message",
          code: err?.code,
          detail: err?.detail,
          hint: err?.hint,
          where: err?.where,
          schema: err?.schema,
          table: err?.table,
          column: err?.column,
          constraint: err?.constraint,
          stack: err?.stack?.split("\n").slice(0, 5).join("\n"),
        },
      });

      // CRITICAL FIX: Throw proper Error object, not ErrorEvent
      const errorMessage =
        error instanceof Error
          ? error.message
          : err?.detail || err?.message || "Failed to append event to store";

      // The driver error rides as `cause`, so a caller can still tell a
      // unique violation (`isUniqueViolation` walks the cause chain): the
      // outboxes' dispatchers adopt a row an earlier attempt, or the door,
      // already wrote under the same id.
      throw new Error(`Failed to append event: ${errorMessage}`, {
        cause: error,
      });
    }
  }

  /**
   * Infer aggregate type from event type
   *
   * Examples:
   * - 'note.creation.requested' -> 'entity'
   * - 'task.completed' -> 'entity'
   * - 'user.created' -> 'user'
   */
  private infersubjectType(eventType: string): string {
    if (
      eventType.startsWith("note.") ||
      eventType.startsWith("task.") ||
      eventType.startsWith("entity.")
    ) {
      return "entity";
    }
    if (eventType.startsWith("relation.")) {
      return "relation";
    }
    if (eventType.startsWith("user.")) {
      return "user";
    }
    return "system";
  }

  /**
   * Append multiple events in a batch (atomic)
   *
   * Phase 1: Validates all events before batch insert
   */
  async appendBatch(events: SynapEvent[]): Promise<EventRecord[]> {
    if (events.length === 0) {
      return [];
    }

    // Validate all events first
    const validated = events.map((event) => SynapEventSchema.parse(event));

    // Build values for batch insert
    const values: unknown[] = [];
    const valuePlaceholders: string[] = [];

    validated.forEach((event, index) => {
      const baseIndex = index * 10;
      valuePlaceholders.push(
        `($${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4}, ` +
          `$${baseIndex + 5}, $${baseIndex + 6}, $${baseIndex + 7}, $${baseIndex + 8}, ` +
          `$${baseIndex + 9}, $${baseIndex + 10})`
      );

      const subjectType =
        event.subjectType || this.infersubjectType(event.type);
      const metadata = {
        version: event.version,
        requestId: event.requestId,
      };

      values.push(
        event.id,
        event.subjectId || event.id,
        subjectType,
        event.type,
        event.userId,
        JSON.stringify(event.data),
        JSON.stringify(metadata),
        event.source,
        event.correlationId || null,
        event.timestamp
      );
    });

    const result = await this.query(
      `
      INSERT INTO events (
        id, subject_id, subject_type, type, user_id, data,
        metadata, source, correlation_id, timestamp
      ) VALUES ${valuePlaceholders.join(", ")}
      RETURNING *
    `,
      values
    );

    return result.rows.map((row) => this.mapRow(row));
  }

  /**
   * Get events by correlation ID (workflow tracking).
   *
   * SECURITY: `correlation_id` is NOT unique per user — a single correlation id
   * can appear across multiple tenants' events. Callers MUST pass `userId` to
   * clamp the result to the owner's events; otherwise another user's events
   * (and their subjects/actors) leak into the result. The param is required.
   */
  async getCorrelatedEvents(
    correlationId: string,
    userId: string
  ): Promise<EventRecord[]> {
    // Select only the columns mapRow consumes (not SELECT * over a wide
    // JSONB-heavy hypertable) and cap the result so a pathological correlation
    // fan-out can't materialize an unbounded set.
    /* read-guard: its callers (the event trace, a subscription's chain) hold the anchor event, not yet passed here; until they hand its instant over this reads the whole log of the correlation. */
    const door = doorRead({ since: EVENTS_EPOCH }, 3);
    const result = await this.query(
      `
      SELECT id, timestamp, subject_id, subject_type, type, user_id,
             data, metadata, source, correlation_id,
             is_agent, agent_user_id, agent_type, model, provider, cost_usd,
             tokens_in, tokens_out, tokens_total, latency_ms, tool_count,
             run_status, finish_reason, workspace_id
      FROM ${door.from}
      WHERE correlation_id = $1
      AND user_id = $2
      AND ${door.where}
      ORDER BY timestamp ASC
      LIMIT 1000
    `,
      [correlationId, userId, ...door.params]
    );

    return result.rows.map((row) => this.mapRow(row));
  }

  /**
   * Batch-load correlated events for MANY correlation ids in a single query.
   *
   * Replaces the N+1 pattern of calling getCorrelatedEvents() once per row
   * (which exhausted the connection pool on a page of proposals). Loads every
   * correlated event for the page in ONE `correlation_id = ANY($1)` round-trip,
   * then the caller groups in memory.
   *
   * SECURITY: same tenancy clamp as getCorrelatedEvents — events are restricted
   * to `userId` so another tenant's events sharing a correlation id never leak.
   *
   * TIME BOUND (finding cb8a0090): `since` is required and is a constant
   * lower bound on `timestamp`, so the hypertable plans and scans only the
   * chunks from `since` on, never every chunk since the pod began (unbounded,
   * this read cost 447 ms a call, 0.71% of database time, 7-14 Dec 2026). A
   * caller passes the earliest moment a correlated event of its rows can be
   * recorded (proposals display: an hour before its page's earliest
   * proposal, `CORRELATED_EVENT_LEAD_MS`).
   *
   * @param correlationIds - de-duplicated correlation ids for the page
   * @param userId - owner clamp (required)
   * @param since - constant lower time bound (inclusive)
   * @param limit - hard cap on rows returned across ALL ids (defense against a
   *   pathological correlation fan-out); default 2000 covers normal pages.
   * @returns flat list of EventRecord ordered by timestamp ASC; caller groups
   *   by correlationId.
   */
  async getCorrelatedEventsBatch(
    correlationIds: string[],
    userId: string,
    since: Date,
    limit: number = 2000
  ): Promise<EventRecord[]> {
    if (correlationIds.length === 0) {
      return [];
    }

    // Select only the columns mapRow needs (avoids SELECT * over a wide,
    // JSONB-heavy hypertable). correlation_id is uuid[]; postgres.js casts the
    // string[] param via ::uuid[] so non-uuid ids are rejected loudly rather
    // than silently mismatching.
    const door = doorRead({ since }, 4);
    const result = await this.query(
      `
      SELECT id, timestamp, subject_id, subject_type, type, user_id,
             data, metadata, source, correlation_id,
             is_agent, agent_user_id, agent_type, model, provider, cost_usd,
             tokens_in, tokens_out, tokens_total, latency_ms, tool_count,
             run_status, finish_reason, workspace_id
      FROM ${door.from}
      WHERE correlation_id = ANY($1::uuid[])
      AND user_id = $2
      AND ${door.where}
      ORDER BY timestamp ASC
      LIMIT $3
    `,
      [correlationIds, userId, limit, ...door.params]
    );

    return result.rows.map((row) => this.mapRow(row));
  }

  /**
   * Search events with filters and pagination
   */
  async searchEvents(
    filters: {
      userId?: string;
      eventType?: string;
      subjectType?: subjectType;
      subjectTypes?: string[];
      subjectId?: string;
      /**
       * Filter to events whose subject is in a SET (e.g. a campaign's member
       * entities). Unioned with `subjectId` — see the WHERE-clause build below.
       */
      subjectIds?: string[];
      correlationId?: string;
      workspaceId?: string;
      fromDate?: Date;
      toDate?: Date;
      /**
       * EXCLUSIVE upper bound (`timestamp < toDateExclusive`), for a window
       * `[from, to)`: consecutive windows tile, no row is read twice.
       * `toDate` stays the inclusive bound its readers already use.
       */
      toDateExclusive?: Date;
      /** Only these exact types (`type IN (...)`). */
      types?: string[];
      /**
       * Drop these PHASES: the third segment of a type
       * (`entity.create.requested` → `requested`). Governance traffic
       * (`requested`, `validated`) is not something that happened.
       */
      excludePhases?: string[];
      /**
       * Keyset paging over the position `(timestamp DESC, id DESC)`: only
       * rows strictly before this one (`at` = a row's `cursorAt`, its
       * timestamp at microsecond precision). Exact where `offset` is not: a
       * row written while a reader pages shifts nothing. Written with a plain
       * `timestamp <=` so the timestamp index bounds the scan.
       */
      before?: { at: string; id: string };
      /**
       * For a BROAD read, order by `timestamp DESC` alone, not `timestamp
       * DESC, id DESC`: the hypertable then walks its timestamp index
       * backward and stops at the limit. With the `id` tiebreaker it sorts
       * the whole window first (MEASURED, founder's pod, a pod-wide 31-day
       * page of 101: 617-648 ms against 72-86 ms). Rows of one timestamp come
       * in no set order: a caller that pages settles a tie at the page's edge
       * itself (`atTimestamp`).
       *
       * IGNORED when an identity narrows the read ({@link narrowedRead}:
       * subjects, a session, an actor, a correlation, an app, a data key):
       * there the timestamp walk hunts rare rows across the window and the
       * full order is the cheap plan (MEASURED, 31 days: a session with 20
       * events 26-30 ms by timestamp vs 1.1-1.2 ms by (timestamp, id); an
       * untyped subject 82-97 vs 8-10 ms; a busy session 137-160 vs
       * 109-120 ms).
       */
      orderByTimestampOnly?: boolean;
      /** Only rows at exactly this instant (a `cursorAt`): a tie's rows. */
      atTimestamp?: string;
      /**
       * Project only the lean columns ({@link LEAN_EVENT_COLUMNS}: no `data`,
       * no `metadata`) and fill `cursorAt`.
       */
      lean?: boolean;
      limit?: number;
      offset?: number;
      /** Filter by the action verb (middle segment of type, e.g. "create", "update"). */
      actions?: string[];
      /**
       * Only rows that can become a Happened DATA line, in SQL before the
       * limit, so a caller paging data lines spends its LIMIT on rows it can
       * render, not on governance phases it then drops:
       *   - a RECORD CHANGE — `{subject}.{one of recordActions}.completed`,
       *     exactly three segments (`parseRecordChange`);
       *   - a LIFECYCLE event — `{one of lifecycleSubjects}.{action}.completed`
       *     (`parseConnectionEvent`).
       * Both only at `.completed`, never a fourth segment. A coarse SUPERSET:
       * the caller's parser stays the authority.
       */
      dataLines?: {
        recordActions: readonly string[];
        lifecycleSubjects: readonly string[];
      };
      /**
       * Filter to the events one SESSION produced (`events.session_id`).
       *
       * The column and its partial index `idx_events_session_id` have existed
       * since migration 0241 with NO reader outside the graph service — the
       * spine was written and never queried. This is that reader: "everything
       * that happened inside this unit of work", which is what makes a session
       * an INDEX rather than just a row.
       *
       * There is deliberately no `projectId` twin: `events` carries no
       * `project_id` column, and inventing a join here would make the filter
       * silently mean something different from every other project lens.
       */
      sessionId?: string;
      /** A resolved set of things and sessions ({@link EventsScope}). */
      scope?: EventsScope;
      /**
       * Filter to the events one APPLICATION produced (`events.app_id`, the
       * app's `public_id`).
       *
       * Migration 0310 added the column for ATTRIBUTION — "a governed write can
       * say 'via <app>' alongside the human" — and stamped it from
       * `getRequestGrant()?.clientId`. Until this reader it was write-only: the
       * spine recorded which app did a thing and nothing could ask what an app
       * had done. Same shape as `sessionId` above, same reason.
       *
       * The value is the app's `public_id` (`app_<uuid>`), NOT its uuid PK —
       * that is what `grants.client_id` carries and what 0310 stamps, so a
       * caller holding an app record already has the right string.
       *
       * TEXT with no FK on purpose (0310): an app is revocable and events are
       * immutable history, so the attribution outlives the app. A revoked app's
       * events therefore still answer "this app did X" — which is the point.
       */
      appId?: string;
      /**
       * Filter to the events one AGENT produced (`events.agent_user_id`, a text
       * column matching `users.id`). The dedicated `events_agent_user_id_idx`
       * index has existed since 0131 with no reader — this is the reader: "show
       * me everything this agent did".
       *
       * NOT the same as the `agentUserId` on the EventRecord read model above —
       * that is output telemetry; this is an input predicate.
       */
      agentUserId?: string;
      /**
       * Filter to agent-produced events (`is_agent = true`) or explicitly to
       * human-produced ones (`is_agent` false/NULL — historical rows predate the
       * column, so `false` must include NULL or it silently hides them).
       */
      isAgent?: boolean;
      /**
       * The "ungoverned AI write" blind spot (0231): agent writes that EXECUTED
       * without ever going through a proposal — `is_agent = true AND proposal_id
       * IS NULL`, restricted to the executed-write event (`.completed`) so the
       * pre-gate `.requested` intent events (which never carry a proposal_id)
       * are not counted. A governed agent write (auto-approved OR pending→
       * approved) carries the proposal id and is excluded; a proposed-but-pending
       * write emits no `.completed` and is naturally excluded too. Combine with
       * `agentUserId` to scope to one agent. Backed by `idx_events_ungoverned_agent`.
       */
      ungoverned?: boolean;
      /**
       * Widen a `workspaceId` narrowing to ALSO include pod-wide rows
       * (`workspace_id IS NULL`) — the SAME lens `notif-center` applies to
       * notifications.
       *
       * Why it is opt-in: an admin search asking "what happened in workspace X"
       * means strictly X, while a USER-FACING activity feed lensed on X must
       * still show the pod-wide events that belong to every workspace. An
       * `eq(workspaceId, …)` never matches NULL, so without this the feed
       * silently drops every pod-wide event — the exact defect that left
       * pod-wide notifications un-badged.
       *
       * Ignored when no `workspaceId` is given: there is nothing to widen.
       */
      includePodWide?: boolean;
      /**
       * The caller's VISIBILITY floor — every user-facing door passes the
       * `events` VisibilityRule here (`eventVisibleWhere`). Every other filter
       * is ANDed onto it, so a filter can only narrow. Omitted = no floor, for
       * internal/system readers that already clamp by `userId`.
       */
      visibleWhere?: SQL;
      /**
       * Only events whose `data->>key` equals `value`, in SQL before the
       * limit and offset, so a page is never spent on rows a caller would
       * drop. `key` must be a plain identifier (it throws otherwise); key and
       * value are both bound parameters.
       */
      dataEquals?: { key: string; value: string };
    } = {}
  ): Promise<EventRecord[]> {
    // A lean read is a window read (`events.window`): it is never sent
    // without its lower time bound, which is appended below at run time.
    if (filters.lean && !filters.fromDate) {
      throw new Error("searchEvents: a lean read needs fromDate (a window)");
    }
    // The window is the caller's `fromDate` (a lean read always has one,
    // thrown above when it does not). Its predicate is numbered where it is
    // appended below, so the door is read once per use, with its source.
    const door = (firstParam: number) =>
      doorRead(
        {
          /* read-guard: a caller that asks for no `fromDate` asks for all history (the audit trail's "all time"); the routers that call this pass a window where they can. */
          since: filters.fromDate ?? EVENTS_EPOCH,
        },
        firstParam
      );
    const leanSelect = `SELECT ${LEAN_EVENT_COLUMNS} FROM ${door(1).from}`;
    const opened = openEventsWhere(
      filters.lean ? leanSelect : `SELECT * FROM ${door(1).from}`,
      filters.visibleWhere
    );
    let query = opened.query;
    const params = opened.params;
    let paramIndex = opened.paramIndex;

    if (filters.userId) {
      query += ` AND user_id = $${paramIndex}`;
      params.push(filters.userId);
      paramIndex++;
    }

    if (filters.workspaceId) {
      // Workspace context lives in the real `workspace_id` column (0223) but
      // historical / un-backfilled / compressed rows may only carry it in the
      // `data` JSONB — COALESCE resolves both.
      const wsExpr = "COALESCE(workspace_id, data->>'workspaceId')";
      query += filters.includePodWide
        ? ` AND (${wsExpr} = $${paramIndex} OR ${wsExpr} IS NULL)`
        : ` AND ${wsExpr} = $${paramIndex}`;
      params.push(filters.workspaceId);
      paramIndex++;
    }

    if (filters.eventType) {
      query += ` AND type = $${paramIndex}`;
      params.push(filters.eventType);
      paramIndex++;
    }

    if (filters.subjectType) {
      query += ` AND subject_type = $${paramIndex}`;
      params.push(filters.subjectType);
      paramIndex++;
    }

    if (filters.dataEquals) {
      const { key, value } = filters.dataEquals;
      if (!DATA_KEY_PATTERN.test(key)) {
        throw new Error(`searchEvents: dataEquals key is not an identifier`);
      }
      query += ` AND data->>($${paramIndex}::text) = $${paramIndex + 1}`;
      params.push(key, value);
      paramIndex += 2;
    }

    if (filters.subjectTypes && filters.subjectTypes.length > 0) {
      const placeholders = filters.subjectTypes
        .map(() => `$${paramIndex++}`)
        .join(", ");
      query += ` AND subject_type IN (${placeholders})`;
      params.push(...filters.subjectTypes);
    }

    // Subject filter: singular `subjectId` and set `subjectIds` are UNIONED
    // into one membership predicate (ANDing them separately would intersect,
    // which is a footgun). This is ANDed with the user_id / workspace clamp
    // above, so it narrows visibility and never widens it.
    const subjectIdSet = new Set<string>();
    if (filters.subjectId) subjectIdSet.add(filters.subjectId);
    if (filters.subjectIds) {
      for (const s of filters.subjectIds) subjectIdSet.add(s);
    }
    if (subjectIdSet.size === 1) {
      query += ` AND subject_id = $${paramIndex}`;
      params.push([...subjectIdSet][0]);
      paramIndex++;
    } else if (subjectIdSet.size > 1) {
      const ids = [...subjectIdSet];
      const placeholders = ids.map(() => `$${paramIndex++}`).join(", ");
      query += ` AND subject_id IN (${placeholders})`;
      params.push(...ids);
    }

    if (filters.correlationId) {
      query += ` AND correlation_id = $${paramIndex}`;
      params.push(filters.correlationId);
      paramIndex++;
    }

    if (filters.sessionId) {
      // Backed by the partial index `idx_events_session_id (session_id,
      // timestamp) WHERE session_id IS NOT NULL` — an equality here plus the
      // ORDER BY timestamp below is exactly the shape that index serves.
      query += ` AND session_id = $${paramIndex}`;
      params.push(filters.sessionId);
      paramIndex++;
    }

    // The CTE text is prepended once the query is built (its params are
    // numbered here, like every other filter's).
    let scopeCte = "";
    if (filters.scope) {
      const { subjectIds, subjectTypes, sessionIds } = filters.scope;
      if (
        subjectIds.length > EVENTS_SCOPE_MAX_IDS ||
        sessionIds.length > EVENTS_SCOPE_MAX_IDS
      ) {
        throw new Error(
          `searchEvents: a scope carries at most ${EVENTS_SCOPE_MAX_IDS} ids per list`
        );
      }
      const subjectsAt = paramIndex++;
      const typesAt = paramIndex++;
      const sessionsAt = paramIndex++;
      params.push([...subjectIds], [...subjectTypes], [...sessionIds]);
      // MATERIALIZED: each list is unnested once per query, never per row.
      scopeCte =
        `WITH scope_subjects AS MATERIALIZED (SELECT unnest($${subjectsAt}::text[]) AS id), ` +
        `scope_sessions AS MATERIALIZED (SELECT unnest($${sessionsAt}::uuid[]) AS id) `;
      // Subjects through `idx_events_subject` (type, id); sessions through
      // `idx_events_session_id`. Either arm: the scope is their union.
      query +=
        ` AND ((subject_type = ANY($${typesAt}::text[]) AND subject_id IN (SELECT id FROM scope_subjects))` +
        ` OR session_id IN (SELECT id FROM scope_sessions)` +
        ` OR (subject_type = 'focus_session' AND subject_id IN (SELECT id::text FROM scope_sessions)))`;
    }

    if (filters.appId) {
      // Backed by the partial index `idx_events_app_id (app_id, timestamp)
      // WHERE app_id IS NOT NULL` (migration 0311) — equality here plus the
      // ORDER BY timestamp below is exactly the shape that index serves, and
      // the partial predicate keeps the index to the attributed minority (0310
      // leaves it NULL for every human/bare write).
      query += ` AND app_id = $${paramIndex}`;
      params.push(filters.appId);
      paramIndex++;
    }

    if (filters.agentUserId) {
      // `agent_user_id` is TEXT (users.id is a Kratos identity id, not a uuid) —
      // no cast, so a malformed value simply matches nothing instead of making
      // Postgres throw.
      query += ` AND agent_user_id = $${paramIndex}`;
      params.push(filters.agentUserId);
      paramIndex++;
    }

    if (filters.isAgent !== undefined) {
      // `false` must also match NULL: rows written before 0131 carry no
      // is_agent, and they are human-produced — excluding them would silently
      // truncate the human feed.
      query += filters.isAgent
        ? ` AND is_agent = true`
        : ` AND COALESCE(is_agent, false) = false`;
    }

    if (filters.actions && filters.actions.length > 0) {
      const placeholders = filters.actions
        .map(() => `$${paramIndex++}`)
        .join(", ");
      query += ` AND split_part(type, '.', 2) IN (${placeholders})`;
      params.push(...filters.actions);
    }

    if (filters.dataLines) {
      const list = (values: readonly string[]) => {
        params.push(...values);
        return values.map(() => `$${paramIndex++}`).join(", ") || "NULL";
      };
      const actions = list(filters.dataLines.recordActions);
      const subjects = list(filters.dataLines.lifecycleSubjects);
      // Only the terminal fact: `requested`/`validated`/`failed` phases are
      // governance and delivery traffic, never a line.
      query +=
        ` AND split_part(type, '.', 4) = '' AND split_part(type, '.', 3) = 'completed'` +
        ` AND (split_part(type, '.', 2) IN (${actions})` +
        ` OR split_part(type, '.', 1) IN (${subjects}))`;
    }

    if (filters.ungoverned) {
      // "Ungoverned AI write": an agent write that EXECUTED (`.completed`) with
      // no proposal behind it. `.requested` intent events are excluded — they
      // fire before the governance gate and never carry a proposal_id, so they
      // would otherwise be constant false positives.
      //
      // EPOCH FLOOR (dogfood finding 2026-08-11): every row written BEFORE
      // migration 0231 has `proposal_id IS NULL` because the column did not yet
      // exist — not because the write was ungoverned. Without this floor the
      // lane reports every historical agent write as "ran without any rule"
      // (on the first real pod: 17 such rows, all pre-migration, vs 0 genuine
      // ones after). An instrument cannot testify about the time before it
      // existed, so we scope the claim to the instrumented window instead of
      // fabricating a verdict about unmeasured history.
      query +=
        " AND is_agent = true AND proposal_id IS NULL AND type LIKE '%.completed'" +
        ` AND timestamp >= $${paramIndex}`;
      params.push(UNGOVERNED_INSTRUMENTATION_EPOCH.toISOString());
      paramIndex++;
    }

    {
      const window = door(paramIndex);
      query += ` AND ${window.where}`;
      params.push(...window.params);
      paramIndex += window.params.length;
    }

    if (filters.toDate) {
      query += ` AND timestamp <= $${paramIndex}`;
      params.push(filters.toDate.toISOString());
      paramIndex++;
    }

    if (filters.toDateExclusive) {
      query += ` AND timestamp < $${paramIndex}`;
      params.push(filters.toDateExclusive.toISOString());
      paramIndex++;
    }

    if (filters.types && filters.types.length > 0) {
      const placeholders = filters.types
        .map(() => `$${paramIndex++}`)
        .join(", ");
      query += ` AND type IN (${placeholders})`;
      params.push(...filters.types);
    }

    if (filters.excludePhases && filters.excludePhases.length > 0) {
      const placeholders = filters.excludePhases
        .map(() => `$${paramIndex++}`)
        .join(", ");
      query += ` AND split_part(type, '.', 3) NOT IN (${placeholders})`;
      params.push(...filters.excludePhases);
    }

    if (filters.before) {
      // `(timestamp, id) < (at, id)`, spelled so the timestamp index bounds
      // the scan (a row value alone is not an index condition on it).
      query +=
        ` AND timestamp <= $${paramIndex}::timestamptz` +
        ` AND (timestamp < $${paramIndex}::timestamptz OR id < $${paramIndex + 1}::uuid)`;
      params.push(filters.before.at, filters.before.id);
      paramIndex += 2;
    }

    if (filters.atTimestamp) {
      query += ` AND timestamp = $${paramIndex}::timestamptz`;
      params.push(filters.atTimestamp);
      paramIndex++;
    }

    // `id` breaks timestamp ties: ms-precision timestamps collide on batch writes,
    // and without a total order LIMIT/OFFSET pages can repeat or skip a row.
    query +=
      filters.orderByTimestampOnly && !narrowedRead(filters)
        ? " ORDER BY timestamp DESC"
        : " ORDER BY timestamp DESC, id DESC";

    if (filters.limit) {
      query += ` LIMIT $${paramIndex}`;
      params.push(filters.limit);
      paramIndex++;
    }

    if (filters.offset) {
      query += ` OFFSET $${paramIndex}`;
      params.push(filters.offset);
      paramIndex++;
    }

    const result = await this.query(scopeCte + query, params);
    return result.rows.map((row) => this.mapRow(row));
  }

  /**
   * List completed agent runs from the event log.
   *
   * Agent runs are persisted as `agentRun.create.completed` events (see
   * POST /api/hub/agent-runs) with first-class telemetry columns. This is the
   * read counterpart: a USER-scoped list, newest first, with optional
   * workspace narrowing (workspace context lives in data->>'workspaceId').
   *
   * SECURITY: `userId` is required and always clamps the result to the owner —
   * never expose another tenant's runs. Mirrors searchEvents' filter/order
   * style and reuses mapRow so every telemetry column comes back populated.
   *
   * @param filters.userId      owner clamp (required)
   * @param filters.workspaceId optional workspace narrowing
   * @param filters.sessionId   optional focus-session narrowing (the id rides
   *                            in data->>'sessionId', written by POST /agent-runs)
   * @param filters.limit       default 50
   * @param filters.cursor      timestamp keyset cursor — return runs strictly
   *                            older than this ISO timestamp (for pagination)
   */
  async listAgentRuns(filters: {
    userId: string;
    workspaceId?: string;
    sessionId?: string;
    limit?: number;
    cursor?: Date;
  }): Promise<EventRecord[]> {
    /* read-guard: a newest-first keyset page (order by timestamp desc, limit) has no honest lower bound of its own: the cursor is an upper bound only, and the read stops after one page. */
    const door = doorRead({ since: EVENTS_EPOCH }, 2);
    let query = `
      SELECT id, timestamp, subject_id, subject_type, type, user_id,
             data, metadata, source, correlation_id,
             is_agent, agent_user_id, agent_type, model, provider, cost_usd,
             tokens_in, tokens_out, tokens_total, latency_ms, tool_count,
             run_status, finish_reason, workspace_id
      FROM ${door.from}
      WHERE type = 'agentRun.create.completed'
      AND user_id = $1
      AND ${door.where}
    `;
    const params: unknown[] = [filters.userId, ...door.params];
    let paramIndex = 2 + door.params.length;

    if (filters.workspaceId) {
      // Real column (0223) with JSONB fallback for un-backfilled rows.
      query += ` AND COALESCE(workspace_id, data->>'workspaceId') = $${paramIndex}`;
      params.push(filters.workspaceId);
      paramIndex++;
    }

    if (filters.sessionId) {
      query += ` AND data->>'sessionId' = $${paramIndex}`;
      params.push(filters.sessionId);
      paramIndex++;
    }

    if (filters.cursor) {
      query += ` AND timestamp < $${paramIndex}`;
      params.push(filters.cursor.toISOString());
      paramIndex++;
    }

    query += ` ORDER BY timestamp DESC LIMIT $${paramIndex}`;
    params.push(filters.limit ?? 50);

    const result = await this.query(query, params);
    return result.rows.map((row) => this.mapRow(row));
  }

  /**
   * Aggregate agent-run spend, grouped by UTC calendar day.
   *
   * The AGGREGATE counterpart of `listAgentRuns`: "what did I spend yesterday /
   * this week / this month?". Everything is summed in SQL (one round trip, one
   * pass) — the day rows AND the window total come back from a single
   * GROUPING SETS query, so the total can never drift from the series.
   *
   * SECURITY: same clamp as `listAgentRuns` — `userId` is required and always
   * bounds the result; `workspaceId` only ever NARROWS (never widens), and
   * resolves through the same `COALESCE(workspace_id, data->>'workspaceId')`
   * fallback for rows written before migration 0223 backfilled the column.
   *
   * TIMEZONE: days are UTC calendar days (`timestamp AT TIME ZONE 'UTC'`),
   * matching the pod's existing `startOfUtcDay()` convention for "today"
   * (`utils/permission-check.ts`, used by `subscriptions.activityStats`). There
   * is no per-user timezone in the schema, so UTC is the only honest boundary.
   *
   * NULL vs 0 — THE CRUX: `cost_usd` is NULL when the provider reported no
   * price (a free-tier or local model), NOT when the run was free. `SUM()`
   * skips NULLs, which is correct, but a day whose runs ALL have NULL cost must
   * NOT surface as "$0.00" — that reads as "this was free" and is a lie. So
   * `costUsd` stays `null` in exactly that case (never coerced to 0), and every
   * bucket also carries `costedRunCount` / `uncostedRunCount` so a caller can
   * render "$1.62 (+3 runs of unknown cost)" instead of a false total.
   *
   * @param filters.userId      owner clamp (required)
   * @param filters.workspaceId optional workspace narrowing
   * @param filters.days        window length in UTC days, inclusive of today
   * @param filters.now         clock injection point (tests); defaults to now
   */
  async summarizeAgentRuns(filters: {
    userId: string;
    workspaceId?: string;
    days: number;
    now?: Date;
  }): Promise<AgentSpendSummary> {
    const now = filters.now ?? new Date();
    // The window's first UTC midnight, from the same clock the result is
    // shaped with, is the read door's window: a constant bound lets the
    // events hypertable skip its old chunks (a now()-relative one plans every
    // chunk), and one clock decides both which runs count and which day
    // bucket they land in.
    const seriesStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
        (filters.days - 1) * DAY_MS
    );
    const params: unknown[] = [filters.userId];
    const door = doorRead({ since: seriesStart }, params.length + 1);
    params.push(...door.params);

    let wsClause = "";
    if (filters.workspaceId) {
      params.push(filters.workspaceId);
      wsClause = ` AND COALESCE(workspace_id, data->>'workspaceId') = $${params.length}`;
    }

    // The UTC calendar day of each run. Repeated verbatim in GROUPING() and in
    // the GROUPING SETS list — Postgres matches grouping expressions
    // syntactically, so these three must stay identical.
    const DAY = "(timestamp AT TIME ZONE 'UTC')::date";

    const query = `
      SELECT
        to_char(${DAY}, 'YYYY-MM-DD')                 AS day,
        GROUPING(${DAY})                              AS is_total,
        SUM(cost_usd)                                 AS cost_usd,
        SUM(tokens_in)                                AS tokens_in,
        SUM(tokens_out)                               AS tokens_out,
        COUNT(*)                                      AS run_count,
        COUNT(*) FILTER (WHERE run_status = 'failed') AS failed_count,
        COUNT(*) FILTER (WHERE cost_usd IS NOT NULL)  AS costed_run_count,
        COUNT(*) FILTER (WHERE cost_usd IS NULL)      AS uncosted_run_count
      FROM ${door.from}
      WHERE type = 'agentRun.create.completed'
        AND user_id = $1
        AND ${door.where}${wsClause}
      GROUP BY GROUPING SETS ((${DAY}), ())
      ORDER BY is_total ASC, day ASC
    `;

    const result = await this.query(query, params);
    return shapeAgentSpend(result.rows as AgentSpendRawRow[], {
      windowDays: filters.days,
      now,
    });
  }

  /**
   * Count events (for analytics)
   */
  async countEvents(
    filters: {
      userId?: string;
      eventType?: string;
      subjectType?: subjectType;
      workspaceId?: string;
      fromDate?: Date;
      toDate?: Date;
      /** Same visibility floor as `searchEvents` — filters only narrow it. */
      visibleWhere?: SQL;
    } = {}
  ): Promise<number> {
    const door = (firstParam: number) =>
      doorRead(
        {
          /* read-guard: a caller that asks for no `fromDate` counts all history (the audit trail's total); the routers that call this pass a window where they can. */
          since: filters.fromDate ?? EVENTS_EPOCH,
        },
        firstParam
      );
    const opened = openEventsWhere(
      `SELECT COUNT(*) as count FROM ${door(1).from}`,
      filters.visibleWhere
    );
    let query = opened.query;
    const params = opened.params;
    let paramIndex = opened.paramIndex;

    if (filters.userId) {
      query += ` AND user_id = $${paramIndex}`;
      params.push(filters.userId);
      paramIndex++;
    }

    if (filters.workspaceId) {
      // Real column (0223) with JSONB fallback for un-backfilled rows.
      query += ` AND COALESCE(workspace_id, data->>'workspaceId') = $${paramIndex}`;
      params.push(filters.workspaceId);
      paramIndex++;
    }

    if (filters.eventType) {
      query += ` AND type = $${paramIndex}`;
      params.push(filters.eventType);
      paramIndex++;
    }

    if (filters.subjectType) {
      query += ` AND subject_type = $${paramIndex}`;
      params.push(filters.subjectType);
      paramIndex++;
    }

    {
      const window = door(paramIndex);
      query += ` AND ${window.where}`;
      params.push(...window.params);
      paramIndex += window.params.length;
    }

    if (filters.toDate) {
      query += ` AND timestamp <= $${paramIndex}`;
      params.push(filters.toDate.toISOString());
      paramIndex++;
    }

    const result = await this.query(query, params);
    return parseInt(result.rows[0].count, 10);
  }

  /**
   * How many of a person's events fall in each day, week (Monday first) or
   * month of `[fromDate, toDate)`, cut in the IANA zone `timeZone`: counted in
   * SQL, so every row in the window counts (no row limit to stop at). Each
   * bucket is the first instant of its period in that zone, the instant
   * `periodStartIn` (`@synap-core/types/time`) names. Clamped to the person's
   * own events (`user_id`), like the chart door that reads it
   * (`events.aggregateTimeSeries`). `profileSlug` matches the slug an event's
   * `data` or `metadata` names (`profileSlug`, `profile_slug` or `type`, else
   * the same on its `entity`). Buckets with no event are absent.
   */
  async countEventsPerPeriod(filters: {
    userId: string;
    fromDate: Date;
    toDate: Date;
    period: "day" | "week" | "month";
    timeZone: string;
    workspaceId?: string;
    subjectType?: string;
    subjectId?: string;
    eventTypes?: readonly string[];
    profileSlug?: string;
  }): Promise<Array<{ bucket: Date; count: number }>> {
    const params: unknown[] = [filters.period, filters.timeZone];
    const p = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    // The window `[fromDate, toDate)` is the caller's, both required.
    const window = doorRead(
      { since: filters.fromDate, until: filters.toDate },
      params.length + 1
    );
    params.push(...window.params);
    let where = `user_id = ${p(filters.userId)}
      AND ${window.where}`;
    if (filters.workspaceId) {
      // Real column (0223) with JSONB fallback for un-backfilled rows.
      where += ` AND COALESCE(workspace_id, data->>'workspaceId') = ${p(filters.workspaceId)}`;
    }
    if (filters.subjectType) {
      where += ` AND subject_type = ${p(filters.subjectType)}`;
    }
    if (filters.subjectId) {
      where += ` AND subject_id = ${p(filters.subjectId)}`;
    }
    if (filters.eventTypes && filters.eventTypes.length > 0) {
      where += ` AND type IN (${filters.eventTypes.map((t) => p(t)).join(", ")})`;
    }
    if (filters.profileSlug) {
      const slug = p(filters.profileSlug);
      where += ` AND (${profileSlugOfSql("data")} = ${slug} OR ${profileSlugOfSql("metadata")} = ${slug})`;
    }
    const statement = `SELECT (date_trunc($1, timestamp AT TIME ZONE $2) AT TIME ZONE $2) AS bucket,
              count(*)::int AS count
       FROM ${window.from}
       WHERE ${where}
       GROUP BY 1
       ORDER BY 1`;
    const result = await this.query(statement, params);
    return (result.rows as Array<{ bucket: Date | string; count: number }>).map(
      (r) => ({ bucket: new Date(r.bucket), count: Number(r.count) })
    );
  }

  /**
   * Windowed activity counts for the Activity plane's pulse band.
   *
   * A REAL SQL aggregate (`count(*) FILTER`) over the SAME events population the
   * Activity feed (`subscriptions.listAll` → `searchEvents`) renders — NOT a
   * capped fetch-then-count — so the band's numbers describe the feed the user
   * actually sees. One indexed pass; the `today` counts are FILTER subsets of
   * the same scan the `last7d` window bounds.
   *
   * POPULATION MATCH (no drift with the feed rows):
   *  - user-scoped via `user_id` (the events convention — the table has no
   *    direct workspace FK; workspace context is
   *    `COALESCE(workspace_id, data->>'workspaceId')`, same 3-state filter as
   *    `searchEvents`/`listAll`).
   *  - EXCLUDES pending-proposal events exactly as the feed does: a `.requested`
   *    event whose linked proposal (joined by `correlation_id`) is still
   *    `pending`. The feed is FACTS only, so the band must be too.
   *
   * CATEGORY DERIVATION mirrors the router's row mappers 1:1 (see
   * `routers/subscriptions.ts`):
   *  - `fromAgents` ← `deriveActorAI`: source/data-based AI attribution. It does
   *    NOT read the `is_agent` telemetry column — the feed's `actorAI` never
   *    does either, so keying off `is_agent` here would drift the band from the
   *    rows.
   *  - `leftPod`    ← `EXTERNAL_REACTION_KINDS` via `reactionKindForEventType`:
   *    `webhook.*` OR (`message.*` containing "out").
   *  - `needsLook`  ← `isFailedEvent`: type ending in ".failed".
   *
   * Timezone: `todaySince` is the caller's start-of-day boundary (the router
   * passes midnight in the person's own zone, `startOfTodayIn`). The exact
   * instants are returned to the caller as `sinceIso` so the band can
   * scope-label each number honestly.
   */
  async activityStats(params: {
    userId: string;
    /** 3-state: string = that ws, null = pod-wide only, undefined = no filter. */
    workspaceId?: string | null;
    todaySince: Date;
    weekSince: Date;
  }): Promise<{
    today: {
      total: number;
      fromAgents: number;
      leftPod: number;
      needsLook: number;
    };
    last7d: {
      total: number;
      fromAgents: number;
      leftPod: number;
      needsLook: number;
    };
  }> {
    const p: unknown[] = [params.userId];
    let paramIndex = 2;

    // 3-state workspace clamp (mirrors searchEvents' COALESCE resolution).
    let wsClause = "";
    if (typeof params.workspaceId === "string") {
      wsClause = ` AND COALESCE(workspace_id, data->>'workspaceId') = $${paramIndex}`;
      p.push(params.workspaceId);
      paramIndex++;
    } else if (params.workspaceId === null) {
      wsClause = ` AND COALESCE(workspace_id, data->>'workspaceId') IS NULL`;
    }

    const weekIdx = paramIndex;
    p.push(params.weekSince.toISOString());
    paramIndex++;
    const todayIdx = paramIndex;
    p.push(params.todaySince.toISOString());
    paramIndex++;

    // The window is the week: the widest of the two bounds it counts.
    const door = doorRead({ since: params.weekSince }, paramIndex);
    p.push(...door.params);
    paramIndex += door.params.length;

    // ── SQL translations of the router's TS category mappers (keep in sync) ──
    // deriveActorAI: source/data AI attribution. NULLIF('') matches JS truthiness
    // for the data hints (an empty string is not an AI signal).
    const AGENT = `(
      lower(source) IN ('automation','intelligence','ai','agent')
      OR NULLIF(data->>'agentUserId','') IS NOT NULL
      OR NULLIF(data->>'agentType','') IS NOT NULL
      OR lower(data->>'source') IN ('ai','agent','intelligence')
    )`;
    // EXTERNAL_REACTION_KINDS via reactionKindForEventType: webhook + message-out.
    const EXTERNAL = `(
      type LIKE 'webhook.%'
      OR (type LIKE 'message.%' AND type LIKE '%out%')
    )`;
    // isFailedEvent.
    const FAILED = `(type LIKE '%.failed')`;

    const today = `timestamp >= $${todayIdx}`;
    const week = `timestamp >= $${weekIdx}`;

    // Pending-proposal exclusion — the exact complement of the decision queue,
    // matching the feed's `e.pending` exclusion. A `.requested` event is dropped
    // only when its correlation still has an open (pending) proposal.
    const notPending = `NOT (
      type LIKE '%.requested'
      AND correlation_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM proposals prop
        WHERE prop.correlation_id = e.correlation_id
          AND prop.status = 'pending'
      )
    )`;

    const query = `
      SELECT
        count(*) FILTER (WHERE ${today})                 AS today_total,
        count(*) FILTER (WHERE ${today} AND ${AGENT})    AS today_agents,
        count(*) FILTER (WHERE ${today} AND ${EXTERNAL}) AS today_left,
        count(*) FILTER (WHERE ${today} AND ${FAILED})   AS today_look,
        count(*) FILTER (WHERE ${week})                  AS week_total,
        count(*) FILTER (WHERE ${week} AND ${AGENT})     AS week_agents,
        count(*) FILTER (WHERE ${week} AND ${EXTERNAL})  AS week_left,
        count(*) FILTER (WHERE ${week} AND ${FAILED})    AS week_look
      FROM ${door.from} e
      WHERE user_id = $1${wsClause}
        AND ${door.where}
        AND ${notPending}
    `;

    const result = await this.query(query, p);
    const r = (result.rows[0] ?? {}) as Record<string, unknown>;
    const n = (v: unknown): number => parseInt(String(v ?? 0), 10) || 0;
    return {
      today: {
        total: n(r.today_total),
        fromAgents: n(r.today_agents),
        leftPod: n(r.today_left),
        needsLook: n(r.today_look),
      },
      last7d: {
        total: n(r.week_total),
        fromAgents: n(r.week_agents),
        leftPod: n(r.week_left),
        needsLook: n(r.week_look),
      },
    };
  }

  /**
   * Map database row to EventRecord
   */
  private mapRow(row: Record<string, unknown>): EventRecord {
    return {
      id: row.id as string,
      timestamp: new Date(row.timestamp as string),
      subjectId: row.subject_id as string,
      subjectType: row.subject_type as string,
      eventType: row.type as string,
      userId: row.user_id as string,
      data:
        typeof row.data === "string"
          ? JSON.parse(row.data)
          : (row.data as Record<string, unknown>),
      metadata: row.metadata
        ? typeof row.metadata === "string"
          ? JSON.parse(row.metadata)
          : (row.metadata as Record<string, unknown>)
        : undefined,
      version: 1, // Simplified versioning
      causationId: row.causation_id as string | undefined,
      correlationId: row.correlation_id as string | undefined,
      source: row.source as string,
      // Agent-run observability telemetry. Columns may be absent on rows
      // selected before the migration ran, or on older pods — coalesce to
      // undefined so existing readers never break. numeric(cost_usd) comes back
      // as a string from postgres.js → parse to a number (null stays null).
      isAgent:
        row.is_agent === undefined || row.is_agent === null
          ? undefined
          : (row.is_agent as boolean),
      agentUserId: (row.agent_user_id as string | null) ?? undefined,
      agentType: (row.agent_type as string | null) ?? undefined,
      model: (row.model as string | null) ?? undefined,
      provider: (row.provider as string | null) ?? undefined,
      costUsd:
        row.cost_usd === null
          ? null
          : row.cost_usd === undefined
            ? undefined
            : Number(row.cost_usd),
      tokensIn: (row.tokens_in as number | null) ?? undefined,
      tokensOut: (row.tokens_out as number | null) ?? undefined,
      tokensTotal: (row.tokens_total as number | null) ?? undefined,
      latencyMs: (row.latency_ms as number | null) ?? undefined,
      toolCount: (row.tool_count as number | null) ?? undefined,
      runStatus: (row.run_status as string | null) ?? undefined,
      finishReason: (row.finish_reason as string | null) ?? undefined,
      // Workspace context real column (0223). Absent on pre-migration rows.
      workspaceId: (row.workspace_id as string | null) ?? undefined,
      // Governance linkage real column (0231). Absent on pre-migration rows.
      proposalId: (row.proposal_id as string | null) ?? undefined,
      // Temporal spine real column (0241). Absent on pre-migration rows.
      sessionId: (row.session_id as string | null) ?? undefined,
      // App attribution real column (0310). Absent on pre-migration rows.
      appId: (row.app_id as string | null) ?? undefined,
      // Daily-ceiling bookkeeping exemption (0365). Absent unless TRUE.
      ceilingExempt: row.ceiling_exempt === true ? true : undefined,
      cursorAt: (row.cursor_at as string | null) ?? undefined,
    };
  }
}

// ============================================================================
// AGENT SPEND AGGREGATE (types + pure row shaper)
// ============================================================================

/**
 * One bucket of agent-run spend — a UTC day, or the whole window (`total`).
 *
 * `costUsd === null` means NOT "$0": it means no run in the bucket carried a
 * known price. Read it together with `costedRunCount` / `uncostedRunCount`
 * before rendering any currency. Same contract for `tokensIn` / `tokensOut`.
 */
export interface AgentSpendBucket {
  /** SUM of the known prices. null = nothing in this bucket had a known price. */
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  /** All runs in the bucket, priced or not. */
  runCount: number;
  /** Runs with `run_status = 'failed'`. */
  failedCount: number;
  /** Runs the provider DID report a price for — the denominator of `costUsd`. */
  costedRunCount: number;
  /** Runs with NO reported price. `> 0` means `costUsd` is a FLOOR, not a total. */
  uncostedRunCount: number;
}

/** A single UTC calendar day of the window. */
export interface AgentSpendDay extends AgentSpendBucket {
  /** UTC calendar day, ISO `YYYY-MM-DD`. */
  day: string;
}

export interface AgentSpendSummary {
  /** Every UTC day in the window, oldest → newest, gaps filled with empties. */
  days: AgentSpendDay[];
  /** The whole window, aggregated in the SAME SQL pass as `days`. */
  total: AgentSpendBucket;
  /** Inclusive window bounds as UTC calendar days (ISO `YYYY-MM-DD`). */
  windowStart: string;
  windowEnd: string;
}

/** Raw row shape of the `summarizeAgentRuns` GROUPING SETS query. */
export interface AgentSpendRawRow {
  day: string | null;
  is_total: number | string;
  cost_usd: number | string | null;
  tokens_in: number | string | null;
  tokens_out: number | string | null;
  run_count: number | string;
  failed_count: number | string;
  costed_run_count: number | string;
  uncosted_run_count: number | string;
}

/** COUNT()/SUM() come back as strings from postgres.js — parse, never trust. */
function toInt(v: unknown): number {
  return parseInt(String(v ?? 0), 10) || 0;
}

/**
 * NULL-PRESERVING numeric parse. This is the whole NULL-vs-0 contract in one
 * function: a NULL/absent SUM stays `null` and is NEVER coerced to 0, because
 * "we do not know what this cost" and "this cost nothing" are different facts.
 */
function toNullableNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : null;
}

/** UTC calendar day of a Date, as ISO `YYYY-MM-DD`. */
function utcDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const EMPTY_BUCKET: Readonly<AgentSpendBucket> = Object.freeze({
  costUsd: null,
  tokensIn: null,
  tokensOut: null,
  runCount: 0,
  failedCount: 0,
  costedRunCount: 0,
  uncostedRunCount: 0,
});

function bucketFromRow(row: AgentSpendRawRow): AgentSpendBucket {
  return {
    costUsd: toNullableNum(row.cost_usd),
    tokensIn: toNullableNum(row.tokens_in),
    tokensOut: toNullableNum(row.tokens_out),
    runCount: toInt(row.run_count),
    failedCount: toInt(row.failed_count),
    costedRunCount: toInt(row.costed_run_count),
    uncostedRunCount: toInt(row.uncosted_run_count),
  };
}

/**
 * Shape the raw GROUPING SETS rows into `{ days, total }` — PURE, so the
 * NULL-vs-0 contract is testable without a database.
 *
 * The `is_total = 1` row is the `()` grouping set (the whole window); every
 * other row is one UTC day. Days with no runs are filled with an EMPTY bucket
 * (`runCount: 0`, `costUsd: null`) so a chart gets a continuous series — an
 * absent day is "nothing ran", which is not a priced fact either.
 */
export function shapeAgentSpend(
  rows: AgentSpendRawRow[],
  opts: { windowDays: number; now: Date }
): AgentSpendSummary {
  const byDay = new Map<string, AgentSpendBucket>();
  let total: AgentSpendBucket = { ...EMPTY_BUCKET };

  for (const row of rows) {
    if (toInt(row.is_total) === 1) {
      total = bucketFromRow(row);
    } else if (row.day) {
      byDay.set(row.day, bucketFromRow(row));
    }
  }

  const endMs = Date.UTC(
    opts.now.getUTCFullYear(),
    opts.now.getUTCMonth(),
    opts.now.getUTCDate()
  );
  const DAY_MS = 86_400_000;
  const span = Math.max(1, Math.floor(opts.windowDays));

  const days: AgentSpendDay[] = [];
  for (let i = span - 1; i >= 0; i--) {
    const key = utcDayKey(new Date(endMs - i * DAY_MS));
    days.push({ day: key, ...(byDay.get(key) ?? EMPTY_BUCKET) });
  }

  return {
    days,
    total,
    windowStart: days[0].day,
    windowEnd: days[days.length - 1].day,
  };
}

// ============================================================================
// SINGLETON EXPORT
// ============================================================================

import { sql } from "../client-pg.js";

/**
 * Singleton EventRepository instance
 * Uses pure postgres.js for maximum simplicity and performance
 */
export const eventRepository = new EventRepository(sql);

/**
 * Get EventRepository instance (for compatibility)
 * @deprecated Use `eventRepository` directly instead
 */
export function getEventRepository(): EventRepository {
  return eventRepository;
}
