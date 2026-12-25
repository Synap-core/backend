/**
 * @synap-core/hub-rest-client — Hub Protocol REST API Types
 *
 * Canonical TypeScript interfaces for all objects returned by the
 * Synap Hub Protocol REST API (`/api/hub/*`).
 *
 * These are the source of truth for external consumers (Raycast extension,
 * CLI, third-party integrations). Keep in sync with hub-protocol-rest.ts
 * response shapes in synap-backend.
 *
 * Zero runtime dependencies — pure TypeScript interfaces.
 */

// ─── Core entities ───────────────────────────────────────────────────────────

export interface HubEntity {
  id: string;
  title: string;
  profileSlug: string;
  workspaceId: string | null;
  /** JSONB property bag — keys depend on the profile schema */
  properties: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  // Convenience shortcuts pulled from properties at response time
  status?: string;
  priority?: string;
  dueDate?: string;
  content?: string;
  url?: string;
  /** Short, server-generated summary suitable for lists and agent context. */
  preview?: string | null;
  /** Optional long-form summary returned by entity detail routes. */
  description?: string | null;
  /** Linked versioned document, when this entity has long-form content. */
  documentId?: string | null;
  /** System-managed fields returned by the canonical entity wire codec. */
  systemData?: Record<string, unknown>;
  version?: number;
}

export interface HubDocument {
  id: string;
  title: string;
  content: string;
  workspaceId: string | null;
  createdAt: string;
  updatedAt: string;
  userId?: string;
  type?: "text" | "markdown" | "code" | "html" | "pdf" | "docx";
  language?: string | null;
  /** `binary`: the stored bytes are not text and were left out (`content` is ""). */
  contentOmitted?: "binary";
  /** With `contentOmitted`: the Hub file door that signs the bytes, or null. */
  fileUrlPath?: string | null;
}

export interface HubChannel {
  id: string;
  name: string;
  type:
    | "personal"
    | "thread"
    | "sub_thread"
    | "feed"
    | "external"
    | "agent_collab"
    | "group"
    | "run";
  workspaceId: string | null;
  agentType?: string;
  contextObjectType?:
    | "workspace"
    | "entity"
    | "document"
    | "view"
    | "project"
    | "task"
    | "user"
    | "external"
    | null;
  contextObjectId?: string | null;
  createdAt: string;
}

export interface HubWorkspace {
  id: string;
  name: string;
  role?: string;
  description?: string | null;
  workspaceType?: string;
  accessKind?: "member" | "pod_visible";
  /** Live non-deleted entities in this workspace. */
  entityCount?: number;
  /** Projects that run through this workspace (INDEX, not an ACL). */
  usedByProjectIds?: string[];
}

/** GET /api/hub/workspaces — canonical Hub Protocol shape (not `data`). */
export interface HubWorkspacesListResponse {
  workspaces: HubWorkspace[];
}

/** GET /api/hub/users/me returns at least `id` (and `scopes`); email may be omitted. */
export interface HubUser {
  id: string;
  email?: string;
  name?: string;
  scopes?: string[];
  /** True only when the server authenticated this request as an agent credential. */
  isAgent: boolean;
}

export interface HubMemoryResult {
  id: string;
  content: string;
  score?: number;
  createdAt: string;
}

// ─── Response wrappers ───────────────────────────────────────────────────────

export interface HubListResponse<T> {
  data: T[];
  total?: number;
  hasMore?: boolean;
}

export interface HubSingleResponse<T> {
  data: T;
}

// ─── Input types ─────────────────────────────────────────────────────────────

export interface CreateEntityInput {
  profileSlug: string;
  title: string;
  workspaceId?: string;
  /** Existing project to file this entity into via `belongs_to_project`. */
  projectId?: string;
  /** Short description rendered with the entity; long-form text belongs in content. */
  description?: string;
  properties?: Record<string, unknown>;
  content?: string;
  url?: string;
  status?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  dueDate?: string;
  // Agent attribution — the IS threads these so writes are recorded as agent
  // actions (governance/provenance); the CLI omits them. The backend reads them
  // from the body (sessionId is also accepted via the x-session-id header).
  agentUserId?: string;
  sessionId?: string;
  reasoning?: string;
  /** Origin signal for audit/provenance. It does not grant permissions. */
  source?: HubWriteSource;
  sourceMessageId?: string;
  extractedFromMessageId?: string;
  /** Role profiles to attach with this entity when the write applies inline. */
  facets?: Array<{
    /** `profileSlug` is accepted by REST; `slug` remains valid for legacy callers. */
    profileSlug?: string;
    slug?: string;
    status?: string;
    properties?: Record<string, unknown>;
    contextEntityId?: string;
  }>;
}

export interface UpdateEntityInput {
  title?: string;
  properties?: Record<string, unknown>;
  content?: string;
  url?: string;
  status?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  dueDate?: string;
  /**
   * Attach an EXISTING document as the entity's body (e.g. re-attach an
   * orphaned one). Replacing a body it already has needs `replaceBody`.
   */
  documentId?: string;
  replaceBody?: boolean;
}

/**
 * What an applied update wrote (pod `UpdateWriteReceipt`, held equal by
 * `parity/update-write-receipt.floor.ts`).
 */
export interface HubEntityUpdateReceipt {
  /** `partial`: part of it (the status move) was filed for review instead. */
  state: "applied" | "partial";
  entityId: string;
  /** Fields written: `title`, `description`, `documentId`, `profileSlug`, `properties.<key>`, `removed.<key>`. */
  landed: string[];
  /** Fields filed for review instead of written. */
  proposed?: string[];
  /**
   * Present ONLY when the call sent property keys the kind does not model.
   * They are stored verbatim but not modelled (not queryable), each with an
   * optional `didYouMean`.
   */
  properties?: { unmodeled: HubUnmodeledProperty[] };
}

/**
 * A property key the kind does not model (pod `UnmodeledProperty`,
 * `@synap/database` property-validation-service).
 */
export interface HubUnmodeledProperty {
  key: string;
  /** Closest valid property slug, when one is close enough to be a likely typo. */
  didYouMean?: string;
}

/**
 * PATCH /entities/:id when the write APPLIED. It is NOT an entity: it names
 * the entity and what landed. (The client used to type this as `HubEntity`,
 * so a caller read `title` / `profileSlug` off a receipt that had neither and
 * printed `Updated entity "undefined"`.)
 */
export interface HubEntityUpdateApplied {
  status: "updated";
  message?: string;
  /** Absent only from a pod older than the receipt. */
  entityId?: string;
  /** The title as the write left it. */
  title?: string | null;
  written?: {
    title: string | null;
    description: string | null;
    properties: Record<string, unknown>;
    documentId: string | null;
  };
  /** The status move the call carried (`moved` / `unchanged` / `proposed`). */
  statusMove?: { status: string; proposalId?: string; reviewUrl?: string };
  writeReceipt?: HubEntityUpdateReceipt;
}

/** Either the applied receipt or a governance answer (proposed / denied). Check `status`. */
export type HubEntityUpdateResult =
  HubEntityUpdateApplied | HubGovernanceResult;

export interface CreateDocumentInput {
  title: string;
  content?: string;
  workspaceId?: string;
  entityId?: string;
  type?: HubDocument["type"];
  reasoning?: string;
  agentUserId?: string;
  sourceMessageId?: string;
  sessionId?: string;
}

/** Full-document replacement input for PATCH /documents/:id. */
export interface UpdateDocumentInput {
  content: string;
  title?: string;
  agentUserId?: string;
  sourceMessageId?: string;
  sessionId?: string;
}

/** One document patch op (pod: `services/document-patch/patch-ops.ts`). */
export type HubDocumentPatchOp =
  | {
      op: "upsert_section";
      id: string;
      title: string;
      body: string;
      status?: string;
    }
  /** `old` must occur EXACTLY once in the document. */
  | { op: "replace_text"; old: string; new: string }
  | { op: "append"; body: string }
  /** The whole body; needs `baseRevision`. */
  | { op: "replace_all"; content: string };

/** POST /api/hub/documents/:id/patch — THE document edit door. */
export interface PatchDocumentInput {
  /** The `revision` GET /documents/:id returned. Required for `replace_all`. */
  baseRevision?: number;
  ops: HubDocumentPatchOp[];
  /** Removing an embed is refused unless this is true. */
  allowRemovingEmbeds?: boolean;
  agentUserId?: string;
  sourceMessageId?: string;
  sessionId?: string;
  reasoning?: string;
}

/** Full replacement — an alias of the patch door (one `replace_all` op). */
export interface CreateDocumentProposalInput {
  documentId: string;
  agentUserId?: string;
  sourceMessageId?: string;
  sessionId?: string;
  proposedContent: string;
  baseRevision?: number;
  allowRemovingEmbeds?: boolean;
  reasoning?: string;
}

/** Proposal rows vary slightly by pod version; these stable fields are shared. */
export interface HubDocumentProposalResult {
  id?: string;
  proposalId?: string;
  status?: string;
  reviewUrl?: string;
  [key: string]: unknown;
}

export interface StoreMemoryInput {
  fact: string;
  context?: string;
  workspaceId?: string;
}

export interface SendToChannelInput {
  channelId: string;
  content: string;
  /** Defaults to the authenticated user (GET /users/me). */
  userId?: string;
  role?: "system" | "assistant" | "user";
  /** When true, may queue an IS response on AI-active threads (server-side). */
  autoRespond?: boolean;
  workspaceId?: string;
}

// ─── Setup types ─────────────────────────────────────────────────────────────

export interface AgentSetupResult {
  hubApiKey: string;
  agentUserId: string;
  workspaceId: string;
}

export interface PodStatus {
  url: string;
  healthy: boolean;
  version?: string;
}

// ─── Capture pipeline types ───────────────────────────────────────────────────

/**
 * A single tappable chip in a structured follow-up. Mirrors the IS `structure`
 * output and the frontend capture-pipeline contract EXACTLY (do NOT narrow).
 */
export interface FollowUpChip {
  label: string;
  value: string;
  action:
    "link_entity" | "set_property" | "add_relation" | "confirm" | "dismiss";
  icon?: string;
  entityId?: string;
  propertyKey?: string;
}

/** Structured follow-up the IS may emit instead of a plain string question. */
export interface StructuredFollowUp {
  question: string;
  suggestions: FollowUpChip[];
}

/** One field of an AI-authored dynamic form. `type` is a free string (field kind). */
export interface DynamicFormField {
  key: string;
  label: string;
  type: string;
  constraints?: {
    enum?: string[];
    min?: number;
    max?: number;
    pattern?: string;
  };
  required?: boolean;
  help?: string;
}

/** AI-authored guided-capture form spec (additive, null-safe). */
export interface DynamicFormSpec {
  title?: string;
  note?: string;
  fields: DynamicFormField[];
}

export interface CaptureProposal {
  tempId: string;
  profileSlug: string;
  title: string;
  description?: string;
  /** Long-form body preserved through plan → commit as a linked document. */
  content?: string;
  properties?: Record<string, unknown>;
  /** Role profiles proposed alongside the primary kind. */
  facets?: Array<{
    profileSlug: string;
    status?: string;
    properties?: Record<string, unknown>;
    /** Batch-local entity reference used by captureExecute. */
    contextTempId?: string;
  }>;
  confidence: number;
  action: "create" | "link" | "dismiss";
  linkedEntityId?: string;
  linkedEntityTitle?: string;
  dedupCandidates?: Array<{
    entityId: string;
    title: string;
    profileSlug: string;
    score: number;
  }>;
}

export interface CaptureRelation {
  sourceTempId: string;
  targetTempId: string;
  relationType: string;
}

/**
 * Input for POST /capture/structure. `text` is optional — a binary input can
 * arrive via `file` instead and be normalized to text by IS's extractor before
 * structuring — but the server's `CaptureStructureRequestSchema` `.refine`
 * requires at least one of `text` / `file` / `url`; `captureStructure()`
 * enforces the same rule client-side before sending.
 */
export interface CaptureStructureInput {
  text?: string;
  /**
   * Binary/text source normalized to text by IS before structuring. Shape
   * MIRRORS the server's `file` field (and `CaptureExecuteInput.file` below) —
   * `content` is base64/utf8 per `encoding`.
   *
   * @deprecated intake path `cli.capture.url` (a person's CLI / Raycast use) —
   *   a file a person brings belongs to the Library (`/library/add`, wave L4).
   *   See `DEPRECATED_INTAKE_PATHS` (`@synap-core/types/intake-route`) and
   *   docs/decisions/capture-vs-library.md. The agent path (MCP synap_capture / Hub
   *   capture with an agent key) is kept — founder 2026-10-13.
   */
  file?: {
    content: string;
    mimeType: string;
    filename?: string;
    encoding?: "base64" | "utf8";
  };
  /**
   * @deprecated intake path `cli.capture.url` (a person's CLI / Raycast use) — a link a person brings belongs
   *   to the Library (`/library/add`, wave L4).
   *   See `DEPRECATED_INTAKE_PATHS` (`@synap-core/types/intake-route`) and
   *   docs/decisions/capture-vs-library.md. The agent path (MCP synap_capture / Hub
   *   capture with an agent key) is kept — founder 2026-10-13.
   */
  url?: string;
  /**
   * @deprecated intake path `cli.capture.url` (a person's CLI / Raycast use) — a saved page a person brings
   *   belongs to the Library (`/library/add`, wave L4).
   *   See `DEPRECATED_INTAKE_PATHS` (`@synap-core/types/intake-route`) and
   *   docs/decisions/capture-vs-library.md. The agent path (MCP synap_capture / Hub
   *   capture with an agent key) is kept — founder 2026-10-13.
   */
  html?: string;
  context?: string;
  /** Extraction bias (e.g. lead-capture channel intake hint). */
  instructions?: string;
  workspaceId?: string;
  previousEntities?: CaptureProposal[];
}

/**
 * WHY a capture degraded.
 *
 * Two families, and the difference is what a client must tell its user:
 *  • pod plumbing (`is_*`) — the structurer itself failed; retrying is sensible.
 *  • Intelligence Service extraction honesty (everything else) — the input
 *    could not be read. Several of these are PERMANENT CONFIGURATION states
 *    (`vision_provider_not_configured`, `transcription_provider_not_configured`)
 *    where telling the user to "retry when it's back" is simply false.
 *
 * Open-ended on purpose (`string & {}`): the IS owns this vocabulary and may
 * add reasons this union has not been taught. A client must humanize an
 * unknown value, never leak the raw token.
 */
export type CaptureDegradedReason =
  | "is_auth_error"
  | "is_invalid_response"
  | "is_empty_result"
  | "pdf_scanned_needs_ocr"
  | "pdf_missing_binary"
  | "vision_provider_not_configured"
  | "vision_provider_failed"
  | "image_missing_binary"
  | "transcription_provider_not_configured"
  | "audio_missing_binary"
  | "docx_missing_binary"
  | "docx_empty"
  | "html_empty"
  | "unsupported_type"
  | (string & {});

/**
 * Summary of the extraction pass, present when a `file` input was normalized to
 * text before structuring. Echo `text` back as `CaptureExecuteInput.file
 * .extractedText` so a kept original lands with a real document body.
 */
export interface CaptureExtraction {
  kind: string;
  extractor: string;
  metadata?: Record<string, unknown>;
  warnings?: string[];
  /** Extracted body text (absent on the degraded early-return branch). */
  text?: string;
  /** True when the IS truncated `text`. */
  textTruncated?: boolean;
}

export interface CaptureStructureResponse {
  proposals: CaptureProposal[];
  relations: CaptureRelation[];
  /** The structurer could not produce a real plan, so the pod returned a raw-note fallback. */
  degraded?: boolean;
  /** WHY it degraded — see `CaptureDegradedReason`. Present whenever `degraded`. */
  degradedReason?: CaptureDegradedReason;
  /** Extraction summary for a `file` input (kind/extractor/warnings/text). */
  extraction?: CaptureExtraction;
  followUp: string | StructuredFollowUp | null;
  formSpec?: DynamicFormSpec | null;
  targetWorkspaceId?: string | null;
  targetWorkspaceConfidence?: number | null;
  targetWorkspaceReason?: string | null;
  /**
   * WHERE this capture will land — the SOURCE OF TRUTH (`CapturePlacement`,
   * `@synap-core/types`): the deterministic/ambient destination plus the AI's
   * suggestion when there is one. `targetWorkspace*` mixes the two and is kept
   * for older clients. Derive the destination with
   * `deriveWorkspacePlacementView`, never by reading these fields.
   */
  placement?: {
    workspaceId: string | null;
    workspaceName: string | null;
    deterministic: boolean;
    suggestion?: {
      workspaceId: string;
      workspaceName: string;
      reason: string | null;
      /** Ranked "Why?" rows; `weight` sizes a bar, never rendered as a number. */
      alternatives: Array<{
        workspaceId: string;
        workspaceName: string;
        weight: number;
      }>;
    };
  };
  targetProjectId?: string | null;
  /**
   * What happened on the project axis (`CaptureProjectOutcome`,
   * `@synap-core/types`): `not_offered` (no candidates were sent) is a
   * different fact from `unstated` (candidates were sent, the model recorded
   * no judgement), and a `null` `targetProjectId` cannot tell them apart.
   * Additive — absent on an older pod and on a degraded run.
   */
  targetProjectOutcome?:
    "not_offered" | "selected" | "declined" | "unstated" | null;
  /**
   * Soft meta-structure suggestions (display-only chips). Never materialize.
   * Additive — absent when the model has nothing to suggest.
   */
  architectureSuggestions?: Array<{
    kind?:
      | "workspace_template"
      | "new_workspace"
      | "project"
      | "view"
      | "role"
      | "playbook";
    title: string;
    reason?: string;
    confidence?: number;
    payload?: Record<string, unknown>;
  }>;
  dedupCandidates?: Record<
    string,
    Array<{
      entityId: string;
      title: string;
      profileSlug: string;
      score: number;
    }>
  >;
}

export interface CaptureExecuteInput {
  entities: Array<{
    tempId: string;
    profileSlug: string;
    title: string;
    description?: string;
    properties?: Record<string, unknown>;
    /** Legacy structure-output field; the execute route ignores it. */
    action?: "create" | "link" | "dismiss";
    linkedEntityId?: string;
    confidence?: number;
    /** Long-form body materialized as a linked document by the capture pipeline. */
    content?: string;
    /** Reuse an existing entity instead of creating one for this batch entry. */
    existingEntityId?: string;
    /** Role profiles to attach after the primary kind materializes. */
    facets?: Array<{
      profileSlug: string;
      status?: string;
      properties?: Record<string, unknown>;
      contextTempId?: string;
    }>;
  }>;
  relations?: CaptureRelation[];
  /** Cross-cutting project lens to file the created entities into. */
  projectId?: string | null;
  /** Explicit reviewed placement override; unlike workspaceId it is never inferred. */
  targetWorkspaceId?: string | null;
  /** Preserve the original binary source with the primary derived entity. */
  keepRaw?: boolean;
  file?: {
    /** Base64 payload; server caps it at about 5MB decoded. */
    content: string;
    mimeType: string;
    filename?: string;
    /**
     * `CaptureStructureResponse.extraction.text` echoed back, so the kept
     * original is stored with a real document body instead of an empty one.
     * The pod cannot re-derive it — extraction runs in the Intelligence
     * Service and the caller is already holding the result.
     */
    extractedText?: string;
    /** Mirrors `extraction.textTruncated`; recorded on the stored document. */
    extractedTextTruncated?: boolean;
  };
  /** Client-stable retry namespace for this capture execution. */
  idempotencyKey?: string;
  /**
   * Workspace routing (shared across all capture doors). Forward the AI's
   * structure hints + the caller's mode so the door auto-routes; the backend
   * decides the final workspace (auto/ask/locked, confidence + membership gated).
   */
  workspaceRouting?: "auto" | "ask" | "locked";
  aiWorkspaceId?: string | null;
  aiWorkspaceConfidence?: number | null;
  aiWorkspaceReason?: string | null;
  /**
   * What the person did with the destination before saving — derive it with
   * `deriveWorkspacePlacementView` (`@synap-core/types`), never locally.
   * A headless caller (CLI, agent) passes `ignored` / nothing: it never shows
   * the suggestion, so the suggestion stays a proposal.
   */
  workspaceChoice?: "accepted" | "changed" | "removed" | "ignored";
}

/** One planned entity in the proposal-first graph capture door. */
export interface CaptureGraphEntity {
  /** Batch-local ID used by relations and bindings. Must be unique per request. */
  ref: string;
  profileSlug: string;
  title?: string;
  /** Short descriptive body retained on the approved entity. */
  description?: string;
  /** Long-form body materialized through the canonical document path on approval. */
  content?: string;
  properties?: Record<string, unknown>;
  /** Link this graph node to an existing entity rather than creating it. */
  existingEntityId?: string;
  /** Role profiles to attach after the primary kind materializes. */
  facets?: Array<{
    profileSlug: string;
    status?: string;
    properties?: Record<string, unknown>;
    contextRef?: string;
  }>;
}

export interface CaptureGraphRelation {
  sourceRef: string;
  targetRef: string;
  type: string;
}

/** Optional post-approval external-channel binding for an entity in the graph. */
export interface CaptureGraphBinding {
  externalChannelId: string;
  entityRef: string;
  branchPurpose?: "client-comms" | "team";
  title?: string;
}

/**
 * Bounded original-input context retained in proposal data for review/retry.
 * It is deliberately not a materialized source artifact or entity provenance.
 */
export interface CaptureGraphRawSource {
  rawText?: string;
  sourceUrl?: string;
  label?: string;
  mimeType?: string;
  hash?: string;
  idempotencyKey?: string;
}

/**
 * ── CONNECTED PLAN steps ─────────────────────────────────────────────────
 *
 * Refs share the entity ref namespace; validated in full (refs, cycles,
 * limits, ownership, evidence) by the core. These mirror the server's
 * `Composite*Op` shapes (`@synap-core/types` proposals) minus the `op`
 * discriminator, which the server stamps on before materializing.
 */
export interface CaptureGraphSessionStep {
  /** Stable handle for this session within the plan (e.g. "s1"). */
  ref: string;
  /** Short one-line name (≤ SESSION_TITLE_MAX). */
  title?: string | null;
  /** The outcome. Required. */
  goal: string;
  /** Parent = the `spawned_from` edge (a detour or planned sub-session). */
  parentRef?: string;
  parentSessionId?: string;
  /** `blocked_by` edges declared at birth. */
  blockedByRefs?: string[];
  blockedBySessionIds?: string[];
  /** A step that waits (a blocker, a later `plannedFor`) is born planned unless true. */
  startNow?: boolean;
  /** When its window opens: a month, a day or an ISO date-time. */
  plannedFor?: string;
  /** Its deadline (same shapes). */
  dueBy?: string;
  /** The entity this session is about (a session ref or a real id). */
  subjectRef?: string;
  subjectEntityId?: string;
  /** The project it belongs to (a project ref or a real id). */
  projectRef?: string;
  projectId?: string;
  /** Declared deliverables — sanitized by the session door at apply time. */
  expectedOutputs?: Array<Record<string, unknown>>;
}

export interface CaptureGraphDocumentStep {
  ref: string;
  title: string;
  /** Markdown body. */
  content: string;
  /** Attach as that entity's body (`entities.documentId`). */
  entityRef?: string;
  entityId?: string;
  /** Record as that session's output (the session artifact ledger). */
  sessionRef?: string;
  sessionId?: string;
  /** The declared output slot of that session this document claims. */
  expectedLabel?: string;
}

export interface CaptureGraphProjectStep {
  ref: string;
  name: string;
  description?: string;
  /** The real-world thing the project is about (`project --targets--> entity`). */
  subjectRef?: string;
  subjectEntityId?: string;
  /** Plan entity refs that count as the project's evidence. */
  evidenceRefs?: string[];
  /** Existing entities that count as evidence (must be visible). */
  evidenceEntityIds?: string[];
}

/** The edges a plan may declare — both are session↔session `links` types. */
export interface CaptureGraphLinkStep {
  /** `from --blocked_by--> to` (from waits on to) · `from --spawned_from--> to` (to is from's parent). */
  type: "blocked_by" | "spawned_from";
  fromRef?: string;
  fromSessionId?: string;
  toRef?: string;
  toSessionId?: string;
}

/** Input for POST /capture/graph. The server always creates one composite proposal. */
export interface SubmitCaptureGraphInput {
  workspaceId?: string | null;
  /** Existing project to file every newly created graph entity into on approval. */
  projectId?: string | null;
  /** Origin signal preserved through proposal approval and materialization. */
  source?: HubWriteSource;
  sourceMessageId?: string;
  sessionId?: string;
  rawSource?: CaptureGraphRawSource;
  entities?: CaptureGraphEntity[];
  relations?: CaptureGraphRelation[];
  bindings?: CaptureGraphBinding[];
  // CONNECTED PLAN steps — refs share the entity ref namespace; validated
  // in full by the core. A call may carry entities, plan steps, or both.
  sessions?: CaptureGraphSessionStep[];
  documents?: CaptureGraphDocumentStep[];
  projects?: CaptureGraphProjectStep[];
  links?: CaptureGraphLinkStep[];
  summary?: string;
}

export interface SubmitCaptureGraphResult {
  /** Composite graph writes are proposal-first, so this receipt begins pending. */
  writeReceipt?: HubWriteReceipt;
  proposalId?: string;
  entityCount: number;
  relationCount: number;
  bindingCount: number;
  reviewUrl?: string;
  summary: string;
}

export interface CaptureExecuteResponse {
  created: Array<{
    tempId: string;
    entityId: string;
    profileSlug: string;
    linked: boolean;
  }>;
  relations: Array<{
    sourceTempId: string;
    targetTempId: string;
    relationType: string;
  }>;
  /**
   * The AI's pending "move to X?" — NOTHING was moved (an AI pick proposes, it
   * never places data), on every outcome (applied and proposed). Confirm it by
   * re-filing with an explicit workspace. There is no `movedToWorkspace`.
   */
  pendingWorkspaceSwitch?: {
    suggestedWorkspaceId: string;
    /** `null` when the pod could not name it (never a raw id in its place). */
    suggestedWorkspaceName: string | null;
    reason: string | null;
    confidence: number | null;
  };
}

// ─── Recall (ask) ──────────────────────────────────────────────────────────────

/** One substrate's slice of an `ask` answer (semantic / procedural / episodic). */
export interface AskAnswerBlock {
  substrate: string;
  items: Array<Record<string, unknown>>;
  status: "ok" | "error";
}

/**
 * The provenance-tagged result of `ask` — glass-box: it says which substrates
 * were queried (`routedTo`), what the query's cue suggested (`intent`), and the
 * per-substrate answer blocks. Shape mirrors the backend `AskResult`.
 */
export interface AskResponse {
  query: string;
  routedTo: string[];
  intent: string;
  answers?: AskAnswerBlock[];
  verdict?: string;
  degraded?: string[];
  pending?: KnowledgeAnswerPending;
  /** Where the asked-about kinds live (see `KnowledgeAnswerResponse.spaces`). */
  spaces?: HubAskSpacesHint;
  [key: string]: unknown;
}

/** One source cited by POST /knowledge/answer. */
export interface KnowledgeAnswerSource {
  substrate: string;
  id: string;
  title: string;
  /** The attached document's id; absent when the match has none. */
  documentId?: string;
}

/** A pending capture that text-matched the query — not a fact; do not re-capture. */
export interface KnowledgeAnswerPendingMatch {
  proposalId: string;
  proposalType: string;
  summary?: string;
  entityTitle?: string;
  profileSlug?: string;
  reviewUrl: string;
  score: number;
}

export interface KnowledgeAnswerPending {
  notice: string;
  matches: KnowledgeAnswerPendingMatch[];
}

export interface KnowledgeAnswerFailure {
  code: string;
  message: string;
  retryable: boolean;
}

/**
 * POST /knowledge/answer — retrieve (same as ask) then synthesize.
 * `answer` is null when synthesis is unavailable; sources/pending still return.
 */
/**
 * How much answer to ask for: `full` (default) the provenance-rich answer,
 * `brief` a few sentences for a lookup, `sources` no synthesis (answer null,
 * the ranked matches only).
 */
export type KnowledgeAnswerDetail = "sources" | "brief" | "full";

export interface KnowledgeAnswerResponse {
  answer: string | null;
  /**
   * Which answer this is, as the pod produced it (an IS too old for `brief`
   * answers in full and this says `full`). Absent with `error`, and from a pod
   * older than the field.
   */
  detail?: KnowledgeAnswerDetail;
  sources: KnowledgeAnswerSource[];
  routedTo: string[];
  degraded: string[];
  pending?: KnowledgeAnswerPending;
  /**
   * Present only when the context budget dropped retrieved items.
   * `omittedSources` names the dropped items so the caller can fetch them by id
   * — without it the caller was told its answer was partial and given no door
   * to complete it.
   */
  truncated?: {
    omitted: number;
    total: number;
    /**
     * OPTIONAL for VERSION SKEW, not because the pod may omit it.
     *
     * A current pod always sends this. But the IS and the CLI talk to pods
     * they do not deploy in lockstep, and a pod running the build before this
     * field existed returns `truncated` WITHOUT it. Typing it as required made
     * every consumer's `truncated.omittedSources.length` a crash against an
     * older pod — turning a graceful degradation into an outage. Read it as
     * "the ids, when the pod is new enough to send them".
     */
    omittedSources?: KnowledgeAnswerSource[];
  };
  error?: string;
  failure?: KnowledgeAnswerFailure;
  /**
   * Where the asked-about kinds live — a routing HINT, never a fact. Absent
   * when no kind was understood (or from a pod older than the hint);
   * `status: "unavailable"` = the read failed, never "no spaces".
   */
  spaces?: HubAskSpacesHint;
}

/** One member space holding entities of the asked-about kinds. */
export interface HubAskSpaceHint {
  workspaceId: string;
  name: string;
  purpose?: string;
  kinds: Array<{ slug: string; count: number }>;
}

/** Pod `AskSpacesHint` (`services/discover/space-catalog.ts`). */
export type HubAskSpacesHint =
  { matches: HubAskSpaceHint[] } | { status: "unavailable" };

// ─── Diagnose (third door alongside ask + capture) ───────────────────────────

/**
 * Input for POST /api/hub/diagnose. Mode is derived from payload shape, not a
 * chosen endpoint: {} → whole-pod health · {type} → class surface · {id} →
 * auto-detect object · {agentId} → agent scorecard · {runId,flowType} /
 * {flowType,flowId} → run feed/detail.
 */
export interface HubDiagnoseInput {
  agentId?: string;
  id?: string;
  type?: "proposal" | "session" | "capability" | "agent" | "entity" | "run";
  workspaceId?: string | null;
  stuckThresholdHours?: number;
  flowType?:
    "automation" | "playbook" | "capture" | "capability" | "session" | "chat";
  flowId?: string;
  runId?: string;
  limit?: number;
}

/** Diagnose response — server returns z.any(); shape varies by mode. */
export type HubDiagnoseResult = unknown;

// ─── Focus Sessions ──────────────────────────────────────────────────────────

/**
 * One expected-output chip on session create. Mirrors REST
 * ExpectedOutputItemSchema on POST /api/hub/focus-sessions.
 */
export interface FocusSessionExpectedOutput {
  kind: string;
  label: string;
  icon?: string;
  /** Stamped ONLY by `satisfyExpectedOutputs` on approval of a session proposal. */
  status?: "pending" | "done";
  /** The agent's own (unverified) claim that it produced this output. */
  claimedDone?: boolean;
  /** Lineage: the approved proposal whose apply satisfied this output. */
  satisfiedByProposalId?: string;
  /** Agent TYPE this slot was delegated to. A delegation, never a delivery. */
  delegatedTo?: string;
  /** ISO timestamp of the delegation. */
  delegatedAt?: string;
  /** Reviewer's reason, set when a proposal claiming this slot was rejected. */
  returnedReason?: string;
  /** ISO timestamp of the return. */
  returnedAt?: string;
  /**
   * WHO the slot is waiting on. ABSENT MEANS `agent` — no backfill, no default;
   * a stored "agent" and an absent value must stay indistinguishable.
   * `human` is the agent declaring work it CANNOT take.
   */
  owner?: "human" | "agent";
  /**
   * Why the agent could not take it — a CLOSED set, mirrored from
   * `BLOCKED_REASONS` (@synap/playbooks). This package is dependency-free by
   * design, so the union is duplicated rather than imported; the pod's
   * `expectedOutputWireSchema` is the enforcing copy and will reject anything
   * outside it. Only meaningful with `owner: 'human'`.
   */
  blockedReason?:
    | "credential"
    | "permission"
    | "capability"
    | "policy"
    | "decision"
    | "physical";
  /** One line: WHICH thing is missing, not its class. Max 500 chars. */
  why?: string;
  /**
   * ISO timestamp of the moment the slot became the human's — server-stamped,
   * present IFF `owner === 'human'`. Read it, never author it: the pod's
   * reconciler overwrites a value that contradicts `owner`, and it is what an
   * owed-work feed orders and ages its rows by (`focus_sessions.updatedAt`
   * cannot serve — any unrelated write to the session would resurface the row).
   */
  owedSince?: string;
  /**
   * ATTESTATION receipt — the human owner discharged this slot ("I did this").
   * Read-only here: the pod exposes attestation on tRPC only, deliberately, so
   * an agent cannot report that a human did the work the agent could not.
   * Distinct from `satisfiedByProposalId`, which is an APPROVAL's lineage — a
   * `done` slot carries one or the other, and they are different evidence.
   */
  attestedBy?: string;
  /** ISO timestamp of the attestation above. */
  attestedAt?: string;
  /**
   * RETIREMENT receipt — the declaring session was CANCELLED, so the slot
   * stopped being owed without being delivered. Never a delete: the blocker,
   * the `why` and the `owedSince` all remain, and clearing these two fields
   * puts the slot back on the board.
   */
  retiredAt?: string;
  /** Mirrored from `OUTPUT_RETIRED_REASONS` (@synap/playbooks). */
  retiredReason?:
    | "session_cancelled"
    | "decision_resolved"
    | "withdrawn"
    | "session_ended"
    | "not_asked"
    | "param_supplied"
    | "lapsed"
    | "resolved"
    | "merged"
    | "answered_elsewhere"
    | "dropped"
    | "superseded";
  /**
   * WHERE to go for this deliverable — an in-pod object or an external link.
   * ONE union, two arms; nothing else (free text is `why`).
   *
   * This package is dependency-free by design, so the union is duplicated from
   * `OutputRef` (@synap/playbooks) rather than imported — the pod's
   * `outputRefWireSchema` is the enforcing copy and will reject anything else,
   * including a `{kind}` outside the six the visibility floor can adjudicate
   * and a `{url}` that is not http(s).
   *
   * `null` is a WIRE value only and means CLEAR: silence on a wholesale patch
   * means KEEP, so removing a pointer needs a way to say itself. A slot READ
   * back never carries `null` — the pod deletes the key — so a reader may test
   * it for truthiness alone.
   */
  ref?:
    | {
        kind:
          "view" | "cell" | "document" | "entity" | "automation" | "playbook";
        id: string;
      }
    | { url: string }
    | null;
  /**
   * For an ESCALATED-CRITERION slot, the `SessionCriterion.key` it stands for.
   * Read-only here: the pod stamps it where the escalation files the slot, and
   * `expectedOutputWireSchema` refuses a caller authoring one. Absent on every
   * ordinary slot and on criterion slots filed before the field existed —
   * absence means "no criterion to point at", never an error, and never a
   * reason to match the slot's prose label back to a criterion.
   */
  criterionKey?: string;
  /**
   * For a MISSING-PARAM slot (`kind: 'playbook_param'`), the param's machine
   * name. Read-only here: stamped by the pod where it files the slot; the
   * person's answer is written into the run's `metadata.params[paramName]`.
   */
  paramName?: string;
  /**
   * The PERSON'S ANSWER to what an agent asked about this slot. Read-only here:
   * the pod stamps it (needs-you tray, or the owner's reply to a `kind:
   * 'question'` room post). Not a delivery — `status` is untouched; a
   * human-owned slot goes back to the agent with the answer attached.
   */
  answer?: HubSlotAnswer;
  /**
   * When the agent first read `answer` (pod-stamped "Picked up" receipt).
   * `answer` without it = answered, still waiting for the agent.
   */
  answerPickedUpAt?: string;
  /** The person set this ask aside until then ("Later"; pod-stamped). */
  laterUntil?: string;
  /**
   * A relayed answer to a `commitment` ask, waiting for the person's tap
   * (pod-stamped; the slot stays owed while it is here).
   */
  pendingRelay?: {
    text: string;
    value?: HubSlotAnswerValue;
    relayedBy: string;
    relaySurface?: string;
    quote?: string;
    relayedAt: string;
  };
  /** Prior answers, oldest first (pod-stamped; a re-ask archives, never drops). */
  answerHistory?: HubSlotAnswer[];
  /**
   * The `decision` entity this slot's answer files into (pod-stamped). Present
   * ⇒ answering updates that decision.
   */
  decisionId?: string;
  /**
   * HOW the person can answer this slot — declared by the agent alongside
   * `owner: 'human'` + `blockedReason`. Absent ⇒ a plain free-text answer / "I
   * did this". Duplicated from `SlotAsk` (@synap/playbooks) because this
   * package is dependency-free; the pod parses it with the ONE `AskSchema`
   * (`@synap-core/types/ask`) and refuses anything else. `null` is a WIRE value
   * meaning CLEAR, exactly like `ref`.
   */
  ask?: HubSlotAsk | null;
}

/**
 * The ask on a human-owned slot. Mirrors `SlotAsk` (@synap/playbooks) /
 * `Ask` (@synap-core/types/ask); api `__tripwires__/mcp-slot-schema-parity`
 * checks the mode and provide-kind literals here against `ASK_MODES` /
 * `ASK_PROVIDE_KINDS`.
 */
export type HubSlotAsk = (
  | {
      mode: "confirm";
      prompt?: string;
      /** Each answer's words, consequence and (at most one) recommendation. */
      yes?: { label?: string; description?: string; recommended?: boolean };
      no?: { label?: string; description?: string; recommended?: boolean };
    }
  | { mode: "choose"; options: HubSlotAskOption[]; allowOther?: boolean }
  | {
      mode: "form";
      form: {
        title?: string;
        note?: string;
        fields: Array<{
          key: string;
          label: string;
          type: string;
          constraints?: {
            enum?: string[];
            min?: number;
            max?: number;
            pattern?: string;
          };
          required?: boolean;
          help?: string;
          /** The value the field opens with; the person may change it. */
          initial?: string | number | boolean;
        }>;
      };
    }
  | {
      mode: "act";
      url?: string;
      steps?: string[];
      /** How the pod could do it without the person next time. */
      nextTime?: { line: string; proposalId?: string };
    }
  | {
      mode: "provide";
      provide:
        | { kind: "connection"; service: string }
        | { kind: "file"; accept?: string[] }
        | {
            kind: "secret";
            name: string;
            /** What it is for, declared; short words, never the secret. */
            purpose?: {
              for: string;
              tool: string;
              action?: string;
              on?: string;
            };
            /** One read, or until the job closes (the default). */
            uses?: "once" | "session";
          };
    }
) & {
  /**
   * "What I looked at" — at most 8 objects the agent read before asking. A
   * `title` sent here is DROPPED by the pod (it resolves the name itself,
   * through the access floor, on the owed-slot read).
   */
  lookedAt?: HubSlotAskLookedAt[];
  /**
   * The hand-back (decision 79eb0b7b): one line, what the agent did. Rides
   * beside the question; never part of it.
   */
  did?: string;
  /**
   * The hand-back: 1-3 objects the PERSON should look at before answering,
   * the first is the picture. Named by the pod on the owed read, like
   * `lookedAt`.
   */
  show?: HubSlotAskLookedAt[];
  /**
   * What answering commits the person to. `commitment` (deploy, spend,
   * publish, delete) makes a relayed answer wait for their tap. Absent =
   * `routine`; the pod can only raise it.
   */
  stakes?: "routine" | "commitment";
};

/** One object an ask cites as read. Mirrors `AskLookedAtRef` (@synap-core/types/ask). */
export interface HubSlotAskLookedAt {
  kind: HubSlotAskLookedAtKind;
  id: string;
  /** Pod-resolved on reads; never sent. */
  title?: string;
}

export type HubSlotAskLookedAtKind =
  "entity" | "document" | "view" | "automation" | "playbook";

/** One offered answer — at most ONE per ask may be `recommended`. */
export interface HubSlotAskOption {
  label: string;
  value?: string;
  icon?: string;
  recommended?: boolean;
  /** One-line consequence of choosing it. */
  description?: string;
  /** One short fact to weigh before picking it. */
  caution?: string;
  /** What the person looks at before picking it. Mirrors `AskOptionMedia`. */
  media?: {
    kind: "image" | "video" | "audio";
    ref: { url: string } | { assetId: string } | { entityId: string };
    alt?: string;
  };
}

/** The typed half of an answer; the readable line stays on `text`. */
export type HubSlotAnswerValue =
  | { type: "text" }
  | { type: "confirm"; confirmed: boolean }
  | { type: "chip"; chip: HubSlotAskOption }
  | { type: "form"; values: Record<string, unknown> }
  | {
      type: "provide";
      ref:
        | { kind: "secret"; vaultRef: string }
        | { kind: "connection"; connectionId: string }
        | { kind: "file"; fileId: string };
    }
  /**
   * The person REFUSED the ask (mirrors the `declined` arm of
   * `AskAnswerValue`): nothing was handed over; `reason` is theirs, for you.
   * Do not ask the same again: re-plan, withdraw the slot, or close failed.
   */
  | { type: "declined"; reason?: string };

/** A person's answer to an agent's question about one slot (pod-stamped). */
export interface HubSlotAnswer {
  /** Always present: a human-readable line, even for a typed answer. */
  text: string;
  /** The room message carrying it; `null` when the session has no room. */
  messageId: string | null;
  answeredBy: string;
  answeredAt: string;
  /** What was asked, when known. */
  question?: string;
  /** The typed answer when the slot carried an `ask`. */
  value?: HubSlotAnswerValue;
  /**
   * The ask AS POSED, frozen at answer time (mirrors `SlotAskSnapshot`,
   * @synap/playbooks): the full options, the recommendation, the pick, and
   * whether the pick followed it (`null` = no recommendation / unknown).
   */
  askSnapshot?: {
    mode: HubSlotAsk["mode"];
    prompt?: string;
    why?: string;
    options?: HubSlotAskOption[];
    chosenKey: string | null;
    recommendedKey: string | null;
    followedRecommendation: boolean | null;
    lookedAt?: Array<{ kind: string; id: string }>;
  };
  /** `tap` (absent on older answers) or `relayed` by an agent from a chat. */
  via?: "tap" | "relayed";
  /** The relaying agent's user id. */
  relayedBy?: string;
  /** Where the words were said (`claude-code`). */
  relaySurface?: string;
  /** The person's own words, verbatim. */
  quote?: string;
  /** The person confirmed a relayed answer. */
  confirmedAt?: string;
}

/**
 * Input for POST /api/hub/focus-sessions.
 * Provide `workspaceId` and/or `projectId` (at least one). `userId` is resolved
 * by the client from GET /users/me — callers must not pass it.
 */
export interface CreateFocusSessionInput {
  /** Workspace lens — optional when `projectId` is set. */
  workspaceId?: string;
  /** Project lens — optional when `workspaceId` is set. */
  projectId?: string;
  goal: string;
  correlationId?: string;
  templateId?: string;
  expectedOutputs?: FocusSessionExpectedOutput[];
  channelId?: string;
  agentIds?: string[];
}

/** Applied focus-session row returned by POST /api/hub/focus-sessions. */
export interface HubFocusSession {
  id: string;
  goal: string;
  workspaceId: string | null;
  projectId: string | null;
  status: string;
  userId?: string;
  correlationId?: string | null;
  templateId?: string | null;
  expectedOutputs?: unknown;
  channelId?: string | null;
  progress?: number | null;
  currentStage?: string | null;
  /** PlaybookStage[] — the session's OWN phases (0270). `[]` when it declares none. */
  stages?: unknown;
  agentIds?: string[];
  closedAt?: string | null;
  verificationReport?: unknown;
  metadata?: unknown;
  startedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

/**
 * Governance-gated create: either a pending proposal receipt or the applied
 * session row. `proposed` is normal — never treat it as an error.
 */
export type CreateFocusSessionResult =
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl?: string;
      reviewPath?: string;
      summary?: string;
      message?: string;
      session: null;
    }
  | HubFocusSession;

/**
 * `focus_sessions.status`, duplicated from `@synap-core/types/focus-sessions`
 * for the same dependency-free reason as the rest of this file. `"all"` is the
 * LIST door's own filter value, never a stored state; `"stale"` is stamped
 * only by the reaper, never client-writable (see `UpdatableFocusSessionStatus`).
 */
export type FocusSessionStatus =
  | "active"
  | "paused"
  | "forming"
  | "scheduled"
  | "closed"
  | "failed"
  | "cancelled"
  | "stale";

/** Every `FocusSessionStatus` a CLIENT may WRITE — every one except `stale`. */
export type UpdatableFocusSessionStatus = Exclude<FocusSessionStatus, "stale">;

/**
 * A session's population lens, mirrored from `SESSION_KINDS`
 * (`@synap-core/types/focus-sessions`) — projected, never stored. Pinned EQUAL
 * by `parity/session-status.floor.ts`.
 */
export type FocusSessionKind = "work" | "run" | "receipt";

/** Options for GET /api/hub/focus-sessions. */
export interface ListFocusSessionsOptions {
  /** Required by the door; defaults to the client's own `workspaceId`. */
  workspaceId?: string;
  /** `"all"` (default here) covers every stored status, `stale` included. */
  status?: FocusSessionStatus | "all";
  limit?: number;
  /**
   * Triage lens — same vocabulary as tRPC `focusSessions.list`. Default here
   * is `"all"`: an agent listing sessions is usually looking for the one it
   * just opened, which a human `"default"` lens would hide.
   */
  lens?: "default" | "triage" | "all";
  /** Population lens. Absent = every kind but the sessions an automation opened (differs from the human tRPC lens, `work`); `"all"` includes them. */
  kind?: FocusSessionKind | "all";
  /** Narrow to the sessions of ONE flow definition. */
  playbookId?: string;
  automationId?: string;
  /** Narrow to sessions ABOUT this subject-spine entity. */
  subjectEntityId?: string;
}

/**
 * One row from GET /api/hub/focus-sessions — `HubFocusSession` plus the two
 * lens projections every LIST row carries (`attachTriage` + `attachSessionKind`
 * — never projected on the single-row GET, which is why they live here and
 * not on `HubFocusSession` itself).
 */
export interface HubFocusSessionListItem extends HubFocusSession {
  kind: FocusSessionKind;
  triage: {
    pending: boolean;
    acceptedAt: string | null;
    acceptedBy: string | null;
  };
}

/** Options for GET /api/hub/focus-sessions/graph. Every field optional: no lens = pod-wide. */
export interface GetWorkGraphOptions {
  workspaceId?: string;
  projectId?: string;
  /** Settled sessions from this many hours back (1–720, default 72). Open ones whatever their age. */
  windowHours?: number;
  /** Population of the window. Absent = every kind but the sessions an automation opened; `"all"` includes them. */
  kind?: FocusSessionKind | "all";
  /** Triage lens of the window. Default here is `"all"`. */
  lens?: "default" | "triage" | "all";
  /** Only this goal's sessions. Not with `rootSessionId`. */
  trackId?: string;
  /** Only this wave: the root and every session spawned under it. Not with `trackId`. */
  rootSessionId?: string;
}

/** One edge of the work graph, flat. `blocked_by` runs from the waiter to its blocker; `orchestrated_by` from the coordinated session to its orchestrator; `serves` from a session or goal to the goal it is done for; `replaces` from the replacement step to the step it replaces. */
export interface HubWorkGraphEdge {
  kind:
    | "blocked_by"
    | "spawned_from"
    | "orchestrated_by"
    | "waits_on_output"
    | "triggered"
    | "updated"
    | "serves"
    | "replaces";
  from: string;
  to: string;
  /** Absent = `from` is a session. `track` = a goal in `goals`. */
  fromKind?: "track";
  /** Absent = `to` is a session. `entity` = in `decisions` or `entities`; `track` = in `goals`. */
  toKind?: "entity" | "track";
  entityId?: string;
  count?: number;
  lastAt?: string | null;
  /** `serves`: the goal criterion served, when the edge names one. */
  criterionKey?: string;
  /** `blocked_by` to a decision: the option this step is the arm of. Absent = a plain wait. */
  option?: string;
}

/** A decision a node waits on or is about. Absent from an older pod. */
export interface HubWorkGraphDecision {
  id: string;
  title: string | null;
  /** proposed | accepted | superseded | rejected; null = unset. */
  status: string | null;
  category: string | null;
  /** Each option with its marks; [] = a yes/no decision. */
  options: Array<{
    key: string;
    label: string;
    description: string | null;
    recommended: boolean;
    chosen: boolean;
  }>;
  recommendedOption: string | null;
  chosenOption: string | null;
  /** answered | asked (an owed question asks the person) | not_asked. */
  answer: "answered" | "asked" | "not_asked";
  /** With `asked`: the session whose owed question asks it. */
  askSessionId: string | null;
  sourceSessionId: string | null;
  /** When it should be answered, as written. Absent = none (or an older pod). */
  answerBy?: string;
  /** When `answerBy` falls due: the end of that day in the owner's zone. An instant to count down to (read it as epoch ms); the day to SHOW is `answerBy`. */
  dueAt?: string;
}

/** Another thing a node waits on or is about (its subject). Absent from an older pod. */
export interface HubWorkGraphEntity {
  id: string;
  title: string | null;
  /** The thing's kind (profile slug). */
  kind: string;
  status: string | null;
  category: string | null;
}

/** `unavailable` = the read FAILED: no edge of that kind was drawn, which is not "none". */
export type HubWorkGraphSection =
  { status: "ok" } | { status: "unavailable"; reason: string };

/** A list row plus the graph's own projections. */
export interface HubWorkGraphNode extends HubFocusSessionListItem {
  parentSessionId: string | null;
  nextMove: {
    kind: string;
    actor: "user" | "ai" | "none";
    label: string;
    reason: string;
  };
  unitFacts: unknown;
  live: unknown | null;
  viewerRole: "owner" | "member";
  /** false = only the far end of an edge of a window session. */
  inWindow: boolean;
  /** Ended as a decision's arm not taken (readiness `skipped`). Absent otherwise. */
  skipped?: true;
  /** The step's planned window and due date. Absent = none. */
  plannedFor?: string;
  dueBy?: string;
  /** When `dueBy` falls due: the end of that day in the owner's zone. An instant to count down to (read it as epoch ms); the day to SHOW is `dueBy`. */
  dueAt?: string;
  /** How it ended. Absent = not ended, or an older pod. */
  closedAs?: "done" | "not_done";
}

/** GET /api/hub/focus-sessions/graph. */
/** A PR a node recorded as an outcome, once. `prState` absent = the pod recorded no fact about it. */
export interface HubWorkGraphPullRequest {
  /** `owner/name#n`, the repo lower-cased. */
  id: string;
  url: string;
  label: string;
  sessions: Array<{
    sessionId: string;
    key: string | null;
    state: "met" | "claimed" | "open" | "retired";
  }>;
  prState?: unknown;
}

/** A paused node's standing hold: what it waits on and what resumes it. */
export interface HubWorkGraphHold {
  sessionId: string;
  status: string;
  hold: {
    on: string;
    ref?: string | null;
    reason?: string | null;
    until?: { date: string } | { moves: string; to?: string } | null;
    reviewBy?: string | null;
    /** The pauser asked to wake the session's agent when it resumes. */
    wake?: boolean;
    resumeTo: string | null;
    since: string;
  };
  /** When a dated hold resumes: the start of the owner's day. An instant to count down to (read it as epoch ms); the day to SHOW is `hold.until.date`. Absent on an older pod. */
  resumesAt?: string | null;
  resumeDue: boolean;
  reviewDue: boolean;
}

/** A goal (track) a node is filed into. */
export interface HubWorkGraphGoal {
  id: string;
  name: string;
  status: string;
  projectId: string;
  /**
   * The goal it sits under (its primary parent) when the reader may see it;
   * null = a root, or a parent the reader does not read. Absent from an
   * older pod.
   */
  parentGoalId?: string | null;
}

export interface HubWorkGraph {
  nodes: HubWorkGraphNode[];
  edges: HubWorkGraphEdge[];
  pullRequests: HubWorkGraphPullRequest[];
  holds: HubWorkGraphHold[];
  goals: HubWorkGraphGoal[];
  /** Absent from an older pod. */
  decisions?: HubWorkGraphDecision[];
  /** Absent from an older pod. */
  entities?: HubWorkGraphEntity[];
  sections: {
    blockedBy: HubWorkGraphSection;
    orchestration: HubWorkGraphSection;
    waitsOnOutputs: HubWorkGraphSection;
    interactions: HubWorkGraphSection;
    farEnds: HubWorkGraphSection;
    pullRequests: HubWorkGraphSection;
    holds: HubWorkGraphSection;
    goals: HubWorkGraphSection;
    /** Absent from an older pod: then these were not read. */
    crossKind?: HubWorkGraphSection;
    serves?: HubWorkGraphSection;
    decisions?: HubWorkGraphSection;
    entities?: HubWorkGraphSection;
  };
  window: {
    since: string;
    hours: number;
    /** True under trackId / rootSessionId: settled work of any age is in. Absent from an older pod. */
    allSettled?: boolean;
    ceiling: number;
    truncated: boolean;
    omitted: number;
  };
}

/** Options for GET /api/hub/focus-sessions/:id. */
export interface GetFocusSessionOptions {
  /**
   * Optional. Provided: membership check + workspace floor (legacy callers).
   * Omitted: owner/user floor only — resolves project-scoped (workspaceId
   * null) sessions too.
   */
  workspaceId?: string;
}

/**
 * GET /api/hub/focus-sessions/:id — the row plus its continuation packet.
 * `rerun` and `continuation` are opaque here (`projectContinuationPacket`'s
 * shape is not re-declared in this dependency-free package — read it, don't
 * guess its fields); `criteria`/`verdict`/`evaluations` are present only when
 * the continuation's own evaluation projection succeeded.
 */
export interface HubFocusSessionWithContinuation extends HubFocusSession {
  rerun: unknown;
  continuation: unknown;
  /**
   * Who has the session (`session-holder.ts`): `{status: "ok", holder}` or
   * `{status: "unavailable", reason}`. Also served beside a withheld packet
   * to a key that reads the person's agents. Absent on an older pod.
   */
  holder?: unknown;
  criteria?: unknown;
  verdict?: unknown;
  evaluations?: unknown;
}

/**
 * One binary acceptance criterion. Duplicated from `sessionCriterionSchema`
 * (`@synap/api/schemas/session-criteria.ts`) / `CRITERION_CHECK_KINDS`
 * (`@synap/playbooks`) for the same dependency-free reason as the rest of this
 * file — the pod's own schema is the enforcing copy.
 */
export interface HubSessionCriterion {
  key: string;
  statement: string;
  required?: boolean;
  check: {
    kind: "evidence" | "capability" | "judge" | "human";
    capability?: string;
    evidenceKey?: string;
    hint?: string;
    /**
     * kind=capability: the verb's arguments. A KPI the pod measures:
     * `capability: "measure.check"`, `params: { op, params, threshold, comparator }`.
     */
    params?: Record<string, unknown>;
  };
  stageKey?: string;
  /**
   * R5 — what kind of check this is, in people's words: measured · judged ·
   * handed_over · learning · decided_outside · certified.
   */
  checkKind?:
    | "measured"
    | "judged"
    | "handed_over"
    | "learning"
    | "decided_outside"
    | "certified";
  /** R7 — about the result (default) or the method. */
  about?: "result" | "method";
  /** The key of the session output this criterion checks (absent = none named). */
  outputKey?: string;
  /** The goal (its id) this was copied from: it counts for that goal only. */
  fromGoal?: string;
}

/**
 * Input for PATCH /api/hub/focus-sessions/:id. Every field is a WHOLESALE
 * replace except `expectedOutputs` (merged server-side by label — see
 * `FocusSessionExpectedOutput`), `metadata`/`verificationReport` (shallow-
 * merged into the existing bag), `addAgentId` (an APPEND alongside the
 * `agentIds` replace) and `removeAgentId` (one agent off). `null` on `title`/`subjectEntityId`/`followPlaybookId`/
 * `followStageKey` CLEARS the field; `undefined` (the default) leaves it alone.
 */
export interface UpdateFocusSessionInput {
  status?: UpdatableFocusSessionStatus;
  progress?: number;
  channelId?: string;
  correlationId?: string;
  title?: string | null;
  goal?: string;
  agentIds?: string[];
  addAgentId?: string;
  /** Take ONE agent off the roster (never the wholesale `agentIds`). */
  removeAgentId?: string;
  expectedOutputs?: FocusSessionExpectedOutput[];
  verificationReport?: Record<string, unknown>;
  currentStage?: string;
  subjectEntityId?: string | null;
  metadata?: Record<string, unknown>;
  criteria?: HubSessionCriterion[];
  followPlaybookId?: string | null;
  followStageKey?: string | null;
  /**
   * ADOPT this session into a track step (UUID from `listTracks`); `null`
   * unfiles it from its track. Always a proposal for an agent; the session
   * must be in the track's project (a session with none is filed into it).
   */
  trackId?: string | null;
  /** The step key the track pinned. Omitted ⇒ the track's current step. */
  trackStage?: string | null;
  /** Goal criteria the session works on, ADDED by key (never required there). */
  goalCriterionKeys?: string[];
  agentUserId?: string;
  reasoning?: string;
}

/**
 * What a session still OWES, returned by the update and complete doors (the
 * pod's `session-nudges.ts`, the same loader MCP `update_session` /
 * `complete_session` answer with). Omitted when nothing is owed. Read-only:
 * a nudge never blocks the write it rides on.
 */
export type HubSessionNudges =
  | {
      /** Declared criteria with no pass/fail verdict yet (keys). */
      ungradedCriteria?: string[];
      /** The session declares no criteria. */
      noCriteria?: true;
      /** Stages exist and `currentStage` is unset, or (at complete) not final. */
      stage?: {
        state: "unset" | "not_final";
        current: string | null;
        stages: string[];
      };
      /**
       * Labels of outputs the PERSON ANSWERED that the agent has not yet acted
       * on — read the answer (`continuation.aiCanDo[].answer` or
       * GET /focus-sessions/:id/answers) and continue.
       */
      answered?: string[];
      /** Outputs handed to the person (`owner: 'human'`) still pending. */
      owedByPerson?: number;
      /** Ranked playbooks for a session born without one — offered once. */
      playbookCandidates?: unknown[];
      /** One imperative line per nudge above, in the same order. */
      hints: string[];
    }
  /** The nudge read failed — never "nothing owed". */
  | { status: "unavailable" };

/**
 * Governance-gated update: either a pending proposal receipt or the applied
 * row, same shape as `CreateFocusSessionResult` — `proposed` is normal, never
 * an error. `blockGuidelines` rides only when `expectedOutputs` newly declared
 * a blocked slot; `follow` only when `followPlaybookId`/`followStageKey` acted;
 * `nudges` only when the session still owes something.
 */
export type UpdateFocusSessionResult =
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl?: string;
      reviewPath?: string;
      summary?: string;
      message?: string;
      reasoning?: string;
      session: null;
    }
  | (HubFocusSession & {
      blockGuidelines?: unknown;
      follow?: unknown;
      nudges?: HubSessionNudges;
      /**
       * What a `trackId`/`trackStage` did. `domainNote` = the step names
       * another domain; the session was filed where it is, not moved.
       */
      trackFiling?: {
        trackId: string | null;
        trackStage: string | null;
        trackName: string | null;
        stageName: string | null;
        usesStamped: boolean;
        domainNote?: string;
      };
    });

/** Input for POST /api/hub/focus-sessions/:id/complete. */
export interface CompleteFocusSessionInput {
  summary?: string;
  verificationReport?: Record<string, unknown>;
  /** Which terminal state to land in. Defaults to `"closed"` server-side. */
  terminalStatus?: "closed" | "cancelled" | "failed";
  /**
   * What becomes of each question the calling agent asked in the room that is
   * still open. An agent's `closed` / `failed` close without one for each is
   * refused (409, `reasonCode: "OPEN_QUESTIONS"`, `openQuestions[]`).
   */
  questionDispositions?: Array<{
    messageId: string;
    disposition: "withdrawn" | "keep_as_owed";
    note?: string;
  }>;
  /**
   * Why. On `cancelled`: the cancel reason. On an agent's `closed` while a
   * required criterion is not passing or a required outcome is open: why it
   * is done anyway; without it that close is refused (409,
   * `reasonCode: "NOT_DONE"`, `unmetCriteria[]`, `openOutcomes[]`).
   */
  reason?: string;
}

/** One proposal in the close pack (`pendingProposals`). */
export interface FocusSessionProposalPackItem {
  id: string;
  status: string;
  proposalType: string | null;
  summary: string | null;
  workspaceId: string | null;
  createdAt: string | null;
}

/**
 * Governance-gated complete: either a pending proposal receipt (governance
 * still forced one — the lifecycle escape should normally prevent this) or the
 * close pack. `proposed` is normal, never an error.
 */
export type CompleteFocusSessionResult =
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl?: string;
      reviewPath?: string;
      summary?: string;
      message?: string;
      reasoning?: string;
      session: null;
    }
  | {
      /** The status the ROW now holds — never a literal echo of the request. */
      status: string;
      session: HubFocusSession;
      /** Pending proposals attributed to this session (review pack). */
      pendingProposals: FocusSessionProposalPackItem[];
      counts: {
        pending: number;
        unfinishedOutputs: number;
        expiredEphemerals: number;
        retiredSlots: number;
        /** Room questions still open at the end, stamped closed (session ended). */
        closedQuestions: number;
      };
      warnings: string[];
      /** What closed still owed — never a refusal of the close. */
      nudges?: HubSessionNudges;
    };

/** Input for POST /api/hub/focus-sessions/:id/rerun. */
export interface RerunFocusSessionInput {
  /**
   * `"add"` layers new material onto the parent's existing outputs.
   * `"replace"` reverts the parent's applied proposals first — an AGENT
   * credential asking for `replace` is refused (403): reverting approved work
   * is a human decision.
   */
  mode: "replace" | "add";
  /** Narrow the rerun to specific stored sources; omitted reruns all of them. */
  scope?: { sourceDocumentIds: string[] };
  /** Counts + cap verdict only — nothing written. */
  dryRun?: boolean;
  reason?: string;
}

/** One source re-analysed by the rerun. */
export type RerunItemOutcome =
  | "proposed"
  | "applied"
  | "deduplicated"
  | "not_structured"
  | "needs_input"
  | "failed";

export interface RerunItemResult {
  sourceDocumentIds: string[];
  door: "capture" | "import";
  outcome: RerunItemOutcome;
  proposalId?: string;
  reviewUrl?: string;
  reason?: string;
}

/** What the rerun would do / did to the parent's sources. */
export interface RerunPlan {
  sources: {
    selected: number;
    capture: number;
    import: number;
    degraded: number;
    missing: string[];
    notInRun: string[];
  };
  replaceWouldRevert: number;
  parentPending: number;
  estimatedStructureCalls: number;
  cap: { max: number; withinCap: boolean };
}

/**
 * POST /api/hub/focus-sessions/:id/rerun result. Only the `ok: true` shapes
 * are reachable from the client method — every `ok: false` refusal
 * (`not_found` 404, `replace_is_a_human_decision` 403, everything else 409)
 * answers a non-2xx status and surfaces as a thrown `HubApiError` instead,
 * same convention as every other door in this file.
 */
export type RerunFocusSessionResult =
  | {
      ok: true;
      status: "dry_run";
      parentSessionId: string;
      mode: "replace" | "add";
      plan: RerunPlan;
      availability: {
        available: boolean;
        reason?: "no_manifest" | "in_flight" | "availability_unknown";
      };
    }
  | {
      ok: true;
      /** An identical request inside the dedupe window already started this child. */
      status: "reused";
      reused: true;
      sessionId: string;
      parentSessionId: string;
      mode: "replace" | "add";
      idempotencyNamespace: string;
      plan: RerunPlan;
    }
  | {
      ok: true;
      /** `rerun`: every item structured · `partial`: some did not · `failed`: none did. */
      status: "rerun" | "partial" | "failed";
      reused: false;
      sessionId: string;
      parentSessionId: string;
      mode: "replace" | "add";
      idempotencyNamespace: string;
      plan: RerunPlan;
      /** False when the child's lineage (parent, mode, namespace) could not be recorded. */
      lineageRecorded: boolean;
      /** `replace` only — opaque here; read `rerun-session.ts` before branching on it. */
      revert?: unknown;
      items: RerunItemResult[];
      counts: Record<RerunItemOutcome, number>;
    };

// ─── Relations & Graph ───────────────────────────────────────────────────────

export interface HubRelation {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  type: string;
  label?: string;
  createdAt: string;
  /**
   * `GET /relations?includeEnds=true` only: the edge's two ends, each named
   * when the caller may read that entity (`null` for a cell end).
   */
  ends?: { source: HubRelationEnd | null; target: HubRelationEnd | null };
}

/**
 * One end of an edge: `{ id, title, kind }` when the caller may read that
 * entity by itself, `{ id }` alone when it may not. `kind` present ⇔ readable
 * (every entity has a kind; a title may be null).
 */
export interface HubRelationEnd {
  id: string;
  title?: string | null;
  /** The entity's kind (profile slug). Absent when the caller may not read it. */
  kind?: string;
}

/**
 * One link of a `GET /entities?includeRelations=true` row: the edge, its
 * direction from the row, and the other end (named only when readable).
 */
export interface HubEntityRowLink {
  /** The edge id; `DELETE /relations/{id}` takes it (a dependency's included). */
  id: string;
  /** The relation type slug. */
  type: string;
  /** `outgoing` = the row is the edge's source; `incoming` = its target. */
  direction: "outgoing" | "incoming";
  other: HubRelationEnd;
  createdAt: string;
}

/** What `includeRelations=true` adds to each `GET /entities` row. */
export interface HubEntityRowRelations {
  /** Newest first, at most 25; `[]` when the row has none. */
  relations?: HubEntityRowLink[];
  /** Present when the row has more links than `relations` carries. */
  relationsTruncated?: true;
}

/**
 * A config/runtime edge from the `links` table (`about`, `member_of`, …) where
 * the entity is an endpoint. Endpoint ids are polymorphic (`fromType`/`toType`
 * say which kind), so they are strings, not entity ids.
 */
export interface HubConfigLink {
  id: string;
  workspaceId: string | null;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  linkType: string;
  metadata: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string;
}

/**
 * What `GET /api/hub/relations?entityId=…` answers: the entity's NEIGHBOURS
 * (the "other" end of each relation, both directions) plus its config links —
 * the pod's `relations.getRelated`, not relation rows. Without an `entityId`
 * the same route answers `{ relations }` instead.
 */
export interface HubEntityNeighbours {
  entities: HubEntity[];
  configLinks: HubConfigLink[];
}

export interface HubGraphNode extends HubEntity {
  depth: number;
}

export interface HubGraphEdge {
  sourceId: string;
  targetId: string;
  type: string;
  label?: string;
}

export interface HubGraphResult {
  nodes: HubGraphNode[];
  edges: HubGraphEdge[];
}

/**
 * A single link returned by getConnections() across the local graph:
 *  - `"graph"` : an explicit row in the relations table
 *  - `"property"` : an inbound or outbound `entity_id` property edge
 *  - `"thread"` / `"context_channel"` : a channel that touched or is about this entity
 *  - `"focus_session"` : a session anchored to this entity
 */
export interface HubConnection {
  entityId: string;
  entity: HubEntity | null;
  label: string;
  direction: "outgoing" | "incoming" | "structural";
  source: "graph" | "property" | "thread" | "context_channel" | "focus_session";
  relationId?: string;
  relationType?: string;
  propertySlug?: string;
  propertyLabel?: string;
  channelId?: string;
  channelRelationshipType?: string;
  channelTitle?: string | null;
  channelWorkspaceId?: string | null;
  focusSessionId?: string;
  focusSessionGoal?: string;
  focusSessionStatus?: string;
  focusSessionWorkspaceId?: string | null;
  createdAt?: string | null;
}

export interface HubConnectionsResult {
  connections: HubConnection[];
  counts: {
    total: number;
    graph: number;
    structural: number;
    threads: number;
    contextChannels?: number;
    focusSessions?: number;
  };
}

// ─── Profiles & Property Defs ────────────────────────────────────────────────

export interface HubProfile {
  id: string;
  slug: string;
  displayName: string;
  description?: string;
  entityScope: "pod" | "workspace";
  parentSlug?: string;
  icon?: string;
  color?: string;
  properties?: HubPropertyDef[];
  /** Primary entity kind or attachable role/facet. Defaults to kind on old pods. */
  profileKind?: "kind" | "role";
  /** Kinds this role can be attached to; null means the pod did not constrain it. */
  applicableKinds?: string[] | null;
  /**
   * How this kind matters to the space the call names: `own` (the space brought
   * it or works it), `used` (it holds records or a view of it), `other`
   * (neither; still usable there). Absent = not told, never `other`.
   */
  relevance?: "own" | "used" | "other";
}

export interface HubPropertyDef {
  id: string;
  slug: string;
  displayName: string;
  type:
    | "string"
    | "number"
    | "boolean"
    | "date"
    | "entity_id"
    | "array"
    | "object"
    | "secret";
  required?: boolean;
  options?: string[];
}

// ─── Discover ────────────────────────────────────────────────────────────────

/** A property's role on its kind (`GET /discover`, `properties[].role`). */
export type HubPropertyRole =
  | "at"
  | "start"
  | "end"
  | "due"
  | "status"
  | "amount"
  | "reference"
  | "title"
  | "identifier";

export interface HubDiscoverProperty {
  slug: string;
  displayName: string;
  type: string;
  options?: string[];
  required?: boolean;
  /** Default the validator applies when this property is omitted. */
  defaultValue?: unknown;
  /** Exact validation constraints used by the property validator. */
  constraints?: Record<string, unknown>;
  /** Target kind for an entity_id property, when configured. */
  targetProfileSlug?: string;
  /** Base definitions are always visible; workspace definitions require this lens. */
  schemaScope?: "base" | "workspace";
  workspaceId?: string | null;
  /**
   * The property's position in its layer's sequence.
   *
   * The wire has carried this since the projection was widened; this interface
   * did not declare it, so every typed caller (the IS, Raycast) was blind to
   * it even though the bytes were arriving. Absent when the def declares no
   * order — NOT `0`, which would pin unordered defs to the front.
   */
  displayOrder?: number;
  /**
   * The def's presentation hints, whole. Emitted unabridged on purpose: a
   * per-key allowlist here is exactly how `inputType`/`displayAs` went missing
   * from this projection in the first place.
   */
  uiHints?: Record<string, unknown>;
  /**
   * `true` = this property IS the kind's lifecycle (its options are the
   * kind's statuses). Read it; never guess the lifecycle from a select's name.
   */
  isLifecycle?: boolean;
  /**
   * When this DATE property says the kind's records happen (`at`, `start`,
   * `end`, `due`). Absent = no temporal role.
   */
  temporalRole?: "at" | "start" | "end" | "due";
  /**
   * What this property MEANS for the kind, declared once per kind: the date
   * roles (= `temporalRole`), `status` (= `isLifecycle`), `amount`,
   * `reference`, `title`, `identifier`. At most one property per role per
   * kind. Absent = no role (or a pod older than the property role). Read a
   * record by its roles; never guess from property names.
   */
  role?: HubPropertyRole;
  /**
   * How often this property is actually populated, when the caller asked for
   * it (`HubDiscoverOptions.fill`).
   *
   * TWO NUMBERS, NEVER A RATIO — the three states must stay distinguishable:
   * `fill` absent = UNMEASURED (not requested, or the read failed);
   * `sampleSize === 0` = UNMEASURABLE (the kind has no entities yet);
   * `sampleSize > 0 && filled === 0` = a real, measured zero.
   * A single `fillRate: number` collapses all three into `0`.
   */
  fill?: { filled: number; sampleSize: number };
}

export interface HubDiscoverProfile {
  slug: string;
  displayName: string;
  scope: "pod" | "workspace";
  description?: string | null;
  icon?: string | null;
  /** Omitted by the summary tier. */
  properties?: HubDiscoverProperty[];
  /** Omitted by the summary tier. */
  createCommand?: string;
  profileKind?: "kind" | "role";
  applicableKinds?: string[] | null;
  /**
   * How this kind matters to the space the call names: `own` (the space brought
   * it or works it), `used` (it holds records or a view of it), `other`
   * (neither; still usable there). Absent = not told, never `other`.
   */
  relevance?: "own" | "used" | "other";
  /**
   * Which kinds this kind may link to, by which relation type, both
   * directions (its declared `profile_relations`). Full tier only. Absent =
   * withheld (a grant that does not read relations), unreadable
   * (`HubDiscoverResult.linksError`) or a pod older than it; `[]` = none.
   */
  links?: HubDiscoverKindLink[];
}

/** One declared link of a kind (`GET /discover`, `profiles[].links`). */
export interface HubDiscoverKindLink {
  /** The relation type's slug. */
  relationType: string;
  /** `outgoing` = this kind is the source; `incoming` = the target. */
  direction: "outgoing" | "incoming";
  /** The kind at the other end (its slug). */
  kind: string;
  /** The source kind's property whose value creates the link, if any. */
  property?: string;
  /** The declared cardinality (e.g. `many-to-one`), if any. */
  cardinality?: string;
}

export interface HubDiscoverResult {
  profiles: HubDiscoverProfile[];
  commands: Record<string, string>;
  hint: string;
  /** Present instead of every profile's `links` when their read failed. */
  linksError?: string;
  /** Present when the kinds' `relevance` could not be read: no row carries it. */
  relevanceError?: string;
  /**
   * Present when the caller's grant does not read relations in the asked
   * space: the relation types and every kind's `links` are withheld (a key
   * bounded by a grant reads `/discover` one granted space at a time).
   */
  relationTypesWithheld?: string;
}

/** Progressive-disclosure controls for GET /discover. */
export interface HubDiscoverOptions {
  /**
   * Omit to read the base/pod schema only. Supplying a workspace resolves only
   * that workspace's overlays; callers must never substitute a default here.
   */
  workspaceId?: string;
  /** Return the digest tier without property schemas. */
  summary?: boolean;
  /** Limit full discovery to these profile slugs when the pod supports it. */
  profileSlugs?: string[];
  /**
   * Ask the pod to measure how often each property is populated, so a caller
   * can rank fields by what is actually used rather than by declaration order.
   *
   * OPT-IN: it costs an extra aggregate per profile, so it is off unless
   * requested. Without this option the pod cannot be asked for it at all —
   * which is why a schema-derived projection was unreachable from the IS and
   * Raycast even after the pod began serving it.
   */
  fill?: boolean;
}

export type HubOrientScope = "workspaces" | "projects" | "profiles";
export type HubOrientDetail = "light" | "full";

export interface HubOrientProfile {
  slug: string;
  name: string;
  profileKind: "kind" | "role";
  applicableKinds?: string[] | null;
  /** Placement for entities of this kind; distinct from profile visibility. */
  entityScope?: "pod" | "workspace" | null;
}

// ─── Space brief (stored) ────────────────────────────────────────────────────
// MIRROR of `SpaceBrief` in `@synap-core/types/space-brief` — this package is
// zero-dependency, so it cannot import it. Held equal by a COMPILE floor:
// `parity/space-brief.floor.ts`, run by `pnpm typecheck` here.

export type HubSpaceBriefCardinality = "one" | "few" | "several";

export interface HubSpaceBriefCollectTarget {
  profileSlug: string;
  what: string;
  cardinality?: HubSpaceBriefCardinality;
  keyFields?: string[];
  min?: number;
}

export interface HubSpaceBriefExpertise {
  starters?: string[];
  blindSpots?: string[];
  bar?: string;
}

export interface HubSpaceBriefAnchor {
  profileSlug: string;
  role: "root" | "context";
  seedRef?: string;
  entityId?: string;
  limit?: number;
}

export interface HubSpaceBriefFetchHint {
  profileSlug?: string;
  query?: string;
  note?: string;
}

export interface HubSpaceBriefRuleRef {
  key: string;
  ruleId?: string;
}

/** A skill a space DECLARES — mirrors `SpaceBriefSkillRef`. */
export interface HubSpaceBriefSkillRef {
  slug: string;
  mode: "always" | "on-demand";
  when?: string;
}

/** A request a space takes, in its owner's words — mirrors `SpaceBriefIntent`. */
export interface HubSpaceBriefIntent {
  phrase: string;
  /** BCP 47 (`en`, `fr`). */
  locale?: string;
}

/** A space's brief as stored at `settings.onboarding` (normalized). */
export interface HubSpaceBrief {
  purpose?: string;
  goal?: string;
  framing?: string;
  expertise?: HubSpaceBriefExpertise;
  collect?: HubSpaceBriefCollectTarget[];
  openingQuestions?: string[];
  doneWhen?: string;
  anchors?: HubSpaceBriefAnchor[];
  rules?: HubSpaceBriefRuleRef[];
  skills?: HubSpaceBriefSkillRef[];
  fetch?: HubSpaceBriefFetchHint[];
  intents?: HubSpaceBriefIntent[];
}

/**
 * The BUILT brief orient returns for a pinned space (pod
 * `services/discover/space-brief.ts` `BuiltSpaceBrief`). Every field is
 * optional for VERSION SKEW (older pods send fewer). Its top-level keys are
 * held to what the pod really emits by the api tripwire
 * `space-brief.templates.test.ts` (source parse of this interface).
 */
export interface HubBuiltSpaceBrief {
  workspaceId?: string;
  name?: string;
  purpose?: string;
  persona?: string;
  anchors?: {
    root?: { kind: string; entityId?: string };
    context?: string[];
    /** Context anchors resolved to one entity (at most 8); shed before `context`. */
    contextRefs?: Array<{ kind: string; entityId: string }>;
  };
  /** Where to look before acting (at most 6); shed before the rule keys. */
  fetch?: Array<{ kind?: string; query?: string; note?: string }>;
  rules?: string[];
  /** Present only when `rules` was capped: how many rule keys exist. */
  rulesTotal?: number;
  /**
   * The space's declared skills. The `always` refs are never shed to fit;
   * `when` and the on-demand refs may be (named in `trimmed`).
   */
  skills?: HubSpaceBriefSkillRef[];
  expertise?: HubSpaceBriefExpertise;
  collect?: Array<{ kind: string; what?: string; cardinality?: string }>;
  keyKinds?:
    | Array<{
        slug: string;
        name?: string;
        entityCount: number;
        description?: string;
      }>
    | { status: "unavailable" };
  keyKindsTotal?: number;
  /** `items` may be `[]` when the list was shed to fit; `total` stays true. */
  playbooks?:
    | {
        items: Array<{ id: string; name: string; description?: string }>;
        total: number;
      }
    | { status: "unavailable" };
  trimmed?: string[];
  more?: string;
}

export interface HubOrientWorkspace {
  id: string;
  name: string;
  domain: string | null;
  entityCount: number;
  /** light: `{ goal }` while the space is empty; full: the whole brief. */
  onboarding?: HubSpaceBrief;
  description?: string | null;
  profiles?: HubOrientProfile[];
}

export interface HubOrientProject {
  id: string;
  name: string;
  description: string | null;
  status: string | null;
  workspaceId: string | null;
  homeWorkspace: string | null;
}

/**
 * Prompt-facing team roster for a workspace (no emails). Present when the
 * pinned/sample workspace has human members. Treat as internal — not contacts.
 */
export interface HubOrientTeamRoster {
  instructionBlock: string | null;
  names: string[];
  members: Array<{ displayName: string; personId?: string | null }>;
}

/** Canonical session bootstrap response shared by MCP, CLI, and REST surfaces. */
export interface HubOrientResult {
  me: { userId: string; scopes: string[] };
  detail: HubOrientDetail;
  projects: HubOrientProject[];
  projectCount: number;
  workspaces: HubOrientWorkspace[];
  workspaceCount: number;
  /** Empty domains hidden from the light list — omitted when none/full. */
  hiddenEmptyWorkspaceCount?: number;
  /**
   * Entity-type inventory. detail:'full' only (or an explicit
   * scope:['profiles']) — light omits it; use the profile-listing endpoint.
   */
  profiles?: HubOrientProfile[];
  /** Durable user model as prose — omitted when the pod holds none. */
  who?: string;
  note: string;
  /** Internal team for the pinned/sample workspace — omitted when empty. */
  teamRoster?: HubOrientTeamRoster;
  /**
   * Present (and `false`) only when the caller asked for the map only
   * (`HubOrientOptions.briefing: false`): the briefing parts were not read,
   * which is not "nothing waits".
   */
  briefing?: false;
  /** The pinned space's brief — present only when orient was pinned. */
  brief?: HubBuiltSpaceBrief | { status: "unavailable" };
  /**
   * `detail: "full"` pinned orient only: the space contract, derived (pod
   * `services/space-contract`). Every field is `derived | missing |
   * unavailable`; typed loosely here for version skew.
   */
  contract?:
    Record<string, unknown> | { status: "unavailable"; error?: string };
  /**
   * A space-pinned orient: the START BLOCK, read first (what to do first, the
   * path of the main object, who moves each step, rules, side spaces). Each
   * part is `derived | missing | unavailable`; `{ status: "unavailable" }`
   * when the derivation failed. Structural: the pod's `SpaceStart`.
   */
  start?: Record<string, unknown> | { status: "unavailable"; error?: string };
}

export interface HubOrientOptions {
  detail?: HubOrientDetail;
  scope?: HubOrientScope[];
  workspaceId?: string;
  projectId?: string;
  /**
   * `false`: the map only (workspaces, projects, profiles, a pinned space's
   * `brief`), without the agent briefing (`startHere`, `start`, `who`,
   * `teamRoster`, `pendingReview`), its costly reads. The answer then
   * carries `briefing: false`. A pod that predates it ignores it.
   */
  briefing?: boolean;
}

// ─── Threads & Channels ──────────────────────────────────────────────────────

export interface HubThread {
  id: string;
  name?: string;
  type:
    | "personal"
    | "thread"
    | "sub_thread"
    | "feed"
    | "external"
    | "agent_collab"
    | "group"
    | "run";
  workspaceId?: string;
  agentType?: string;
  contextObjectType?:
    | "workspace"
    | "entity"
    | "document"
    | "view"
    | "project"
    | "task"
    | "user"
    | "external";
  contextObjectId?: string;
  parentChannelId?: string;
  linkedEntityIds?: string[];
  linkedDocumentIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface HubMessage {
  id: string;
  content: string;
  role: "user" | "assistant" | "system";
  userId?: string;
  createdAt: string;
}

export interface HubThreadContext {
  thread: HubThread;
  messages: HubMessage[];
  linkedEntities: HubEntity[];
  linkedDocuments: HubDocument[];
}

// ─── Proposals ───────────────────────────────────────────────────────────────

/** `GET /api/hub/files/{entityId}/url` — a signed, short-lived download URL. */
export interface HubFileUrl {
  /** Signed GET; serves the blob as an `attachment` with its stored type. */
  url: string;
  /** ISO-8601 instant the signature stops working. */
  expiresAt: string;
  /** The type the blob was stored (and is served) with; null when unknown. */
  mimeType: string | null;
}

export interface HubProposal {
  id: string;
  status: "pending" | "approved" | "rejected";
  action: "create" | "update" | "delete";
  subjectType: string;
  data: Record<string, unknown>;
  reason?: string;
  createdAt: string;
  reviewedAt?: string;
}

// ─── Views ───────────────────────────────────────────────────────────────────

export interface HubView {
  id: string;
  name: string;
  type:
    | "table"
    | "kanban"
    | "list"
    | "grid"
    | "gallery"
    | "calendar"
    | "timeline"
    | "graph"
    | "bento"
    | string;
  profileSlug?: string;
  workspaceId?: string;
  config?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  profileId?: string | null;
  userId?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Surfaces ────────────────────────────────────────────────────────────────

/**
 * The surface find contract, a structural mirror of `@synap-core/types/surfaces`
 * (`SurfaceRow`, `SurfacesForObject`): this package has no dependencies. The
 * anchor kinds are pinned EQUAL to `AnchorKind` by
 * `parity/surface-anchor-kind.floor.ts`.
 */
export type HubSurfaceAnchorKind =
  | "entity"
  | "profile"
  | "workspace"
  | "project"
  | "track"
  | "playbook"
  | "session"
  | "document";

export interface HubSurfaceRow {
  id: string;
  body:
    | "view"
    | "document"
    | "html"
    | "bento"
    | "whiteboard"
    | "cell"
    | "site"
    | "app";
  relation:
    | "renders"
    | "attached"
    | "body"
    | "pinned"
    | "home"
    | "session-output"
    | "exposed";
  anchor: { kind: HubSurfaceAnchorKind; id: string };
  title: string;
  viewType?: string;
  cellKey?: string;
  slot?: string;
  openUrl: string;
  readOnly: boolean;
  source: string;
}

/** GET /surfaces. A store that could not be read is in `unavailable`. */
export interface HubSurfacesForObject {
  rows: HubSurfaceRow[];
  unavailable: { source: string; error: string }[];
}

/** What an attached surface is stored as (the `attaches` link's far end). */
export interface HubSurfaceRef {
  type: "view" | "document" | "cell_instance";
  id: string;
}

/** A surface write an agent key files for review (HTTP 202). */
export interface HubSurfaceProposed {
  status: "proposed";
  proposalId: string;
  reviewPath?: string;
  reviewUrl?: string;
}

/** POST /surfaces: make a surface FOR one object (the body and its link). */
export interface HubCreateSurfaceInput {
  anchor: { kind: HubSurfaceAnchorKind; id: string };
  body: "view" | "bento" | "whiteboard" | "document" | "html" | "cell";
  title: string;
  spec?: {
    viewType?: string;
    config?: Record<string, unknown>;
    content?: string;
    url?: string;
    cellKey?: string;
    props?: Record<string, unknown>;
    workspaceId?: string;
  };
  slot?: string;
  label?: string;
  reasoning?: string;
}

export type HubCreateSurfaceResult =
  | { status: "created"; surface: HubSurfaceRef; openUrl: string }
  | HubSurfaceProposed;

/** POST /surfaces/attach: put an existing surface on one more object. */
export interface HubAttachSurfaceInput {
  anchor: { kind: HubSurfaceAnchorKind; id: string };
  surface: HubSurfaceRef;
  slot?: string;
  label?: string;
  position?: number;
  reasoning?: string;
}

export type HubAttachSurfaceResult =
  | { status: "attached" | "exists"; linkId: string; openUrl: string }
  | HubSurfaceProposed;

export type HubDetachSurfaceResult =
  { status: "detached" | "absent" } | HubSurfaceProposed;

/**
 * One row from GET /widget-definitions — the pod's ONE renderables door: the
 * built-in catalog (`source: "catalog"`, from `@synap-core/types/renderables`)
 * plus installed / AI-defined `widget_definitions` rows. Extra DB columns are
 * allowed.
 */
export interface HubWidgetDefinition {
  id: string;
  typeKey?: string;
  name?: string;
  description?: string | null;
  category?: string;
  rendererType?: string;
  rendererSource?: unknown;
  workspaceId?: string | null;
  isActive?: boolean;
  defaultSize?: { w: number; h: number };
  configSchema?: Record<string, unknown>;
  defaultConfig?: Record<string, unknown>;
  aliasOf?: string | null;
  source?: string;
  /** Where it may render; `inline` = embeddable in a document. */
  placements?: string[];
  /** Config keys that must be set for it to render. */
  requiredConfig?: string[];
  /** May an agent place it (bento arrange / document embed)? */
  aiPlaceable?: boolean;
  /** AI-facing guidance: when to pick it and its config gotchas. */
  aiHint?: string | null;
  /** Markdown fallback template (`{name}`, `{props.<key>}`). */
  fallback?: string;
  /** Stale OpenAPI field on some pods. Prefer `typeKey`. */
  kind?: string;
  [key: string]: unknown;
}

// ─── Search ───────────────────────────────────────────────────────────────────

export interface HubSearchResult {
  entities: HubEntity[];
  documents: HubDocument[];
  total: number;
}

// ─── Commands ────────────────────────────────────────────────────────────────

export interface HubCommand {
  id: string;
  name: string;
  slug: string;
  description?: string;
  workspaceId?: string;
}

// ─── Agent Users ─────────────────────────────────────────────────────────────

export interface HubAgentUser {
  id: string;
  name: string;
  agentType?: string;
  workspaceId?: string;
}

// ─── User Context ─────────────────────────────────────────────────────────────

export interface HubUserContext {
  recentEntities: HubEntity[];
  activeThreads: HubThread[];
  workspaceSummary?: Record<string, unknown>;
}

// ─── Governance ───────────────────────────────────────────────────────────────

export type HubWriteSource =
  | "intelligence"
  | "agent"
  | "openwebui-pipeline"
  | "extension"
  | "cli"
  | "n8n"
  | "raycast";

/**
 * Truthful outcome envelope shared by direct and proposal-first write doors.
 * `partial` means independently-applied sub-operations failed; it never
 * implies an atomic rollback.
 */
export interface HubWriteReceipt {
  state: "pending" | "applied" | "partial";
  proposalId?: string;
  reviewUrl?: string;
  entityId?: string;
  proposedEntityId?: string;
  profileSlug?: string;
  effectiveWorkspaceId?: string | null;
  projectId?: string;
  source?: HubWriteSource;
  facets?: Array<{
    slug: string;
    outcome: "attached" | "proposed" | "dropped" | "error" | string;
    facetId?: string;
    proposalId?: string;
    error?: string;
  }>;
  warnings?: string[];
}

export interface HubGovernanceResult {
  /** `created` is an inline, materialized write; `proposed` remains pending. */
  status: "approved" | "created" | "proposed" | "denied";
  id?: string;
  proposalId?: string;
  reason?: string;
  message?: string;
  /**
   * Short human-readable summary of what was proposed. Present on `proposed`
   * responses. Example: `Delete task "Q2 plan review"`.
   */
  summary?: string;
  /**
   * Reasoning — echoed from the AI's rationale or the policy's explanation
   * of why review is needed. Present on `proposed` responses.
   */
  reasoning?: string;
  /**
   * Pod-relative path into the app: `/open/{id}`.
   * Present on `proposed` responses.
   */
  reviewPath?: string;
  /**
   * Absolute clickable link into the app: `${PUBLIC_URL}/open/{id}`. The pod
   * resolves the id's type server-side and bounces to the Electron app. Surface
   * this directly to the user so they can approve without digging through the app.
   */
  reviewUrl?: string;
  /** Additive receipt for write-aware clients. Legacy clients may keep using status/id. */
  writeReceipt?: HubWriteReceipt;
}

// ─── Write input types ────────────────────────────────────────────────────────

export interface CreateThreadInput {
  name?: string;
  type?: HubThread["type"];
  workspaceId?: string;
  agentType?: string;
  entityId?: string;
  documentId?: string;
  userId?: string;
}

export interface CreateRelationInput {
  sourceEntityId: string;
  targetEntityId: string;
  type: string;
  label?: string;
  workspaceId?: string;
  userId?: string;
}

/**
 * Create a project (the cross-cutting lens). Mirrors the pod's POST
 * /api/hub/projects body. An AGENT key must pass `evidenceEntityIds` (≥5
 * caller-visible entities that belong to it); a human caller may omit it.
 */
export interface CreateProjectInput {
  name: string;
  description?: string;
  status?: "active" | "archived" | "completed";
  workspaceId?: string;
  settings?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  /** The project this one sits inside (at most 4 levels). */
  parentProjectId?: string;
  evidenceEntityIds?: string[];
}

/**
 * POST /api/hub/projects outcome: the created row (201), a pending governance
 * proposal (202, with its review link — and `duplicateCheck` when a similar
 * project is why it waits: a near match is filed for review, never refused),
 * or an idempotent reuse of an exact-name match (200). A missing-evidence
 * refusal (400) and every other non-2xx throw HubApiError.
 */
export type HubCreateProjectResult =
  | ({ status?: undefined; id: string; name: string } & Record<string, unknown>)
  | {
      status: "proposed";
      proposalId: string;
      reviewPath?: string;
      reviewUrl?: string;
      /** The duplicate door's answer when a possible twin is why it waits. */
      duplicateCheck?: Record<string, unknown>;
    }
  | { status: "deduped"; projectId: string; reusedProjectId: string };

/** A project row as the Hub REST project doors return it. */
export interface HubProject {
  id: string;
  name: string;
  description: string | null;
  status: "active" | "archived" | "completed";
  phase: string | null;
  targetDate: string | null;
  /** Home workspace; null = pod-personal (owner-only). */
  workspaceId: string | null;
  /** Workspaces this project runs through (INDEX, not an ACL). */
  usedWorkspaceIds?: string[];
  /** GET /projects/:id only: the same ids, hydrated. */
  usedWorkspaces?: Array<{ id: string; name: string; domain: string | null }>;
  /** The project it sits inside; null = none you can see. */
  parent?: { id: string; name: string; status: string } | null;
  /** Its direct sub-projects you can see. */
  children?: Array<{ id: string; name: string; status: string }>;
  createdAt: string;
  updatedAt: string;
}

/**
 * PATCH /api/hub/projects/:id body. Omitted = untouched; `null` on
 * `phase`/`targetDate` CLEARS it. `reasoning` is shown to the reviewer and
 * never stored on the project.
 */
export interface UpdateProjectInput {
  name?: string;
  description?: string;
  status?: "active" | "archived" | "completed";
  phase?: string | null;
  /** ISO-8601 date. */
  targetDate?: string | null;
  /** The project this one sits inside; `null` clears it. */
  parentProjectId?: string | null;
  reasoning?: string;
}

/** A governed write that filed a proposal instead of applying. */
export interface HubProposedResult {
  status: "proposed";
  proposalId: string;
  reviewPath?: string;
  reviewUrl?: string;
}

/** PATCH /api/hub/projects/:id — the updated row (200) or a proposal (202). */
export type HubUpdateProjectResult = HubProject | HubProposedResult;

/** POST /api/hub/links (`project --uses--> workspace`) outcome. */
export type HubLinkProjectWorkspaceResult =
  { status: "created"; uses?: { indexed: boolean } } | HubProposedResult;

/**
 * PATCH /api/hub/proposals/:id — amend a PENDING proposal you authored.
 * `data` REPLACES the proposal's inner payload (it is not a merge), so read the
 * current one first (`listProposals({ detail: "full" })`). `expectedRevision`
 * is the revision you read: a stale one is refused 409 rather than clobbering
 * a concurrent edit. Revising never approves — a human still decides.
 */
export interface ReviseProposalInput {
  data: Record<string, unknown>;
  summary?: string;
  expectedRevision?: number;
}

/** Per-domain role this workspace plays for a data domain. */
export type WorkspaceSourceRole = "provider" | "consumer" | "provider-consumer";

/** Where a workspace READS one domain from (its source of truth). */
export interface WorkspaceDefaultSource {
  workspaceId: string;
  capability?: string;
  profileSlug?: string;
  label?: string;
}

/**
 * PATCH /api/hub/workspaces/:workspaceId/source-edges — declare the
 * cross-workspace data edges. MERGES per domain: domains you do not name are
 * preserved. At least one of `sourceRoles` / `defaultSources` is required.
 */
export interface DeclareWorkspaceSourceInput {
  sourceRoles?: Record<string, WorkspaceSourceRole>;
  defaultSources?: Record<string, WorkspaceDefaultSource>;
  reasoning?: string;
}

/** Attach an existing role-profile to a primary-kind entity. */
export interface AttachFacetInput {
  entityId: string;
  profileSlug?: string;
  profileId?: string;
  workspaceId?: string | null;
  contextEntityId?: string | null;
  status?: string;
  properties?: Record<string, unknown>;
  reasoning?: string;
}

/**
 * Result of `POST /entities/{entityId}/facets`.
 *
 * NOT a `HubGovernanceResult`: the facet door's inline-write status is
 * `attached` (never `created`/`approved`), and it reports the new row as
 * `facetId` rather than `id`. Source of truth for both branches:
 * `entities.attachFacet` in `packages/api/src/routers/entities.ts`.
 */
export interface HubAttachFacetResult {
  /**
   * `exists`: the entity already wears this role on that key; nothing was
   * written and no proposal filed. Change its fields with `updateFacet`.
   */
  status: "attached" | "exists" | "proposed";
  message?: string;
  /** Present on `attached` (the new row) and `exists` (the live row). */
  facetId?: string;
  /** The facet row on `attached` / `exists`; `null` on `proposed`. */
  facet?: Record<string, unknown> | null;
  /** Present on the `proposed` branch. */
  proposalId?: string;
  proposalType?: string;
  reviewUrl?: string;
}

export interface CreateViewInput {
  name: string;
  type: HubView["type"];
  profileSlug?: string;
  workspaceId: string;
  config?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  userId?: string;
  agentUserId?: string;
  reasoning?: string;
  sourceMessageId?: string;
}

export interface UpdateViewInput {
  name?: string;
  config?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  workspaceId?: string;
  userId?: string;
  agentUserId?: string;
  reasoning?: string;
  sourceMessageId?: string;
}

export interface BentoWidgetInput {
  /** Canonical Hub-router field naming the cell type. */
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  config?: Record<string, unknown>;
  props?: Record<string, unknown>;
}

export interface ArrangeBentoViewInput {
  workspaceId?: string;
  userId?: string;
  widgets: BentoWidgetInput[];
  agentUserId?: string;
  reasoning?: string;
  sourceMessageId?: string;
}

export interface HubBentoArrangementResult {
  status: string;
  viewId?: string;
  widgetCount?: number;
  message?: string;
  proposalId?: string;
  reviewUrl?: string;
}

// ─── Capabilities & teaching substrate ─────────────────────────────────────

export interface HubCapabilityVerb {
  id?: string;
  verbId?: string;
  label?: string;
  type?: "read" | "write";
  enabled?: boolean;
  granted?: boolean;
  runnable?: boolean;
  governance?: "auto" | "propose";
  effectiveExecMode?: string;
  govDefault?: string;
  [key: string]: unknown;
}

/** Flat capability read-model for callers that need every granted verb. */
export interface HubCapability {
  id?: string;
  name?: string;
  key?: string;
  kind?: string;
  description?: string | null;
  verbs?: HubCapabilityVerb[];
  /** Run posture for an agent: `auto` runs now, `propose` files a review,
   *  `none` nothing here runs through the execute door. Not approval. */
  governance?: "auto" | "propose" | "none";
  /** The approval gate (the row's `approved` column). */
  enabled?: boolean;
  approved?: boolean;
  [key: string]: unknown;
}

export interface HubCapabilityCatalogConnection {
  required: boolean;
  kind: "provider" | "vault" | null;
  provider?: string;
  /** `unavailable`: this pod's Nango doesn't declare the provider — no connect action exists. */
  state: "connected" | "missing" | "expired" | "unavailable";
  account?: string;
}

export interface HubCapabilityCatalogCard {
  id: string | null;
  key: string;
  name: string;
  description?: string | null;
  source: "installed" | "available";
  status:
    | "available"
    | "needs_connection"
    | "connected"
    | "draft"
    | "ready"
    | "partial"
    | "unavailable";
  connection?: HubCapabilityCatalogConnection;
  verbs: Array<{
    verbId: string;
    label: string;
    type: "read" | "write";
    /** The enable/approval gate (backing skill approved). */
    enabled: boolean;
    /** Run posture for an agent: `auto` runs now, `propose` files a review.
     *  Honours the lens's grant; not approval (that is `enabled`). */
    governance: "auto" | "propose";
    runnable: boolean;
  }>;
  nextAction: {
    kind: "add" | "connect" | "enable" | "run" | "none";
    hint: string;
    /** Where the human step happens, when there is one. */
    url?: string;
    /** Which client can do it there: `connect` needs the desktop app. */
    opensIn?: "web" | "desktop";
  };
  /**
   * The pod's built-in pack (Synap Core). Listings show it as one line; pass
   * `key` to `getCapabilityCatalog` to list its verbs. Absent on older pods.
   */
  builtIn?: boolean;
}

export interface HubCapabilityCatalogResult {
  capabilities: HubCapabilityCatalogCard[];
}

/** One action the shared capability execute door can launch immediately. */
export interface HubRunnableCapabilityAction {
  skillId?: string;
  verbId?: string;
  label: string;
  description?: string | null;
  tool: string | null;
  connection?: {
    required: true;
    state: "connected";
    provider: string;
  };
  /** Run posture: `auto` runs now, `propose` files a review. Not approval. */
  governance: "auto" | "propose";
  /** The enable/approval gate — always true here (drafts are omitted). */
  enabled: true;
  executionMode?: string;
  /** Direction axis — read = pull, write/action = push. Absent only for a
   *  non-builtin skill-only action (honest-unknown, never defaulted). */
  kind?: "read" | "write" | "action";
  /** Vendor-independent routing intent (ABSTRACT_VERBS). Absent when the verb
   *  fits none of the closed values, or for a skill-only action. */
  intent?: string;
  parameters: Record<string, unknown>;
}

export interface HubRunnableCapabilityActionsResult {
  actions: HubRunnableCapabilityAction[];
}

export interface ExecuteCapabilityInput {
  verbId?: string;
  skillId?: string;
  parameters?: Record<string, unknown>;
  workspaceId?: string;
  connectionSelector?: {
    connectionId?: string;
    contextObjectId?: string;
  };
  /**
   * #4 instruction-provenance: the triggering inbound message id of the agent
   * turn. The backend resolves it to the acting channel (`messages.channelId`)
   * so a capability run triggered from an untrusted-origin channel (external /
   * bridge) force-proposes instead of auto-running (rung 2.55). Tighten-only:
   * omit for a non-turn / owner run and origin-trust simply no-ops.
   */
  sourceMessageId?: string;
}

export type ExecuteCapabilityResult =
  | {
      status: "run" | "dry-run";
      skillId: string;
      result?: unknown;
      dryRun?: boolean;
    }
  | { proposed: true; proposalId: string; reviewUrl?: string };

export interface HubAgentSkill {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  topics: string[];
  body: string | null;
  source: string | null;
  author: string | null;
  version: string | null;
  tags: string[];
  teachesTools: string[];
  skillGroup: string | null;
  alwaysOn: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ListAgentSkillsOptions {
  topic?: string;
  query?: string;
  tag?: string;
  /** Restrict to the seeded system/* teaching catalog. */
  system?: boolean;
  /** Include visible workspace-scoped skills for this selected lens. */
  workspaceId?: string;
  limit?: number;
  offset?: number;
}

export interface HubAgentSkillsResult {
  skills: HubAgentSkill[];
  total: number;
}

export interface GetCapabilityBriefsInput {
  tools: string[];
  workspaceId?: string;
  door?: "chat" | "automation";
}

export interface HubCapabilityBriefsResult {
  briefs: Record<string, string>;
}

export interface ExecuteCommandInput {
  slug: string;
  workspaceId?: string;
  parameters?: Record<string, unknown>;
  userId?: string;
}

// ─── Automations ──────────────────────────────────────────────────────────────

export type AutomationStatus = "draft" | "active" | "paused" | "error";
export type AutomationTriggerType = "event" | "cron" | "webhook" | "manual";

export interface HubAutomation {
  id: string;
  userId: string;
  workspaceId?: string | null;
  name: string;
  description?: string | null;
  triggerType: AutomationTriggerType;
  triggerConfig?: Record<string, unknown>;
  flowDefinition?: {
    nodes: Record<string, unknown>[];
    edges: Record<string, unknown>[];
  };
  status: AutomationStatus;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateAutomationInput {
  name: string;
  triggerType: AutomationTriggerType;
  workspaceId?: string | null;
  description?: string;
  triggerConfig?: Record<string, unknown>;
  flowDefinition?: {
    nodes: Record<string, unknown>[];
    edges: Record<string, unknown>[];
  };
  status?: AutomationStatus;
  metadata?: Record<string, unknown>;
  userId?: string;
  agentUserId?: string;
}

export interface UpdateAutomationInput {
  name?: string;
  description?: string;
  triggerType?: AutomationTriggerType;
  triggerConfig?: Record<string, unknown>;
  flowDefinition?: {
    nodes: Record<string, unknown>[];
    edges: Record<string, unknown>[];
  };
  status?: AutomationStatus;
  metadata?: Record<string, unknown>;
  workspaceId?: string;
  userId?: string;
}

// ─── Subscriptions / Reactions (Pulse) ───────────────────────────────────────

export type ReactionKind =
  "automation" | "ai_feed" | "ai_react" | "notify" | "webhook" | "message_out";

export type ReactionLens = "all" | "internal" | "external";

/** Opaque reaction event from the Pulse feed — shape varies by kind. */
export interface HubReactionEvent {
  id: string;
  eventType: string;
  kind?: ReactionKind;
  workspaceId?: string | null;
  userId?: string;
  createdAt: string;
  reactions?: Record<string, unknown>[];
  [key: string]: unknown;
}

// ─── Notifications ────────────────────────────────────────────────────────────

export type NotificationSourceType =
  "proposal" | "connector" | "agent" | "system" | "inbox_item";

export interface CreateNotificationInput {
  userId: string;
  workspaceId: string;
  type: string;
  sourceType?: NotificationSourceType;
  sourceId?: string;
  workspaceUrl?: string;
  groupKey?: string;
  data?: Record<string, unknown>;
}

// ─── Webhooks ─────────────────────────────────────────────────────────────────

export interface HubWebhookDelivery {
  id: string;
  subscriptionId: string;
  status: string;
  responseStatus?: number;
  attempt: number;
  deliveredAt?: string;
  createdAt: string;
}

// ─── Structure doors: kinds, roles, workspaces, cells ───────────────────────
//
// Every write below is GOVERNED. An agent caller gets `status: "proposed"` —
// that is SUCCESS (the write awaits the owner's review), never an error. The
// result types are deliberately wide (all-optional fields, `status: string` on
// cells) so `ISHubClient`'s pre-existing same-named overrides stay assignable.

/** A field definition sent with `createProfile`. */
export interface HubProfileFieldInput {
  slug: string;
  /** A `property_defs.value_type` value (string, number, date, enum…). */
  valueType: string;
  displayName?: string;
  required?: boolean;
  defaultValue?: unknown;
  constraints?: Record<string, unknown>;
  uiHints?: Record<string, unknown>;
  displayOrder?: number;
  /** Workspace overlay instead of a base field. */
  overlay?: boolean;
}

/** `POST /api/hub/profiles` — define a kind (default) or a role. */
export interface CreateProfileInput {
  slug: string;
  displayName: string;
  /** 'kind' (default) = a primary type; 'role' = an attachable facet type. */
  profileKind?: "kind" | "role";
  /** For a role: base kinds it attaches to. Omitted → company, person. */
  applicableKinds?: string[];
  roleCategory?: string;
  /** Omit to let the pod decide (kind → pod, role → workspace). */
  entityScope?: "pod" | "workspace";
  description?: string;
  icon?: string;
  uiHints?: Record<string, unknown>;
  defaultValues?: Record<string, unknown>;
  parentProfileId?: string;
  fields?: HubProfileFieldInput[];
  reasoning?: string;
  /** Defaults to the client's workspace. Required by the pod. */
  workspaceId?: string;
  userId?: string;
  agentUserId?: string;
  sourceMessageId?: string;
}

/** One field's own outcome — a rejected field never discards the others. */
export interface HubProfileFieldResult {
  slug: string | null;
  status?: string;
  error?: string;
  [key: string]: unknown;
}

export interface HubCreateProfileResult {
  status?: "created" | "proposed" | "approved" | (string & {});
  profile?: unknown;
  existing?: boolean;
  proposalId?: string | null;
  message?: string;
  reviewUrl?: string;
  /** Per-field ledger, or `deferred` while the profile itself is proposed. */
  properties?:
    | HubProfileFieldResult[]
    | { status: "deferred"; message: string; pending: number };
  [key: string]: unknown;
}

/** `POST /api/hub/workspaces/from-definition`. Extra definition fields pass through. */
export interface CreateWorkspaceFromDefinitionInput {
  name?: string;
  workspaceName?: string;
  /** Idempotency key: same key + same user → same workspace. */
  proposalId?: string;
  templateId?: string;
  templateName?: string;
  workspaceType?: "personal" | "agent" | "project" | "operational";
  ownerUserId?: string;
  profiles?: Array<{
    slug: string;
    displayName?: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export type HubWorkspaceFromDefinitionResult =
  | { status: "proposed"; proposalId: string }
  | { workspaceId: string; created: boolean };

/** `POST /api/hub/cells/define`. Omit `workspaceId` for a pod-global cell. */
export interface DefineCellInput {
  name: string;
  rendererSource: string;
  workspaceId?: string | null;
  typeKey?: string;
  description?: string;
  defaultSize?: { w: number; h: number };
  viewTypes?: string[];
  contentKind?: string;
  deps?: Record<string, string>;
  agentUserId?: string;
  reasoning?: string;
}

export interface HubDefineCellResult {
  /** `proposed` for an agent caller; absent on a direct define (`success`). */
  status?: string;
  proposalId?: string;
  summary?: string;
  reasoning?: string;
  reviewPath?: string;
  reviewUrl?: string;
  deduped?: boolean;
  message?: string;
  success?: boolean;
  typeKey?: string;
}

// ─── Playbooks ────────────────────────────────────────────────────────────────

export type PlaybookStatus = "draft" | "active" | "paused" | "archived";

export interface HubPlaybook {
  id: string;
  name: string;
  description?: string | null;
  goalTemplate?: string | null;
  status: PlaybookStatus;
  workspaceId: string | null;
  executor?: string | null;
  createdAt: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface ListPlaybooksOptions {
  /** Narrows only — pod-wide playbooks are still included. */
  workspaceId?: string;
  status?: PlaybookStatus;
  limit?: number;
  cursor?: string;
}

export interface HubPlaybookPage {
  playbooks: HubPlaybook[];
  nextCursor: string | null;
}

export interface CreatePlaybookInput {
  name: string;
  /**
   * May reference declared params as `{name}` (or `@{arg:name}`). A bare
   * `{{name}}` or an undeclared `{name}` is REFUSED — no run fills it.
   */
  goalTemplate: string;
  description?: string;
  stages?: Array<Record<string, unknown>>;
  /** Defaults to active. */
  status?: PlaybookStatus;
  /** The playbook's home. Defaults to the client's workspace; required by the pod. */
  workspaceId?: string;
  agentUserId?: string;
}

export interface HubCreatePlaybookResult {
  status: "created" | "proposed";
  playbook: HubPlaybook | null;
  proposalId: string | null;
  message: string;
  reviewUrl?: string;
}

export interface RunPlaybookInput {
  /** Write home for the run. Omit to use the playbook's own workspace. */
  workspaceId?: string;
  subjectId?: string;
  params?: Record<string, unknown>;
  agentIds?: string[];
  reasoning?: string;
  agentUserId?: string;
  /**
   * Hand the run to this agent (an agent user id): it does the work and the
   * playbook's own executor is not started. Refused by name when the agent is
   * unknown, paused or acts for someone else.
   */
  handToAgentId?: string;
  /**
   * Start a second run although one of this playbook is live on the subject,
   * or with no subject on the same goal criteria.
   * Without it, a live run comes back as `status: "already_running"`.
   */
  startAnother?: boolean;
}

/** One request to enable a pack a blocked playbook depends on. */
export type HubCapabilityEnableOffer =
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl: string;
      title: string;
      skills: Array<{ id: string; name: string; [key: string]: unknown }>;
      originalActionRan: false;
      message: string;
    }
  | {
      status: "failed";
      error: string;
      originalActionRan: false;
      message: string;
    };

export type HubRunPlaybookResult =
  | {
      status: "running";
      run: Record<string, unknown>;
      session: Record<string, unknown> | null;
      proposalId: null;
      message: string;
    }
  | {
      status: "proposed";
      run: null;
      session: null;
      proposalId: string;
      message: string;
      reviewUrl?: string;
    }
  | {
      /** Nothing ran: the playbook uses skills that are not enabled yet. */
      status: "blocked";
      run: null;
      session: null;
      proposalId: null;
      message: string;
      unenabledSkills: Array<{
        id: string;
        name: string;
        [key: string]: unknown;
      }>;
      enableProposals: HubCapabilityEnableOffer[];
    }
  | {
      /**
       * Nothing started: you already have a live run of this playbook on the
       * subject, or with no subject on the goal criteria this one names
       * (`live_run`), or an agent's draft of it waits for you
       * (`draft_awaiting_acceptance`). `session` is that run; `run` its
       * newest ledger row, null for a draft. Pass `startAnother` to start a
       * second run.
       */
      status: "already_running";
      run: Record<string, unknown> | null;
      session: Record<string, unknown>;
      proposalId: null;
      reason: "live_run" | "draft_awaiting_acceptance";
      message: string;
    };

// ─── Skills / Rules (prompt-injecting authoring doors) ───────────────────────
// BOTH of these write PROSE that the pod's dynamic-skill-loader can inject into
// the owner's own agents' prompts. That is why an agent-authored write here is
// born UNAPPROVED and/or routed to a proposal by the capability gate — the
// client never asks for, and must never gain, an auto-approve affordance.

export interface CreateSkillInput {
  /** Stable skill name, e.g. "normalize_phone_numbers". */
  name: string;
  /** One line: what it does + when to use it. */
  description?: string;
  /**
   * Markdown documentation. For a teaching skill this IS the skill — the pod
   * stores it in `skills.body`, which is the ONLY column `load_skill`
   * resolves. Required unless `code` is given.
   */
  body?: string;
  /** Optional executable source (sandboxed). Present ⇒ the skill is runnable. */
  code?: string;
  /**
   * Stable ref `load_skill` resolves (lowercase path segments, e.g.
   * "biz/business-plan"). REQUIRED when there is no `code` — without it a
   * documentation skill is authored but unreachable.
   */
  slug?: string;
  /** Optional runtime parameter schema (shorthand types). */
  parameters?: Record<string, unknown>;
  /** Optional workspace lens. Omit for a pod-wide skill. */
  workspaceId?: string;
}

export interface HubCreateSkillResult {
  id: string;
  /** `"proposed"` is SUCCESS — the write is queued for the owner's review. */
  status: "created" | "proposed";
  proposalId: string | null;
  requires?: string[];
}

/** One WHERE row of a rule sentence. */
export interface HubRuleCondition {
  id: string;
  key: string;
  operator: string;
  value: string;
}

/** The rule's structured WHEN / WHERE / THEN. The pod compiles it or refuses. */
export interface HubRuleSentence {
  trigger: Record<string, unknown> | null;
  conditions: HubRuleCondition[];
  actions: Array<{ type: string | null; config: Record<string, unknown> }>;
}

export interface CreateRuleInput {
  /** The rule in the user's own words — this IS the prose an agent reads later. */
  intent: string;
  scope: {
    kind: "pod" | "workspace" | "user";
    workspaceId?: string;
    /** Cross-cutting project lens — composes with the workspace lens. */
    projectId?: string;
  };
  /** ISO-8601 instant with offset after which the rule stops applying. */
  expiresAt?: string;
  factSkillId?: string;
  automationIds?: string[];
  /** Omit for a prose-only FACT rule; send it to compile a BEHAVIOUR rule. */
  sentence?: HubRuleSentence;
}

/**
 * What the rule door answers.
 *
 * `denied` is returned by the pod with HTTP 403, so `createRule` THROWS a
 * `HubApiError` for it rather than resolving to this arm — the arm is kept
 * because the pod's wire contract has it and a future non-throwing reader
 * must not have to re-derive the shape.
 *
 * `needsBehaviour` means the intent read as something that should RUN but no
 * `sentence` was sent: the rule was stored as prose and will not execute. Say
 * so; do not report it as in effect.
 */
export type HubCreateRuleResult =
  | {
      status: "created";
      ruleId: string;
      automationIds?: string[];
      needsBehaviour?: { shape: string; reason: string };
      scopeNote?: string;
    }
  /** SUCCESS, queued for review — never an error. */
  | {
      status: "proposed";
      /** The pod returns no reviewUrl on this door — build it with `openUrl`. */
      proposalId: string;
      needsBehaviour?: { shape: string; reason: string };
      scopeNote?: string;
    }
  | {
      status: "denied";
      reason: string;
      /** Names the failing clause when the refusal came from COMPILING. */
      failure?: { clause?: string; [key: string]: unknown };
    };
