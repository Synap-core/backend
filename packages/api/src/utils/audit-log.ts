/**
 * Audit Log Helper
 *
 * Appends events to the events table for audit trail purposes.
 * Replaces emitRequestEvent for audit-only logging.
 */

import {
  EventRepository,
  eventRepository,
  sql,
  db,
  getRequestGrant,
} from "@synap/database";
import { isOwnSessionBookkeeping } from "@synap/database/agent-governance";
import type { EventRecord } from "@synap/database";
import { createUnifiedEvent } from "@synap/jobs";
import type { SynapEventSource } from "@synap-core/core";
import type { SubjectType, EventAction, EventPhase } from "@synap/jobs";

export interface AuditLogOpts {
  subjectType: string;
  action: string;
  phase: string;
  subjectId: string;
  userId: string;
  /** Pass null for workspace-less (hydration / pod-wide) operations. */
  workspaceId?: string | null;
  /**
   * The AI-agent identity when this write is agent-attributed. Stamped onto the
   * event row's `agent_user_id` column (and drives `is_agent`) so the realtime
   * presence chain — `domain-event-bridge` → socket → browser ActivityCard /
   * AgentProposalToast — can show "an *agent* did this". Absent → owner write,
   * `is_agent` stays null (byte-identical to legacy events).
   */
  agentUserId?: string | null;
  /**
   * Explicit agent flag. Defaults to `Boolean(agentUserId)` — pass it only to
   * force the flag independently of an agent-user row (legacy AI-source paths).
   */
  isAgent?: boolean;
  /**
   * The proposal an AGENT write went through — auto-approved (an AUTO_APPROVED
   * `proposals` row) OR pending→approved. Stamped onto the event row's
   * `proposal_id` column (0231) so the "ungoverned AI write" blind spot
   * (`is_agent = true AND proposal_id IS NULL`) becomes queryable. Absent → the
   * write executed with no proposal (a direct/ungoverned write, or a human write).
   */
  proposalId?: string | null;
  /**
   * The focus session this write belongs to → the event row's `session_id`
   * column (0241). The session is the only handle on the spine that carries an
   * INTENT (its goal is NOT NULL), so this is what turns "what happened to X"
   * into "why does X look like this". Absent → the write happened outside any
   * session; NEVER invent one.
   */
  sessionId?: string | null;
  /**
   * The application this event is ABOUT or was made BY (`events.app_id`, the
   * app's `public_id`). Defaults to the request grant's `clientId` (a write
   * made with an app's key); pass it explicitly for an app's own lifecycle
   * events (requested, approved, key issued, revoked…), which a person makes
   * from a session that carries no app key — so the app's timeline
   * (`events.read({ appId })`) shows them.
   */
  appId?: string | null;
  /**
   * The meter of a metered run (`capability-metering.ts`) → the event row's
   * `provider` / `cost_usd` / `latency_ms` columns (0131). `costUsd: null` is
   * an unpriced run, stored NULL, never 0. Absent on every other event.
   */
  meter?: { provider: string; costUsd: number | null; latencyMs: number };
  data?: Record<string, unknown>;
  /**
   * `events.source`: which pod door produced the event, one of `EVENT_SOURCES`
   * (@synap-core/core). Typed, never `string`: `EventRepository.append`
   * rejects any other value, and a best-effort append swallows that rejection,
   * so a wrong source here is an audit row that silently never lands (every
   * external send from 31 Jul to 2 Nov 2026). Default `"api"`.
   */
  source?: SynapEventSource;
  correlationId?: string;
  /**
   * When true, a failed append RE-THROWS instead of being swallowed. Use ONLY
   * for governance-critical appends whose success gates downstream state — i.e.
   * the proposal-approval `.validated` event (a swallowed failure there would
   * leave a proposal APPROVED but never materialized). Default false = best-effort.
   */
  throwOnError?: boolean;
  /**
   * The row's id and timestamp, when the fact is also OWED (`oweEvent`): the
   * owed event's, so this row IS the fact's one `events` row. Default: a
   * fresh id, now.
   */
  id?: string;
  timestamp?: Date;
}

/**
 * Append an audit log entry to the events table.
 * Fire-and-forget — failures are logged but don't propagate.
 */
export async function auditLog(
  opts: AuditLogOpts
): Promise<EventRecord | null> {
  try {
    // APP ATTRIBUTION (App Connect v1): if this request authenticated with an
    // APP's key, its grant carries the app's `public_id` — stamp it onto every
    // event appended in this request's async context, ALONGSIDE `user_id` (the
    // connecting human). Read from the ONE request context here (not threaded
    // through callers): a flag passed to ~30 doors is a flag one door forgets.
    const appId = opts.appId ?? getRequestGrant()?.clientId ?? undefined;
    // `.validated` appends MUST go through the singleton `eventRepository`, which
    // carries the registered hooks — crucially the materialization hook that
    // enqueues the DB write when a `.validated` event lands. A fresh
    // `new EventRepository(sql)` has an EMPTY hook list, so appending `.validated`
    // through it silently fails to enqueue materialization (the proposal flips to
    // APPROVED but is never written). Other phases keep the fresh instance to
    // avoid double-firing the broadcast/sync hooks (those are driven separately
    // by the owed fact's delivery / the repositories).
    const eventRepo =
      opts.phase === "validated" ? eventRepository : new EventRepository(sql);

    // F2 (0365): an agent's bookkeeping of its OWN session is stamped here, at
    // write time, so the daily write count skips it. Proven from the session
    // row (owner + roster), never from the caller.
    const isAgent = opts.isAgent ?? (opts.agentUserId ? true : undefined);
    const ceilingExempt =
      isAgent === true && opts.agentUserId
        ? await isOwnSessionBookkeeping(db, {
            userId: opts.userId,
            agentUserId: opts.agentUserId,
            subjectType: opts.subjectType,
            action: opts.action,
            subjectId: opts.subjectId,
          })
        : false;

    const event = createUnifiedEvent({
      subjectType: opts.subjectType as SubjectType,
      action: opts.action as EventAction,
      phase: opts.phase as EventPhase,
      subjectId: opts.subjectId,
      data: {
        ...opts.data,
        workspaceId: opts.workspaceId ?? undefined,
        userId: opts.userId,
      },
      userId: opts.userId,
      source: opts.source ?? "api",
      correlationId: opts.correlationId,
    });

    return await eventRepo.append({
      id: opts.id ?? event.id,
      version: event.version,
      type: event.type,
      subjectId: event.subjectId,
      subjectType: event.subjectType,
      data: event.data as Record<string, unknown>,
      metadata: event.metadata as Record<string, unknown>,
      userId: event.userId,
      // Workspace context → the real `workspace_id` column (0223). Also kept in
      // `data.workspaceId` above for back-compat; readers COALESCE the two. Null
      // for pod-wide / hydration operations.
      workspaceId: opts.workspaceId ?? undefined,
      // Agent attribution → realtime presence. `is_agent` defaults to whether an
      // agent-user drove the write; both stay null for owner writes.
      isAgent,
      agentUserId: opts.agentUserId ?? undefined,
      ...(ceilingExempt ? { ceilingExempt: true } : {}),
      // Governance linkage (0231): the proposal this agent write went through.
      // Null for a direct/ungoverned write or any human write.
      proposalId: opts.proposalId ?? undefined,
      // Temporal spine (0241): the focus session that produced this write.
      sessionId: opts.sessionId ?? undefined,
      // App attribution (0310): the application whose key produced this write,
      // beside the human `userId`. Undefined for a bare/human write.
      appId,
      ...(opts.meter
        ? {
            provider: opts.meter.provider,
            costUsd: opts.meter.costUsd,
            latencyMs: opts.meter.latencyMs,
          }
        : {}),
      source: event.source,
      timestamp: opts.timestamp ?? event.timestamp,
      correlationId: event.correlationId,
    });
  } catch (error) {
    // Governance-critical callers (the `.validated` approval event) opt into
    // throwOnError so a failed append surfaces instead of silently leaving a
    // proposal APPROVED-but-unmaterialized. All other callers stay best-effort.
    if (opts.throwOnError) {
      throw error;
    }
    console.warn("[audit-log] Failed to append audit event:", error);
    return null;
  }
}
