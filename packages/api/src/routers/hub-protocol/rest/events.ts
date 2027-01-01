/**
 * Hub Protocol REST — events query (`query_recent_events` tool for IS agents)
 * + live SSE stream for external subscribers (external agents, OpenWebUI mirror,
 * connectors that previously polled).
 */

import { randomUUID } from "crypto";

import { z } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";

import { dispatchOwed, oweEvent } from "@synap/events";
import {
  eventRepository,
  db,
  notifications,
  and,
  eq,
  gte,
  loadAgentDisplayName,
  type EventRecord,
} from "@synap/database";

import { eventStreamManager } from "../../../event-stream-manager.js";
import { NotificationService } from "../../../notifications/NotificationService.js";
import { RUN_FAILED } from "../../../notifications/notice-subject.js";
import { emitChatEvent } from "../../../utils/chat-realtime-broadcast.js";
import { stillAdmitted } from "../_middleware/still-admitted.js";
import { ErrorSchema, uuidQueryParam } from "./_codecs/_openapi.js";
import { ListEventsQuerySchema, WireEventSchema } from "./_codecs/misc.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  actingPerson,
  mayWriteStoredRow,
} from "../../../utils/stored-row-write.js";
import {
  getUserAccessibleWorkspaceIds,
  hasScope,
  isUuid,
  logger,
  resolveActingContext,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";

/**
 * Collapse repeated agent-failure alerts for the SAME (workspace, agent) within
 * this window — one flaky automation must not spam every member each tick.
 */
const AGENT_FAILURE_RENOTIFY_COOLDOWN_MS = 60 * 60 * 1000; // 1h

/**
 * Body contract for POST /agent-runs. costUsd is nullable (NULL = provider did
 * not report a price — honest, never a fabricated 0). latencyMs / toolCount /
 * runStatus are required; everything else is optional.
 *
 * `workspaceId` is NULLABLE + OPTIONAL because a pod-scoped run has no
 * workspace BY DESIGN: the personal/Companion channel is `scope: 'pod'` with
 * `workspaceId: null`, so nearly every Companion turn was UNREPRESENTABLE under
 * the previous `z.string()` and 400'd at the door — which is why 206 completed
 * agent turns produced ZERO agent-run rows. Everything downstream was already
 * null-ready: `events.workspace_id` is nullable by design, `listAgentRuns`
 * applies its workspace predicate only `if (filters.workspaceId)`, and the
 * tRPC/REST readers are user-scoped (workspaceId narrows, never widens). The
 * only thing that needed a decision was the failure notification — see below.
 */
/** A sender's key (body or `Idempotency-Key` header): bounded, it is indexed. */
const SenderKeySchema = z.string().min(1).max(256).optional();

const AgentRunBodySchema = z.object({
  workspaceId: uuidQueryParam.nullable().optional(),
  agentUserId: z.string(),
  agentType: z.string(),
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  correlationId: z.string().uuid().optional(),
  tokensIn: z.number().int().optional(),
  tokensOut: z.number().int().optional(),
  tokensTotal: z.number().int().optional(),
  costUsd: z.number().nullable().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  latencyMs: z.number().int(),
  toolCount: z.number().int(),
  toolsUsed: z.array(z.string()).optional(),
  runStatus: z.enum(["succeeded", "failed"]),
  finishReason: z.string().optional(),
  errorMessage: z.string().optional(),
  summary: z.string().optional(),
  /**
   * The sender's key for this run (or the `Idempotency-Key` header): a retry
   * with the same key records the run once and answers its ids.
   */
  idempotencyKey: SenderKeySchema,
});

/** The dedupe key of an agent run: its user, its sender, the sender's key. */
export function agentRunDedupeKey(
  userId: string,
  sender: string,
  key: string
): string {
  return `agent-run:${userId}:${sender}:${key}`;
}

export function registerEventsRoutes(app: HubHono): void {
  // ── OpenAPI metadata for /events (NOT /events/stream — SSE) ──────────────
  registerOpenApi(app, {
    method: "get",
    path: "/events",
    tags: ["Events"],
    summary: "List recent events for a user",
    description:
      "Returns events from the event log filtered by type/subject/window, and optionally by producer: `agentUserId` (everything one agent did), `isAgent` (agent- vs human-produced), `correlationId` (one request chain) and `sessionId` (what one focus session produced). Default window is 7 days; default limit is 50, hard-capped at 200.",
    request: {
      query: ListEventsQuerySchema,
    },
    responses: {
      200: {
        description: "Events array (newest first)",
        schema: z.object({
          events: z.array(WireEventSchema),
          nextOffset: z.number().int().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /events
   * Query the event log for IS agents (query_recent_events tool).
   * Supports: userId, workspaceId, type, subjectType, subjectId, sessionId, fromDate, toDate, offset, limit.
   */
  app.get("/events", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    // Pin to the authenticated owner — never the caller-supplied query userId
    // (it let an agent key read another user's event log).
    const userId = c.get("userId") as string;
    const type = c.req.query("type");
    const subjectType = c.req.query("subjectType");
    const subjectId = c.req.query("subjectId");
    const fromDateStr = c.req.query("fromDate");
    const toDateStr = c.req.query("toDate");
    const limitRaw = parseInt(c.req.query("limit") ?? "50", 10);
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(limitRaw, 1), 200)
      : 50;
    const offsetRaw = c.req.query("offset");
    const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return c.json({ error: "offset must be a non-negative integer" }, 400);
    }
    const fromDate = fromDateStr ? new Date(fromDateStr) : undefined;
    if (fromDate && Number.isNaN(fromDate.getTime())) {
      return c.json({ error: "fromDate must be an ISO timestamp" }, 400);
    }
    const toDate = toDateStr ? new Date(toDateStr) : undefined;
    if (toDate && Number.isNaN(toDate.getTime())) {
      return c.json({ error: "toDate must be an ISO timestamp" }, 400);
    }

    // "What did this agent do?" — the reader for `events.agent_user_id` (indexed
    // since 0131). `agentUserId` is a TEXT column (Kratos identity id), so it is
    // NOT uuid-shape-checked; `correlationId` IS a uuid column, and a malformed
    // value there makes Postgres throw — which this route's catch would report as
    // a 500 (a client error dressed as a server fault). Shape-check it up front
    // and 400 instead.
    const agentUserId = c.req.query("agentUserId");
    const correlationId = c.req.query("correlationId");
    if (correlationId && !isUuid(correlationId)) {
      return c.json({ error: "correlationId must be a UUID" }, 400);
    }
    // "Everything one session produced" (`events.session_id`, indexed since
    // 0241); a uuid column, so shape-checked like `correlationId`.
    const sessionId = c.req.query("sessionId");
    if (sessionId && !isUuid(sessionId)) {
      return c.json({ error: "sessionId must be a UUID" }, 400);
    }
    const isAgentRaw = c.req.query("isAgent");
    if (isAgentRaw !== undefined && !["true", "false"].includes(isAgentRaw)) {
      return c.json({ error: "isAgent must be 'true' or 'false'" }, 400);
    }
    const isAgent =
      isAgentRaw === undefined ? undefined : isAgentRaw === "true";

    // "Ungoverned AI write" blind spot (0231): agent writes that executed with
    // no proposal behind them (is_agent = true AND proposal_id IS NULL, on the
    // `.completed` event). Reuses this route's existing owner-pinned scoping.
    const ungovernedRaw = c.req.query("ungoverned");
    if (
      ungovernedRaw !== undefined &&
      !["true", "false"].includes(ungovernedRaw)
    ) {
      return c.json({ error: "ungoverned must be 'true' or 'false'" }, 400);
    }
    const ungoverned = ungovernedRaw === "true";

    if (!userId) return c.json({ error: "userId is required" }, 400);

    try {
      const events = await eventRepository.searchEvents({
        userId,
        eventType: type,
        subjectType: subjectType as any,
        subjectId,
        agentUserId,
        correlationId,
        sessionId,
        isAgent,
        ungoverned,
        fromDate: fromDate ?? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        toDate,
        limit,
        offset,
      });
      // A full page may have more behind it: hand back the next offset.
      return c.json({
        events,
        ...(events.length === limit ? { nextOffset: offset + limit } : {}),
      });
    } catch (err) {
      logger.error({ err, userId }, "listEvents failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /events/stream — Server-Sent Events
   *
   * Long-lived SSE connection that pushes Synap event-chain events to the
   * subscriber in real time. Replaces polling for an agent mirror, OpenWebUI
   * sync, and other external integrations.
   *
   * Auth: `hub-protocol.read` scope, Bearer API key (handled by upstream
   * middleware). Server clamps every event to the bearer-key user — never
   * trust the client to scope itself.
   *
   * Query params (all optional):
   *   ?entityType=<subjectType>  — e.g. "entity", "relation". Matched against
   *                                 events.subject_type.
   *   ?workspaceId=<id>           — matched against event.data.workspaceId.
   *                                 If the user is not a member of this
   *                                 workspace, the filter is silently dropped
   *                                 to "all my workspaces" (we never return a
   *                                 401 for an inaccessible workspace).
   *   ?since=<ISO timestamp>      — backfill catch-up: emit any events newer
   *                                 than `since` before going live. Use the
   *                                 ID of the last received event with a small
   *                                 negative skew to backfill missed events on
   *                                 reconnect.
   *
   * Emitted SSE frames:
   *   event: event       data: <EventRecord JSON>      id: <eventId>
   *   event: heartbeat   data: ""                       (every 30s, keeps
   *                                                      proxies — nginx,
   *                                                      Cloudflare — from
   *                                                      timing the connection
   *                                                      out)
   *
   * The stream ends at a heartbeat once whoever it reads for holds no access to
   * the pod, or its key no longer works (`stillAdmitted`); reconnecting then
   * says why.
   *
   * Reconnection: clients should track the last-seen event id (or its
   * timestamp) and reconnect with `?since=<timestamp>` to backfill missed
   * events.
   *
   * Delivery semantics: exactly-after-subscribe with at-least-once across the
   * subscribe/catch-up boundary. The handler subscribes to live events FIRST
   * and buffers them in-process while it drains the catch-up window from the
   * event log; once catch-up is flushed, the buffer is replayed and the
   * subscription is switched to direct write-through. This closes the race
   * window where events emitted between catch-up and subscribe would have
   * been lost. Because catch-up and the buffered live tail can overlap, the
   * SAME event may be delivered twice across that boundary — and across a
   * reconnect using `?since=` — so **consumers MUST dedupe by event id**.
   *
   * The buffer is capped at 1000 events; if the catch-up drain takes
   * pathologically long and the cap is exceeded, the overflow events are
   * dropped from the buffer (and a warning is logged). They are not lost
   * permanently — they remain in the event log and will be redelivered when
   * the client reconnects with an updated `?since=` timestamp.
   */
  app.get("/events/stream", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const userId = c.get("userId") as string;
    const entityType = c.req.query("entityType");
    const workspaceIdParam = c.req.query("workspaceId");
    const since = c.req.query("since");

    // Clamp filters to what this user can see. We never reject for an
    // unknown/forbidden workspaceId — we silently drop the filter so the
    // caller doesn't gain side-channel info. The user only ever sees events
    // for their own userId.
    let allowedWorkspaceIds: string[] | undefined;
    let allowedSingleWorkspaceId: string | null = null;

    if (workspaceIdParam) {
      const accessibleWs = await getUserAccessibleWorkspaceIds(userId);
      if (accessibleWs.includes(workspaceIdParam)) {
        allowedSingleWorkspaceId = workspaceIdParam;
      } else {
        // Unknown / forbidden workspace — fall back to "all my workspaces".
        allowedWorkspaceIds = accessibleWs;
        logger.warn(
          { userId, workspaceIdParam },
          "events/stream: requested workspace not accessible — falling back to user-wide stream"
        );
      }
    }

    // SSE response headers are set by streamSSE; we add a couple extra to
    // disable proxy buffering. Setting them on the context BEFORE returning
    // streamSSE so they make it into the response.
    c.header("X-Accel-Buffering", "no");
    c.header("X-Synap-Stream", "events");

    return streamSSE(c, async (stream) => {
      let unsubscribe: (() => void) | null = null;
      let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
      let aborted = false;
      let end: () => void = () => undefined;

      // Subscriber starts in `buffering` mode: incoming events are queued
      // (not written) until catch-up has been drained. After catch-up + the
      // buffer drain, mode flips to `live` and writes go straight through.
      // This closes the gap between catch-up read and subscription attach
      // that would otherwise lose events emitted in that window.
      let mode: "buffering" | "live" = "buffering";
      const buffer: EventRecord[] = [];
      const BUFFER_CAP = 1000;
      let bufferOverflowCount = 0;

      const cleanup = () => {
        aborted = true;
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch (err) {
            logger.warn({ err }, "events/stream unsubscribe failed");
          }
          unsubscribe = null;
        }
        if (heartbeatInterval) {
          clearInterval(heartbeatInterval);
          heartbeatInterval = null;
        }
      };

      stream.onAbort(() => {
        cleanup();
      });

      try {
        // 1. Subscribe FIRST. While in `buffering` mode, every live event is
        //    pushed into a local queue rather than written to the stream.
        //    eventStreamManager.subscribe is synchronous (it just registers
        //    an in-memory subscriber), so there is no await gap here — any
        //    event broadcast on the next tick of the event loop will be
        //    captured by this subscriber.
        unsubscribe = eventStreamManager.subscribe({
          filter: {
            userId,
            entityType,
            workspaceId: allowedSingleWorkspaceId,
            workspaceIds: allowedWorkspaceIds,
          },
          onEvent: async (evt) => {
            if (aborted) return;
            if (mode === "buffering") {
              if (buffer.length < BUFFER_CAP) {
                buffer.push(evt);
              } else {
                // Cap exceeded: drop and count. The dropped event is still
                // durably in the event log; the client will pick it up on
                // the next reconnect via `?since=`.
                bufferOverflowCount++;
              }
              return;
            }
            try {
              await stream.writeSSE({
                event: "event",
                id: evt.id,
                data: JSON.stringify(evt),
              });
            } catch (err) {
              logger.warn(
                { err, userId, eventId: evt.id },
                "events/stream writeSSE failed — closing stream"
              );
              cleanup();
            }
          },
        });

        // 2. Drain catch-up. Drain any events newer than `since` for the
        //    caller — same logic as GET /events, just streamed. We pass
        //    workspaceId when the caller asked for one and is allowed;
        //    otherwise we let EventRepository.searchEvents return events
        //    for the user across all their workspaces (it'll naturally be
        //    clamped by user_id).
        if (since) {
          let sinceDate: Date | null = null;
          try {
            sinceDate = new Date(since);
            if (Number.isNaN(sinceDate.getTime())) sinceDate = null;
          } catch {
            sinceDate = null;
          }
          if (sinceDate) {
            const catchUp = await eventRepository.searchEvents({
              userId,
              subjectType: entityType,
              workspaceId: allowedSingleWorkspaceId ?? undefined,
              fromDate: sinceDate,
              limit: 500,
            });
            // searchEvents returns DESC by timestamp; flip to ASC for replay.
            for (let i = catchUp.length - 1; i >= 0; i--) {
              if (aborted) return;
              const evt = catchUp[i];
              // If we fell back to "all my workspaces", apply the additional
              // workspace clamp here (searchEvents only takes a single ID).
              if (allowedWorkspaceIds) {
                const wsId =
                  typeof evt.data === "object" && evt.data !== null
                    ? ((evt.data as Record<string, unknown>).workspaceId as
                        string | undefined | null)
                    : undefined;
                if (wsId && !allowedWorkspaceIds.includes(wsId)) continue;
              }
              try {
                await stream.writeSSE({
                  event: "event",
                  id: evt.id,
                  data: JSON.stringify(evt),
                });
              } catch (err) {
                logger.warn(
                  { err, userId, eventId: evt.id },
                  "events/stream writeSSE failed during catch-up — closing stream"
                );
                cleanup();
                return;
              }
            }
          }
        }

        if (aborted) return;

        // 3. Drain the buffered live events. Some of these may duplicate
        //    catch-up rows (an event written to the log AND broadcast over
        //    the in-memory bus before we finished step 2). That's the
        //    documented behavior — consumers dedupe by event id.
        //
        //    NOTE: the mode switch must happen AFTER this loop, otherwise
        //    events arriving during the drain would race between the buffer
        //    push and the direct write-through path.
        for (const evt of buffer) {
          if (aborted) return;
          try {
            await stream.writeSSE({
              event: "event",
              id: evt.id,
              data: JSON.stringify(evt),
            });
          } catch (err) {
            logger.warn(
              { err, userId, eventId: evt.id },
              "events/stream writeSSE failed during buffer drain — closing stream"
            );
            cleanup();
            return;
          }
        }
        buffer.length = 0;

        if (bufferOverflowCount > 0) {
          logger.warn(
            { userId, bufferOverflowCount, cap: BUFFER_CAP },
            "events/stream buffer cap exceeded during catch-up — overflow events will be redelivered on reconnect via ?since="
          );
        }

        // 4. Switch the subscription to direct write-through. From this
        //    point onward, the onEvent callback registered in step 1 writes
        //    straight to the stream instead of buffering.
        mode = "live";

        // 5. Heartbeat every 30s. Proxies (nginx, Cloudflare) routinely kill
        //    silent SSE connections within 30-60s of inactivity. Sending an
        //    explicit named `heartbeat` event (vs an SSE comment) means
        //    clients can also use it to detect connection health.
        //    Each one also asks again whether the stream may go on.
        heartbeatInterval = setInterval(() => {
          if (aborted) return;
          void stillAdmitted(c).then((verdict) => {
            if (verdict !== false || aborted) return;
            cleanup();
            end();
          });
          stream.writeSSE({ event: "heartbeat", data: "" }).catch((err) => {
            logger.warn(
              { err, userId },
              "events/stream heartbeat failed — closing stream"
            );
            cleanup();
          });
        }, 30_000);

        // 6. Block until the stream is aborted. streamSSE's `run()` wrapper
        //    calls `stream.close()` as soon as this callback resolves, so we
        //    must NOT resolve until we're done.
        await new Promise<void>((resolve) => {
          end = resolve;
          stream.onAbort(() => resolve());
        });
      } finally {
        cleanup();
      }
    });
  });

  /**
   * POST /agent-runs — "watch your agent work"
   *
   * Records a completed agent run as an `agentRun.create.completed` event with
   * first-class telemetry columns (cost / tokens / latency / tool count /
   * authorship). OWED (`oweEvent`, keyed on the sender's key), then
   * delivered through the HOOKED eventRepository.append(), so it both lands
   * in the event log AND broadcasts to the realtime bus (Socket.IO
   * `agent_run:updated` + SSE) for the live agent-watch surface. A retry
   * with the same key answers the first run (`duplicate: true`).
   *
   * Static route — declared before any future `/:id` dynamic route.
   */
  app.post("/agent-runs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    // Pin ownership to the authenticated bearer-key user — never trust a body
    // userId (would let an agent key write into another user's event log).
    const userId = c.get("userId") as string;
    if (!userId) return c.json({ error: "userId is required" }, 400);

    const raw = await c.req.json().catch(() => null);
    if (!raw) return c.json({ error: "Invalid JSON body" }, 400);

    const parsed = AgentRunBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", issues: parsed.error.flatten() },
        400
      );
    }
    const b = parsed.data;

    // A run stamped with a space lands in that space's log and alerts its
    // members on failure: the acting person (an agent's own person) must be
    // able to write there.
    if (
      b.workspaceId &&
      !(await mayWriteStoredRow(userId, {
        ownerId: null,
        workspaceId: b.workspaceId,
      }))
    ) {
      return c.json(
        {
          error:
            "Recording an agent run in a space needs write access in that space. Nothing was recorded.",
          // Named for the AI service's log (its run recorder never throws).
          code: "SPACE_WRITE_REQUIRED",
        },
        403
      );
    }

    // THE SENDER'S KEY (E-δ1): a satellite that retries a run report (a
    // timeout, a restart) sends the same key, and the run is owed ONCE: the
    // retry answers the first run's ids and notifies nobody again. Body
    // `idempotencyKey`, else the `Idempotency-Key` header. THIS key is the
    // truth for the header too: the Hub write wrapper leaves it to this route
    // (`ROUTE_KEYED_HUB_WRITES`, guarded-write.ts), so a header retry reaches
    // here and answers `duplicate: true`, as a body retry does (#2127).
    // Both are bounded like the body's (a key is a btree index entry: an
    // oversized one is a 400, never a 500). The key is scoped to the bearer's
    // user AND the sender (the api key, else the agent), so two agent hosts
    // of one user cannot drop each other's runs as duplicates. No key: every
    // call is a run of its own. Duplicate protection lasts as long as the
    // owed row does: EVENT_OUTBOX_RETENTION_DAYS (7) after its delivery.
    const headerKey = c.req.header("idempotency-key");
    const keyCheck = SenderKeySchema.safeParse(
      headerKey?.length ? headerKey : undefined
    );
    if (!keyCheck.success) {
      return c.json(
        { error: "Invalid Idempotency-Key: 1 to 256 characters" },
        400
      );
    }
    const senderKey = b.idempotencyKey ?? keyCheck.data ?? null;
    const sender =
      (c.get("apiKeyId") as string | undefined) ??
      (c.get("agentUserId") as string | undefined) ??
      b.agentUserId ??
      "-";
    const freshRunId = randomUUID();

    try {
      // OWED, not appended beside (durable events E-δ1): the run's ONE
      // `events` row is appended by its delivery, through the hooked
      // repository (so realtime still sees it), retried until it lands.
      // `agentRun.create.completed` is catalogued `reach: "log"`: one row,
      // no reactor, as before.
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          id: freshRunId,
          subjectType: "agentRun",
          subjectId: freshRunId,
          action: "create",
          userId,
          workspaceId: b.workspaceId ?? null,
          // Workspace + non-telemetry context lives in data so realtime
          // targeting (event.data.workspaceId) and downstream consumers can
          // read it.
          data: {
            workspaceId: b.workspaceId,
            threadId: b.threadId,
            sessionId: b.sessionId,
            toolsUsed: b.toolsUsed,
            summary: b.summary,
            errorMessage: b.errorMessage,
          },
          agentUserId: b.agentUserId,
          source: "api",
          dedupeKey: senderKey
            ? agentRunDedupeKey(userId, sender, senderKey)
            : null,
          delivery: "log",
          // First-class telemetry → real columns on events.
          columns: {
            isAgent: true,
            agentType: b.agentType,
            model: b.model,
            provider: b.provider,
            costUsd: b.costUsd ?? null,
            tokensIn: b.tokensIn,
            tokensOut: b.tokensOut,
            tokensTotal: b.tokensTotal,
            latencyMs: b.latencyMs,
            toolCount: b.toolCount,
            runStatus: b.runStatus,
            finishReason: b.finishReason,
            correlationId: b.correlationId,
          },
        })
      );
      // A retry of a run already owed answers the FIRST run (`owed.id`) and
      // delivers it again if its first delivery is still pending (safe to
      // repeat: the delivery claims the row). A failed run still alerts below:
      // the first request may have died after the owe and before its alert,
      // and the groupKey cooldown already stops a second alert.
      await dispatchOwed(owed);
      const runId = owed.id;

      // Producer (B2): a FAILED agent run pushes agent.task_failed to every
      // workspace member (fan-out): each hears that it failed, the run's own
      // person also hears why (`dataFor`). Best-effort, non-fatal (never break
      // the telemetry append).
      //
      // STORM GUARD (alert-fatigue): a flaky/retrying automation fails every tick
      // with a NEW runId, so keying dedup on the runId would never collapse. The
      // repeating dimension is the AGENT — collapse by (workspace, agent) with a
      // cooldown. `groupKey` alone only groups the bell visually (it is set on the
      // row but there is no insert-time dedup), so the actual suppressor is this
      // recent-row check — the SAME pattern the scan producers use.
      //
      // POD-WIDE RUNS (workspaceId == null — the personal/Companion channel):
      // there is no workspace membership to fan out to, so `createForWorkspace`
      // is structurally wrong (it would query `workspaceMembers` for "null" and
      // find nobody — a notification that is never created). The correct
      // recipient is the run's PERSON (`actingPerson` of the authenticated
      // bearer-key user above): a pod-scoped Companion run is their own agent
      // failing.
      //
      // We deliberately do NOT reuse `notifyPodWideProposal` /
      // `resolvePodAdminUserIds` — that door exists for pod-wide PROPOSALS,
      // where the attention is a governance concern belonging to pod
      // owner+admins. Routing someone's personal Companion failure to every pod
      // admin would be a privacy regression, not reuse.
      //
      // The pod-wide notification IS visible: `notif-center.ts` list /
      // unreadCount / markAllRead / dismiss / dismissAll all use
      // `or(eq(workspaceId, ctx.workspaceId), isNull(workspaceId))` — the
      // `eq(col, NULL)` never-matches bug is fixed on every one of those five
      // readers (verified by reading them, not assumed).
      //
      // Collapse scope: the workspace path keys the groupKey on the workspace;
      // the pod path has none, so the natural collapse scope is the RECIPIENT
      // (`pod:${person}:…`). Keying it on `pod:` alone would let one user's
      // failure cooldown suppress another user's alert for the same agent id,
      // since the cooldown probe below matches on groupKey only.
      if (b.runStatus === "failed") {
        // The run's person: an agent reports its own run as itself.
        const person = await actingPerson(userId);
        const agentKey = b.agentUserId ?? b.agentType ?? runId;
        const groupKey = b.workspaceId
          ? `${b.workspaceId}:agent.task_failed:${agentKey}`
          : `pod:${person}:agent.task_failed:${agentKey}`;
        const cooldownFloor = new Date(
          Date.now() - AGENT_FAILURE_RENOTIFY_COOLDOWN_MS
        );
        const [recent] = await db
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            and(
              eq(notifications.type, "agent.task_failed"),
              eq(notifications.groupKey, groupKey),
              gte(notifications.createdAt, cooldownFloor)
            )
          )
          .limit(1);
        if (!recent) {
          // The agent's NAME, never its type token ("meta encountered an error").
          // A failed lookup must not drop the alert: fall back to the type.
          let agentName = b.agentType;
          try {
            agentName = await loadAgentDisplayName({
              agentUserId: b.agentUserId,
              agentType: b.agentType,
            });
          } catch {
            // a failed name lookup must not drop the alert
          }
          const notifyBase = {
            type: "agent.task_failed",
            sourceType: "agent" as const,
            sourceId: runId,
            groupKey,
          };
          const dataFor = (reader: string) => ({
            agentName,
            errorMessage:
              (reader === person ? b.errorMessage : null) ?? RUN_FAILED,
          });
          const notify = b.workspaceId
            ? NotificationService.createForWorkspace({
                ...notifyBase,
                data: {},
                dataFor,
                workspaceId: b.workspaceId,
              })
            : NotificationService.create({
                ...notifyBase,
                data: dataFor(person),
                workspaceId: null,
                userId: person,
              });
          await notify.catch((err) =>
            logger.warn({ err, runId }, "agent.task_failed notify failed")
          );
        }
      }

      return c.json({
        eventId: owed.id,
        runId,
        ...(owed.duplicate ? { duplicate: true } : {}),
      });
    } catch (err) {
      logger.error(
        { err, userId, runId: freshRunId },
        "POST /agent-runs failed"
      );
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /agent-runs — list completed agent runs for external agents.
   *
   * Read counterpart to POST /agent-runs: returns `agentRun.create.completed`
   * events (newest first) with their telemetry projection. Scoped to the
   * authenticated bearer-key user — never a caller-supplied userId.
   *
   * Static route — declared before any future `/:id` dynamic route on this
   * router (Hono matches in declaration order).
   *
   * Query params (all optional):
   *   ?workspaceId=<id>  — narrow to a single workspace (data.workspaceId)
   *   ?sessionId=<id>    — narrow to one focus session (data.sessionId)
   *   ?limit=<n>          — default 50, hard-capped at 200
   */
  app.get("/agent-runs", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    // Pin to the authenticated owner — never a caller-supplied query userId.
    const userId = c.get("userId") as string;
    if (!userId) return c.json({ error: "userId is required" }, 400);

    const workspaceId = c.req.query("workspaceId");
    const sessionId = c.req.query("sessionId");
    const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10), 200);

    try {
      const runs = await eventRepository.listAgentRuns({
        userId,
        workspaceId,
        sessionId,
        limit,
      });
      const agentRuns = runs.map((e) => {
        const data = (e.data ?? {}) as Record<string, unknown>;
        return {
          id: e.id,
          agentUserId: e.agentUserId,
          agentType: e.agentType,
          model: e.model,
          provider: e.provider,
          costUsd: e.costUsd,
          tokensIn: e.tokensIn,
          tokensOut: e.tokensOut,
          tokensTotal: e.tokensTotal,
          latencyMs: e.latencyMs,
          toolCount: e.toolCount,
          runStatus: e.runStatus,
          finishReason: e.finishReason,
          summary: typeof data.summary === "string" ? data.summary : undefined,
          workspaceId:
            typeof data.workspaceId === "string" ? data.workspaceId : undefined,
          sessionId:
            typeof data.sessionId === "string" ? data.sessionId : undefined,
          correlationId: e.correlationId,
          createdAt: e.timestamp,
        };
      });
      return c.json({ agentRuns });
    } catch (err) {
      logger.error({ err, userId }, "listAgentRuns failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /events/broadcast
   * Emit an arbitrary socket event to the user's presence room.
   * Used by IS tools (e.g. web_search) to signal session activity to
   * ambient subscribers (e.g. whiteboard session stream).
   */
  app.post("/events/broadcast", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.event !== "string") {
      return c.json({ error: "event (string) is required" }, 400);
    }
    // SECURITY — the presence room to emit into MUST be derived from the
    // verified auth context, never a body-supplied userId/workspaceId. Trusting
    // the body let any hub-protocol.write holder inject arbitrary socket events
    // into another user's presence room (same IDOR class as POST /profiles).
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(body.workspaceId ? { workspaceId: body.workspaceId as string } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { event, data } = body as {
      event: string;
      data?: Record<string, unknown>;
    };
    emitChatEvent({
      event,
      data: data ?? {},
      userId: acting.userId,
      workspaceId: acting.workspaceId ?? undefined,
    });
    return c.json({ ok: true });
  });
}
