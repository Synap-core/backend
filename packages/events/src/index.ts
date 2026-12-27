/**
 * @synap/events — Event Type System
 *
 * Two sets of event type constants live here:
 *
 * 1. OperationalEventTypes — the strings that emitSideEffects() produces and
 *    that automation triggers match against. THIS is the single source of truth
 *    for event-driven automation in Synap.
 *
 *    Examples: "entity.create.completed", "capture.complete.completed"
 *
 * 2. GeneratedEventTypes — a schema-documentation utility that enumerates the
 *    3-phase (requested → approved → validated) event pattern per DB table.
 *    Used by admin/introspection endpoints (system.ts, hub-transform.ts) for
 *    capability listing. NOT used for automation triggers.
 *
 *    Examples: "entities.create.validated", "entities.update.requested"
 *
 * The two systems use different naming conventions (singular vs plural table
 * name, ".completed" vs ".validated" suffix) and are intentionally separate:
 *   - OperationalEventTypes → what workers emit → what automations consume
 *   - GeneratedEventTypes   → schema-level documentation → introspection only
 */

// ============================================================================
// OPERATIONAL & SYSTEM EVENT TYPES (automation triggers — single source of truth)
// ============================================================================

export {
  EventTypes,
  SystemEventTypes,
  OperationalEventTypes,
  isValidEventType,
  getAllEventTypes,
  getEventCatalog,
  getFactCatalog,
  getEventType,
  WEBHOOK_OPT_IN_ONLY_TYPES,
  type EventDefinition,
  type ServedEventDefinition,
  type EventType,
  type SystemEventType,
  type OperationalEventType,
} from "./event-types.js";

// ============================================================================
// GENERATED EVENT TYPES (schema documentation + admin introspection only)
// ============================================================================

export {
  generateTableEventTypes,
  GeneratedEventTypes,
  getAllGeneratedEventTypes,
  isGeneratedEventType,
  parseEventType,
  CORE_TABLES,
  type CoreTable,
  type TableAction,
  type TableEventTypes,
  type GeneratedEventType,
} from "./generator.js";

// ============================================================================
// JOB QUEUE & SIDE EFFECTS (moved from @synap/jobs to break circular dependency)
// ============================================================================

export { getBoss, startBoss, stopBoss, boss } from "./boss.js";
export { PGBOSS_SCHEMA } from "./boss-schema.js";
export {
  PROCESS_ROLES,
  PROCESS_ROLE_ENV,
  InvalidProcessRoleError,
  parseProcessRole,
  pgBossProcessOptions,
  type ProcessRole,
} from "./process-role.js";

export {
  emitSideEffects,
  fanOutSideEffects,
  factJobId,
  enqueueDocumentPassages,
  enqueuePagePreview,
  enqueueSearchIndex,
  type SideEffectPayload,
} from "./side-effects.js";

// The ONE emitter of a lifecycle transition (work model L2).
export {
  emitLifecycleTransition,
  dispatchLifecycleTransition,
  dispatchDueLifecycleTransitions,
  LIFECYCLE_TRANSITION_EVENT_TYPE,
  TRANSITION_EVENT_TYPES,
  isDualEmittedStatusUpdate,
  type LifecycleTransitionEvent,
  type TransitionEmitContext,
} from "./lifecycle-transition.js";

// The delivery of a stored inbound webhook (0372, pipeline-health W1).
export {
  inboundDeliverySideEffect,
  n8nInboxItemSideEffect,
  N8N_INBOX_SOURCE,
  CODE_HOST_EVENTS_SOURCE,
  registerInboundSourceHandler,
  registerInboundSubscriptionAct,
  inboundSourceHandlerMissing,
  inboundFailureText,
  type InboundSourceHandler,
  type InboundSubscriptionAct,
  dispatchInboundDelivery,
  dispatchDueInboundDeliveries,
  INBOUND_NO_WORKSPACE,
  type StoredInboundDelivery,
} from "./inbound-delivery.js";

// THE door of a durable event (0502, durable-events plan E2): owe in the
// caller's transaction, dispatch after commit, the sweeper for the rest.
export {
  oweEvent,
  oweEvents,
  dispatchOwed,
  dispatchDueOwedEvents,
  dispatchFreshOwedEvents,
  MESSAGE_FACT_DOOR,
  WAIT_FACT_DOOR,
  PROPOSAL_FACT_DOOR,
  NEXT_ITEM_FACT_DOOR,
  AUTOMATION_MATCHER_REACTOR_ID,
  type OwedFact,
  type OwedEvent,
  type OweExecutor,
} from "./owed-events.js";
// The door of a record nobody reacts to: its `events` row is the write.
export {
  recordLogOnly,
  type LogOnlyEventType,
  type LogOnlyRecord,
} from "./log-only.js";
export {
  startOutboxOwedListener,
  OUTBOX_OWED_CHANNEL,
  type NotifySource as OutboxNotifySource,
  type OutboxOwedListenerOptions,
} from "./outbox-owed-listener.js";

export {
  listenWithHeartbeat,
  postgresSource as postgresNotifySource,
  type NotifySource,
} from "./notify-listener.js";

// Reactor registry, for plumbing only: a product reaction is a built-in rule
// (@synap/jobs utils/reactions). getReactors() is exposed for tests.
export {
  registerReactor,
  getReactors,
  type Reactor,
  type ReactorDeps,
  type ReactorPayload,
} from "./reactors.js";

// ============================================================================
// REALTIME EVENT SCHEMAS (Socket.IO bridge payload validation)
// ============================================================================
//
// Schemas keyed by realtime event name, used by `emitTyped` and the bridge
// to validate payloads against the {@link DomainServerToClientEvents} contract.
// See `@synap-core/types/events` for the event-name registry.

export {
  EventSchemas,
  getSchemaForEvent,
  passthroughSchema,
} from "./realtime-schemas.js";

// ============================================================================
// REALTIME EVENT PAYLOAD TYPES (convenience re-exports for consumers)
// ============================================================================

export type { ImportFileProgressEvent } from "@synap-core/types/events";

// Note: SynapEvent schema and event metadata types are in @synap-core/core
// to break the circular dependency between the database and events packages.

// A job's ARRIVAL pushed to its worker (pollers plan step 6, D5).
export {
  applyArrivalNotify,
  wakeQueueWhenNextDue,
  insertedJobs,
  startJobArrivalListener,
  JOB_ARRIVAL_CHANNEL,
  DELAYED_WAKE_HORIZON_MS,
  type JobArrivalListenerOptions,
} from "./job-arrival.js";
