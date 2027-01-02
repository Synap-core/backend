/**
 * Universal Proposal Types
 *
 * Defines the contract for all data mutations in the system.
 */

import type { EventAction } from "../events/unified.js";
import { isLikelyUUID } from "./proposal-utils.js";
import { gateNameSays, gateReasonSays } from "./gate-reopens.js";
import type { ProposalPartReach } from "./reach.js";
import type { ProposalToolRun } from "./capability-run.js";
import type { ProposalOutbound } from "./readings/outbound.js";
import type { CompositeViewType } from "../renderables/views.js";
import type { EntityFilter } from "../views/query.js";
import type { RuleSentenceValue } from "../automations/sentence.js";
export { isLikelyUUID };

/**
 * How the pod answered one step of "Approve the plan"
 * (`proposals.approveSession`, each item's `outcome`): `applied`, `queued`
 * (a large plan handed to the background job), `failed` (refused, or it
 * threw: the step stays pending) or `not_attempted` (an earlier step did not
 * apply, or is still being applied). The ONE spelling the router, headless
 * and the vocabulary read.
 */
export type PlanStepOutcome = "applied" | "queued" | "failed" | "not_attempted";

// Governance grant-option derivation (pure, browser-safe) — the SSOT the
// GovernanceMenu consumes. Was authored but never re-exported from the barrel,
// so `@synap-core/types` didn't provide `deriveGovernanceGrantOptions` at the
// package root and the browser failed to load.
export * from "./governance-grant-options.js";
// The governance policy's own sentences — so a reader never shows them as a
// proposer's reasoning (see the file header).
export * from "./governance-policy-sentences.js";
// "Later" on a request: the time choices and the door's bound (decision G3).
export * from "./request-later.js";
// A reviewer's note on a decided proposal (`proposals.comments`).
export * from "./review-comment.js";
// A run on a playbook starts a session — the one classification + subject reader.
export * from "./session-start.js";
export * from "./gate-reopens.js";
// The ONE reading of the verb a proposal row performs (receipts included).
export * from "./action.js";
// The duplicate door's answer, persisted on the proposal (B2) + its accessor.
export * from "./duplicate-check.js";
// How a review card reads that answer: the twins, the approve verbs (B2).
export * from "./duplicate-review.js";
// A new project that is the twin of a space (or the other way round): what the
// pod answers the person who looks, and its sentence.
export * from "./place-double.js";
// The required-link check's answer (a template's `entityLinks[].required`),
// persisted on the proposal like `duplicateCheck` + its accessor and sentences.
export * from "./required-links.js";
// Which proposals only their own page may approve: the one rule every surface
// and the pod's batch door read.
export * from "./page-only.js";
// What a part that acts on its own can reach, and the words for it (the
// marketplace preflight says the same).
export * from "./reach.js";
// What the short confirm window says and only the pod can read.
export type {
  ProposalConfirm,
  ProposalConfirmApp,
  ProposalConfirmChat,
  ProposalConfirmEmail,
  ProposalConfirmRestore,
  ProposalConfirmSend,
  MailRecipient,
} from "./confirm.js";
export { MAIL_RECIPIENTS_MAX, readMailRecipients } from "./confirm.js";
// Who is asking for a proposal, in one line (`proposalRequester`).
export * from "./requester.js";
// What an approval landed, and the one answer for the objects a proposal names.
export * from "./landed.js";
// Where a request opens: on the object it is about, the change drawn there.
export * from "./open-target.js";
// The order a whole session's proposals are approved in (`approveSession`).
export * from "./session-approval.js";
// One sentence of what approving one request, or a group, changes.
export {
  changeSentence,
  type ChangeSentenceRow,
} from "./readings/change-sentence.js";
// Which proposals one "Approve all" press may sweep in (`bulkEligibility`).
export * from "./bulk-eligibility.js";
export type {
  ProposalToolRun,
  ProposalToolRunParameter,
} from "./capability-run.js";

/**
 * The pod's cap on one batch decision (`proposals.batchApprove` /
 * `batchReject`): the router validates with it and every client slices with
 * it, so the two can never drift (a client throttling under a raised cap, or
 * a whole batch refused under a lowered one).
 */
export const PROPOSAL_BATCH_MAX = 50;
import { resolveProposalAction } from "./action.js";

// The proposal row, declared in this package (`./row.js`); the database
// re-exports it. Zod schemas (insertProposalSchema, selectProposalSchema) live
// with the drizzle table in @synap/database and are not part of this package.
export type { Proposal, NewProposal } from "./row.js";

/**
 * Status filter accepted by `proposals.list` tRPC procedure.
 * Uses "validated" as the public alias for "approved" (DB value).
 * Use this type anywhere a status filter is accepted by the API.
 */
export type ProposalStatusFilter = "pending" | "validated" | "rejected" | "all";

/**
 * Structured whole-proposal rejection reason taxonomy — Phase 1 of the
 * reasoned-rejection loop (`PROPOSAL-GRANULAR-REASONED-REVIEW-PLAN (team pod)`, Fork 2A).
 *
 * PINNED CONTRACT — the enum MUST be byte-identical wherever it's consumed
 * (backend `proposals.reject`/`batchReject` input, `emitAiCorrection` data,
 * the `routing-health` `byReasonCode` breakdown, and the frontend
 * `DenyProposalModal` chips). This is the SSOT: both sides import from here
 * (`@synap-core/types` — the app's frontend package resolves it via a local
 * symlink to `synap-backend/packages/types`, so this is a true single source,
 * not a hand-synced copy).
 *
 * Each reject carries at most ONE structured code, always optional — a bare
 * reject (no code, no freeform `reason`) still works.
 */
export const PROPOSAL_REJECTION_REASONS = [
  "wrong_entity",
  "duplicate",
  "wrong_kind_or_facet",
  "wrong_link_type",
  "wrong_workspace",
  "bad_data",
  "not_relevant",
  "other",
] as const;

export type ProposalRejectionReasonCode =
  (typeof PROPOSAL_REJECTION_REASONS)[number];

/**
 * The codes a PER-ITEM reject may carry (`proposals.rejectItem`): every
 * whole-proposal code, plus `accepted` — "keep it as it is". An item left out
 * as accepted says the thing it pointed at is fine; an item pack never
 * proposes it again (the cleanup pack's don't-nag rule: kept, no expiry). It
 * is not a whole-proposal code: rejecting a whole proposal as "fine as it is"
 * says nothing about which part.
 */
export const PROPOSAL_ITEM_REJECTION_REASONS = [
  ...PROPOSAL_REJECTION_REASONS,
  "accepted",
] as const;

/**
 * The reason of an item filed OFF by its producer, never by a reviewer: an
 * import's project whose folder nothing confirms (and its view) starts
 * unticked (decision 99b638b1). Not a denial (`countRejectedDispositions`
 * skips it), not a chip a reviewer picks; ticking it is `restoreItem`.
 */
export const PROPOSAL_ITEM_FILED_OFF = "not_confirmed" as const;

/**
 * Is this item a passage an import left out, still filed off? Narrower than
 * the reason alone, which other producers use too (a vault import's unticked
 * project): the quality report must list the item's ref.
 */
export function isImportLeftOutDrop(data: unknown, ref: string): boolean {
  const read = data as {
    dispositions?: Record<string, { status?: unknown; reasonCode?: unknown }>;
    quality?: { foldedRecords?: unknown };
  } | null;
  const d = read?.dispositions?.[ref];
  const listed = read?.quality?.foldedRecords;
  return (
    d?.status === "reject" &&
    d.reasonCode === PROPOSAL_ITEM_FILED_OFF &&
    Array.isArray(listed) &&
    listed.some((r) => (r as { ref?: unknown } | null)?.ref === ref)
  );
}

export type ProposalItemRejectionReasonCode =
  (typeof PROPOSAL_ITEM_REJECTION_REASONS)[number];

/** Human-readable label per code — drives the `DenyProposalModal` chips. */
export const PROPOSAL_REJECTION_REASON_LABELS: Record<
  ProposalRejectionReasonCode,
  string
> = {
  // Plain words: a person declining a proposal does not know our model's
  // nouns (entity, kind, facet, workspace). The CODES stay the model's terms.
  wrong_entity: "Wrong item",
  duplicate: "Duplicate",
  wrong_kind_or_facet: "Wrong type",
  wrong_link_type: "Wrong connection",
  wrong_workspace: "Wrong space",
  bad_data: "Wrong details",
  not_relevant: "Not relevant",
  other: "Other",
};

/** The per-item chips: the whole-proposal ones plus "Keep it as it is". */
export const PROPOSAL_ITEM_REJECTION_REASON_LABELS: Record<
  ProposalItemRejectionReasonCode,
  string
> = {
  ...PROPOSAL_REJECTION_REASON_LABELS,
  accepted: "Keep it as it is",
};

/**
 * Universal Update Request
 *
 * The standard envelope for all change requests in the system.
 * This object is stored in the `proposals` table (as part of StoredProposalData)
 * and passed in events. changeType aligns with EventAction for event-sourced flow.
 */
/**
 * WHO initiated a change — the ACTOR-PROVENANCE vocabulary, the ONE list.
 *
 * Every zod enum that accepts a `source` for a write derives from this const
 * (or from {@link HUB_WRITE_SOURCES}, its external-caller subset). A hand copy
 * is how `data.source` came to carry TWO vocabularies under one name: import
 * proposals stamp an IMPORT FORMAT there (`markdown`, `connector_sync`), and
 * forwarding that into the entity door failed approval with a zod error. A
 * value from any other vocabulary goes through {@link normalizeProposalSource}
 * before it reaches a door.
 */
export const PROPOSAL_SOURCES = [
  "user",
  "ai",
  "system",
  "intelligence",
  "agent",
  "openwebui-pipeline",
  "extension",
  "cli",
  "n8n",
  "raycast",
] as const;
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

/**
 * The sources an EXTERNAL caller (Hub Protocol / REST) may claim. Deliberately
 * excludes `user`, `ai` and `system`: those name first-party principals a key
 * holder must not be able to assert about itself.
 */
export const HUB_WRITE_SOURCES = [
  "intelligence",
  "agent",
  "openwebui-pipeline",
  "extension",
  "cli",
  "n8n",
  "raycast",
] as const satisfies ReadonlyArray<ProposalSource>;
export type HubWriteSource = (typeof HUB_WRITE_SOURCES)[number];

export interface UpdateRequest {
  /** Unique ID for this specific request */
  requestId: string;

  /** Who initiated the change? One of {@link PROPOSAL_SOURCES}. */
  source: ProposalSource;
  /**
   * THE FIFTH "WHO" — and the only one whose principal DEPENDS ON THE DOOR.
   *
   * A proposal carries five distinct actor fields. Four live on the `proposals`
   * ROW; this one lives inside the JSONB `data` envelope, which is why it drifts
   * unnoticed. Read this table before gating anything on it:
   *
   * | field                       | where      | who it holds                                    |
   * |-----------------------------|------------|-------------------------------------------------|
   * | `proposals.proposedByUserId`| row        | the HUMAN member who filed it; null for agents   |
   * | `proposals.agentUserId`     | row        | the ACTING AGENT's user row (RFC 8693 `act`)     |
   * | `proposals.createdBy`       | row        | OVERLOADED: human on the canonical path, agent on dev-approval/stage-gate |
   * | `proposals.subjectUserId`   | row        | the EFFECTIVE USER of the principal that AUTHORED it |
   *
   * ⚠️ CORRECTED 2026-09-08. This row previously read "the user the
   * proposal is ABOUT (not an actor)" — the OPPOSITE of what the column
   * holds, and the error shipped: this file compiles into
   * `packages/api-types/src/generated.d.ts`, so the wrong definition was
   * the one every frontend engineer and every agent reading the API types
   * would find, while the correct one sat in a schema file they never open.
   *
   * What it actually holds (see `packages/database/src/schema/proposals.ts`,
   * the writer): `effectiveUserId` = `apiKeys.linkedUserId ?? apiKeys.userId`,
   * stamped as `ctx.userId` by every proposal door. So it is the RFC 8693
   * DELEGATION fact — the human an agent acted FOR, or the agent itself when
   * it acted as its own principal (a pod-wide agent, `linkedUserId: null`).
   * That is exactly why `deriveProposalPrincipal` can discriminate
   * global-vs-delegated from it, and why rewriting it to the agent's
   * `createdByUserId` would destroy the distinction.
   *
   * The correction is RECORDED rather than silently replaced because the
   * stale sentence actively taught the opposite of the truth about an
   * authority-adjacent field.
   * | `data.sourceId`  (this)     | JSONB      | **HUMAN or AGENT — depends on the writer**       |
   *
   * The two writers, verbatim:
   *   - `packages/api/src/utils/permission-check.ts:2750` — the canonical
   *     `createProposal`, which almost every agent write flows through:
   *     `sourceId: userId` ⇒ **the HUMAN operator**, even for an agent write.
   *   - `packages/api/src/services/proposals/dev-approval.ts:222` and its twin
   *     `packages/api/src/services/playbooks/stage-gate.ts:232`:
   *     `sourceId: input.agentUserId ?? input.userId` ⇒ **the AGENT** whenever
   *     one is acting.
   *
   * ⚠️ CONSEQUENCES, both of which have been live defects:
   *   1. `sourceId === userId` is NOT "the caller is the human proposer". On the
   *      dev-approval paths it is true for the AGENT ITSELF, which is why
   *      `routers/proposals/review-authority.ts` carries an explicit agent-class
   *      floor before admitting an `isOwner` rung. Never gate authority on this
   *      field without that floor.
   *   2. It is NOT a reliable agent id either — so it must never be fed to
   *      `computeCanReviewApproval` as an actor, and an agent-attribution reader
   *      wants `agentUserId`, not this.
   *
   * ── A SIXTH overloaded "who": the name `isAgentOwner` ───────────────────
   * Not a field, but the same failure in variable form — two live rungs share
   * the name and mean DIFFERENT principals:
   *   - `packages/api/src/routers/proposals/review-authority.ts:163` resolves
   *     `users.createdByUserId` off the acting agent ⇒ genuinely **the HUMAN
   *     who owns the agent**. This is what the `"agent-owner"`
   *     `ReviewAuthorityReason` means.
   *   - `packages/api/src/routers/proposals.ts` (`withdraw`) tested
   *     `proposal.createdBy === userId` ⇒ **the ACTING AGENT itself**, because
   *     `createdBy` is the agent on every agent-authored path. Renamed to
   *     `isActingAgent` on 2026-09-07; behaviour unchanged, only the lying name.
   *
   * `createdBy` is itself overloaded three ways and is why that name drifted:
   * `utils/permission-check.ts:2856` writes the HUMAN, `:1649`/`:3025` write the
   * AGENT, and `:2332` writes `input.createdBy ?? input.agentUserId ?? input.userId`.
   * Resolve which principal you mean before comparing it to a caller id.
   *
   * A tripwire (`packages/api/src/__tripwires__/proposal-source-id-principal.test.ts`)
   * pins both writers to the meanings documented above.
   */
  sourceId: string;

  /** Context */
  workspaceId: string | null;

  /** Target Entity */
  targetType: "document" | "entity" | "whiteboard" | "view" | "profile";
  targetId: string;
  /** Human-readable target label resolved server-side when available. */
  targetName?: string;

  /** What kind of change? (aligns with EventAction) */
  changeType: EventAction;

  /**
   * Lightweight metadata changes (e.g. title rename, status change).
   * For entities: create/update payload. For documents: not used when proposedContent is used.
   */
  data?: Record<string, unknown>;

  /**
   * Heavy Content Reference (S3/MinIO).
   * Used for Documents, Whiteboards, etc.
   */
  contentRef?: {
    storageKey: string;
    mimeType: string;
    size: number;
    checksum?: string;
  };

  /** AI Reasoning / Context */
  reasoning?: string;
  /** Short human-readable summary resolved server-side when available. */
  summary?: string;

  /**
   * Event-chain linkage.
   *
   * `correlationId` groups the requested/validated/completed events for this
   * proposal. `requestedEventId` points at the concrete `.requested` event when
   * the write path created one before pausing for review.
   */
  correlationId?: string;
  requestedEventId?: string;
  validatedEventId?: string;
  completedEventId?: string;
}

export interface ProposalReviewChange {
  path: string;
  label: string;
  operation: "create" | "update" | "delete" | "set";
  /**
   * The value before this change: on an UPDATE row, the value it replaces;
   * on a DELETE row, the value it removes (a delete row has no `after`).
   *
   *   - `null`      — RECORDED empty: the propose-time snapshot read this
   *     field and it had no value ("was empty");
   *   - absent      — UNKNOWN: nothing recorded it (a legacy proposal, or a
   *     key the snapshot did not capture).
   *
   * A live read never produces `null` here, so a client may render `null` as
   * "was empty" without a second check.
   */
  before?: unknown;
  after?: unknown;
  valueType?: string;
  /**
   * UPDATE rows of a LIVE proposal only (pending / approval_failed): has the
   * target field moved since this proposal captured its before-snapshot?
   * Compares the propose-time snapshot (`previousData`) with the live row.
   *
   *   - `unchanged`     — both sides read, and they agree;
   *   - `changed_since` — both sides read, and they differ: the `before` shown
   *     is STALE (someone edited the field after this was proposed);
   *   - `unknown`       — either side is absent (no snapshot of this field, or
   *     the live row was not readable). Never guessed.
   *
   * Absent on creates, deletes and applied/closed proposals, where the
   * question does not apply. Approving still proceeds (warn, never block):
   * undo compares-and-restores at apply time, so a stale before cannot make
   * the revert clobber the newer value.
   */
  drift?: ProposalFieldDrift;
}

/** See {@link ProposalReviewChange.drift}. */
export type ProposalFieldDrift = "unchanged" | "changed_since" | "unknown";

/**
 * What a DELETE proposal removes, measured — so a reviewer sees "12 properties
 * · 4 links · a document · 2 roles" instead of one name.
 *
 * Every count is ABSENT (never 0) when it was not measured: only an entity
 * target the viewer can read is measured. `recoverable` is the SAME
 * `revertableForRow` answer `proposals.list` serves as `revertable`, so the
 * two can never contradict each other.
 */
export interface ProposalRemoval {
  /**
   * The removed object's name as it is now, read for this viewer. Absent when
   * it cannot be read, or when the request does not delete its own target:
   * nobody should approve it from this card.
   */
  name?: string;
  /** Object-kind token: the entity's profile slug, else the target type. */
  kind: string;
  /** The entity being removed — the door for the property / link / role counts. */
  entityId?: string;
  /** Non-empty property values on the entity. */
  propertyCount?: number;
  /** Links (relations) touching the entity that the viewer can see. */
  relationCount?: number;
  /** The entity carries a document body. */
  hasDocument?: boolean;
  /** The document's id — its own door. Present only when `hasDocument`. */
  documentId?: string;
  /** Role nouns the entity wears (vocabulary-resolved), in this proposal's lens. */
  roles?: string[];
  /** Can the removal be undone once applied (entity deletes are soft). */
  recoverable: boolean;
}

/**
 * How many of a flow's most recent runs a {@link ProposalTrack} is measured
 * over. A flow with more runs is judged on its latest window, never on its
 * whole history — so the aggregate stays bounded however long a flow has run.
 */
export const PROPOSAL_TRACK_RUN_WINDOW = 100;

/**
 * TRACK RECORD — the MEASURED run history of the flow a proposal would run
 * again (a playbook session START, an automation run). Never a prediction.
 *
 * Measured over the flow's most recent {@link PROPOSAL_TRACK_RUN_WINDOW} runs
 * the viewer can see: `runs` IS that sample's size (so `runs` never exceeds the
 * window). `runs: 0` is a measured zero (the flow is visible and has never
 * run); the whole track is ABSENT when the flow is not visible or the kind has
 * no flow. Durations are over `durationSamples` completed runs within the
 * window, and absent when that is 0.
 */
export interface ProposalTrack {
  runs: number;
  completed: number;
  running: number;
  durationSamples: number;
  medianDurationMs?: number;
  lastDurationMs?: number;
}

export interface ProposalReviewEvent {
  eventId: string;
  eventType: string;
  phase?: string;
  action?: string;
  subjectType: string;
  subjectId: string;
  timestamp: string;
  userId: string;
  source?: string;
  correlationId?: string;
}

/**
 * Reviewable, frontend-facing summary of a COMPOSITE (graph) proposal.
 *
 * A composite proposal's `data` is `{ operations: [...] }`, which the flat
 * `ProposalReviewChange[]` cannot express. This carries the graph so the review
 * UI can render the entities and relations that approval would materialize.
 *
 * PINNED CONTRACT — the frontend mirrors this shape exactly; do not change field
 * names/shapes without updating the frontend in lockstep.
 */
/**
 * The space a step lands in when it is not the proposal's own: a space this
 * bundle creates (`workspaceRef`) or an existing one (`workspaceId`). The
 * reviewer of the proposal's space approves it, so the review names it.
 */
export interface ReviewStepSpace {
  workspaceRef?: string;
  workspaceId?: string;
}

export interface ProposalReviewGraph {
  entities: Array<{
    ref: string;
    profileSlug: string;
    title: string;
    propertyCount: number;
    hasContent: boolean;
    /**
     * The real entity id when this node LINKS a pre-existing record; absent when
     * the proposal will CREATE it.
     *
     * `ref` above is symbolic by construction (`entityOp.ref ?? $opN`) because it
     * must address a node inside this proposal, never an entity. Without this
     * field no review surface can distinguish a linked record from a
     * to-be-created one, so every graph node had to render inert — relay could
     * show "Acme Corp" in a proposal graph and not open it. `buildProposalGraph`
     * already reads `entityOp.existingEntityId` for role lookup and ref
     * aliasing; it simply never emitted it.
     *
     */
    existingEntityId?: string;
    /**
     * Roles (facets) this KIND wears — the facet model made legible on the
     * entity itself. Includes the entity's EXISTING roles (`isNew:false`,
     * resolved from live `entity_facets` for ops that reference a pre-existing
     * entity) and the roles this proposal ATTACHES (`isNew:true`, from the op's
     * inline `facets`). A new role is emphasized in the UI ("Grimkujow becomes a
     * Lead"). SSOT. `@synap-core/proposal-types` re-exports this interface rather than
     * carrying a copy — the copy drifted once and cost a navigable graph node.
     */
    roles?: Array<{ profileSlug: string; isNew: boolean; status?: string }>;
  }>;
  relations: Array<{
    type: string;
    sourceLabel: string;
    targetLabel: string;
    /** Ref into `entities[]` when the source endpoint is part of this graph. */
    sourceRef?: string;
    /** Ref into `entities[]` when the target endpoint is part of this graph. */
    targetRef?: string;
    /**
     * Stable per-item address for this relation within the proposal — the
     * positional `$relN` ordinal (N = index among create_relation ops, in
     * operations order). The per-item review UI keys a relation's disposition
     * (accept/edit/reject) by this ref, exactly as an entity's disposition is
     * keyed by its `entities[].ref` ($opN / op `ref`). Minted in
     * `buildProposalGraph`; `approve` recomputes the same ordinal to map a
     * `$relN` disposition back to the Nth create_relation op. Mirrors the
     * frontend `@synap-core/proposal-types` shape exactly.
     */
    itemRef?: string;
  }>;
  entityCount: number;
  relationCount: number;
  /** Count of newly-attached roles (`isNew`) across all entities. */
  facetCount: number;
  /**
   * CONNECTED PLAN — present ONLY when the composite carries plan ops
   * (`create_project` / `create_session` / `create_document` / `create_link`).
   * Additive: an entity/relation graph has none of these keys. A plan applies
   * WHOLE, so a surface showing `isPlan` offers no per-item reject — the
   * reviewer asks for a revision instead.
   */
  isPlan?: true;
  /** Number of plan steps (projects, goals, sessions, documents, links). */
  planStepCount?: number;
  projects?: Array<{
    ref: string;
    name: string;
    description?: string;
    /** In-graph entity ref (`entities[].ref`) the project is about. */
    subjectRef?: string;
    subjectEntityId?: string;
    /** The pod project approval reuses; absent when it creates one. */
    existingProjectId?: string;
    /** The pod's evidence verdict — `belowAgentFloor` is the reviewer marker. */
    evidence?: PlanProjectEvidence;
  }>;
  sessions?: Array<{
    ref: string;
    /** As proposed (may be null). */
    title: string | null;
    /** The ONE display name (`resolveSessionTitle`) — never re-derive it. */
    displayTitle: string;
    goal: string;
    /** In-graph project ref (`projects[].ref`) or an existing project id. */
    projectRef?: string;
    projectId?: string;
    /** In-graph entity ref (`entities[].ref`) or an existing entity id. */
    subjectRef?: string;
    subjectEntityId?: string;
    /** In-graph goal ref (`tracks[].ref`) or an existing goal id. */
    trackRef?: string;
    trackId?: string;
  }>;
  /** Goals the plan starts (`create_track`), with where each sits. */
  tracks?: Array<{
    ref: string;
    name: string;
    direction?: string;
    projectRef?: string;
    projectId?: string;
    /** The goal it serves: in-graph ref or existing id. */
    parentRef?: string;
    parentGoalId?: string;
    /** Goals it waits on: in-graph refs and existing ids. */
    blockedBy: string[];
  }>;
  /** Existing steps a re-plan changes (`update_session`). */
  sessionUpdates?: Array<{
    ref: string;
    sessionId: string;
    title?: string | null;
    goal?: string;
    status?: string;
  }>;
  /** Existing `blocked_by` edges a re-plan drops (`remove_link`). */
  linkRemovals?: Array<{
    fromSessionId: string;
    toKind: PlanBlockerKind;
    toId: string;
    /** Stable per-item address: `$unlinkN` in operation order. */
    itemRef: string;
  }>;
  documents?: Array<{
    ref: string;
    title: string;
    /** Attached as this entity's body (in-graph ref or existing id). */
    entityRef?: string;
    entityId?: string;
    /** Recorded as this session's output (in-graph ref or existing id). */
    sessionRef?: string;
    sessionId?: string;
    expectedLabel?: string;
    /** Where it goes and who reads it (`planDocumentHomeLine`). */
    storedIn?: string;
  }>;
  /**
   * EVERY session↔session edge — a session's `parentRef` / `blockedByRefs` and
   * the `create_link` ops, folded by ONE derivation (`planSessionEdges`). Draw
   * edges from here only; never from session fields.
   */
  links?: Array<{
    type: PlanLinkType;
    /** `sessions[].ref` when the endpoint is in this graph, else the existing id. */
    fromRef?: string;
    fromSessionId?: string;
    /** What the step waits on when it is not a session (absent = a session). */
    toKind?: PlanBlockerKind;
    /** The in-graph ref of the target, whatever its kind. */
    toRef?: string;
    toSessionId?: string;
    toEntityId?: string;
    toTrackId?: string;
    /** The decision option (arm) the step waits on, when it names one. */
    option?: string;
    fromLabel: string;
    toLabel: string;
    /** Stable per-item address: `$linkN` in derivation order. */
    itemRef: string;
  }>;
  /**
   * ── RULE LOOP config steps ─────────────────────────────────────────────
   * `create_skill` / `create_automation` / `create_rule`. Present whenever the
   * composite carries them, INDEPENDENTLY of `isPlan` — they are not plan ops
   * (they stay per-op resilient, see `RESILIENT_OPERATION_KINDS`), so a batch
   * of config alone has these keys and no `isPlan`.
   *
   * These render BECAUSE `assertEveryOperationRendered` refuses any composite
   * with an unrendered op: the three arms were declared, materialized and
   * finally PRODUCED before the review pipeline could draw them, which made a
   * filed proposal unreadable AND unapprovable (the guard threw for the whole
   * page). Adding an op arm means adding it here in the same change.
   */
  skills?: Array<{
    ref: string;
    name: string;
    scope: "pod" | "user" | "workspace";
    /** NULL/absent = every agent type. */
    agentTypes?: string[] | null;
    /**
     * First lines of the instruction body. A skill is a FACT the agent will
     * read on every later turn, so a reviewer who sees only a name is
     * consenting to text they have not read. Truncated, never omitted.
     */
    bodyExcerpt: string;
    /** True when the body was longer than the excerpt. */
    bodyTruncated: boolean;
  }>;
  automations?: Array<
    ReviewStepSpace & {
      ref: string;
      name: string;
      description?: string;
      triggerType: "event" | "cron" | "webhook" | "manual";
      /**
       * Whether a person's approval turns it on: true unless the op keeps it
       * off (`enabled: false`). Carried so the surface says whether it starts
       * firing.
       */
      bornEnabled: boolean;
      /**
       * What its steps can reach outside the pod once it runs, read the way the
       * runtime resolves each step (a verb → the skill that answers it).
       * Absent = not measured (draw nothing, never "nothing").
       */
      reach?: ProposalPartReach;
      /**
       * Its "Gets data / Stores in Synap / Reacts & sends" contract, as the op
       * declares it (`metadata.dataContract`). Absent = none declared.
       */
      dataContract?: Record<string, unknown>;
    }
  >;
  rules?: Array<{
    ref: string;
    /** The user's stated rule, in their words. */
    intent: string;
    scopeKind: "pod" | "user" | "workspace";
    /** Ref (or id) of the FACT half. */
    factRef?: string;
    /** Refs (or ids) of the BEHAVIOUR halves. */
    behaviourRefs?: string[];
  }>;
  /**
   * `create_playbook` — a process for a kind. A person's approval makes it
   * active unless the op keeps it a draft (`bornStatus`).
   */
  playbooks?: Array<
    ReviewStepSpace & {
      ref: string;
      name: string;
      description?: string;
      goalTemplate: string;
      /** "" when it runs on no subject (`noSubject`). */
      subjectProfileSlug: string;
      statusProperty?: string;
      bornStatus: "draft" | "active";
      /** It runs on no subject: a collector a schedule starts. */
      noSubject?: true;
      /**
       * What starts it once it is active: each activator compiles into a live
       * rule on approval, so the reviewer reads each one. Absent = none.
       */
      activators?: ReviewPlaybookActivator[];
      /** Who runs it by default, as declared (`PlaybookRunner`). */
      runner?: unknown;
      /** What a run of it may use beyond its class floor, as declared. */
      tools?: string[];
      /** How many stages it declares. Absent = none. */
      stageCount?: number;
    }
  >;
  /**
   * A domain: `create_workspace`, `define_kind`, `declare_lifecycle`. Refs
   * name steps of this bundle (`workspaceRef`, `kindRef`).
   */
  workspaces?: Array<{
    ref: string;
    name: string;
    description?: string;
    relationDefs?: CompositeWorkspaceRelationDef[];
  }>;
  kinds?: Array<{
    ref: string;
    slug: string;
    displayName: string;
    fieldCount: number;
    entityScope?: "pod" | "workspace";
    workspaceRef?: string;
  }>;
  lifecycles?: Array<{
    ref: string;
    kindRef?: string;
    profileId?: string;
    property: string;
    options: Array<{ key: string; category: string }>;
    initialStatus?: string;
  }>;
  /**
   * `create_view` — a List over this bundle's things (import Build). Counts,
   * not ids: the members are refs into `entities[]` or existing ids.
   */
  views?: Array<
    ReviewStepSpace & {
      ref: string;
      name: string;
      viewType: CompositeViewType;
      /** Kinds the list shows, when the op named them. */
      scopeProfileSlugs?: string[];
      /** How many things the list holds (in-batch refs + existing ids). */
      memberCount: number;
      /** The group container the list is about, when there is one. */
      containerRef?: string;
      /** A pipeline: the kind whose declared lifecycle its columns are. */
      lifecycleOf?: string;
      /** A bento: the cell keys it places, in block order. */
      cells?: string[];
      /**
       * @deprecated The old name of `cells` (same value), kept one release
       * for readers that still read it (founder, 23 Nov 2026: Cell).
       */
      widgets?: string[];
    }
  >;
  /**
   * `create_cell` / `bind_renderer` — a GENERATED cell (its source is code a
   * person approves) and the pages it shows on. A binding of a cell in this
   * bundle is drawn under that cell; a binding of an existing cell gets an
   * entry of its own (`existingCellKey`).
   */
  cells?: Array<
    ReviewStepSpace & {
      /** The `create_cell` op's ref, or the `bind_renderer` op's for an existing cell. */
      ref: string;
      name: string;
      /** Set when this entry binds a cell that already exists (no source here). */
      existingCellKey?: string;
      description?: string;
      contentKind?: string;
      /** How the frame draws it: `module` (React) or `page` (HTML). */
      mechanism?: "module" | "page";
      /** The first characters of the source. The whole source is the op's. */
      sourceExcerpt?: string;
      sourceTruncated?: boolean;
      sourceBytes?: number;
      /**
       * WHAT IT DOES once approved, read off the source: the bridge reads and
       * writes it names (`SynapWidget.query("…")` / `mutate("…")`, in the
       * order they first appear). A name built at run time is not seen. The
       * frame gives a generated cell no network (connect-src none but the
       * bridge), so these are everything it can reach.
       */
      bridgeOps?: { reads: string[]; writes: string[] };
      bindings: Array<{
        ref: string;
        targetKind: BindRendererTargetKind;
        /** The object's id; with `targetRef`, the ref of a step of this bundle. */
        targetId: string;
        targetRef?: string;
        /** The object's name, when the pod read it for this viewer. */
        targetName?: string;
        slot: "detail";
        scope: "pod" | "workspace";
      }>;
    }
  >;
  /**
   * `update_*` — CHANGES to rows an earlier bundle made (a Library rebuild:
   * "Updates", beside the "New" things above). Each names the row it rewrites
   * and the fields it sets, with their NEW values (excerpted). What they held
   * before is read at apply time and stamped, so the change can be undone.
   */
  updates?: Array<{
    ref: string;
    op: CompositeUpdateOperation["op"];
    kind: "skill" | "automation" | "rule" | "playbook" | "view" | "entity";
    targetId: string;
    /**
     * The row's name, when the pod read it for this viewer (a skill, a
     * record): a rewrite names WHICH row it rewrites. Absent = not read.
     */
    targetName?: string;
    /**
     * A record's kind (its profile slug), when the pod read it for this
     * viewer: the update is said in the record's own words ("Note"), never
     * "Entity". Absent = not read, or not a record.
     */
    profileSlug?: string;
    /**
     * Every op this ONE row draws, its own `ref` first: the updates of one
     * record (an import's fill and its text) are one card, and leaving it
     * out leaves out each of them. Absent = the row draws only `ref`.
     */
    refs?: string[];
    /**
     * Each field is one value the row sets: a record's `properties` patch is
     * drawn per property (its key), never as one JSON object.
     */
    fields: Array<{
      key: string;
      value: string;
      truncated: boolean;
      /**
       * What the field holds NOW, excerpted like `value`: read from the live
       * row while the proposal is still pending (a skill today). Absent =
       * not read, or empty now.
       */
      before?: string;
      /**
       * The pod read the field and it held nothing: the review says it was
       * empty, never only the new value as if nothing was read.
       */
      beforeEmpty?: boolean;
      beforeTruncated?: boolean;
    }>;
    /**
     * What the row it rewrites can reach outside the pod (a skill that runs:
     * code, a provider verb, a builtin), read while the proposal is pending.
     * Absent = not read, or it runs nothing (an instruction).
     */
    reach?: ProposalPartReach;
  }>;
}

export interface ProposalReviewModel {
  summary: string;
  actorName?: string;
  targetName?: string;
  reasoning?: string;
  source?: UpdateRequest["source"];
  sourceId?: string;
  sourceMessageId?: string | null;
  threadId?: string | null;
  commandRunId?: string | null;
  correlationId?: string;
  requestedEventId?: string;
  validatedEventId?: string;
  completedEventId?: string;
  changes: ProposalReviewChange[];
  /**
   * Present ONLY for composite (graph) proposals. When set, `changes` may be
   * empty and the graph carries the reviewable content.
   */
  graph?: ProposalReviewGraph;
  /** Present ONLY for delete proposals — see {@link ProposalRemoval}. */
  removal?: ProposalRemoval;
  /**
   * Present ONLY for a pending `capability.enable`: what approving it turns
   * on — see {@link ProposalTurnsOn}.
   */
  turnsOn?: ProposalTurnsOn;
  /**
   * Present ONLY for a `capability.run`: the call it makes — its action, the
   * tool it runs through, and every argument with its value (secrets never
   * leave the pod) — see {@link ProposalToolRun}.
   */
  toolRun?: ProposalToolRun;
  /**
   * Present ONLY for a message sent outside or a tool run: where it lands, as
   * the pod joins it (the service, the account's label, the recipient), within
   * the viewer's read floor. Never a secret, a token or an external id — see
   * {@link ProposalOutbound}.
   */
  outbound?: ProposalOutbound;
  events: ProposalReviewEvent[];
}

/**
 * What a `capability.enable` would turn on, read NOW (while it is pending)
 * under the viewer's skill read rule: each skill whole, so the person reads
 * the code or prose they are switching on and where it can reach. A skill the
 * viewer cannot read is COUNTED in `unreadSkills`, never dropped silently.
 * Each tool comes with the hosts it sends its key to as it is now, never as
 * the request words it; `unreadTools` counts as `unreadSkills` does.
 */
export interface ProposalTurnsOn {
  skills: ProposalTurnOnSkill[];
  /** Skills in the request this viewer could not read (or that are gone). */
  unreadSkills: number;
  /** Absent when the request names no tool. */
  tools?: ProposalTurnOnTool[];
  unreadTools?: number;
}

export interface ProposalTurnOnTool {
  id: string;
  name: string;
  /** Where it sends its key; empty when it has no address. */
  hosts: string[];
}

export interface ProposalTurnOnSkill {
  id: string;
  name: string;
  /** `code` | `instruction` | `declarative` | `builtin`. */
  kind: string;
  /** `box` = a script run on the person's computer, not in the pod. */
  executionMode: string;
  /** The whole code it would run; never excerpted. */
  code?: string;
  /** Its whole documentation, or an instruction skill's prose. */
  body?: string;
  /** A box script's declaration (packages, hosts, limits), as stored. */
  box?: Record<string, unknown>;
  /**
   * What it can reach outside the pod, read like every "Can reach" fact.
   * Absent for an instruction (it runs nothing) and for a box script (its
   * declaration says what it reaches, not the pod's sandbox).
   */
  reach?: ProposalPartReach;
}

/**
 * Request-shaped proposal data (event-sourced path).
 * Written by global-validator and entity proposals from chat.
 * Approve uses this to emit `*.validated`.
 */
export interface RequestShapedProposalData
  extends UpdateRequest, ProposalDataLifecycle {
  reasoning?: string;
  aiMetadata?: Record<string, unknown>;
  /**
   * Before-snapshot captured at proposal-creation time for UPDATE proposals.
   * Mirrors the top-level fields of `data` (title, description, profileSlug,
   * documentId) plus a `properties` map, holding the entity's state BEFORE the
   * proposed change. The review layer prefers this over a live entity lookup so
   * the before→after diff is durable — it survives approval/materialization and
   * any concurrent edit to the live entity. Absent for create/delete/composite.
   */
  previousData?: {
    title?: string | null;
    description?: string | null;
    profileSlug?: string | null;
    documentId?: string | null;
    properties?: Record<string, unknown>;
  };
}

/**
 * Document-content proposal data (direct content path).
 * Written by hub document edit, infinite-chat document edit, user_edit.
 * Approve uses proposedContent and applies to storage/versions.
 */
export interface DocumentContentProposalData extends ProposalDataLifecycle {
  proposedContent: string;
  proposedBy?: string;
  changes?: unknown[];
  originalContent?: string | null;
  expiresAt?: string;
  range?: [number, number];
  originalSnippet?: string;
  replacementText?: string;
  messageId?: string;
  threadId?: string;
}

/**
 * Composite (multi-op) proposal data — a GRAPH proposal.
 *
 * A SINGLE approvable proposal that, on approval, executes N operations
 * atomically. It expresses a small GRAPH: one or more new entities plus the
 * relations among them, validated by the user as ONE unit of work.
 *
 * References between operations use REFS, not pre-minted entity ids — entities
 * have no id until approval (see the deliberate "no draft entity" invariant).
 * A relation's `sourceRef`/`targetRef` is one of:
 *   - an op ref: the `ref` of a `create_entity` op in THIS proposal (e.g. "t1"),
 *   - the positional ref `$opN` (N = index of the create_entity op),
 *   - `PRIMARY_REF` ("$primary") — the FIRST create_entity op (back-compat),
 *   - a real, already-existing entity UUID (link new graph to existing data).
 * At approval, all entity ops are created first, building a ref→realId map; then
 * relations are created resolving each ref through that map (falling back to the
 * literal value, treated as a real entity id).
 *
 * Back-compat: the original shape (op[0] = primary create_entity, rest =
 * create_relation using $primary) is a strict subset and keeps working.
 *
 * Rides in proposals.data — no schema migration. Narrow with
 * isCompositeProposalData() in the approve flow BEFORE the single-op branches.
 */
export const PRIMARY_REF = "$primary" as const;

/** Positional ref for the Nth create_entity op (0-based), e.g. "$op0". */
export function opRef(index: number): string {
  return `$op${index}`;
}

export interface CompositeCreateEntityOp {
  op: "create_entity";
  /** Profile slug for the new entity (e.g. "question"). */
  profileSlug: string;
  /** Existing project to file the created entity into at materialization. */
  projectId?: string;
  /**
   * PLAN: the `ref` of a `create_project` op in this batch — the entity is
   * filed into that project once it materializes. Never together with
   * `projectId`.
   */
  projectRef?: string;
  /**
   * Pin this entity to a specific workspace at materialization (multi-home
   * import graphs). When set, materializeCompositeGraph passes it through to
   * entities.create as `targetWorkspaceId` and forces `workspaceScoped: true`.
   * Ops without it keep the caller's ambient workspaceScoped flag (proposal
   * approve path unchanged). entities.create validates membership.
   */
  targetWorkspaceId?: string;
  /**
   * The space a POD-WIDE record is filed FOR (`home_workspace_id`), passed to
   * entities.create as `homeWorkspaceId`. Never pins: the row still lands
   * pod-wide, and only when this op creates it (a linked existing entity keeps
   * its own home).
   */
  homeWorkspaceId?: string;
  title?: string;
  description?: string;
  properties?: Record<string, unknown>;
  /**
   * Long-form body. When set, the entity-create path materializes a LINKED
   * DOCUMENT (versioned, MinIO-stored) instead of inlining into properties.
   * Used by markdown/document import.
   */
  content?: string;
  /**
   * Make `content` the entity's body document whatever its length (the
   * long-form heuristic is skipped). Set by the import for a file's note, so a
   * short note is not left as a `content` property pod admin cannot show whole.
   */
  bodyAsDocument?: boolean;
  /**
   * Link to an EXISTING entity instead of creating one. When set, the writer
   * registers this op's ref → existingEntityId (so relations can target it) and
   * skips creation. Lets a graph mix new and pre-existing entities (capture's
   * "link don't create" path).
   */
  existingEntityId?: string;
  /**
   * Stable handle for THIS entity within the proposal, used by relation ops to
   * reference it (e.g. "t1"). Optional — the positional `$opN` ref always works.
   */
  ref?: string;
  /**
   * Role-profile facets (Kind + Facets) to attach to this entity once it
   * materializes. Additive — ops without `facets` behave exactly as before.
   * `contextRef` disambiguates repeated-role attaches and resolves through the
   * same ref→realId map as relation ops ($opN / op `ref` / $primary / a real
   * entity UUID).
   */
  facets?: Array<{
    profileSlug: string;
    status?: string;
    properties?: Record<string, unknown>;
    contextRef?: string;
    /**
     * When the role is ALREADY on the entity at an EARLIER status of its
     * lifecycle, move it forward to `status` through the facet door
     * (`entities.updateFacet` → `moveStatus`). A role already at or past
     * `status` keeps its stage — never moved backwards, never resurrected.
     * Absent ⇒ a re-attach leaves the existing role untouched (today's rule).
     */
    advanceExisting?: boolean;
  }>;
  /**
   * External records this entity mirrors (e.g. a connection sync's Google
   * event). Registered through the external-link door when the op materializes
   * — created OR linked — so an approved import already carries its provider
   * links, source-app `url` and the producing connection (`connectionId` =
   * `secrets` row id). Additive — ops without it behave exactly as before.
   */
  externalLinks?: Array<{
    provider: string;
    externalId: string;
    url?: string | null;
    connectionId?: string | null;
    /**
     * What the source wrote into this record, as digests the declared-record
     * refresh reads (`entity_external_links.sync_hash`): stamped on the link
     * when the approval creates it, so a later source change can tell the
     * source's own values from a person's edit.
     */
    syncHash?: string | null;
    /**
     * The universal codes this record carries (`same-as.ts`), as
     * identity-signal values: registered on the entity when the link is, so a
     * later record of the same kind holding one lands on it instead of making
     * another.
     */
    sameAs?: string[];
  }>;
}

export interface CompositeCreateRelationOp {
  op: "create_relation";
  /** Relation type slug (system type or workspace relation_def). */
  type: string;
  /** Source: an op ref ("t1"/"$op0"/PRIMARY_REF) or a real entity UUID. */
  sourceRef: string;
  /** Target: an op ref ("t1"/"$op0"/PRIMARY_REF) or a real entity UUID. */
  targetRef: string;
  metadata?: Record<string, unknown>;
}

/**
 * One activator of a plan's playbook, as the review card reads it: the facts
 * declared (`mode` with its default applied), and for a clock the rule it
 * compiles to (`playbookActivatorSentence`). `problem`: the activator does not
 * parse (the playbook step will be refused at apply).
 */
export interface ReviewPlaybookActivator {
  on: string;
  mode?: string;
  cron?: string;
  /** Absent on a clock: read in the playbook owner's zone. */
  timezone?: string;
  status?: string | string[];
  size?: string;
  /** The agent each run is handed to. */
  handToAgentId?: string;
  /** A `run_ended` link: the playbook whose run ending starts this one. */
  playbook?: string;
  sentence?: RuleSentenceValue;
  problem?: string;
}

/**
 * ── Rule Loop ops (NS1) ─────────────────────────────────────────────────────
 *
 * A user-stated RULE resolves into concrete objects filed as ONE governed
 * composite proposal. Its two halves are existing first-class objects:
 *   FACT      — an instruction `skills` row (what the agent should KNOW).
 *   BEHAVIOUR — an `automations` row (what RUNS when the world changes).
 * `create_rule` is the memory that links them (see the rule service in
 * packages/api/src/services/rules).
 *
 * All three use the SAME ref→realId mechanism the entity/relation ops use:
 * `ref` registers a handle, and `factRef`/`behaviourRefs` resolve through it
 * via `resolveCompositeRef` (an op ref in THIS batch, or a real UUID).
 */
export interface CompositeCreateSkillOp {
  op: "create_skill";
  /** Stable handle for this skill within the proposal (e.g. "fact1"). */
  ref: string;
  name: string;
  /**
   * The ref `synap_load_skill` resolves (e.g. "team/where-the-work-is"). A
   * teaching skill without one is authored but unreachable; the capture doors
   * require it (`skillAuthoringProblem`).
   */
  slug?: string | null;
  /** Instruction body (Markdown) — the FACT the agent reads while reasoning. */
  body: string;
  scope: "pod" | "user" | "workspace";
  /** NULL/absent = applies to every agent type. */
  agentTypes?: string[] | null;
}

export interface CompositeCreateAutomationOp {
  op: "create_automation";
  /** Stable handle for this automation within the proposal (e.g. "beh1"). */
  ref: string;
  name: string;
  description?: string;
  triggerType: "event" | "cron" | "webhook" | "manual";
  /**
   * Validated by the EXISTING flow validator
   * (services/automations/validate-flow.ts) before persisting. Typed `unknown`
   * because the validator — not this type — owns the shape.
   */
  flowDefinition: unknown;
  /**
   * The status asked for: true = active, false = draft, absent = none stated.
   * A person's approval of the batch keeps it (absent = active); with no
   * person's approval an agent's automation is born draft.
   */
  enabled?: boolean;
  /** The space it runs in: a `create_workspace` op of this batch, or an id. */
  workspaceRef?: string;
  workspaceId?: string;
  /**
   * The rest of the `automations.create` body, passed to the automation door
   * unchanged: `metadata` (its `dataContract` included; the door strips the
   * server-owned keys), `state`, and `triggerConfig` (the door's own place
   * for it; `flowDefinition.triggerConfig` is read when it is absent).
   */
  triggerConfig?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  state?: Record<string, unknown>;
}

export interface CompositeCreateRuleOp {
  op: "create_rule";
  /** Stable handle for this rule within the proposal. */
  ref: string;
  /** The user's stated rule, in their words. */
  intent: string;
  scope: { kind: "pod" | "workspace" | "user"; workspaceId?: string };
  /** Ref (or real id) of the FACT half — a `create_skill` op in this batch. */
  factRef?: string;
  /** Refs (or real ids) of the BEHAVIOUR halves — `create_automation` ops. */
  behaviourRefs?: string[];
}

/**
 * ── Process draft op (capture → process, 2026-10-08) ────────────────────────
 *
 * "Draft a process for this": a capture of a kind that has a lifecycle (a
 * select property whose slug names a status / stage) but no playbook built
 * for it files ONE draft playbook for that kind (`status: "draft"`), and a
 * plan files the playbooks of its domain. Materialized through the EXISTING
 * `playbooks.create` door — never a raw insert — born by the one rule
 * (`statusAtCreate`): a draft stays a draft; otherwise a person's approval
 * makes it active.
 *
 * Per-op RESILIENT (like the Rule Loop config ops): a draft that fails does
 * not discard the entities captured beside it.
 *
 * The op carries the WHOLE playbook definition, the body `playbooks.create`
 * takes (`playbookDefinitionSchema`, @synap/api
 * `schemas/playbook-definition.ts`): besides the fields named below, its
 * `stages`, `expectedOutputs`, `activators`, `criteria`, `params`,
 * `guidance`, `tools`, `runner`, `metadata` and the rest ride on the op and
 * reach the door unchanged; the plan lane checks them with that schema
 * before filing. They are not re-typed here: the one schema lives in
 * @synap/api, and a copy here is the cut-down list this replaced.
 */
export interface CompositeCreatePlaybookOp {
  op: "create_playbook";
  /** Stable handle for this playbook within the proposal (e.g. "pb1"). */
  ref: string;
  name: string;
  description?: string;
  /** Required by the playbook door; a one-line goal is enough for a draft. */
  goalTemplate: string;
  /**
   * The kind the process runs on, and the property that holds its lifecycle.
   * `profileSlug` may be left out when `subjectProfileRef` names the kind.
   * Absent (no `subjectProfileRef` either): a playbook on no subject, which
   * runs only on a schedule activator (a collector).
   */
  subjectProfile?: {
    profileSlug?: string;
    statusProperty?: string;
  } & Record<string, unknown>;
  /** A `define_kind` op of this batch: the process runs on the kind it defines. */
  subjectProfileRef?: string;
  /** The space it lives in: a `create_workspace` op of this batch, or an id. */
  workspaceRef?: string;
  workspaceId?: string;
  /**
   * `draft` keeps it off. Absent: a person's approval of the batch makes it
   * active; with no person's approval it is born draft.
   */
  status?: "draft" | "active";
}

/**
 * ── Domain ops (a plan builds a domain) ──────────────────────────────────────
 *
 * A space, the kinds it holds and their lifecycles, filed in the SAME plan as
 * the playbooks, automations, views and cells that use them, so the person
 * approves a whole domain once. Each applies through its existing door (the
 * template apply, the profile create, the lifecycle declaration) as the
 * approver, before every op that may name it. Per-op resilient: an op that
 * names one that failed is skipped, named.
 */
/** A relation type a plan declares in the space it makes. */
export interface CompositeWorkspaceRelationDef {
  /** `^[a-z][a-z0-9_]*$`, the `relation_defs` slug rule. */
  slug: string;
  displayName: string;
  /** The label read from the other end (stored as `uiHints.inverseLabel`). */
  inverseLabel?: string;
  description?: string;
  /** Default true; false for a symmetric type ("same idea as"). */
  isDirectional?: boolean;
}

export interface CompositeCreateWorkspaceOp {
  op: "create_workspace";
  ref: string;
  name: string;
  /** Stored on the space. */
  description?: string;
  /**
   * The space's own relation types, made with it and usable by `relations[]`
   * of the same plan.
   */
  relationDefs?: CompositeWorkspaceRelationDef[];
}

export interface CompositeDefineKindOp {
  op: "define_kind";
  ref: string;
  slug: string;
  displayName: string;
  description?: string;
  icon?: string;
  /** `pod`: its things are read in every space; `workspace`: in its home. */
  entityScope?: "pod" | "workspace";
  /** Field definitions, the `define_kind` door's contract (`{ slug, valueType, … }`). */
  fields?: Array<Record<string, unknown>>;
  /** Its home space: a `create_workspace` op of this batch, or an id. */
  workspaceRef?: string;
  workspaceId?: string;
}

export interface CompositeDeclareLifecycleOp {
  op: "declare_lifecycle";
  ref: string;
  /** The kind: a `define_kind` op of this batch, or an existing kind's id. */
  kindRef?: string;
  profileId?: string;
  /** The status field's slug (default `status`). */
  property?: string;
  /** Each `{ key, category, label?, … }`, the lifecycle door's contract. */
  options: Array<Record<string, unknown>>;
  initialStatus?: string;
}

/**
 * ── List op (import Build, 2026-10-12) ──────────────────────────────────────
 *
 * A saved LIST (a `views` row) filed in the SAME governed bundle as the things
 * it lists, so an import group lands as "the items + their list" in one review
 * and one undo. Materialized through the EXISTING `views.create` door — never a
 * raw insert — with the approver's authority.
 *
 * Scoping: `entityRefs` (in-batch `create_entity` refs or real entity ids)
 * become the view's FIXED set (`query.entityIds`). `containerRef` (the group's
 * container entity) is recorded on the view config as `membersOf`, so a later
 * "members of X" filter can make the list live without a migration.
 * `scopeProfileSlugs` names the kinds the list shows; absent, the materializer
 * derives them from the listed entities.
 *
 * Per-op RESILIENT (like the Rule Loop config ops): a list that fails never
 * discards the things captured beside it.
 */
export interface CompositeCreateViewOp {
  op: "create_view";
  /** Stable handle for this view within the proposal (e.g. "list1"). */
  ref: string;
  name: string;
  /**
   * A list type, or a playbook's UI view: `pipeline` (config `{profileSlug}`:
   * the kind's declared lifecycle as columns, refused by the views door for a
   * kind with none) or `bento` (config `{blocks}`, every widget from the
   * catalog). Both carry no member set.
   */
  viewType: CompositeViewType;
  /** Space the list lives in; absent ⇒ the bundle's space (or pod-wide). */
  workspaceId?: string;
  /** …or a `create_workspace` op of this batch. */
  workspaceRef?: string;
  /** Kinds the list shows (profile slugs). Absent ⇒ derived from `entityRefs`. */
  scopeProfileSlugs?: string[];
  /** The listed things: in-batch `create_entity` refs or existing entity ids. */
  entityRefs?: string[];
  /** The group's container (a `create_entity` ref or an existing id). */
  containerRef?: string;
  /** Render config overrides, validated by the views door. */
  config?: Record<string, unknown>;
  /**
   * A SAVED FILTER instead of a fixed set (an import's views, decision
   * 99b638b1): stored as `query.filters`, so the list grows with the next
   * import. Never together with `entityRefs`.
   */
  filters?: EntityFilter[];
  /**
   * PIN the view to a project (`views.projectId`): a `create_project` ref of
   * this batch or an existing project id. A view pinned to a project that did
   * not apply (unticked, failed) is not made.
   */
  projectRef?: string;
  projectId?: string;
  /**
   * The view's stable identity (`views.metadata.importKey`): a view the pod
   * already holds under this key in the same space is reused, never made
   * twice (a re-import finds the views its first run made).
   */
  stableKey?: string;
}

// The view types a `create_view` op may ask for live in the renderables
// catalog (the one source of view keys — tripwire renderable-lists-one-source).
export {
  COMPOSITE_VIEW_TYPES,
  type CompositeViewType,
} from "../renderables/views.js";

/**
 * ── UI ops (a playbook's UI, 2026-11-09) ────────────────────────────────────
 *
 * The UI an agent proposes for a playbook (`synap_propose_app_from_playbook`)
 * is pod-native pieces filed as ONE governed bundle: the kind's pipeline and a
 * bento (`create_view`), a GENERATED cell (`create_cell`) and where it shows
 * (`bind_renderer`). One review, one undo, nothing created unless approved.
 *
 * `create_cell` materializes through the ONE cell door (`defineCell`), which
 * runs the same mount and sandbox checks `synap_create_cell` runs; the source
 * the reviewer approves is the source stored. `bind_renderer` binds a cell to
 * ONE object's page (a playbook's or a view's `detail`), through the one
 * binding door (`setProfileRenderer`): a per-object binding, which never
 * writes a legacy store, so undo is a revoke of exactly the row it made.
 *
 * Both per-op RESILIENT: a cell that fails leaves the views beside it, and a
 * binding whose cell did not land is skipped, named.
 */
export interface CompositeCreateCellOp {
  op: "create_cell";
  /** Stable handle for this cell within the proposal (e.g. "board"). */
  ref: string;
  /** The cell's name; its key is derived from it (`generated:<slug>`). */
  name: string;
  /** The cell's whole source: an ES module, or an HTML page. */
  rendererSource: string;
  description?: string;
  /** Space the cell lives in; absent ⇒ pod-global. */
  workspaceId?: string;
  /** …or a `create_workspace` op of this batch. */
  workspaceRef?: string;
  /**
   * Its renderer slot kind (`CONTENT_KINDS` of `@synap/database`, e.g.
   * `entity-detail`), checked by the cell door. Absent ⇒ `widget`.
   */
  contentKind?: string;
}

/** The objects whose OWN page a `bind_renderer` op may give a renderer. */
export const BIND_RENDERER_TARGET_KINDS = ["playbook", "view"] as const;
export type BindRendererTargetKind =
  (typeof BIND_RENDERER_TARGET_KINDS)[number];

export interface CompositeBindRendererOp {
  op: "bind_renderer";
  /** Stable handle for this binding within the proposal (e.g. "board-on-playbook"). */
  ref: string;
  /**
   * The object whose page shows the cell: an existing playbook or view
   * (`id`), or a `create_playbook` / `create_view` op of this batch (`ref`).
   */
  target: { kind: BindRendererTargetKind; id?: string; ref?: string };
  /** Its slot: one object's page has only `detail`. */
  slot: "detail";
  /** `pod` = the object's own page everywhere; `workspace` = in one space. */
  scope: "pod" | "workspace";
  /** Required for `scope: "workspace"` (or its `workspaceRef`). */
  workspaceId?: string;
  workspaceRef?: string;
  /** The cell: a `create_cell` op in this batch… */
  cellRef?: string;
  /** …or an existing cell's key. Exactly one of the two. */
  cellKey?: string;
}

/**
 * ── Connected PLAN ops ──────────────────────────────────────────────────────
 *
 * A plan is the composite graph extended with the objects that are NOT
 * entities: focus sessions, documents, projects, and the session↔session edges
 * between them. An agent proposes the whole connected structure as ONE
 * reviewable unit, referencing not-yet-existing objects by `ref` exactly like
 * the entity/relation ops do. A batch carrying ANY of these ops applies
 * ALL-OR-NONE: every step is materialized, or every step already applied is
 * compensated through the one undo engine and the proposal is marked
 * `approval_failed` with per-step reasons (see `materializeCompositeGraph`).
 *
 * Ref kinds are enforced at propose time (and on every revision): a
 * `projectRef` must name a `create_project` op, a `subjectRef` a
 * `create_entity` op, a session ref a `create_session` op. Each `…Ref` has an
 * `…Id` twin for an object that already exists; never both.
 */
export interface CompositeCreateSessionOp {
  op: "create_session";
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
  /**
   * P4 (21 Nov 2026): a step that waits at birth (a `blocked_by` edge in this
   * plan, or a `plannedFor` to come) is born PLANNED (`forming`) unless
   * `startNow`; `stepBirthStatus` (`@synap-core/types/units`) decides.
   */
  startNow?: boolean;
  /** B5: when its window opens (a month, a day or an ISO date-time). */
  plannedFor?: string;
  /** B5: its deadline (same shapes). */
  dueBy?: string;
  /** The entity this session is about (a `create_entity` ref or a real id). */
  subjectRef?: string;
  subjectEntityId?: string;
  /** The project it belongs to (a `create_project` ref or a real id). */
  projectRef?: string;
  projectId?: string;
  /**
   * The goal it works toward: a `create_track` ref (created before every
   * session) or an existing goal id. Passed to the session door AT create,
   * like `start_session`'s `trackId`, which then implies the project.
   */
  trackRef?: string;
  trackId?: string;
  /** Declared deliverables — sanitized by the session door at apply time. */
  expectedOutputs?: Array<Record<string, unknown>>;
  /**
   * The session's acceptance criteria, PROPOSED by the plan for the person to
   * validate or rewrite. A plan is the architecture its author is committing
   * to, so it is exactly where "what would make this done" is known; carrying
   * them here saves the second `update_session` call the plan door exists to
   * remove. Shape only at this layer — the create door runs the real
   * `sessionCriteriaSchema`, so a malformed list is refused there rather than
   * reaching a person as a broken contract.
   */
  criteria?: Array<Record<string, unknown>>;
}

export interface CompositeCreateDocumentOp {
  op: "create_document";
  ref: string;
  title: string;
  /** Markdown body. */
  content: string;
  /** Attach as that entity's body (`entities.documentId`), as `synap_create_document({ entityId })` does. */
  entityRef?: string;
  entityId?: string;
  /** Record as that session's output (the session artifact ledger). */
  sessionRef?: string;
  sessionId?: string;
  /** The declared output slot of that session this document claims (as `synap_create_document`). */
  expectedLabel?: string;
  /**
   * Where an agent's document of a named session goes when the plan names no
   * space. Set by the pod at propose/revise time, shown on the card, and what
   * the approval applies.
   */
  home?: PlanDocumentHome;
}

/** The space a plan's document goes to; none = the person alone reads it. */
export interface PlanDocumentHome {
  workspaceId: string | null;
  /** The space's name, and whether everyone on the pod reads what it holds. */
  space?: string;
  openToPod?: boolean;
}

/** Where a plan's document goes and who reads it, as the reviewer sees it. */
export function planDocumentHomeLine(
  home: PlanDocumentHome | undefined
): string | null {
  if (!home) return null;
  if (!home.workspaceId || !home.space) return "Kept for you alone";
  return `${home.space}: everyone ${
    home.openToPod ? "on this pod" : "in that space"
  } can read it`;
}

/** The pod's evidence verdict on a `create_project` step, stamped at propose/revise time. */
export interface PlanProjectEvidence {
  /** In-plan entity refs + existing, caller-visible evidence entities. */
  counted: number;
  /** The pod's evidence count (`governance.project_evidence_min`, 5 by default). */
  minimum: number;
  /**
   * True when `counted < minimum`. NOT a refusal, in a plan or on a direct
   * `projects.create`: the step stays visible to the reviewer with this
   * marker, and an agent's create carrying it can never auto-apply.
   */
  belowAgentFloor: boolean;
}

export interface CompositeCreateProjectOp {
  op: "create_project";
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
  /** Server-stamped — any caller-supplied value is overwritten. */
  evidence?: PlanProjectEvidence;
  /**
   * An IMPORT's proposed project (a vault folder, decision 99b638b1): per-op
   * RESILIENT like the records beside it, never a plan. A reviewer may untick
   * it (a `reject` disposition on its `ref`); then, or when it does not
   * apply, its members are filed without it and its views are not made. A
   * project of the same name that already exists is reused, its subject
   * untouched. A batch whose only plan-kind ops are resilient projects is
   * not a plan (`isPlanOperation`).
   */
  resilient?: true;
  /**
   * Server-stamped on an import's project: the pod project of this name, which
   * approval REUSES. Readers say "reuse", never "create".
   */
  existingProjectId?: string;
}

/**
 * A GOAL in the plan (pathway plan 368179d7, P7). Materialized through THE
 * start-goal door (`startTrack`) as the applying person, before every session,
 * so a session's `trackRef` resolves at create. Shape only here: the door
 * parses `kpi` / `criteria` / `workKind` / `endState` exactly as `start_track`.
 */
export interface CompositeCreateTrackOp {
  op: "create_track";
  ref: string;
  name: string;
  /** A goal lives in a project: a `create_project` ref or a real id. */
  projectRef?: string;
  projectId?: string;
  /** A goal template, and the answers to its params: filled in at filing. */
  playbookId?: string;
  params?: Record<string, unknown>;
  /** Server-stamped with `playbookId`: the goal's id, which its checks name. */
  id?: string;
  /** Server-stamped with `playbookId`: the template as it was then. */
  goalOrigin?: Record<string, unknown>;
  uncertainty?: string;
  dropConditions?: string[];
  direction?: string;
  kpi?: Record<string, unknown>;
  criteria?: Array<Record<string, unknown>>;
  workKind?: string;
  endState?: string;
  /** The goal it serves (`goal --serves--> parent`): a track ref or a real id. */
  parentRef?: string;
  parentGoalId?: string;
  /** Goals it waits on (`goal --blocked_by--> goal`): track refs or real ids. */
  blockedByRefs?: string[];
  blockedByTrackIds?: string[];
}

/** The edges a plan may declare — both are session↔session `links` types. */
export const PLAN_LINK_TYPES = ["blocked_by", "spawned_from"] as const;
export type PlanLinkType = (typeof PLAN_LINK_TYPES)[number];

export interface CompositeCreateLinkOp {
  op: "create_link";
  /** `from --blocked_by--> to` (from waits on to) · `from --spawned_from--> to` (to is from's parent). */
  type: PlanLinkType;
  fromRef?: string;
  fromSessionId?: string;
  toRef?: string;
  toSessionId?: string;
  /**
   * `blocked_by` only — the step waits on a DECISION (an entity: a
   * `create_entity` ref or an existing id) or on a GOAL (a `create_track` ref
   * or an existing id): the cross-kind edge the dependency rule already reads
   * (`session --blocked_by--> entity | track`), written through THE governed
   * dependency door. Exactly one `to…` per link.
   */
  toEntityRef?: string;
  toEntityId?: string;
  toTrackRef?: string;
  toTrackId?: string;
  /**
   * An ARM (P5): with a decision target, the step waits on that ONE option of
   * it. Stamped as `links.metadata.option` through the same governed door,
   * which refuses an option the decision does not list.
   */
  option?: string;
}

/** What a step may wait on besides a session (`create_link` / `remove_link`). */
export type PlanBlockerKind = "session" | "entity" | "track";

/**
 * RE-PLAN: change an EXISTING step (pathway plan 368179d7, B3 for B7). Only
 * these fields, through THE session update door as the applying person (its
 * move rules decide a status change). Its blockers change with `create_link`
 * (from this session) and `remove_link`.
 */
export interface CompositeUpdateSessionOp {
  op: "update_session";
  ref: string;
  sessionId: string;
  patch: {
    title?: string | null;
    goal?: string;
    status?: "active" | "paused";
  };
}

/**
 * RE-PLAN: drop an EXISTING `blocked_by` edge from an existing step, through
 * the door that owns it (session → session: the session blocker door; a
 * decision or a goal: THE governed dependency door). An edge already gone is
 * a no-op, never a failure.
 */
export interface CompositeRemoveLinkOp {
  op: "remove_link";
  type: "blocked_by";
  fromSessionId: string;
  toSessionId?: string;
  toEntityId?: string;
  toTrackId?: string;
}

/**
 * ── UPDATE ops (Library rebuild, 2026-10-13) ────────────────────────────────
 *
 * A rebuild of a Library group proposes CHANGES to the Tools / Templates /
 * Rules / Lists it made before — never twins. Each op names ONE existing row
 * by id and a `patch` of the few fields a rebuild may rewrite. At apply time
 * the materializer reads the row's `before` for exactly the patched fields,
 * writes through the object's EXISTING update door, reads `after`, and stamps
 * `{ before, after }` so revert restores `before` — and refuses (skips, named)
 * a field somebody changed since, exactly like an undo of a creation.
 *
 * `ref` is required: it is the op's `byOp` key on the stamped record, which is
 * how the NEXT rebuild finds the row again (`materialized.byOp[ref]`). An
 * `update_entity` ref is also registered in the entity ref map, so relation
 * ops in the same batch may target it (`parent_of` from a reused container).
 *
 * Per-op RESILIENT, like the config creates: a failed update never discards
 * the new things filed beside it.
 */
export interface CompositeUpdateSkillOp {
  op: "update_skill";
  ref: string;
  skillId: string;
  patch: { name?: string; description?: string; body?: string };
}

export interface CompositeUpdateAutomationOp {
  op: "update_automation";
  ref: string;
  automationId: string;
  patch: { name?: string; description?: string };
}

export interface CompositeUpdateRuleOp {
  op: "update_rule";
  ref: string;
  ruleId: string;
  /** The rule in the person's words. Rewrites the rule row's text only. */
  patch: { intent: string };
}

export interface CompositeUpdatePlaybookOp {
  op: "update_playbook";
  ref: string;
  playbookId: string;
  patch: { name?: string; description?: string; goalTemplate?: string };
}

export interface CompositeUpdateViewOp {
  op: "update_view";
  ref: string;
  viewId: string;
  /** `config` keys are MERGED over the stored config (a `membersOf` survives). */
  patch: {
    name?: string;
    description?: string;
    config?: Record<string, unknown>;
  };
}

export interface CompositeUpdateEntityOp {
  op: "update_entity";
  ref: string;
  entityId: string;
  /** `properties` keys are merged by the entity door (absent keys untouched). */
  patch: {
    title?: string;
    description?: string;
    properties?: Record<string, unknown>;
    /**
     * A new text for the entity's BODY document, written as a new version of
     * that same document through the document door (one `replace_all`),
     * compare-and-set on `baseRevision` (the revision read when the change
     * was planned): a body edited since is refused, never overwritten. The
     * write is recorded so the proposal's undo puts the previous text back
     * while the body still holds this one. A re-import of a changed file
     * uses it (`import-stable-identity`).
     */
    body?: { content: string; baseRevision: number };
  };
}

/** The op kinds that CHANGE an existing row (never create one). */
export const UPDATE_OPERATION_KINDS = [
  "update_skill",
  "update_automation",
  "update_rule",
  "update_playbook",
  "update_view",
  "update_entity",
] as const;

export type CompositeUpdateOperation =
  | CompositeUpdateSkillOp
  | CompositeUpdateAutomationOp
  | CompositeUpdateRuleOp
  | CompositeUpdatePlaybookOp
  | CompositeUpdateViewOp
  | CompositeUpdateEntityOp;

/** The id an update op names, whatever its kind. */
export function updateOperationTargetId(op: CompositeUpdateOperation): string {
  switch (op.op) {
    case "update_skill":
      return op.skillId;
    case "update_automation":
      return op.automationId;
    case "update_rule":
      return op.ruleId;
    case "update_playbook":
      return op.playbookId;
    case "update_view":
      return op.viewId;
    case "update_entity":
      return op.entityId;
  }
}

export type CompositeProposalOperation =
  | CompositeCreateEntityOp
  | CompositeCreateRelationOp
  | CompositeCreateSkillOp
  | CompositeCreateAutomationOp
  | CompositeCreateRuleOp
  | CompositeCreatePlaybookOp
  | CompositeCreateWorkspaceOp
  | CompositeDefineKindOp
  | CompositeDeclareLifecycleOp
  | CompositeCreateViewOp
  | CompositeCreateSessionOp
  | CompositeCreateDocumentOp
  | CompositeCreateProjectOp
  | CompositeCreateLinkOp
  | CompositeCreateTrackOp
  | CompositeUpdateSessionOp
  | CompositeRemoveLinkOp
  | CompositeCreateCellOp
  | CompositeBindRendererOp
  // The update arms are listed one by one (not as `CompositeUpdateOperation`):
  // the gate-coverage tripwire reads each arm's `interface … { op: "…" }`.
  | CompositeUpdateSkillOp
  | CompositeUpdateAutomationOp
  | CompositeUpdateRuleOp
  | CompositeUpdatePlaybookOp
  | CompositeUpdateViewOp
  | CompositeUpdateEntityOp;

export function isUpdateOperation(
  op: CompositeProposalOperation
): op is CompositeUpdateOperation {
  return (UPDATE_OPERATION_KINDS as readonly string[]).includes(op.op);
}

/** The op kinds that build a domain: a person's review, never auto-applied. */
export const DOMAIN_OPERATION_KINDS = [
  "create_workspace",
  "define_kind",
  "declare_lifecycle",
] as const satisfies ReadonlyArray<CompositeProposalOperation["op"]>;

export function isDomainOperation(op: CompositeProposalOperation): boolean {
  return (DOMAIN_OPERATION_KINDS as readonly string[]).includes(op.op);
}

/** The op kinds that make a composite a PLAN (all-or-none on apply). */
export const PLAN_OPERATION_KINDS = [
  "create_session",
  "create_document",
  "create_project",
  "create_link",
  // A goal in a plan applies with it, all-or-none: a session filed in a goal
  // that did not land is not "mostly" the plan.
  "create_track",
  // Re-plan edits: a revision applies whole, like the plan it changes.
  "update_session",
  "remove_link",
] as const;

export type CompositePlanOperation =
  | CompositeCreateSessionOp
  | CompositeCreateDocumentOp
  | CompositeCreateProjectOp
  | CompositeCreateLinkOp
  | CompositeCreateTrackOp
  | CompositeUpdateSessionOp
  | CompositeRemoveLinkOp;

export function isPlanOperation(
  op: CompositeProposalOperation
): op is CompositePlanOperation {
  // An import's proposed project applies on its own (`resilient`).
  if (op.op === "create_project" && op.resilient === true) return false;
  return (PLAN_OPERATION_KINDS as readonly string[]).includes(op.op);
}

/**
 * The op kinds that set up something that ACTS ON ITS OWN once approved: a
 * skill an agent loads or runs, an automation that fires, a rule an agent
 * follows. Read by the page-only rule (`proposalPageOnlyReason`).
 */
export const ACTING_OPERATION_KINDS = [
  "create_skill",
  "create_automation",
  "create_rule",
  "update_skill",
  "update_automation",
  "update_rule",
] as const;

export function isActingOperation(op: CompositeProposalOperation): boolean {
  return (ACTING_OPERATION_KINDS as readonly string[]).includes(op.op);
}

/** True when the batch carries any plan op — it then applies all-or-none. */
export function isPlanBatch(operations: CompositeProposalOperation[]): boolean {
  return operations.some(isPlanOperation);
}

/**
 * ── ATOMICITY COVERAGE FLOOR ────────────────────────────────────────────────
 *
 * Every op kind is CLASSIFIED: it either makes a batch all-or-none (a PLAN op)
 * or it is deliberately per-op resilient. Adding an arm to
 * `CompositeProposalOperation` without deciding which it is **fails the build**.
 *
 * Why a type-level floor and not a test: the defect this prevents is "someone
 * adds an op kind and nobody decides its failure semantics", and a test can
 * only notice that after the fact. Here the omission cannot compile. Two
 * properties are load-bearing, per `.claude/rules/guards-and-tests.md`:
 *   1. the set is DERIVED from the op union, never a third hand-written list;
 *   2. every member is CLASSIFIED — "resilient, and here is why" is a decision
 *      recorded in the type system, not an accident nobody can date.
 *
 * The three Rule Loop ops are resilient BY DECISION, not by omission:
 * `materialize-composite-rule-loop.test.ts` pins "a failed op does not discard
 * the ops that already succeeded", and its header names per-op resilience as
 * part of the materializer's contract. A pack that needs them atomic gets that
 * by carrying a plan op (a session or project), which every real pack does.
 *
 * `create_entity` / `create_relation` are resilient for the same reason capture
 * has always been: one unreadable row in a 1600-row import must not discard the
 * other 1599.
 */
const _RESILIENT_OPERATION_KINDS = [
  "create_entity",
  "create_relation",
  "create_skill",
  "create_automation",
  "create_rule",
  // A draft process: a failed draft must not discard the capture beside it.
  "create_playbook",
  // A domain's space, kinds and lifecycles: an op naming one that failed is
  // skipped, named, like a binding whose cell did not land.
  ...DOMAIN_OPERATION_KINDS,
  // A list over the bundle's things: a failed list must not discard them.
  "create_view",
  // A playbook's UI: a cell that fails leaves the views beside it, and a
  // binding whose cell did not land is skipped, named.
  "create_cell",
  "bind_renderer",
  // A rebuild's changes to what it made before: a failed change must not
  // discard the new things filed beside it.
  ...UPDATE_OPERATION_KINDS,
] as const satisfies ReadonlyArray<CompositeProposalOperation["op"]>;

type _EveryOpKindClassified =
  Exclude<
    CompositeProposalOperation["op"],
    (typeof PLAN_OPERATION_KINDS)[number]
  > extends (typeof _RESILIENT_OPERATION_KINDS)[number]
    ? true
    : never;

/**
 * A new op kind that is neither a plan op nor declared resilient makes this
 * `never`, and the assignment below stops the build. Positive-controlled: add
 * an arm to the union without listing it and `tsc` fails here.
 */
const _everyOpKindClassified: _EveryOpKindClassified = true;
void _everyOpKindClassified;

/** Every composite op kind: the plan ops and the resilient ones, classified above. */
export const COMPOSITE_OPERATION_KINDS: ReadonlyArray<
  CompositeProposalOperation["op"]
> = [...PLAN_OPERATION_KINDS, ..._RESILIENT_OPERATION_KINDS];

export interface CompositeProposalData extends ProposalDataLifecycle {
  /**
   * Ordered list of operations. No op kind has to come first: the entity ops
   * that exist are addressed by `ref` / `$opN` (`PRIMARY_REF` still names the
   * FIRST create_entity op, wherever it sits), and a Rule Loop or plan batch
   * may carry no entity at all. Apply order is fixed by the materializer's
   * passes, never by array position.
   */
  operations: CompositeProposalOperation[];
  /** Optional provenance carried alongside the operations. */
  source?: string;
  sourceId?: string;
  reasoning?: string;
  summary?: string;
}

// ---------------------------------------------------------------------------
// Entity merge proposal (pod hygiene — near-duplicate → merge)
// ---------------------------------------------------------------------------

/**
 * How the detector (or a human) decided these two entities are the same
 * real-world subject. Surfaced in the review UI and audit trail.
 */
export type EntityMergeMethod =
  "strong_signal" | "exact_title" | "embedding" | "manual";

/** Property-level plan: fill empty winner fields from loser; list conflicts. */
export interface EntityMergePropertyPlan {
  /** Property keys the merge will copy from loser → winner (winner was empty). */
  filled: string[];
  /**
   * Keys where both sides have a non-empty value. W0 never silent-overwrites —
   * winner keeps its value; conflicts are listed for the reviewer.
   */
  conflicts: Array<{
    key: string;
    winnerValue: unknown;
    loserValue: unknown;
  }>;
}

/**
 * Snapshot of an entity's identity fields + properties at proposal-create /
 * pre-merge time. Captured so approve/revert can show a durable before state
 * and full unmerge can restore projection fields without a live lookup.
 */
export interface EntityMergeSnapshot {
  title?: string | null;
  preview?: string | null;
  description?: string | null;
  profileSlug?: string | null;
  documentId?: string | null;
  properties?: Record<string, unknown>;
  systemData?: Record<string, unknown>;
}

/**
 * Entity-merge proposal data — pod hygiene near-duplicate → merge.
 *
 * ALWAYS proposal-gated (`entity.merge` is in DESTRUCTIVE_ACTIONS; never in
 * DEFAULT_AUTO_APPROVE). On approve the executor (separate PR) runs
 * EntityMergeService.merge and stamps `materialized.merge` for unmerge.
 *
 * Rides in `proposals.data` — no schema migration. Narrow with
 * isEntityMergeProposalData() in the approve flow BEFORE other branches.
 */
export interface EntityMergeProposalData extends ProposalDataLifecycle {
  winnerId: string;
  loserId: string;
  confidence: number;
  method: EntityMergeMethod;
  /** Signal types/values that matched (e.g. "email:a@b.com"). */
  signalsMatched?: string[];
  reasoning?: string;
  summary?: string;
  /**
   * Entity owner userId — used by canReviewProposal (isOwner) so the data
   * owner can approve their hygiene proposals. Also the userId mergeEntities
   * runs as after admin review.
   */
  sourceId?: string;
  /** Display titles resolved at proposal-create time (review UI). */
  winnerTitle?: string;
  loserTitle?: string;
  propertyPlan?: EntityMergePropertyPlan;
  /** Winner state BEFORE merge (for review + unmerge). */
  previousWinnerSnapshot?: EntityMergeSnapshot;
  /** Loser state BEFORE soft-delete (for unmerge). */
  previousLoserSnapshot?: EntityMergeSnapshot;
}

/**
 * Record of what a proposal MATERIALIZED on approval.
 *
 * Stamped onto `proposals.data.materialized` by the approve flow so a later
 * `revert` can compute the exact inverse without a schema change. This is the
 * canonical "what did approval produce" record:
 *   - inline entity-create + composite-create mint FRESH ids (≠ proposal.targetId)
 *     so the created ids would otherwise be unrecoverable from the row alone;
 *   - relation/document ids created as a side effect are captured here too.
 * Branches whose materialized id is deterministic from the row (generic
 * `.validated` create/update where subjectId is known, document create where
 * documentId === targetId) do not strictly need this, but populate it when cheap.
 */
export interface ProposalMaterializedRecord {
  /** Entity ids CREATED by approval (revert → soft/hard delete each). */
  entityIds?: string[];
  /** Relation ids CREATED by approval (revert → delete each). */
  relationIds?: string[];
  /** Document ids CREATED by approval (revert → delete each). */
  documentIds?: string[];
  /**
   * Config rows CREATED by the run: skills, automations, rules (`skills`
   * rows), DRAFT playbooks, views, and cells (`widget_definitions`; a cell the
   * door updated instead was never the run's and is not listed).
   */
  skillIds?: string[];
  automationIds?: string[];
  ruleIds?: string[];
  playbookIds?: string[];
  viewIds?: string[];
  cellIds?: string[];
  /** Connected plan: focus sessions and projects created by the run. */
  sessionIds?: string[];
  projectIds?: string[];
  /** A domain: spaces and kinds created by the run (an undo keeps them). */
  workspaceIds?: string[];
  profileIds?: string[];
  /** Entities a merge into a PRE-EXISTING entity changed. */
  propertyDiffs?: Array<{ entityId: string }>;
  /** Config rows an `update_*` op changed (`kind`: skill, automation, playbook, view, focus_session…). */
  rowPatches?: Array<{ kind: string; id: string }>;
  /** The same rows keyed by the op that produced them; `linked` = an existing entity the op linked. */
  byOp?: Record<string, { op: string; entityId?: string; linked?: boolean }>;
  /**
   * An item pack (cleanup pack v3): what each item's handler recorded when it
   * applied, keyed by item ref, read back by that item's own undo
   * (`proposals.revertItem`). Opaque here: its shape is the handler's.
   */
  byItem?: Record<string, unknown>;
  /**
   * Entity-merge materialization (pod hygiene). Stamped by the entity.merge
   * approve executor so revert can full-unmerge: reverse signals/relations/
   * links, restore facets, restore winner projection, undelete the loser.
   *
   * Full unmerge requires invertibility fields (`rewiredRelations` with prior
   * endpoints, `previousWinnerSnapshot` on proposal data). Legacy stamps that
   * only have `loserId` fall back to soft-undelete of the loser only.
   */
  merge?: {
    winnerId: string;
    loserId: string;
    movedSignalIds?: string[];
    movedExternalLinkIds?: string[];
    movedFacetIds?: string[];
    /** Facet ids created/attached on winner during merge (soft-detached on unmerge). */
    winnerFacetIds?: string[];
    /**
     * Relations re-pointed loser → winner with prior endpoints for reverse.
     * Preferred over legacy bare `rewiredRelationIds`.
     */
    rewiredRelations?: Array<{
      id: string;
      previousSourceEntityId: string | null;
      previousTargetEntityId: string | null;
    }>;
    /** @deprecated Prefer `rewiredRelations` (carries prior endpoints). */
    rewiredRelationIds?: string[];
    /** message_links rows re-pointed loser → winner. */
    rewiredMessageLinkIds?: string[];
    /** Polymorphic links re-pointed loser → winner. */
    rewiredLinkIds?: string[];
    documentMoved?: boolean;
    /**
     * Relations dropped as self-loop/dedupe during merge — irreversible;
     * recorded for audit only (cannot resurrect on unmerge).
     */
    deletedRelationIds?: string[];
  };
}

/**
 * Per-item reviewer decision on ONE graph item of a composite proposal
 * (Phase 2, per-item accept/edit/reject). Keyed in
 * `ProposalDataLifecycle.dispositions` by the item's ref — an entity's
 * `entities[].ref` ($opN / op `ref`) or a relation's `$relN` ordinal. Persisted
 * verbatim by `approve` so the partial-apply decision is durable and each
 * reasoned reject feeds the flywheel item-scoped. Rides in `proposals.data` —
 * NO migration, NO new status enum (the row stays whole-`approved`).
 */
export interface ProposalItemDisposition {
  status: "accept" | "reject" | "edit";
  /**
   * `accepted` ("keep it as it is") is item-only: see
   * PROPOSAL_ITEM_REJECTION_REASONS. `not_confirmed`: filed off by the
   * producer (`PROPOSAL_ITEM_FILED_OFF`).
   */
  reasonCode?: ProposalItemRejectionReasonCode | typeof PROPOSAL_ITEM_FILED_OFF;
  reason?: string;
  /** Edited entity fields for an `edit`-status entity item. */
  edits?: Record<string, unknown>;
}

/**
 * Lifecycle fields every stored-proposal variant may carry. Stamped onto the
 * `proposals.data` JSONB after approval / revert (no schema change). Shared base
 * so each variant — request-shaped, document-content, composite — accepts them
 * without tripping object-literal excess-property checks at write sites.
 */
export interface ProposalDataLifecycle {
  /** Set by approve — what this proposal produced (drives revert). */
  materialized?: ProposalMaterializedRecord;
  /**
   * Set by approve on a COMPOSITE proposal when the reviewer applied it
   * per-item (Phase 2). Keyed by item ref. Absent ⇒ the whole proposal was
   * applied (apply-all). Only the APPLIED ops appear in `materialized`.
   */
  dispositions?: Record<string, ProposalItemDisposition>;
  /** Set by revert — who/when/why the proposal's effect was undone. */
  revertedBy?: string;
  revertedAt?: string;
  revertReason?: string;
}

/**
 * How many items of a composite proposal the reviewer DENIED — read straight
 * off the persisted `proposals.data.dispositions` map (written incrementally by
 * `proposals.rejectItem` and stamped whole by `approve`). Defensive over
 * `unknown` so every reader — the API scorecard AND the trust ladder's earned
 * streak — shares ONE definition of "partial".
 *
 * WHY this exists: partial approval ships as per-item dispositions, but the row
 * still stores plain `"approved"` (no new status enum, no migration). Any trust
 * counter keying on `status` alone therefore scores "approved 1 of 30" exactly
 * like "approved 30 of 30". A reader that cares about endorsement must ask this
 * question too.
 */
export function countRejectedDispositions(data: unknown): number {
  if (!data || typeof data !== "object") return 0;
  const dispositions = (data as { dispositions?: unknown }).dispositions;
  if (!dispositions || typeof dispositions !== "object") return 0;
  let rejected = 0;
  for (const value of Object.values(dispositions as Record<string, unknown>)) {
    if (
      value &&
      typeof value === "object" &&
      (value as { status?: unknown }).status === "reject" &&
      // Filed off by the producer: nobody denied it.
      (value as { reasonCode?: unknown }).reasonCode !== PROPOSAL_ITEM_FILED_OFF
    ) {
      rejected += 1;
    }
  }
  return rejected;
}

/**
 * True when a proposal was applied PARTIALLY — at least one item was denied
 * while the row itself resolved as `approved`. Not a status: the caller must
 * still check the status; this only answers "was the package gutted?".
 */
export function isPartiallyApprovedData(data: unknown): boolean {
  return countRejectedDispositions(data) > 0;
}

/**
 * A revision is a HUMAN CORRECTION only when no agent made it: the entry
 * names an acting agent when an agent key revised it on a human's behalf
 * (`computeRevisedEnvelope`), and some doors record the agent itself as `by`
 * (`subjectAgentId`, when scoring one agent). An unattributed entry
 * (`by: null`) claims no actor and is not counted. LIMIT: entries written
 * before the acting agent was recorded carry only the human owner in `by` and
 * still count — history cannot be re-split.
 *
 * THE one rule — the agent scorecard, the prompt-version quality report and
 * the trust ladder's earned streak all read it.
 */
export function isHumanRevision(
  rev: unknown,
  subjectAgentId?: string
): boolean {
  const r = rev as { by?: string | null; actingAgentUserId?: string | null };
  return !r.actingAgentUserId && !!r.by && r.by !== subjectAgentId;
}

/**
 * Union of all shapes stored in proposals.data.
 * Use isRequestShapedProposalData() / isEntityMergeProposalData() to narrow
 * in the approve flow.
 */
export type StoredProposalData =
  | RequestShapedProposalData
  | DocumentContentProposalData
  | CompositeProposalData
  | EntityMergeProposalData;

/**
 * Type guard: true when proposal.data is request-shaped (event flow).
 * Use for the branch that emits *.validated.
 */
export function isRequestShapedProposalData(
  data: StoredProposalData | null | undefined
): data is RequestShapedProposalData {
  if (data == null || typeof data !== "object") return false;
  const d = data as unknown as Record<string, unknown>;
  return (
    typeof d.targetType === "string" &&
    typeof d.changeType === "string" &&
    typeof d.requestId === "string"
  );
}

/**
 * Type guard: true when proposal.data has proposedContent (document content flow).
 * Use for the branch that applies content directly.
 */
export function isDocumentContentProposalData(
  data: StoredProposalData | null | undefined
): data is DocumentContentProposalData {
  if (data == null || typeof data !== "object") return false;
  return (
    typeof (data as DocumentContentProposalData).proposedContent === "string"
  );
}

/**
 * Type guard: true when proposal.data is a composite (multi-op) proposal.
 * Use for the branch that executes N operations atomically on approval.
 *
 * Validates the minimal contract: a non-empty `operations` array whose first
 * op is a `create_entity`. Intentionally strict so that a malformed payload
 * falls through to the existing single-op paths rather than being mis-executed.
 */
export function isCompositeProposalData(
  data: StoredProposalData | null | undefined
): data is CompositeProposalData {
  if (data == null || typeof data !== "object") return false;
  const ops = (data as CompositeProposalData).operations;
  if (!Array.isArray(ops) || ops.length === 0) return false;
  // Every op must carry a recognized discriminant. The FIRST op no longer has
  // to be a create_entity: a Rule Loop proposal (skill + automation + rule)
  // legitimately creates no entity at all. The recognized-discriminant check
  // below is what keeps a random payload from falling into this branch.
  const first = ops[0] as CompositeProposalOperation | undefined;
  if (!first || typeof first !== "object") return false;
  return ops.every(
    (o) =>
      o != null &&
      typeof o === "object" &&
      COMPOSITE_OPERATION_KINDS.includes(o.op)
  );
}

/**
 * Type guard: true when proposal.data is an entity-merge proposal
 * (winner/loser + confidence + method). Use for the branch that calls
 * EntityMergeService.merge on approval.
 *
 * Strict enough that a random payload with two entity ids won't match —
 * requires winnerId, loserId, numeric confidence, and a known method string.
 */
export function isEntityMergeProposalData(
  data: StoredProposalData | null | undefined | unknown
): data is EntityMergeProposalData {
  if (data == null || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  if (typeof d.winnerId !== "string" || !d.winnerId) return false;
  if (typeof d.loserId !== "string" || !d.loserId) return false;
  if (typeof d.confidence !== "number" || Number.isNaN(d.confidence))
    return false;
  const method = d.method;
  return (
    method === "strong_signal" ||
    method === "exact_title" ||
    method === "embedding" ||
    method === "manual"
  );
}

// ---------------------------------------------------------------------------
// Composite (graph) approve helpers — pure ref-resolution, no DB
// ---------------------------------------------------------------------------

/**
 * Register every reference handle that should point at a just-created entity.
 *
 * Given the index of a create_entity op (in operations[]), its optional `ref`,
 * the real id it materialized to, and whether it is the FIRST entity created,
 * mutate `map` with all the handles a relation op may use to reach it:
 *   - positional `$opN` (always)
 *   - the op's own `ref` (if set)
 *   - `PRIMARY_REF` (only for the first entity, for back-compat)
 *
 * Pure and DB-free so the approve loop's resolution logic is unit-testable.
 */
export function registerEntityRef(
  map: Record<string, string>,
  opIndex: number,
  ref: string | undefined,
  realId: string,
  isFirstEntity: boolean
): void {
  map[`$op${opIndex}`] = realId;
  if (ref) map[ref] = realId;
  if (isFirstEntity) map[PRIMARY_REF] = realId;
}

/**
 * Resolve a relation op ref to a real entity id: an in-proposal ref ($opN /
 * op `ref` / $primary) maps through `map`; any other literal is treated as an
 * already-existing entity UUID and returned as-is.
 *
 * HARDENING: an unknown ref that is NOT a valid UUID is a programming/typo error
 * (e.g. a relation pointing at "$op9" that never got created). Previously such a
 * ref silently passed through as a literal entity id, producing a relation to a
 * bogus UUID-shaped string (or a malformed id) instead of failing. We now throw
 * so the mistake surfaces loudly. Real UUIDs still pass (treated as pre-existing
 * entities — the relation create validates them against the workspace).
 */
export function resolveCompositeRef(
  map: Record<string, string>,
  ref: string
): string {
  const mapped = map[ref];
  if (mapped !== undefined) return mapped;
  if (isLikelyUUID(ref)) return ref;
  throw new Error(
    `resolveCompositeRef: unknown reference "${ref}" — not an in-proposal op ref and not a valid entity UUID`
  );
}

// ---------------------------------------------------------------------------
// Enriched proposal (returned by proposals.list with pre-formed request)
// ---------------------------------------------------------------------------

/**
 * A proposal DB row enriched with a reconstructed `request` field.
 * Returned by `proposals.list` so the frontend doesn't need to reconstruct it.
 *
 * Re-exported by frontend as `UniversalProposal` for backwards compat.
 */
import type { Proposal } from "./row.js";

export interface ProposalWithRequest extends Proposal {
  request: UpdateRequest;
}

/**
 * The nesting contract for a stored `proposals.data` envelope — the SSOT.
 *
 * Stored proposal data is an ENVELOPE `{ requestId, source, targetType,
 * changeType, data: INNER, reasoning }`. For "nested-reader" targets (entity /
 * facet / property_def / view / skill / automation / playbook / project /
 * focus_session, and every other write filed through `checkPermissionOrPropose`,
 * `document/create` included) the executor reads the edited fields from the
 * NESTED inner (`proposal.data.data.*`). For "flat" targets (a document patch
 * suggestion, composite `{operations}`, capability.*, provider.action,
 * workspace/*) the fields live at the envelope top level and there is no inner
 * `data` object.
 *
 * `buildRequestFromProposal` (below) and the shared revise core
 * (`mergeProposalRevision`) both branch on this ONE predicate so a revise patch
 * always lands in the same slot the approve executors read.
 */
export function isNestedEnvelope(data: unknown): boolean {
  return (
    data != null &&
    typeof data === "object" &&
    typeof (data as Record<string, unknown>).data === "object" &&
    (data as Record<string, unknown>).data !== null
  );
}

/**
 * Build an UpdateRequest from a raw proposal row's JSONB `data` column.
 * Used server-side in proposals.list and available as a shared utility.
 */
export function buildRequestFromProposal(row: Proposal): UpdateRequest {
  const raw = row.data as Record<string, unknown> | null;
  const source = normalizeProposalSource(raw?.source);
  const sourceId =
    (typeof raw?.sourceId === "string" ? raw.sourceId : "") ||
    row.agentUserId ||
    row.createdBy ||
    "";
  // The ONE verb reading — a flat receipt (`entity.create`, no `changeType`)
  // used to default to "update" here, so every receipt read "Update".
  const changeType = resolveProposalAction(row) as UpdateRequest["changeType"];
  const data = isNestedEnvelope(raw)
    ? (raw!.data as UpdateRequest["data"])
    : raw && typeof raw === "object"
      ? (raw as UpdateRequest["data"])
      : undefined;

  return {
    requestId: (typeof raw?.requestId === "string" && raw.requestId) || row.id,
    source,
    sourceId,
    workspaceId: row.workspaceId,
    // The row's: what an approval runs. The payload's only for a row that
    // was read without it.
    targetType: (row.targetType ??
      raw?.targetType) as UpdateRequest["targetType"],
    targetId:
      (typeof raw?.targetId === "string" && raw.targetId) || row.targetId,
    changeType,
    // A step's request says what each answer reopens, derived from the move
    // it stores: never a sentence somebody could edit apart from it.
    targetName: gateNameSays(
      raw,
      typeof raw?.targetName === "string" ? raw.targetName : undefined
    ),
    data,
    reasoning: gateReasonSays(
      raw,
      typeof raw?.reasoning === "string" ? raw.reasoning : undefined
    ),
    summary:
      (typeof raw?._summary === "string" && raw._summary) ||
      (typeof raw?.summary === "string" && raw.summary) ||
      undefined,
    correlationId:
      typeof raw?.correlationId === "string" ? raw.correlationId : undefined,
    requestedEventId:
      typeof raw?.requestedEventId === "string"
        ? raw.requestedEventId
        : undefined,
    validatedEventId:
      typeof raw?.validatedEventId === "string"
        ? raw.validatedEventId
        : undefined,
    completedEventId:
      typeof raw?.completedEventId === "string"
        ? raw.completedEventId
        : undefined,
  };
}

/**
 * Any value → a member of {@link PROPOSAL_SOURCES}. A value from another
 * vocabulary (an import format like `markdown`, an unknown string, nothing)
 * becomes `"user"`: the human who filed or approved it is the actor.
 */
export function normalizeProposalSource(source: unknown): ProposalSource {
  return typeof source === "string" &&
    (PROPOSAL_SOURCES as readonly string[]).includes(source) &&
    source !== "user"
    ? (source as ProposalSource)
    : "user";
}

// Display utilities (pure, browser-safe)
// (isLikelyUUID is re-exported above, next to its import for resolveCompositeRef.)
export {
  resolveAuthorName,
  resolveTargetName,
  buildFallbackTitle,
} from "./proposal-utils.js";
