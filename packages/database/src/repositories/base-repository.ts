/**
 * Base Repository Class
 *
 * Provides common functionality for all repositories:
 * - Automatic event emission on DB writes
 * - Consistent error handling
 * - Type-safe operations
 */

import type { EventRepository } from "./event-repository.js";
import type {
  EventAction,
  SubjectType,
} from "../utils/create-unified-event.js";
import { createUnifiedEvent } from "../utils/create-unified-event.js";
import { unifiedEventToSynapEvent } from "../utils/unified-event-to-synap-event.js";
import {
  getActingAgentUserId,
  sendOrHoldNotice,
} from "../utils/request-write-context.js";

export interface RepositoryConfig {
  subjectType: SubjectType | string;
  // Optional override for plural name (defaults to subjectType + 's')
  pluralName?: string;
}

/**
 * Base class for all entity repositories
 * Handles automatic event emission for completed operations
 * Uses UnifiedEvent system for type safety
 */
/**
 * The id and time a repository echo is appended under, when its caller owes
 * the same fact (see `emitCompleted`).
 */
export interface EchoReceipt {
  id: string;
  at: Date;
  /**
   * The row's columns only the CALLER knows, when the echo is the fact's ONE
   * `events` row (the owed delivery adopts it, so no second row carries
   * them): its space (the `workspace_id` column; the entity's own field stays
   * in `data`), the session the write belongs to, the agent that made it
   * (over the request's acting agent), the request's correlation and the app
   * whose key wrote it. Absent = left as the echo derives it.
   */
  workspaceId?: string | null;
  sessionId?: string | null;
  agentUserId?: string | null;
  correlationId?: string | null;
  appId?: string | null;
  /**
   * The governance columns the door's own log row carried before its echo
   * became the fact's one row (durable events E-gamma, the entity doors):
   * the proposal the write went through (0231) and the agent flag. A door
   * that names them knows its write's governance; the echo alone never
   * claims `is_agent` (see `emitCompleted`).
   */
  proposalId?: string | null;
  isAgent?: boolean;
  /**
   * The keys the door's log row carried beside the record (`profileSlug`,
   * `global`...), kept on the one row. The record's own fields win.
   */
  data?: Record<string, unknown>;
}

export abstract class BaseRepository<TEntity, TCreateInput, TUpdateInput> {
  constructor(
    protected db: any, // Drizzle DB instance
    protected eventRepo: EventRepository,
    protected config: RepositoryConfig
  ) {}

  /**
   * Emit a completed event after successful DB operation
   * Uses UnifiedEvent system for type safety
   */
  /**
   * `echo`: the id and time to append the row under, when the caller OWES the
   * same fact through the event outbox (`oweEvent` with that id and `at`): the
   * owed delivery then adopts this row as the fact's ONE `events` row instead
   * of appending a second (durable events W-a).
   */
  protected async emitCompleted(
    action: EventAction,
    data: Partial<TEntity> & { id: string },
    userId: string,
    echo?: EchoReceipt
  ): Promise<void> {
    const subjectType = this.config.subjectType as SubjectType;

    // Create unified event using the new system
    const unifiedEvent = createUnifiedEvent({
      subjectType,
      action,
      phase: "completed",
      subjectId: data.id,
      data: data as Record<string, unknown>,
      userId,
      source: "api",
    });

    // Convert to SynapEvent format for database storage
    const synapEvent = unifiedEventToSynapEvent(unifiedEvent);
    if (echo) {
      synapEvent.id = echo.id;
      synapEvent.timestamp = echo.at;
      if (echo.workspaceId) synapEvent.workspaceId = echo.workspaceId;
      if (echo.sessionId) synapEvent.sessionId = echo.sessionId;
      if (echo.correlationId) synapEvent.correlationId = echo.correlationId;
      if (echo.appId) synapEvent.appId = echo.appId;
      if (echo.proposalId) synapEvent.proposalId = echo.proposalId;
      if (echo.isAgent !== undefined) synapEvent.isAgent = echo.isAgent;
      if (echo.data) {
        synapEvent.data = {
          ...echo.data,
          ...(synapEvent.data as Record<string, unknown>),
        };
      }
    }

    // WHO wrote it. Inside an agent key's request (`runWithActingAgent`, the
    // key-auth doors) this write is the agent's, so the echo names it.
    // Unnamed, it read as a PERSON's write to "untouched by a person since"
    // (`isOwnFreshWork`, FB1020 B3): every agent create emitted this echo
    // beside its attributed log row, so no record of its own ever qualified
    // (dogfood ea47d64e). A person's request enters no agent scope, so a
    // person's edit still emits an unnamed echo and still counts as a touch.
    // On its own the echo sets `agentUserId` only, never `isAgent`:
    // `is_agent AND proposal_id IS NULL` is the "ungoverned AI write" the
    // daily ceiling counts, and a bare echo cannot know the proposal its
    // write went through. A door's receipt (above) that names the agent,
    // the agent flag AND the proposal knows its governance, so the one row
    // carries all three.
    const actingAgentUserId = echo?.agentUserId || getActingAgentUserId();
    if (actingAgentUserId) synapEvent.agentUserId = actingAgentUserId;

    // Store in event repository (database).
    //
    // ⚠️ THIS APPEND IS LOAD-BEARING — DO NOT REMOVE IT. It is not merely a
    // history row. When the repository was constructed with the module-level
    // `eventRepository` SINGLETON (as every realtime-relevant call site is
    // required to do — see the `realtime-event-hooks` tripwire in
    // packages/api), `append()` runs `notifyHooks()`, which is the ONLY path
    // to the four hooks registered once at startup by
    // `setupEventBroadcasting()` (packages/api/src/setup-event-broadcasting.ts):
    //   1. SSE broadcast          → eventStreamManager (Hub /api/hub/events/stream)
    //   2. Domain → Socket.IO     → emitDomainEventToRealtime (live UI updates)
    //   3. Materialization        → `.validated` only; not this path
    //   4. Real-time sync push    → syncRealtimeHook (cross-pod peer sync)
    //
    // This is the FACT bus, and it is deliberately SEPARATE from the automation
    // fan-out. `auditLog()` (packages/api/src/utils/) constructs a FRESH,
    // hookless `new EventRepository(sql)` for every non-`validated` phase
    // precisely so it does NOT double-fire these hooks — see the comment at
    // audit-log.ts, which names "the repositories" as the half that drives
    // broadcast/sync. An owed fact's row (`owed-events.ts`) is appended through
    // the singleton too, under the fact's own type. Removing this append
    // therefore does not move the work elsewhere; it silently deletes realtime,
    // SSE and peer sync.
    //
    // Concretely: `workspaces.update.completed` (emitted here, plural — the
    // live door writes singular `workspace.*`) is the SOLE producer of the
    // `workspace:updated` Socket.IO event mapped at domain-event-bridge.ts.
    // `entity_facet.create|delete` are likewise mapped there and come only from
    // this append: the role doors say `attach` and `detach`.
    //
    // A previous version of this comment claimed Inngest workers consumed these
    // rows. Inngest was removed (see packages/jobs/src/workers/side-effects.ts);
    // that claim was stale and reads as though the append were dead. It is not.
    // Locked by `__tests__/base-repository-emit-hooks.test.ts`.
    //
    // Inside a write's transaction that holds notices (a connection sync's
    // landing) the append waits for the commit: a notice for a row that rolls
    // back would be a phantom (`holdNoticesUntilCommit`).
    await sendOrHoldNotice(() => this.eventRepo.append(synapEvent));
  }

  /**
   * Abstract methods to be implemented by concrete repositories
   */
  abstract create(data: TCreateInput, userId: string): Promise<TEntity>;
  abstract update(
    id: string,
    data: TUpdateInput,
    userId: string
  ): Promise<TEntity>;
  abstract delete(id: string, userId: string): Promise<void>;
}
