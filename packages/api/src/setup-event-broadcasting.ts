/**
 * Setup Event Broadcasting + Materialization Hooks
 *
 * This module registers hooks with the EventRepository:
 * 1. SSE broadcast hook — streams events to connected clients (admin)
 * 2. Domain event bridge — forwards .completed events to Realtime (Socket.IO) for entity, view, relation, document, workspace, workspace member
 * 3. Materialization hook — enqueues .validated events for DB writes via pg-boss
 * 4. Real-time sync push — forwards .completed events to sync peers
 * 5. Status events — a transition's row becomes `status:transition:completed`
 *    in the room of each user who may read that status (`statusOf`'s floor)
 *
 * Call setupEventBroadcasting() at application startup.
 */

import { eventRepository, type EventHook } from "@synap/database";
import { eventStreamManager } from "./event-stream-manager.js";
import { getBoss } from "@synap/jobs";
import { createLogger } from "@synap-core/core";
import { emitDomainEventToRealtime } from "./utils/domain-event-bridge.js";
import { syncRealtimeHook } from "./utils/sync-realtime-hook.js";
import { statusRealtimeHook } from "./services/status/status-realtime.js";
import { registerFacetAttachEmitter } from "./routers/entities/helpers.js";
import { registerChannelSearchIndex } from "./utils/channel-search-index-hook.js";
import { noteHandoff } from "./services/proposals/materialize-handoff.js";
import { publishEventToStream } from "./utils/event-stream-relay.js";

const logger = createLogger({ module: "event-broadcasting" });

let isSetup = false;

/**
 * Setup event broadcasting and materialization hooks
 *
 * This function should be called once at application startup.
 * It registers hooks with the EventRepository.
 */
export function setupEventBroadcasting(
  opts: {
    /**
     * Where hook 1 sends an event. `local` (default): this process's SSE
     * connections. `relay`: a worker process of a split pod holds no SSE
     * connection, so it NOTIFYs the API, which broadcasts
     * (utils/event-stream-relay.ts).
     */
    stream?: "local" | "relay";
  } = {}
): void {
  if (isSetup) {
    logger.warn("Event broadcasting already setup, skipping");
    return;
  }

  // The facet door's attach announcement (R1): every NEW role attach, from
  // any path, fans out as `entity_facet.attach` once. Process-global, like
  // the hooks below — this process also runs every pg-boss worker.
  registerFacetAttachEmitter();

  // Hook 1: SSE broadcast — stream all events to connected clients
  const broadcastHook: EventHook =
    opts.stream === "relay"
      ? (event) => publishEventToStream(event)
      : (event) => {
          eventStreamManager.broadcast(event);
        };

  // Hook 2: Domain event → Socket.IO bridge
  const domainBridgeHook: EventHook = (event) => {
    emitDomainEventToRealtime(event);
  };

  // Hook 3: Materialization — enqueue .validated events for async DB writes
  // This is the bridge between the event pipeline and the materializer worker.
  // When a proposal is approved, the approval flow emits a .validated event
  // which this hook picks up and sends to the materializer via pg-boss.
  const materializationHook: EventHook = async (event) => {
    if (event.eventType.endsWith(".validated")) {
      try {
        // Parse event type: "entity.create.validated" → subjectType=entity, action=create
        const parts = event.eventType.split(".");
        if (parts.length < 3) return;

        const [subjectType, action] = parts;

        // Called at once, so the approval that wrote this event finds it.
        const job = (async () =>
          getBoss().send("materialize", {
            eventId: event.id,
            eventType: event.eventType,
            subjectType,
            action,
            subjectId: event.subjectId,
            userId: event.userId,
            workspaceId: event.data?.workspaceId,
            correlationId: event.correlationId,
            data: event.data,
          }))();
        if (event.data?.sourceProposalId) noteHandoff(event.id, job);
        await job;

        logger.debug(
          { eventType: event.eventType, subjectId: event.subjectId },
          "Enqueued materialization job"
        );
      } catch (error) {
        logger.warn(
          { err: error, eventType: event.eventType },
          "Failed to enqueue materialization (non-fatal)"
        );
      }
    }
  };

  // Hook 4: Real-time sync push — immediately forwards .completed events to
  // registered sync peers over HTTPS. Fire-and-forget with batching (500ms
  // debounce). On success, advances outbound sync_state cursors; the pg-boss
  // sync-push worker (scheduled every minute) catches missed batches.
  // See: utils/sync-realtime-hook.ts

  // Register all hooks
  eventRepository.addEventHook(broadcastHook);
  eventRepository.addEventHook(domainBridgeHook);
  eventRepository.addEventHook(materializationHook);
  eventRepository.addEventHook(syncRealtimeHook);
  // Hook 5: status events — each reader of a moved status, under statusOf's
  // floor (services/status/status-realtime.ts). Fire-and-forget.
  eventRepository.addEventHook(statusRealtimeHook);
  // A channel write reaches the `channels` search index (the repository's
  // own bus is hookless: utils/channel-search-index-hook.ts).
  registerChannelSearchIndex(() => getBoss());

  logger.info(
    "Event broadcasting + domain bridge + materialization + sync real-time hooks registered"
  );
  isSetup = true;
}
