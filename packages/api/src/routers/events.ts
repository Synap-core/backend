/**
 * Events Router - Event Logging API
 *
 * V0.6: Refactored to use direct event publishing instead of deprecated eventService
 *
 * This is the PRIMARY entry point for modifying system state.
 * All state changes MUST go through the event log.
 */

import { z } from "zod";
import { router, protectedProcedure, podAdminProcedure } from "../trpc.js";
import { TRPCError } from "@trpc/server";
import { requireUserId } from "../utils/user-scoped.js";
// REMOVED: Domain package - using simple string schemas instead
// import { subjectTypeSchema, EventSourceSchema } from '@synap/domain';
import { createSynapEvent } from "@synap-core/core";
import { EVENT_ACTIONS } from "@synap-core/types/events";
import {
  EVENTS_WINDOW_DEFAULT_LIMIT,
  EVENTS_WINDOW_INTENT_PHASES,
  EVENTS_WINDOW_MAX_LIMIT,
  decodeEventsWindowCursor,
  encodeEventsWindowCursor,
  happenedDefaultSince,
  happenedWindowMaxDays,
  happenedWiderWith,
  TIME_READ_CAPS,
  timeWindowProblem,
  type EventsWindowAnswer,
} from "@synap-core/types/cell-bridge";
import { db, getEventRepository } from "@synap/database";
import { resolveSubjectNames, subjectKey } from "./subscriptions.js";
import { and, inArray } from "drizzle-orm";
import { focusSessions } from "@synap/database/schema";
import {
  rosterReadFor,
  sessionReadableWhere,
  type SessionReader,
} from "../access/session-visibility.js";
import {
  adminAuditEventWhere,
  eventVisibleWhereFor,
} from "../access/event-visibility.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import type { EventType } from "@synap/events";
import { randomUUID } from "crypto";
import { personTimeZone } from "@synap/database";
import { AccessContext } from "../access/index.js";
import { resolveProjectHappenedScope } from "../services/time-window/project-happened-scope.js";
import {
  DAY_MS,
  isTimeZone,
  periodStartIn,
  shiftPeriodIn,
} from "@synap-core/types/time";

/**
 * The lifecycle families a lens page's Happened reads as data lines — the
 * subjects `parseConnectionEvent` (`@synap-core/types/events`) turns into a
 * line, admitted by the SQL prefilter at their `.completed` phase only (the
 * parser stays the authority).
 * Every `case` of that parser is CLASSIFIED here or in
 * `LIFECYCLE_SUBJECTS_LEFT_TO_THEIR_OWN_READ`, and a tripwire
 * (`events.lifecycle-subjects.tripwire.test.ts`) fails on one that is in
 * neither — a family the parser learns can never be silently dropped.
 */
export const LIFECYCLE_LINE_SUBJECTS = [
  "app",
  "apiKey",
  "api_key",
  "apikey",
  "messaging_account",
  "connector",
  "connector_sync",
] as const;

/**
 * Parser families deliberately NOT prefiltered in, each with why. They are
 * not lost: each is read through its own door.
 */
export const LIFECYCLE_SUBJECTS_LEFT_TO_THEIR_OWN_READ = {
  // One row per message — it would spend the page on chatter; a room is its door.
  channel_message: "per-message volume; the room is the door",
  external_message: "per-message volume; the room is the door",
  external_channel: "created alongside its messaging account line",
  // One `webhooks.deliver.requested` row per delivery attempt and no
  // `.completed` fact — it would flood the page; a webhook's deliveries are
  // its own read (`webhooks.deliveries`).
  webhooks:
    "one row per delivery attempt; the webhook's deliveries are its read",
  webhook:
    "one row per delivery attempt; the webhook's deliveries are its read",
  // Its progress ticks share one type; only `data.phase` tells a terminal row
  // from a tick, which SQL here cannot see — `connector_sync.complete` is the
  // run's fact.
  connection_sync: "ticks share the type; connector_sync.complete is the fact",
  // Session/track lifecycles are the ledger's (`activity.list`) rows already.
  focus_session: "the activity ledger carries session lifecycles",
  track: "the activity ledger carries track lifecycles",
} as const;

// Temporary schemas until we refactor
/**
 * A session's events ARE its story (a session's goal, status and
 * summary are CONTENT). An event whose subject is a focus session, or that was
 * recorded inside one (`events.session_id`), is returned only when the caller
 * may read that session — `sessionReadableWhere`, the one session read rule.
 *
 * OMIT, not strip: the event's TYPE and TIMESTAMP already tell a non-reader
 * what happened in a colleague's session and when ("closed", "stage advanced"),
 * so a payload-less row would still be a leak — and a row with its payload
 * gutted renders as an unexplained blank. The cost is honest: a page can come
 * back shorter than `limit`; paging by `offset` still reaches every row.
 */
async function omitUnreadableSessionEvents<
  E extends {
    subjectType?: string | null;
    subjectId?: string | null;
    sessionId?: string | null;
  },
>(events: E[], reader: SessionReader): Promise<E[]> {
  const sessionOf = (e: E): string[] =>
    [
      e.subjectType === "focus_session" ? e.subjectId : null,
      e.sessionId,
    ].filter((id): id is string => !!id);
  const ids = [...new Set(events.flatMap(sessionOf))];
  if (ids.length === 0) return events;
  const readable = new Set(
    (
      await db
        .select({ id: focusSessions.id })
        .from(focusSessions)
        .where(
          and(inArray(focusSessions.id, ids), sessionReadableWhere(reader))
        )
    ).map((r) => r.id)
  );
  return events.filter((e) => sessionOf(e).every((id) => readable.has(id)));
}

const subjectTypeSchema = z.enum([
  "entity",
  "relation",
  "user",
  "system",
  "workspace",
  "project",
  "task",
  "document",
  "chat",
  "message",
  "apiKey",
  "member",
]);
const EventSourceSchema = z.enum([
  "api",
  "automation",
  "sync",
  "migration",
  "system",
]);

/**
 * Lifecycle phases a CLIENT may never assert about its own event.
 *
 * `.validated` is load-bearing for security (it drives materialization — see
 * the `log` procedure's note); the others are included because a client
 * declaring an outcome phase for its own request is meaningless in every case,
 * and leaving them open would invite the same class of confusion.
 */
const RESERVED_EVENT_PHASES = [".validated", ".completed", ".failed"] as const;
const TimeSeriesPeriodSchema = z.enum(["day", "week", "month"]);

type TimeSeriesPeriod = z.infer<typeof TimeSeriesPeriodSchema>;

/**
 * The window a chart shows when it names none: the last 14 days, or 12 weeks
 * or months, ending with the current one, cut in the reader's zone `tz`.
 */
function defaultRange(
  period: TimeSeriesPeriod,
  tz: string
): { from: Date; to: Date } {
  const bucketCount = period === "day" ? 14 : 12;
  const end = shiftPeriodIn(new Date(), period, 1, tz);
  const from = shiftPeriodIn(end, period, -bucketCount, tz);
  return { from, to: end };
}

type VisibleEventsFilters = Omit<
  NonNullable<
    Parameters<ReturnType<typeof getEventRepository>["searchEvents"]>[0]
  >,
  "visibleWhere"
>;

/**
 * THE floored read of the events a person may see, shared by `search` and
 * `window` (one read path, never a second predicate): the `events`
 * VisibilityRule in SQL (`eventVisibleWhere`: events in a space the caller
 * sees, their own personal events, a session's events only when they may
 * read the session), then the roster rule on the rows' sessions
 * (`omitUnreadableSessionEvents`), then each subject's name where the caller
 * reads it (`resolveSubjectNames`, fail-open: an unreadable one has no name).
 * Every filter is ANDed onto the floor: it only narrows. `read` is the raw
 * SQL page, before the roster rule, so a keyset page knows where it ended.
 */
async function readVisibleEvents(
  ctx: Parameters<typeof eventVisibleWhereFor>[0] & {
    userId?: string | null;
  },
  filters: VisibleEventsFilters
) {
  const userId = requireUserId(ctx.userId);
  const read = await getEventRepository().searchEvents({
    ...filters,
    // One session asked: the floor checks that session once (finding 0e616b68).
    visibleWhere: eventVisibleWhereFor(
      ctx,
      filters.sessionId ? { sessionId: filters.sessionId } : {}
    ),
  });
  const events = await omitUnreadableSessionEvents(read, {
    userId,
    roster: rosterReadFor(ctx),
  });
  const subjectNameByKey = await resolveSubjectNames(events, userId);
  const named = events.map((event) => {
    const name =
      event.subjectType && event.subjectId
        ? subjectNameByKey.get(subjectKey(event.subjectType, event.subjectId))
        : undefined;
    return name ? { ...event, subjectName: name } : event;
  });
  return { read, events: named };
}

/** Newest first, then by id: the `(timestamp DESC, id DESC)` position. */
function byPositionDesc(
  a: { cursorAt?: string; id: string },
  b: { cursorAt?: string; id: string }
): number {
  // Fixed-width UTC ISO text and lowercase uuids: string order is time order
  // and Postgres' uuid order.
  const x = a.cursorAt ?? "";
  const y = b.cursorAt ?? "";
  if (x !== y) return x > y ? -1 : 1;
  return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
}

export const eventsRouter = router({
  /**
   * Log a new event.
   *
   * A caller may only ever assert INTENT (`.requested`) or a plain domain fact.
   * It may NOT assert a lifecycle-completion phase about itself.
   *
   * SECURITY — why `RESERVED_EVENT_PHASES` exists:
   * `.validated` is not a log line, it is a COMMAND. The materialization hook
   * (`setup-event-broadcasting.ts`) matches on that suffix alone and enqueues a
   * `materialize` job, which the worker executes — including a
   * `command.execute.validated` branch that runs `/bin/sh -c <data.command>` on
   * the pod host. Because this procedure accepted a free-form `eventType`, any
   * authenticated session could reach that branch, grant itself `owner` via
   * `workspace.join.validated`, or delete through the DESTRUCTIVE floor.
   * A client asserting a completion phase about its own request is a category
   * error, so rejecting these costs nothing legitimate: the real emitters are
   * the proposal approve-executors, which call `auditLog()` server-side and
   * never route through here.
   *
   * This is defence in depth, NOT the primary fix — the worker independently
   * verifies an approved proposal (see `handleMaterialize`), so any other way
   * of enqueueing a materialize job is closed too.
   */
  log: protectedProcedure
    .input(
      z.object({
        subjectId: z.string().uuid(),
        subjectType: subjectTypeSchema,
        eventType: z
          .string()
          .min(1)
          .refine((t) => !RESERVED_EVENT_PHASES.some((p) => t.endsWith(p)), {
            message:
              "eventType may not end in a reserved lifecycle phase " +
              `(${RESERVED_EVENT_PHASES.join(", ")}) — these are emitted ` +
              "server-side by the approval pipeline, not by clients.",
          }),
        data: z.record(z.string(), z.unknown()),
        metadata: z.record(z.string(), z.unknown()).optional(),
        version: z.number().int().positive(),
        source: EventSourceSchema.optional(),
        causationId: z.string().uuid().optional(),
        correlationId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const requestId = randomUUID();
      const correlationId = input.correlationId || randomUUID();

      // Create SynapEvent
      const event = createSynapEvent({
        type: input.eventType as EventType,
        userId,
        subjectId: input.subjectId,
        data: input.data,
        source: input.source || "api",
        requestId,
        correlationId,
        causationId: input.causationId,
        metadata: input.metadata,
      });

      // Append to Event Store (events are audit trail, no need to forward to job queue)
      const eventRepo = getEventRepository();
      const eventRecord = await eventRepo.append(event);

      return eventRecord;
    }),

  /**
   * Read events for the current user — the canonical query endpoint.
   *
   * Replaces the legacy `list` + `since` procedures (2026-05-11). One
   * shape, one wire field name (`type`), one set of filters.
   *
   * Scoping: USER-scoped — `userId = ctx.userId`. Matches the
   * `workspace_as_lens` principle: a user wants "everything that affected
   * me", not "everything that affected workspace X". Admins who need
   * cross-user search use `events.search` (gated).
   *
   * Two output shapes selected via `lean`:
   *   • `lean: false` (default) — full record: id, timestamp, type,
   *     subjectType, subjectId, data, metadata, source, correlationId,
   *     userId. Use for human-readable activity streams.
   *   • `lean: true`            — { id, timestamp, type, subjectType,
   *     subjectId }. Use for high-frequency polling where you only need
   *     to know "what changed" to invalidate caches.
   *
   * Date inputs use `z.coerce.date()` so callers using either the typed
   * tRPC client (Date via superjson) or raw `fetch` (ISO string in the
   * `?input=` envelope) both work without a serialization helper.
   *
   * Polling pattern:
   *   every 30s:
   *     const events = await trpc.events.read.query({
   *       since: lastSyncAt, lean: true,
   *     })
   *     for each event: queryClient.invalidateQueries({ queryKey: [...] })
   *     lastSyncAt = now
   */
  read: protectedProcedure
    .input(
      z.object({
        since: z.coerce.date().optional(),
        until: z.coerce.date().optional(),
        type: z.string().optional(),
        subjectType: subjectTypeSchema.optional(),
        /**
         * Narrow the stream to ONE workspace. The floor is unchanged — the read
         * is already scoped to `userId` — so this only ever narrows.
         *
         * It exists because the activity feed (`signals.list` history lens)
         * scopes its proposals half by workspace and had no way to scope its
         * events half: a user viewing one workspace saw that workspace's
         * decisions beside every workspace's events. Omitted = every workspace,
         * exactly as before.
         *
         * Lens semantics match the notification centre: the named workspace's
         * rows PLUS pod-wide rows (`workspace_id IS NULL`), which belong to
         * every workspace. Another workspace's rows are excluded.
         */
        workspaceId: z.string().optional(),
        /**
         * Narrow the stream to ONE focus session — every event that happened
         * inside that unit of work.
         *
         * `events.session_id` (migration 0241) had no reader outside the graph
         * service: the spine was written and never queried, so a session could
         * not show its own history. This is the reader, and it only ever
         * narrows the existing `userId` floor.
         *
         * A project is `projectId` below: `events` carries no `project_id`
         * column, so a project is read through what is filed in it.
         */
        sessionId: z.string().uuid().optional(),
        /**
         * Narrow the stream to ONE project: the events of the records filed
         * into it and of its sessions, resolved at read time
         * (`resolveProjectHappenedScope`, founder answer "project-activity"),
         * so a record filed later brings its past. Narrows the floor only.
         */
        projectId: z.string().uuid().optional(),
        /**
         * Narrow the stream to ONE application — every event a write made with
         * that app's key produced (`events.app_id`, the app's `public_id`).
         *
         * `events.app_id` has carried the attribution since 0310 with no
         * reader; this is the reader, and like `sessionId` it only ever narrows
         * the existing `userId` floor. It is what lets an app's own page answer
         * "what has this app done?" rather than only "what may it touch?".
         */
        appId: z.string().min(1).max(200).optional(),
        limit: z.number().min(1).max(500).default(50),
        /**
         * Skip this many rows of the SAME ordered read — the "Load more" door
         * for a full stream (an app's own activity page). The repository has
         * always ordered `timestamp DESC`; this exposes its existing `offset`.
         *
         * Deliberately NOT timestamp paging via `until`: that bound is
         * INCLUSIVE, so a client walking backwards would re-fetch its boundary
         * row and stall, and retreating by a millisecond would SKIP rows a
         * batch write landed in the same millisecond as. Offset is exact; a
         * caller still dedupes by `id`, because a new event arriving between
         * two pages shifts everything down by one.
         */
        offset: z.number().int().min(0).optional(),
        lean: z.boolean().default(false),
        /**
         * Only rows that become a Happened DATA line (`happenedItemOfEvent`):
         * record changes — `{subject}.{create|update|delete|archive|restore}
         * .completed` — and the connection LIFECYCLE families
         * (`LIFECYCLE_LINE_SUBJECTS`) at `.completed`, filtered in SQL BEFORE
         * the limit. The
         * lens page's Happened reads this way, so governance phases never use
         * up its page.
         */
        dataLines: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const eventRepo = getEventRepository();
      const project = input.projectId
        ? await resolveProjectHappenedScope(
            AccessContext.from(ctx),
            input.projectId
          )
        : null;
      if (project?.status === "not_found") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No project with that id that you can see.",
        });
      }

      const events = await eventRepo.searchEvents({
        userId,
        ...(project?.status === "ok" ? { scope: project.scope } : {}),
        eventType: input.type,
        subjectType: input.subjectType,
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        appId: input.appId,
        // The notif-center lens: a workspace narrowing still shows the
        // pod-wide rows that belong to every workspace. An `eq` never matches
        // NULL, so without this the feed drops them silently.
        includePodWide: true,
        // No start given: a constant default floor (THE time caps), so the
        // hypertable never plans every chunk for a feed.
        fromDate:
          input.since ??
          (input.sessionId || input.appId
            ? undefined
            : happenedDefaultSince(input.until ?? new Date())),
        toDate: input.until,
        limit: input.limit,
        offset: input.offset,
        ...(input.dataLines
          ? {
              dataLines: {
                recordActions: EVENT_ACTIONS,
                lifecycleSubjects: LIFECYCLE_LINE_SUBJECTS,
              },
            }
          : {}),
      });

      return events.map((e) => {
        const base = {
          id: e.id,
          timestamp: e.timestamp,
          type: e.eventType,
          subjectType: e.subjectType,
          subjectId: e.subjectId,
        };
        if (input.lean) return base;
        return {
          ...base,
          data: e.data,
          metadata: e.metadata,
          source: e.source,
          correlationId: e.correlationId,
          userId: e.userId,
        };
      });
    }),

  /**
   * Search the events the caller may see.
   *
   * The floor is the `events` VisibilityRule (`eventVisibleWhere`): events in
   * a workspace the caller can see, their own personal (NULL-workspace)
   * events, and a session's events only when they may read the session. Every
   * input is a filter ANDed onto that floor — `workspaceId` and `userId`
   * narrow, they never grant.
   *
   * There used to be a "system admin" branch here: anyone who owned ANY
   * workspace searched every user's events pod-wide, and `workspaceId` was
   * checked but never applied to the query. Both are gone (2026-09-27).
   */
  search: protectedProcedure
    .input(
      z.object({
        /** Narrow to one actor's events — within the caller's floor. */
        userId: z.string().optional(),
        eventType: z.string().optional(),
        subjectType: subjectTypeSchema.optional(),
        subjectId: z.string().optional(),
        // Multi-subject filter: union of these subjects' events (e.g. a
        // campaign timeline showing all its members' activity). Unioned with
        // `subjectId` if both are given. Capped at 200 to bound the IN clause.
        subjectIds: z.array(z.string()).max(200).optional(),
        correlationId: z.string().optional(),
        /** Same session lens as `read` — `events.session_id`, narrowing only. */
        sessionId: z.string().uuid().optional(),
        fromDate: z.date().optional(),
        toDate: z.date().optional(),
        limit: z.number().min(1).max(100).default(50),
        offset: z.number().min(0).default(0),
        /** Narrow to ONE workspace (strictly: no pod-wide rows). */
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // The floored read, named (see `readVisibleEvents`). This is the door
      // relay's activity feed reads: before the names, a row rendered as a
      // bare "Created" with nothing to say WHAT was created. The name
      // resolver costs one batched, floored query per DISTINCT subject type
      // (≤8), and this page is capped at `limit.max(100)`.
      const { events } = await readVisibleEvents(ctx, {
        userId: input.userId,
        workspaceId: input.workspaceId,
        eventType: input.eventType,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        subjectIds: input.subjectIds,
        correlationId: input.correlationId,
        sessionId: input.sessionId,
        fromDate:
          input.fromDate ??
          // Narrowed by an identity: a history its callers page to the
          // start (ThingHistory, AppActivityPage): no default.
          (input.userId ||
          input.subjectId ||
          input.subjectIds?.length ||
          input.correlationId ||
          input.sessionId
            ? undefined
            : happenedDefaultSince(input.toDate ?? new Date())),
        toDate: input.toDate,
        limit: input.limit,
        offset: input.offset,
      });
      return events;
    }),

  /**
   * WHAT HAPPENED IN A WINDOW (frame contract 33, `events.window`): the events
   * the caller may see in `[from, to)`, newest first, lean (never a payload),
   * one keyset page at a time. The same floored read as `search`
   * (`readVisibleEvents`), always bounded in time: `from` and `to` are
   * required and at most `TIME_READ_MAX_DAYS` apart, so the hypertable plans
   * and scans only the chunks of the window.
   *
   * Scope narrows only: a space (`workspaceId`: its rows and the pod-wide
   * ones, the lens `read` and the notification centre use), one session,
   * some subjects. Intent phases (`*.requested`, `*.validated`) are left out
   * unless `types` names the types to read. A wrong window or cursor is a
   * 400; a failed read throws, never an empty page.
   */
  window: protectedProcedure
    .input(
      z.object({
        /** Inclusive (ISO-8601). */
        from: z.coerce.date(),
        /** Exclusive: consecutive windows tile. */
        to: z.coerce.date(),
        workspaceId: z.string().uuid().optional(),
        sessionId: z.string().uuid().optional(),
        /**
         * One project: the events of the records filed into it and of its
         * sessions, resolved at read time (`resolveProjectHappenedScope`).
         */
        projectId: z.string().uuid().optional(),
        /** The things whose events are read (an entity, a session...). */
        subjectIds: z.array(z.string().min(1).max(200)).max(50).optional(),
        /** Exact event types; naming them reads their intent phases too. */
        types: z.array(z.string().min(1).max(200)).max(20).optional(),
        subjectTypes: z.array(z.string().min(1).max(64)).max(20).optional(),
        /** The `nextCursor` of the previous page. */
        cursor: z.string().min(1).max(200).optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(EVENTS_WINDOW_MAX_LIMIT)
          .default(EVENTS_WINDOW_DEFAULT_LIMIT),
      })
    )
    .query(async ({ ctx, input }): Promise<EventsWindowAnswer> => {
      // Named subjects are read through the subject index, whose leading
      // column is the subject TYPE: untyped, 50 subjects cost 300-430 ms at
      // any width (MEASURED, founder's pod), typed ~4 ms. Refused, with why.
      if (input.subjectIds?.length && !input.subjectTypes?.length) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "`subjectIds` needs `subjectTypes`: name what kind of things they are (entity, focus_session...).",
        });
      }
      // The cap scales with how narrow the read is (THE time caps,
      // `TIME_READ_CAPS.happened`): a month wide, a quarter for one session
      // or named types, a year for named subjects of named types.
      const maxDays = happenedWindowMaxDays({
        subjectIds: input.subjectIds?.length,
        subjectTypes: Boolean(input.subjectTypes?.length),
        sessionId: Boolean(input.sessionId),
        types: Boolean(input.types?.length),
        projectId: Boolean(input.projectId),
      });
      const problem = timeWindowProblem(
        input.from,
        input.to,
        maxDays,
        happenedWiderWith(maxDays, {
          narrowed: "a sessionId or event types",
          named: `at most ${TIME_READ_CAPS.happened.namedMax} subjectIds with their subjectTypes`,
        })
      );
      if (problem)
        throw new TRPCError({ code: "BAD_REQUEST", message: problem });
      const before = input.cursor
        ? decodeEventsWindowCursor(input.cursor)
        : undefined;
      if (before === null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "`cursor` is not a page's nextCursor.",
        });
      }
      // A project: its records and sessions, read once, bounded; the events
      // floor below still applies (the scope only narrows).
      const project = input.projectId
        ? await resolveProjectHappenedScope(
            AccessContext.from(ctx),
            input.projectId
          )
        : null;
      if (project?.status === "not_found") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No project with that id that you can see.",
        });
      }
      const filters: VisibleEventsFilters = {
        fromDate: input.from,
        toDateExclusive: input.to,
        workspaceId: input.workspaceId,
        ...(project?.status === "ok" ? { scope: project.scope } : {}),
        includePodWide: true,
        sessionId: input.sessionId,
        subjectIds: input.subjectIds,
        types: input.types,
        subjectTypes: input.subjectTypes,
        excludePhases: input.types?.length
          ? undefined
          : [...EVENTS_WINDOW_INTENT_PHASES],
        ...(before ? { before } : {}),
        lean: true,
        // By timestamp alone: the index walks backward and stops at the
        // limit. With `id` too the hot chunk is sorted whole first (617-648
        // ms a pod-wide page, MEASURED); the tie at the page's edge is
        // settled below.
        orderByTimestampOnly: true,
      };
      // One row past the page says whether another page exists.
      const first = await readVisibleEvents(ctx, {
        ...filters,
        limit: input.limit + 1,
      });
      const rows = [...first.read].sort(byPositionDesc);
      let page = rows.slice(0, input.limit);
      const named = new Map(first.events.map((e) => [e.id, e]));
      const edge = page[page.length - 1]?.cursorAt;
      if (
        rows.length > input.limit &&
        edge &&
        rows[input.limit]!.cursorAt === edge
      ) {
        // A tie crosses the page's edge: SQL returned only some of the rows
        // of that instant, in no set order. Read that instant's rows in the
        // full position order (an index probe on the timestamp, then a sort
        // of that one instant), so the cursor never skips or repeats one.
        const tie = await readVisibleEvents(ctx, {
          ...filters,
          atTimestamp: edge,
          orderByTimestampOnly: false,
          limit: input.limit,
        });
        for (const e of tie.events) named.set(e.id, e);
        page = [
          ...page.filter((r) => r.cursorAt !== edge),
          ...[...tie.read].sort(byPositionDesc),
        ].slice(0, input.limit);
      }
      const last = page[page.length - 1];
      return {
        from: input.from.toISOString(),
        to: input.to.toISOString(),
        // The page's rows in position order; a row the roster rule withheld
        // (`readVisibleEvents`) is left out, never named.
        items: page
          .flatMap((r) => {
            const e = named.get(r.id);
            return e ? [e] : [];
          })
          .map((e) => ({
            id: e.id,
            at: e.cursorAt ?? e.timestamp.toISOString(),
            type: e.eventType,
            subject:
              e.subjectType && e.subjectId
                ? {
                    type: e.subjectType,
                    id: e.subjectId,
                    ...("subjectName" in e && e.subjectName
                      ? { name: e.subjectName }
                      : {}),
                  }
                : null,
            workspaceId: e.workspaceId ?? null,
            sessionId: e.sessionId ?? null,
            // An event that NAMES its agent is the agent's: the repository
            // echo and the owed facts carry `agentUserId` and never claim
            // `isAgent` (the ungoverned-write ceiling counts that flag), so
            // the name alone says who acted.
            actor: e.agentUserId
              ? { kind: "agent" as const, id: e.agentUserId }
              : e.isAgent
                ? null
                : e.userId
                  ? { kind: "person" as const, id: e.userId }
                  : null,
          })),
        nextCursor:
          rows.length > input.limit && last?.cursorAt
            ? encodeEventsWindowCursor(last.cursorAt, last.id)
            : null,
        // The project held more records or sessions than one read names.
        ...(project?.status === "ok" && project.truncated
          ? { truncated: "scope" as const }
          : {}),
      };
    }),

  /**
   * Pod admin: what was done to apps, sign-in apps, MCP clients and computers,
   * by anyone. Their events carry no space, so `search` shows each only to its
   * actor and an admin could not audit another member's app or computer.
   *
   * The floor is `adminAuditEventWhere` — the subject-type allowlist plus the
   * session floor — never the whole log: an id outside the allowlist returns
   * nothing. Person-only: a key (agent, computer, a person's own) is refused
   * even when it acts for a pod admin.
   */
  adminSubjectActivity: podAdminProcedure
    .input(
      z.object({
        /** The object's id plus any id its acts are recorded on (its keys). */
        subjectIds: z.array(z.string().min(1).max(200)).min(1).max(200),
        /** Narrow to writes made with this app's key (`events.app_id`). */
        appId: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, "Read the pod's activity while signed in.");
      return getEventRepository().searchEvents({
        visibleWhere: adminAuditEventWhere({
          userId: requireUserId(ctx.userId),
          roster: rosterReadFor(ctx),
        }),
        subjectIds: input.subjectIds,
        appId: input.appId,
        limit: input.limit,
        offset: input.offset,
      });
    }),

  /**
   * Return the event timeline for a focus session's IS correlationId,
   * ordered chronologically. The correlationId on focus_sessions is a text
   * column but events.correlation_id is uuid — the repository casts via
   * ::uuid[] so a non-uuid value is rejected at the DB level.
   *
   * SECURITY: tenancy-clamped to ctx.userId — another user's events that
   * happen to share the same correlationId are never returned.
   */
  listByCorrelationId: protectedProcedure
    .input(z.object({ correlationId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const eventRepo = getEventRepository();
      const events = await eventRepo.getCorrelatedEvents(
        input.correlationId,
        userId
      );
      return events.map((e) => ({
        id: e.id,
        timestamp: e.timestamp,
        type: e.eventType,
        subjectType: e.subjectType,
        subjectId: e.subjectId,
        data: e.data,
        metadata: e.metadata,
        source: e.source,
        correlationId: e.correlationId,
        userId: e.userId,
      }));
    }),

  /**
   * Scoped event activity buckets for charts.
   *
   * This intentionally returns aggregate points instead of raw event rows so
   * entity-detail/chart widgets can show time dimension without broad event-log
   * reads. Results are always clamped to the current user; workspace filtering
   * additionally verifies workspace membership.
   */
  aggregateTimeSeries: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().optional(),
        subjectId: z.string().optional(),
        subjectType: subjectTypeSchema.optional(),
        profileSlug: z.string().optional(),
        eventTypes: z.array(z.string().min(1)).optional(),
        period: TimeSeriesPeriodSchema.default("week"),
        /**
         * The IANA zone days, weeks and months are cut in. Default: the
         * person's own zone (`users.timezone`).
         */
        timeZone: z
          .string()
          .refine(isTimeZone, "an IANA time zone name, e.g. Europe/Paris")
          .optional(),
        range: z
          .object({
            from: z.coerce.date(),
            to: z.coerce.date(),
          })
          .optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const eventRepo = getEventRepository();

      if (input.workspaceId) {
        const membership = await db.query.workspaceMembers.findFirst({
          where: (members, { and, eq }) =>
            and(
              eq(members.workspaceId, input.workspaceId!),
              eq(members.userId, userId)
            ),
        });
        if (!membership) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Cannot aggregate events for this workspace",
          });
        }
      }

      const tz = input.timeZone ?? (await personTimeZone(db, userId));
      const fallbackRange = defaultRange(input.period, tz);
      const askedFrom = input.range?.from ?? fallbackRange.from;
      const toDate = input.range?.to ?? fallbackRange.to;
      // The time caps (`TIME_READ_CAPS`, one ladder per scope): a chart of
      // one named subject of a named type reads up to a year, a narrower
      // scope less. A wider ask is cut to its latest whole periods within
      // the cap, and says so (`truncated`), never silently.
      const maxDays = happenedWindowMaxDays({
        subjectIds: input.subjectId ? 1 : 0,
        subjectTypes: Boolean(input.subjectType),
        types: Boolean(input.eventTypes?.length),
      });
      const capFrom = new Date(toDate.getTime() - maxDays * DAY_MS);
      const truncated = askedFrom.getTime() < capFrom.getTime();
      // Not cut: the first bucket is the period `askedFrom` falls in, counted
      // from `askedFrom` on. Cut: the first WHOLE period inside the cap.
      let fromDate = askedFrom;
      let firstBucket = periodStartIn(askedFrom, input.period, tz);
      if (truncated) {
        firstBucket = periodStartIn(capFrom, input.period, tz);
        if (firstBucket.getTime() < capFrom.getTime()) {
          firstBucket = shiftPeriodIn(firstBucket, input.period, 1, tz);
        }
        fromDate = firstBucket;
      }
      const bucketStarts: Date[] = [];
      for (
        let cursor = firstBucket;
        cursor.getTime() < toDate.getTime();
        cursor = shiftPeriodIn(cursor, input.period, 1, tz)
      ) {
        bucketStarts.push(cursor);
      }

      // Counted in SQL, bucketed in the zone: every event of the window
      // counts (the previous read stopped at 5,000 rows, newest first, and
      // said nothing).
      const counts = await eventRepo.countEventsPerPeriod({
        userId,
        fromDate,
        toDate,
        period: input.period,
        timeZone: tz,
        workspaceId: input.workspaceId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        eventTypes: input.eventTypes,
        profileSlug: input.profileSlug,
      });
      const byBucket = new Map(
        counts.map((c) => [c.bucket.getTime(), c.count])
      );

      return {
        points: bucketStarts.map((start) => ({
          x: start.toISOString(),
          y: byBucket.get(start.getTime()) ?? 0,
        })),
        truncated,
      };
    }),

  /**
   * Count events (for pagination/analytics) — the same floor as `search`,
   * with `userId` and `workspaceId` as narrowing filters.
   */
  count: protectedProcedure
    .input(
      z.object({
        userId: z.string().optional(),
        eventType: z.string().optional(),
        subjectType: subjectTypeSchema.optional(),
        fromDate: z.date().optional(),
        toDate: z.date().optional(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const eventRepo = getEventRepository();
      const count = await eventRepo.countEvents({
        visibleWhere: eventVisibleWhereFor(ctx),
        userId: input.userId,
        workspaceId: input.workspaceId,
        eventType: input.eventType,
        subjectType: input.subjectType,
        // The same default floor as `search`, so a count pages what it counts.
        fromDate:
          (input.fromDate ?? input.userId)
            ? undefined
            : happenedDefaultSince(input.toDate ?? new Date()),
        toDate: input.toDate,
      });

      return { count };
    }),
});
