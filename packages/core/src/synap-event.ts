/**
 * SynapEvent v1 - The Immutable Event Contract
 *
 * This is the single source of truth for event structure in the Synap system.
 * All events must conform to this schema.
 *
 * Phase 1: Event Store Foundation
 * - Defines the core event contract
 * - Provides type-safe event creation
 * - Validates events before storage
 */

import { z } from "zod";
import { randomUUID } from "crypto";
import { ValidationError } from "./errors.js";

// ============================================================================
// CORE EVENT SCHEMA
// ============================================================================

/**
 * `events.source`: WHICH pod door produced the event. The ONE vocabulary:
 * `SynapEventSchema` validates against it on every `EventRepository.append`,
 * so a value outside it is a ZodError and the row is never written.
 *
 * - `external-dispatch`: the outbound door (`recordExternalAction`,
 *   `packages/api/src/connectors/external-dispatch.ts`), the counterpart of
 *   `sync` (inbound). Every send that reached an external system leaves one
 *   such row; the worker send ceiling (`countWorkerIrreversibleSentToday`) and
 *   `diagnose(correlationId)` read by it. Until 2 Nov 2026 it was missing here,
 *   so every one of those rows failed to append (since 31 Jul 2026).
 *
 * Who the actor was is NOT a source: agent identity is `agentUserId`, the app
 * is `appId`. Callers type their `source` as `SynapEventSource`, so a value
 * outside this list fails the build, not the append.
 */
export const EVENT_SOURCES = [
  "api",
  "automation",
  "sync",
  "migration",
  "system",
  "intelligence",
  "external-dispatch",
] as const;

export type SynapEventSource = (typeof EVENT_SOURCES)[number];

const SUBJECT_UUID = z.string().uuid();

/**
 * The subject whose id is built from a uuid: an owed slot of a session has no
 * row of its own, so its transition (`slot.transition.completed`) names it
 * `<session id>/<slot key>` (`slotSubjectId`, @synap-core/types/units), and
 * every reader parses that spelling (`status-floor.ts`, holds `slot:`). The
 * `events.subject_id` column is text. Every other subject but
 * `TEXT_ID_SUBJECT_TYPES` stays uuid-checked:
 * a refused slot transition would fail forever in the transition outbox
 * (finding 5226a61b).
 */
const SLOT_SUBJECT_TYPE = "slot";

/**
 * Subjects whose row has a text key: an intelligence service is keyed by a
 * name ("synap-hub"). Uuid-checked, its owed "degraded" fact could never be
 * logged and was retried without end (founder pod, 29 Dec 2026).
 */
const TEXT_ID_SUBJECT_TYPES: ReadonlySet<string> = new Set([
  "intelligence_service",
]);

/** Is `subjectId` a valid event subject for `subjectType`? */
function isEventSubjectId(
  subjectType: string | undefined,
  subjectId: string
): boolean {
  if (subjectType && TEXT_ID_SUBJECT_TYPES.has(subjectType)) {
    return subjectId.length > 0;
  }
  if (subjectType !== SLOT_SUBJECT_TYPE) {
    return SUBJECT_UUID.safeParse(subjectId).success;
  }
  const slash = subjectId.indexOf("/");
  return (
    slash > 0 &&
    slash < subjectId.length - 1 &&
    SUBJECT_UUID.safeParse(subjectId.slice(0, slash)).success
  );
}

/**
 * SynapEvent v1 Schema
 *
 * The immutable contract that all events must satisfy.
 * This schema is validated at the EventRepository level before insertion.
 */
const SynapEventFields = z.object({
  // Event Identity
  id: z.string().uuid(),
  version: z.literal("v1"), // Schema version for future migrations

  // Event Classification
  type: z.string().min(1).max(128), // e.g., 'note.creation.requested', 'task.completed'

  // Event Sourcing: What is this event about?
  // Optional for system events. A uuid, except a slot's `<session id>/<slot
  // key>` and a subject keyed by text (`isEventSubjectId` above).
  subjectId: z.string().optional(),
  subjectType: z.string().optional(), // e.g., 'tag', 'entity', 'document'

  // Event Data (the core payload - what happened)
  data: z.record(z.string(), z.unknown()), // Event payload (validated by specific event type schemas)

  // Event Metadata (extensible context - how/why it happened)
  // This is where AI enrichments, import context, sync info, etc. live
  metadata: z.record(z.string(), z.unknown()).optional(),

  // Ownership
  userId: z.string().min(1), // Required for multi-tenant isolation
  source: z.enum(EVENT_SOURCES).default("api"),
  timestamp: z.date().default(() => new Date()),

  // Tracing
  correlationId: z.string().uuid().optional(), // For grouping related events
  causationId: z.string().uuid().optional(), // For event chains (A caused B)

  // Request Tracking (for async responses)
  requestId: z.string().uuid().optional(), // For linking API requests to events

  // ── Agent-run observability telemetry (optional top-level fields) ─────────
  // Persisted into REAL columns on the events table (not JSONB) by
  // EventRepository.append(). Present on agentRun.* events and any
  // agent-authored event. All optional/nullable so every existing event
  // (which sets none of these) still validates unchanged. cost is null when the
  // provider does not report a price (honest, never a fabricated 0).
  isAgent: z.boolean().optional(),
  agentUserId: z.string().optional(),
  agentType: z.string().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  costUsd: z.number().nullable().optional(),
  tokensIn: z.number().int().optional(),
  tokensOut: z.number().int().optional(),
  tokensTotal: z.number().int().optional(),
  latencyMs: z.number().int().optional(),
  toolCount: z.number().int().optional(),
  runStatus: z.string().optional(),
  finishReason: z.string().optional(),

  // ── Workspace context (persisted into the REAL events.workspace_id column) ──
  // Promoted out of `data.workspaceId` into a first-class column by
  // EventRepository.append(). Optional so every existing event still validates
  // unchanged; `text` (never uuid-validated) to match proposals.workspaceId.
  workspaceId: z.string().optional(),

  // ── Governance linkage (persisted into the REAL events.proposal_id column) ──
  // The proposal an AGENT write went through — auto-approved OR pending→approved.
  // Absent/undefined when the write executed with no proposal. Optional so every
  // existing event still validates unchanged.
  proposalId: z.string().uuid().optional(),

  // ── Temporal spine (persisted into the REAL events.session_id column, 0241) ─
  // The focus session that produced this write — the only handle on the spine
  // carrying an INTENT (`focus_sessions.goal`). Absent when the write happened
  // outside a session. Declared HERE because `EventRepository.append` runs every
  // payload through this schema: a field the schema does not know is SILENTLY
  // STRIPPED, which is exactly how a fully-plumbed provenance field has reached
  // zero rows before in this repo.
  sessionId: z.string().uuid().optional(),

  // ── App attribution (persisted into the REAL events.app_id column, 0310) ───
  // The APPLICATION (`app_<uuid>` public_id) whose key produced this write,
  // recorded ALONGSIDE `userId` (the connecting human) — never in `source`.
  // Absent for a bare/human write. Declared HERE because `EventRepository.append`
  // runs every payload through this schema: a field the schema does not know is
  // SILENTLY STRIPPED, the exact way a fully-plumbed provenance field reaches
  // zero rows. `text` (never uuid-validated) to match the column.
  appId: z.string().optional(),

  // ── Daily-ceiling bookkeeping exemption (events.ceiling_exempt, 0365) ──────
  // TRUE when an agent write is its bookkeeping of its OWN focus session; the
  // daily write count skips it. Declared HERE for the same reason as the
  // fields above: `EventRepository.append` strips what this schema omits.
  ceilingExempt: z.boolean().optional(),
});

export const SynapEventSchema = SynapEventFields.superRefine((event, ctx) => {
  if (event.subjectId === undefined) return;
  if (isEventSubjectId(event.subjectType, event.subjectId)) return;
  ctx.addIssue({
    code: "custom",
    path: ["subjectId"],
    message:
      event.subjectType === SLOT_SUBJECT_TYPE
        ? "a slot's subjectId is `<session uuid>/<slot key>`"
        : "subjectId must be a uuid",
  });
});

export type SynapEvent = z.infer<typeof SynapEventSchema>;

// ============================================================================
// EVENT TYPE SCHEMAS
// ============================================================================

/**
 * Event Type Registry
 *
 * Each event type has its own data schema for validation.
 * This ensures type safety and validation at the event level.
 *
 * To add a new event type:
 * 1. Define its data schema here
 * 2. Add it to the EventTypeSchemas object
 * 3. Use validateEventData() to validate event data
 */
export const EventTypeSchemas = {
  // Entity creation intent
  "entities.create.requested": z.object({
    content: z.string().optional(),
    title: z.string().optional(),
    type: z.string().optional(), // note | task | project
    tags: z.array(z.string()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),

  // Entity creation confirmed
  "entities.create.validated": z.object({
    entityId: z.string().uuid(),
    type: z.string(),
    filePath: z.string().optional(),
    fileUrl: z.string().url().optional(),
  }),

  // Entity update intent
  "entities.update.requested": z.object({
    entityId: z.string().uuid(),
    changes: z.record(z.string(), z.unknown()).optional(),
    content: z.string().optional(),
    title: z.string().optional(),
  }),

  // Entity update confirmed
  "entities.update.validated": z.object({
    entityId: z.string().uuid(),
    previousVersion: z.number().int().nonnegative().optional(),
    newVersion: z.number().int().positive().optional(),
  }),

  // Chat thread branch creation
  "chat_threads.branch.requested": z.object({
    parentThreadId: z.string().uuid(),
    branchPurpose: z.string(),
    agentId: z.string().optional(),
    agentType: z
      .enum([
        "default",
        "meta",
        "prompting",
        "knowledge-search",
        "code",
        "writing",
        "action",
      ])
      .optional(),
    agentConfig: z.record(z.string(), z.unknown()).optional(),
    inheritContext: z.boolean().default(true),
  }),

  // Chat thread branch creation confirmed
  "chat_threads.branch.validated": z.object({
    threadId: z.string().uuid(),
    parentThreadId: z.string().uuid(),
    branchPurpose: z.string(),
    agentId: z.string().optional(),
  }),

  // Chat thread merge
  "chat_threads.merge.requested": z.object({
    branchId: z.string().uuid(),
    parentThreadId: z.string().uuid(),
    summary: z.string().optional(),
  }),

  // Chat thread merge confirmed
  "chat_threads.merge.validated": z.object({
    branchId: z.string().uuid(),
    parentThreadId: z.string().uuid(),
    summary: z.string().optional(),
  }),

  // Chat thread archive
  "chat_threads.archive.requested": z.object({
    threadId: z.string().uuid(),
  }),

  // Chat thread archive confirmed
  "chat_threads.archive.validated": z.object({
    threadId: z.string().uuid(),
  }),

  // Thread entity linking (fast-path, no validation needed)
  "thread_entities.link.requested": z.object({
    threadId: z.string().uuid(),
    entityId: z.string().uuid(),
    relationshipType: z
      .enum([
        "used_as_context",
        "created",
        "updated",
        "referenced",
        "inherited_from_parent",
      ])
      .default("referenced"),
    sourceMessageId: z.string().uuid().optional(),
  }),

  // Thread document linking (fast-path, no validation needed)
  "thread_documents.link.requested": z.object({
    threadId: z.string().uuid(),
    documentId: z.string().uuid(),
    relationshipType: z
      .enum([
        "used_as_context",
        "created",
        "updated",
        "referenced",
        "inherited_from_parent",
      ])
      .default("referenced"),
    sourceMessageId: z.string().uuid().optional(),
  }),

  // Skill creation intent
  "skills.create.requested": z.object({
    userId: z.string(),
    workspaceId: z.string().uuid().optional(),
    name: z.string().min(1).max(255),
    description: z.string().optional(),
    code: z.string().min(1),
    parameters: z.record(z.string(), z.unknown()).optional(),
    category: z.string().optional(),
    executionMode: z.enum(["sync", "async"]).default("sync"),
    timeoutSeconds: z.number().min(1).max(300).default(30),
  }),

  // Skill creation confirmed
  "skills.create.validated": z.object({
    skillId: z.string().uuid(),
    userId: z.string(),
    workspaceId: z.string().uuid().optional(),
    name: z.string(),
    description: z.string().optional(),
    code: z.string(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    category: z.string().optional(),
    executionMode: z.enum(["sync", "async"]),
    timeoutSeconds: z.number(),
  }),

  // Skill update intent
  "skills.update.requested": z.object({
    skillId: z.string().uuid(),
    name: z.string().min(1).max(255).optional(),
    description: z.string().optional(),
    code: z.string().min(1).optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    category: z.string().optional(),
    executionMode: z.enum(["sync", "async"]).optional(),
    timeoutSeconds: z.number().min(1).max(300).optional(),
  }),

  // Skill update confirmed
  "skills.update.validated": z.object({
    skillId: z.string().uuid(),
    name: z.string().optional(),
    description: z.string().optional(),
    code: z.string().optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    category: z.string().optional(),
    executionMode: z.enum(["sync", "async"]).optional(),
    timeoutSeconds: z.number().optional(),
  }),

  // Skill deletion intent
  "skills.delete.requested": z.object({
    skillId: z.string().uuid(),
  }),

  // Skill deletion confirmed
  "skills.delete.validated": z.object({
    skillId: z.string().uuid(),
  }),
} as const;

/**
 * Event Type for Schema Validation
 *
 * This is a subset of EventType from event-types.ts
 * Only event types with validation schemas are included here.
 */
export type EventTypeWithSchema = keyof typeof EventTypeSchemas;

/**
 * Validate event data against its type-specific schema
 *
 * @param eventType - The event type (must be in EventTypeSchemas)
 * @param data - The event data to validate
 * @returns Validated event data
 * @throws Error if event type is unknown or data is invalid
 */
export function validateEventData<T extends EventTypeWithSchema>(
  eventType: T,
  data: unknown
): z.infer<(typeof EventTypeSchemas)[T]> {
  const schema = EventTypeSchemas[eventType];
  if (!schema) {
    throw new ValidationError(
      `Unknown event type: ${eventType}. Add it to EventTypeSchemas.`,
      { eventType }
    );
  }
  return schema.parse(data) as z.infer<(typeof EventTypeSchemas)[T]>;
}

// ============================================================================
// EVENT FACTORY
// ============================================================================

/**
 * Create a SynapEvent with automatic ID and timestamp
 *
 * V0.6: Updated to accept EventType from EventTypes constant
 *
 * This factory function ensures all events are created with:
 * - Unique UUID
 * - Current timestamp
 * - Validated data (if event type has a schema in EventTypeSchemas)
 *
 * @param input - Event creation parameters
 * @returns Validated SynapEvent
 */
export function createSynapEvent(input: {
  type: string; // Accepts generated (e.g., 'entities.create.requested') and system event types
  data: Record<string, unknown>; // Event payload
  userId: string;
  subjectId?: string;
  subjectType?: string;
  source?: SynapEvent["source"];
  correlationId?: string;
  causationId?: string;
  requestId?: string;
  metadata?: Record<string, unknown>; // Optional metadata
  // Agent-run observability telemetry (optional; persisted into real columns)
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
  /** Governance linkage → real events.proposal_id column (0231). */
  proposalId?: string;
}): SynapEvent {
  // Validate event data against type-specific schema if schema exists
  let validatedData: Record<string, unknown> = input.data;
  if (input.type in EventTypeSchemas) {
    try {
      validatedData = validateEventData(
        input.type as EventTypeWithSchema,
        input.data
      );
    } catch (error) {
      // If validation fails, log warning but continue (for backward compatibility)
      console.warn(`Event data validation failed for ${input.type}:`, error);
    }
  }

  return SynapEventSchema.parse({
    id: randomUUID(),
    version: "v1",
    type: input.type,
    subjectId: input.subjectId,
    subjectType: input.subjectType,
    data: validatedData,
    metadata: input.metadata,
    userId: input.userId,
    source: input.source || "api",
    timestamp: new Date(),
    correlationId: input.correlationId,
    causationId: input.causationId,
    requestId: input.requestId,
    // Agent-run observability telemetry (undefined → omitted by Zod)
    isAgent: input.isAgent,
    agentUserId: input.agentUserId,
    agentType: input.agentType,
    model: input.model,
    provider: input.provider,
    costUsd: input.costUsd,
    tokensIn: input.tokensIn,
    tokensOut: input.tokensOut,
    tokensTotal: input.tokensTotal,
    latencyMs: input.latencyMs,
    toolCount: input.toolCount,
    runStatus: input.runStatus,
    finishReason: input.finishReason,
    proposalId: input.proposalId,
  });
}

/**
 * Create a SynapEvent from raw data (for deserialization)
 *
 * Use this when reading events from the database or receiving from external sources.
 * Validates the entire event structure.
 *
 * @param raw - Raw event data (may be from database or API)
 * @returns Validated SynapEvent
 * @throws Error if event is invalid
 */
export function parseSynapEvent(raw: unknown): SynapEvent {
  // Handle database timestamps (may be strings)
  const parsed =
    typeof raw === "object" && raw !== null && "timestamp" in raw
      ? {
          ...raw,
          timestamp:
            raw.timestamp instanceof Date
              ? raw.timestamp
              : new Date(raw.timestamp as string),
        }
      : raw;

  return SynapEventSchema.parse(parsed);
}
