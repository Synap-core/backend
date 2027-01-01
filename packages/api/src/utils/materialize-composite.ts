/**
 * Materialize a composite (graph) proposal's operations: create N entities, then
 * the M relations among them, resolving each relation ref → real entity id.
 *
 * Single source of truth shared by:
 *   - proposals.approve (composite branch) — human-approved graph
 *   - /import/apply — user-initiated direct import (their own data, no proposal)
 *
 * Pass 1 creates every create_entity op (canonical entity-create path → full
 * side-effects incl. linked documents when op.content is set), building a
 * ref→realId map. Pass 2 creates relations, resolving sourceRef/targetRef
 * ($opN / op `ref` / $primary / real UUID). Relation failures are logged but
 * never discard the created entities.
 */

import type { RefusedProperty } from "../services/capture-agent/refused-properties.js";
import { TRPCError } from "@trpc/server";
import {
  isPlanBatch,
  isPlanOperation,
  isUpdateOperation,
  updateOperationTargetId,
  normalizeProposalSource,
  opRef,
  PRIMARY_REF,
  registerEntityRef,
  resolveCompositeRef,
  type CompositeCreateEntityOp,
  type CompositeProposalOperation,
  type CompositeUpdateOperation,
  type CompositeWorkspaceRelationDef,
  type CompositeViewType,
  type PlanBlockerKind,
  type PlanDocumentHome,
} from "@synap-core/types/proposals";
import {
  planCrossKindEdges,
  planPlaybookDefinition,
  planSessionEdges,
  sessionOpsRootFirst,
  trackOpsRootFirst,
  type PlanSessionEdge,
} from "../services/capture-agent/capture-plan.js";
import type { PlaybookDefinition } from "../schemas/playbook-definition.js";
import { createLogger } from "@synap-core/core";
// RELATION_SLUGS is the single source of truth in @synap/database (owned by the
// governed entity materializer). Imported here so this composite path and the
// materializer's invariant-1 guard can never drift apart.
import { RELATION_SLUGS } from "@synap/database";
import type { EntityPropertyDiff } from "./entity-property-diff.js";
import {
  applyIdentityResolution,
  entityIdentityPorts,
  type IdentityReceipt,
  type IdentityResolutionInput,
} from "../routers/proposals/executors/identity-resolution.js";
import {
  classifyThrownFailure,
  safeFailureSentence,
} from "../routers/proposals/failure-classification.js";
import {
  heldRecordOf,
  type EntityMatchGuard,
  withEntityMatchGuard,
} from "./entity-match-guard.js";
import { readWeakDedupWire, rethrowIfWeakDedup } from "./weak-dedup-wire.js";
import { isImportSourceProvider } from "../import/import-stable-identity.js";
import type { DocumentEditRecord } from "../services/document-patch/document-edit-undo.js";
import type { EntityFilter } from "@synap-core/types/views";
import {
  advanceExistingFacet,
  type AdvanceableFacet,
} from "./facet-advance.js";

const logger = createLogger({ module: "materialize-composite" });

/**
 * Create relations from ref-based ops against a ref→realId map. The ONE
 * relation-creation loop, shared by the composite orchestrator and by
 * capture's executeWithSchema (which keeps its own upsert entity phase). Each
 * relation is resolved + created independently: a missing ref or a failed
 * create is reported via `onError` and skipped, never aborting the batch.
 */
export async function createRelationsFromRefs(
  relationOps: Array<{ sourceRef: string; targetRef: string; type: string }>,
  refToRealId: Record<string, string>,
  relationCaller: RelationCreateCaller,
  opts?: {
    /** Validate/normalize the relation type (e.g. slug fallback). */
    resolveRelationType?: (type: string) => string;
    /**
     * Called for every relation op that failed to resolve/create. Carries the
     * RAW requested sourceRef/targetRef (not the resolved entity ids — those
     * may not exist if resolution itself is what failed) so a caller can name
     * exactly which requested edge was dropped, not just count it.
     */
    onError?: (
      err: unknown,
      type: string,
      refs: { sourceRef: string; targetRef: string }
    ) => void;
    /**
     * Relation-retry idempotency (U1): true if this (source, target, type) edge
     * already exists for the tenant → skip re-creating it. Entities are keyed
     * via external-links; relations dedup by DB existence. Only passed when
     * idempotency is active.
     */
    relationExists?: (
      sourceEntityId: string,
      targetEntityId: string,
      type: string
    ) => Promise<boolean>;
    /**
     * An existing edge's id when the SAME proposal created it (a crash before
     * the record was stamped). Such an edge is recorded as this run's creation
     * instead of vanishing from the retry's result.
     */
    ownedRelationId?: (
      sourceEntityId: string,
      targetEntityId: string,
      type: string
    ) => Promise<string | null>;
    /**
     * Called once per relation op, after it settled: `created` (a new edge),
     * `linked` (the edge was already there), `failed` (reported through
     * `onError`), `skipped` (a self-relation, dropped). What a background
     * approval counts its progress from.
     */
    onSettled?: (
      outcome: MaterializeOpOutcome,
      why?: "held"
    ) => void | Promise<void>;
    /** True for an edge that must not be written (an end a rule holds): it settles `skipped`. */
    skipEdge?: (sourceEntityId: string, targetEntityId: string) => boolean;
  }
): Promise<MaterializeRelationResult[]> {
  const relations: MaterializeRelationResult[] = [];
  for (const op of relationOps) {
    let outcome: MaterializeOpOutcome = "skipped";
    let why: "held" | undefined;
    try {
      const sourceEntityId = resolveCompositeRef(refToRealId, op.sourceRef);
      const targetEntityId = resolveCompositeRef(refToRealId, op.targetRef);
      if (sourceEntityId === targetEntityId) continue; // no self-relations
      if (opts?.skipEdge?.(sourceEntityId, targetEntityId)) {
        why = "held";
        continue;
      }
      const type = opts?.resolveRelationType
        ? opts.resolveRelationType(op.type)
        : op.type;
      // Retry-safe: an identical edge already in the graph (a retry, or a
      // duplicate op within this proposal) is skipped, not re-created.
      if (
        opts?.relationExists &&
        (await opts.relationExists(sourceEntityId, targetEntityId, type))
      ) {
        const ownRelationId = await opts.ownedRelationId?.(
          sourceEntityId,
          targetEntityId,
          type
        );
        if (ownRelationId) {
          relations.push({
            sourceEntityId,
            targetEntityId,
            type,
            requested: {
              sourceRef: op.sourceRef,
              targetRef: op.targetRef,
              type: op.type,
            },
            relationId: ownRelationId,
          });
        }
        outcome = "linked";
        continue;
      }
      // A door that can answer "proposed" must never be counted as "linked".
      // `relations.create` returns `{ status: "proposed" }` rather than
      // throwing when the governance ladder routes the write to a proposal —
      // so an ignored return value would report N edges linked while creating
      // ZERO and queueing N new proposals. The approval path suppresses that
      // re-gate at its source (see the `governanceProposalId` carve-out in
      // `relations.create`); this is the defence in depth for every other
      // caller of the shared materializer.
      const created = await relationCaller.create({
        sourceEntityId,
        targetEntityId,
        type,
      });
      if ((created as { status?: string } | undefined)?.status === "proposed") {
        throw new Error(
          `relation ${type} was routed to a proposal instead of being created; ` +
            `it was NOT linked. This path materializes an already-approved ` +
            `proposal and must not re-enter the governance membrane.`
        );
      }
      // The created row's id is what makes the edge undoable. `exists` means
      // the door found an edge that was already there — somebody else's, so
      // it is reported but never recorded as this run's creation.
      const createdId = (created as { id?: unknown } | undefined)?.id;
      const preExisting =
        (created as { status?: string } | undefined)?.status === "exists";
      // `blocks` / `depends_on` land as THE dependency edge (a `links` row):
      // its id is a LINK id, recorded as such so undo deletes the right row.
      const storedAsLink =
        (created as { storedAs?: string } | undefined)?.storedAs === "link";
      const hasId = typeof createdId === "string" && createdId.length > 0;
      relations.push({
        sourceEntityId,
        targetEntityId,
        type,
        requested: {
          sourceRef: op.sourceRef,
          targetRef: op.targetRef,
          type: op.type,
        },
        ...(hasId && !storedAsLink ? { relationId: createdId } : {}),
        ...(hasId && storedAsLink ? { linkId: createdId } : {}),
        ...(preExisting ? { preExisting: true as const } : {}),
      });
      outcome = preExisting ? "linked" : "created";
    } catch (err) {
      outcome = "failed";
      opts?.onError?.(err, op.type, {
        sourceRef: op.sourceRef,
        targetRef: op.targetRef,
      });
    } finally {
      await opts?.onSettled?.(outcome, why);
    }
  }
  return relations;
}

/** How one operation settled — what progress counts. */
export type MaterializeOpOutcome = "created" | "linked" | "failed" | "skipped";

/**
 * How far a materialize has got. `done` of `total` operations have settled
 * (`total` = every operation handed in). Records and their connections are
 * counted one by one as they land; the few config / plan / update operations
 * settle together when the materialize returns (phase `finishing`), so `done`
 * reaches `total` exactly once, at the end.
 */
export interface MaterializeProgress {
  phase: "entities" | "relations" | "finishing";
  done: number;
  total: number;
  /** New rows this run created (records and connections). */
  created: number;
  /** Operations resolved onto rows that already existed. */
  linked: number;
  /** Operations that did not land. */
  failed: number;
}

/**
 * A record an approval left out on purpose: the reviewer chose "use existing
 * records" for every twin, and the same-name gate found SEVERAL existing
 * records, so linking one would be a guess. Connections to it do not land
 * (they are reported in `relationsFailed`).
 */
export interface MaterializeSkippedTwin {
  ref: string;
  title: string | null;
  existingIds: string[];
}

/** One relation op that was submitted but never created — the honest detail
 * behind a `created < submitted` gap on a materialize receipt. */
export interface MaterializeRelationFailure {
  sourceRef: string;
  targetRef: string;
  type: string;
  reason: string;
}

function errorReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Why an op did not apply, as a person may read it. A thrown error goes through
 * the ONE classifier (its text may quote SQL); a string is a sentence written
 * here.
 */
function shownReason(err: unknown): string {
  return typeof err === "string"
    ? err
    : safeFailureSentence(err, classifyThrownFailure(err));
}

export interface MaterializeEntityResult {
  /** Op's stable ref (e.g. capture tempId), if it had one. */
  ref?: string;
  /** Index of the create_entity op in operations[]. */
  opIndex: number;
  /** Real entity id (created or linked-to). */
  entityId: string;
  profileSlug: string;
  /** True when this op linked an existing entity (existingEntityId) vs created. */
  linked: boolean;
  /**
   * Per-op target workspace from the create_entity op (multi-home import
   * graphs). Absent when the op did not pin a workspace.
   */
  workspaceId?: string | null;
  /**
   * Per-op project from the create_entity op (already filed via entities.create
   * → linkEntityToProject). stampProjectMembership skips entities that carry
   * this so it doesn't re-link; falls back to the orchestrator project lens
   * for entities without a per-op project.
   */
  projectId?: string | null;
  /**
   * Set by callers that DOWNGRADE a failed create to a note fallback — carries
   * the originally requested profileSlug. Additive; absent on the happy path.
   */
  degradedFrom?: string;
  /**
   * Set by callers that SALVAGE a validation failure by retrying the same
   * profile without the refused properties. Additive; absent on the happy path.
   */
  propertiesDropped?: true;
  /** Which ones, as they were sent, and why (`refused-properties.ts`). */
  refusedProperties?: RefusedProperty[];
  /**
   * Set when this op carried long-form `content` (a note body) that was NOT
   * applied because the create resolved to an EXISTING entity via strong-signal
   * dedup (entities.create enriches properties on a merge, but never overwrites
   * the matched entity's document). Surfaced (mirrors the facets 'dropped'
   * pattern) so the caller can flag the discarded body instead of losing it
   * silently. Additive; absent on the happy path.
   */
  contentDropped?: true;
  /**
   * Body document created TOGETHER with this entity (op.content routed to a
   * linked document). Absent when the entity was linked, or had no body.
   */
  documentId?: string;
  /**
   * What a strong-identity merge wrote onto the PRE-EXISTING entity this op
   * resolved to, with the values it replaced — so revert can restore them
   * without deleting an entity the run never created. Only on a merge.
   */
  propertyDiff?: EntityPropertyDiff;
  /**
   * Linked ONLY because a retry's idempotency key found a row the SAME proposal
   * created (lineage checked) — a crash between create and stamp. The row is
   * this run's creation, not a pre-existing entity. Never set on a dedup or
   * `existingEntityId` link.
   */
  linkedByRetry?: true;
  /**
   * Set when this create op ran an approve-time identity resolution.
   * `ref` is the disposition key (`op.ref` or `$opN`), not a second policy.
   */
  identity?: IdentityReceipt & { ref: string };
}

export interface MaterializeRelationResult {
  sourceEntityId: string;
  targetEntityId: string;
  /** Actual relation type used (post type-resolution/fallback). */
  type: string;
  /** The op as submitted (refs, pre-resolution type) — its identity in a record. */
  requested?: { sourceRef: string; targetRef: string; type: string };
  /** Id of the relation row, when the door returned one. */
  relationId?: string;
  /**
   * Id of the `links` row instead, when the requested relation slug is the
   * dependency edge under another name (`blocks` / `depends_on` → links
   * `blocked_by`). Exactly one of `relationId` / `linkId` is set.
   */
  linkId?: string;
  /** The door found this edge already in the graph — not created by this run. */
  preExisting?: true;
}

/** One facet this run attached (a role on an entity). */
export interface MaterializeFacetResult {
  /** The create_entity op that declared the facet. */
  opIndex: number;
  ref?: string;
  entityId: string;
  facetId: string;
  profileSlug: string;
}

/** Per-op result for a `create_skill` op (the FACT half of a rule). */
export interface MaterializeSkillResult {
  ref: string;
  opIndex: number;
  skillId: string;
}

/** Per-op result for a `create_automation` op (the BEHAVIOUR half of a rule). */
export interface MaterializeAutomationResult {
  ref: string;
  opIndex: number;
  automationId: string;
  /** What the op ASKED for (`enabled: true`). */
  enabledRequested: boolean;
}

/** Per-op result for a `create_rule` op. */
export interface MaterializeRuleResult {
  ref: string;
  opIndex: number;
  ruleId: string;
  factSkillId?: string;
  automationIds: string[];
}

/** Per-op result for a `create_playbook` op. */
export interface MaterializePlaybookResult {
  ref: string;
  opIndex: number;
  playbookId: string;
  /** What the door wrote: the caller decides from the op and the approval. */
  status: "draft" | "active";
}

/** Per-op result for a `create_workspace` op (a domain's space). */
export interface MaterializeWorkspaceResult {
  ref: string;
  opIndex: number;
  workspaceId: string;
  /** The template apply reused a space a retry of this approval made. */
  linked: boolean;
}

/** Per-op result for a `define_kind` op. */
export interface MaterializeKindResult {
  ref: string;
  opIndex: number;
  profileId: string;
  /** The stored slug: what a playbook or a view of this batch names. */
  slug: string;
  /** The kind a retry of this approval already made. */
  linked: boolean;
}

/** Per-op result for a `declare_lifecycle` op. */
export interface MaterializeLifecycleResult {
  ref: string;
  opIndex: number;
  profileId: string;
  propertyDefId: string;
}

/** Per-op result for a `create_view` op (a List over the bundle's things). */
export interface MaterializeViewResult {
  ref: string;
  opIndex: number;
  viewId: string;
  /** The fixed member set the view was created with (resolved ids). */
  entityIds: string[];
  /** The group container recorded on the view config, when there was one. */
  containerEntityId?: string;
}

/** Per-op result for a `create_cell` op (a playbook's generated cell). */
export interface MaterializeCellResult {
  ref: string;
  opIndex: number;
  /** The `widget_definitions` row the cell door wrote. */
  cellId: string;
  /** The cell's key, what a binding names (`generated:<slug>`). */
  typeKey: string;
  workspaceId: string | null;
  /**
   * True when this run CREATED the row. False when the door updated a cell of
   * the same key that was already there: that row is not this run's to undo.
   */
  created: boolean;
}

/** Per-op result for a `bind_renderer` op (a cell on one object's page). */
export interface MaterializeRendererResult {
  ref: string;
  opIndex: number;
  /** The `renderer_bindings` row this run wrote — what undo revokes. */
  bindingId: string;
  targetKind: "playbook" | "view";
  targetId: string;
  slot: "detail";
  scope: "pod" | "workspace";
  cellKey: string;
}

/**
 * Per-op result for an `update_*` op (a Library rebuild's change). `before`
 * and `after` hold ONLY the fields the op patched, read right around the
 * write — what revert restores, compare-and-set against `after`. For
 * `update_entity` they are the entity's undo snapshot (title / preview /
 * properties), turned into the ONE entity diff shape by the record builder.
 */
export interface MaterializeUpdateResult {
  ref: string;
  opIndex: number;
  op: CompositeUpdateOperation["op"];
  targetId: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /** An `update_entity` that rewrote the body (`patch.body`): its undo record. */
  documentEdit?: DocumentEditRecord;
}

/** Per-op result for a `create_project` op (connected plan). */
export interface MaterializeProjectResult {
  ref: string;
  opIndex: number;
  projectId: string;
  /** The project door reused an existing project of the same name — not this run's row. */
  linked: boolean;
  /** Subject the run bound to the project, when the step named one. */
  subjectEntityId?: string;
}

/** Per-op result for a `create_session` op (connected plan). */
export interface MaterializeSessionResult {
  ref: string;
  opIndex: number;
  sessionId: string;
  /**
   * True when the create door REUSED an open session of the same goal and
   * scope (`status: "deduped"`) — not this run's row, never compensated.
   */
  linked?: boolean;
}

/** One session↔session edge a plan applied. */
export interface MaterializeLinkResult {
  opIndex: number;
  type: "blocked_by" | "spawned_from";
  fromSessionId: string;
  toSessionId: string;
  /** As declared (a ref or a real id per side) — the edge's identity in a record. */
  requested: { from: string; to: string };
  linkId?: string;
  /** The edge was already in the graph — not created by this run. */
  preExisting?: true;
}

/** Per-op result for a `create_track` op (connected plan). */
export interface MaterializeTrackResult {
  ref: string;
  opIndex: number;
  trackId: string;
  /** The start door handed back a LIVE goal of the same name — not this run's row. */
  linked?: boolean;
  /** The goal→goal `blocked_by` edges this run wrote for it (`links` ids). */
  blockerLinkIds?: string[];
}

/** One step → decision / goal `blocked_by` edge a plan applied. */
export interface MaterializeCrossLinkResult {
  opIndex: number;
  fromSessionId: string;
  toKind: "entity" | "track";
  toId: string;
  /** As declared (a ref or a real id per side) — the edge's identity in a record. */
  requested: { from: string; to: string };
  linkId?: string;
  /** The edge was already in the graph — not created by this run. */
  preExisting?: true;
}

/** One existing step a re-plan changed (`update_session`), before and after. */
export interface MaterializeSessionUpdateResult {
  ref: string;
  opIndex: number;
  sessionId: string;
  before: { title: string | null; goal: string; status: string };
  after: { title: string | null; goal: string; status: string };
}

/** One existing `blocked_by` edge a re-plan dropped (`remove_link`). */
export interface MaterializeLinkRemovalResult {
  opIndex: number;
  fromSessionId: string;
  toKind: PlanBlockerKind;
  toId: string;
  /** False when the edge was already gone (a no-op, nothing to restore). */
  removed: boolean;
}

/**
 * How an op ended when no result row of its own says it: a relation (its row
 * carries no index), or an op that was left out without stopping the run,
 * with the reason. `buildMaterializedRecord` turns it into the receipt.
 */
export interface MaterializeOpNote {
  opIndex: number;
  outcome: MaterializeOpOutcome;
  /** SAFE to show (`shownReason`), never a thrown message. */
  reason?: string;
}

/** Per-op result for a `create_document` op (connected plan). */
export interface MaterializeDocumentResult {
  ref: string;
  opIndex: number;
  documentId: string;
  attachedEntityId?: string;
  recordedOnSessionId?: string;
}

/** One plan step that did not apply — the per-step reason on `approval_failed`. */
export interface PlanStepFailure {
  opIndex: number;
  ref?: string;
  op: CompositeProposalOperation["op"];
  reason: string;
}

/** What compensation did with the steps that HAD applied before the failure. */
export interface PlanCompensationReport {
  /** Rows retired, by kind. */
  undone: Record<string, string[]>;
  /** Rows compensation left in place, and why — never silently kept. */
  notCompensated: Array<{ kind: string; id: string; reason: string }>;
}

/**
 * A plan did not apply as a whole. Everything it had applied was handed to
 * the compensator; `steps` names every failed step, `compensation` what was
 * undone and what could not be.
 */
export class CompositePlanApplyError extends Error {
  readonly steps: PlanStepFailure[];
  readonly compensation: PlanCompensationReport;
  constructor(steps: PlanStepFailure[], compensation: PlanCompensationReport) {
    const lines = steps.map(
      (s) =>
        `• ${s.op}${s.ref ? ` "${s.ref}"` : ""} (#${s.opIndex}): ${s.reason}`
    );
    const left = compensation.notCompensated.length;
    super(
      `The plan did not apply — ${steps.length} step${steps.length === 1 ? "" : "s"} failed, so every step that had applied was rolled back:\n${lines.join("\n")}` +
        (left > 0
          ? `\n${left} row${left === 1 ? "" : "s"} could not be rolled back: ${compensation.notCompensated
              .map((n) => `${n.kind} ${n.id} (${n.reason})`)
              .join("; ")}`
          : "")
    );
    this.name = "CompositePlanApplyError";
    this.steps = steps;
    this.compensation = compensation;
  }
}

export interface MaterializeResult {
  /**
   * The ops this call was given: every `opIndex` below refers to it. Always
   * set by the materializer; absent on a result built by hand, whose record
   * then carries no receipt.
   */
  operations?: CompositeProposalOperation[];
  /** How the ops ended that no row below accounts for. */
  opNotes?: MaterializeOpNote[];
  /** Count of entities CREATED (excludes linked existing entities). */
  created: number;
  /** Count of relations created. */
  linked: number;
  primaryId: string;
  refToRealId: Record<string, string>;
  /** Per-entity detail (order matches create_entity ops) for response building. */
  entities: MaterializeEntityResult[];
  /** Per-relation detail for response building. */
  relations: MaterializeRelationResult[];
  /**
   * Relation ops that were SUBMITTED but never created (bad ref, DB failure,
   * etc). `relations.length + relationsFailed.length` is the submitted count —
   * this is what makes the gap between "submitted" and "created" honest and
   * nameable instead of a swallowed `logger.warn`. Empty on the happy path.
   */
  relationsFailed: MaterializeRelationFailure[];
  /** Records left out under `identityResolutionForTwins` (several twins). */
  entitiesSkipped?: MaterializeSkippedTwin[];
  /**
   * Facets the attach door reported `attached`. The door answers `attached`
   * for a re-attach of an existing live facet too, so this is "attached by the
   * call", not proof of creation — revert re-checks each row's lineage.
   */
  facets: MaterializeFacetResult[];
  /** Rule Loop (NS1): skills created by `create_skill` ops. Empty by default. */
  skills: MaterializeSkillResult[];
  /** Rule Loop (NS1): automations created by `create_automation` ops. */
  automations: MaterializeAutomationResult[];
  /** Rule Loop (NS1): rules created by `create_rule` ops. */
  rules: MaterializeRuleResult[];
  /** Processes created by `create_playbook` ops. Empty by default. */
  playbooks: MaterializePlaybookResult[];
  /** A domain: spaces, kinds and lifecycles its ops made. Absent when none. */
  workspaces?: MaterializeWorkspaceResult[];
  kinds?: MaterializeKindResult[];
  lifecycles?: MaterializeLifecycleResult[];
  /** Lists created by `create_view` ops. Empty by default. */
  views: MaterializeViewResult[];
  /** Cells defined by `create_cell` ops (a playbook's UI). */
  cells?: MaterializeCellResult[];
  /** Bindings written by `bind_renderer` ops (a playbook's UI). */
  renderers?: MaterializeRendererResult[];
  /** Rows CHANGED by `update_*` ops (a Library rebuild). Empty by default. */
  updates: MaterializeUpdateResult[];
  /** Connected plan: projects, sessions, session edges, documents. Empty otherwise. */
  projects: MaterializeProjectResult[];
  sessions: MaterializeSessionResult[];
  links: MaterializeLinkResult[];
  documents: MaterializeDocumentResult[];
  /** Goals (`create_track`) a plan started. */
  tracks?: MaterializeTrackResult[];
  /** Step → decision / goal edges, and a re-plan's edits. */
  crossLinks?: MaterializeCrossLinkResult[];
  sessionUpdates?: MaterializeSessionUpdateResult[];
  linkRemovals?: MaterializeLinkRemovalResult[];
}

/**
 * Caller shapes — structurally satisfied by the tRPC entitiesRouter /
 * relationsRouter createCaller(...) objects. Typed loosely (the tRPC caller's
 * `create` carries a much wider inferred input than we use) so this util can be
 * shared without re-deriving the router's exact procedure types.
 */

export type EntityCreateCaller = {
  create: (input: any) => Promise<any>;
  /** Present on the approve caller. Required only when a resolution verb updates. */
  get?: (input: {
    id: string;
  }) => Promise<{ entity?: Record<string, unknown> | null } | null>;
  update?: (input: any) => Promise<any>;
};

export type RelationCreateCaller = { create: (input: any) => Promise<any> };

/**
 * Rule Loop callers (NS1). Each routes to its EXISTING canonical door — the
 * skills service, the automations create path (which runs the ONE flow
 * validator), and the rule service — wired by the approve/import orchestrator
 * with the APPROVER's identity. Absent ⇒ the corresponding ops are logged and
 * skipped, exactly like `facetCaller` (additive: every existing caller that
 * passes neither behaves byte-identically to today).
 */
export type SkillCreateCaller = {
  create: (input: {
    name: string;
    slug?: string | null;
    body: string;
    scope: "pod" | "user" | "workspace";
    agentTypes?: string[] | null;
  }) => Promise<{ id: string }>;
};

export type AutomationCreateCaller = {
  create: (input: {
    name: string;
    description?: string;
    triggerType: "event" | "cron" | "webhook" | "manual";
    flowDefinition: unknown;
    /**
     * The status asked for: true = active, false = draft, absent = none
     * stated. The door decides (`automationStatusAtCreate`): a person's
     * approval of the batch activates it.
     */
    enabled?: boolean;
    /** Its space; absent = the batch's. */
    workspaceId?: string;
    /**
     * The rest of the `automations.create` body, as the op wrote it:
     * `triggerConfig` (absent: the caller reads
     * `flowDefinition.triggerConfig`), `metadata` (its `dataContract`),
     * `state`.
     */
    triggerConfig?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    state?: Record<string, unknown>;
  }) => Promise<{ id: string }>;
};

export type RuleCreateCaller = {
  create: (input: {
    intent: string;
    scope: { kind: "pod" | "workspace" | "user"; workspaceId?: string };
    factSkillId?: string;
    automationIds: string[];
  }) => Promise<{ id: string }>;
};

/**
 * A process (`create_playbook`). Routes to the EXISTING `playbooks.create`
 * door (wired by `buildRuleLoopCallers`), which decides its status: the op's
 * `draft` keeps it off; otherwise a person's approval makes it active.
 *
 * The input is the playbook DEFINITION the op carries, whole
 * (`planPlaybookDefinition`: stages, expectedOutputs, activators, criteria,
 * params, guidance, tools, runner, metadata…), with its subject's kind
 * resolved; the door parses it with its own schema.
 */
export type PlaybookCreateCaller = {
  create: (
    input: Partial<Omit<PlaybookDefinition, "status" | "subjectProfile">> & {
      name: string;
      goalTemplate: string;
      /** Absent: a playbook on no subject (it runs on a schedule). */
      subjectProfile?: {
        profileSlug?: string;
        statusProperty?: string;
      } & Record<string, unknown>;
      /** The status asked for; absent = none stated. */
      status?: "draft" | "active";
      /** Its space; absent = the batch's. */
      workspaceId?: string;
    }
  ) => Promise<{ id: string; status: "draft" | "active" }>;
};

/**
 * A domain's space (`create_workspace`), its kinds (`define_kind`) and their
 * lifecycles (`declare_lifecycle`), each through its existing door as the
 * approver (wired by `buildRuleLoopCallers`). A row a retry of the same
 * approval already made comes back `linked`.
 */
export type WorkspaceCreateCaller = {
  create: (input: {
    ref: string;
    name: string;
    description?: string;
    relationDefs?: CompositeWorkspaceRelationDef[];
  }) => Promise<{ id: string; linked: boolean }>;
};

export type KindDefineCaller = {
  define: (input: {
    ref: string;
    slug: string;
    displayName: string;
    description?: string;
    icon?: string;
    entityScope?: "pod" | "workspace";
    fields: Array<Record<string, unknown>>;
    /** Its home; absent = the batch's. */
    workspaceId?: string;
  }) => Promise<{ id: string; slug: string; linked: boolean }>;
};

export type LifecycleDeclareCaller = {
  declare: (input: {
    profileId: string;
    property?: string;
    options: Array<Record<string, unknown>>;
    initialStatus?: string;
  }) => Promise<{ propertyDefId: string }>;
};

/**
 * A List (`create_view`). Routes to the EXISTING `views.create` door (wired by
 * `buildRuleLoopCallers`). Refs are already resolved to real ids here.
 */
export type ViewCreateCaller = {
  create: (input: {
    name: string;
    viewType: CompositeViewType;
    workspaceId?: string;
    scopeProfileSlugs?: string[];
    /** The fixed member set (real entity ids). */
    entityIds: string[];
    /** The group container (real entity id), recorded on the view config. */
    containerEntityId?: string;
    config?: Record<string, unknown>;
    /** A saved filter (`query.filters`) instead of a fixed set. */
    filters?: EntityFilter[];
    /** Pin to a project (`views.projectId`). */
    projectId?: string;
    /** Reuse the view held under this key in the same space, else stamp it. */
    stableKey?: string;
  }) => Promise<{ id: string; linked?: boolean }>;
};

/**
 * A generated cell (`create_cell`). Routes to the ONE cell door (`defineCell`,
 * wired by `buildRuleLoopCallers`), which runs the mount and sandbox checks
 * again on the source the reviewer approved.
 */
export type CellDefineCaller = {
  define: (input: {
    name: string;
    rendererSource: string;
    description?: string;
    workspaceId: string | null;
    contentKind?: string;
  }) => Promise<{
    id: string;
    typeKey: string;
    workspaceId: string | null;
    created: boolean;
  }>;
};

/**
 * A cell bound to one object's page (`bind_renderer`). Routes to the ONE
 * binding door (`setProfileRenderer`, wired by `buildRuleLoopCallers`) and
 * answers the row it wrote. It REFUSES a slot that is already bound: approval
 * never replaces a page somebody chose after the proposal was filed.
 */
export type RendererBindCaller = {
  bind: (input: {
    targetKind: "playbook" | "view";
    targetId: string;
    slot: "detail";
    scope: "pod" | "workspace";
    workspaceId: string | null;
    cellKey: string;
  }) => Promise<{ bindingId: string }>;
};

/**
 * The `update_*` ops (a Library rebuild). ONE caller for the six kinds, wired
 * by `buildRuleLoopCallers`: each kind routes to its object's EXISTING update
 * door with the approver's authority. It reads the patched fields right
 * before and right after the write and returns both, so the record can undo
 * exactly this write — and nothing a later edit wrote over it.
 */
export type CompositeUpdateCaller = {
  apply: (op: CompositeUpdateOperation) => Promise<{
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    /** An `update_entity` that rewrote the body: what it changed, for undo. */
    documentEdit?: DocumentEditRecord;
  }>;
};

/**
 * Structurally satisfied by the tRPC entitiesRouter caller — reuses its
 * `attachFacet` procedure (same governance ctx as `entityCaller`, so a
 * human-approved proposal attaches directly rather than re-proposing).
 */
export type FacetAttachCaller = {
  attachFacet: (input: any) => Promise<any>;
  /**
   * The facet update door — used only by `facets[].advanceExisting` to move a
   * role found at an earlier stage forward (`utils/facet-advance.ts`).
   */
  updateFacet?: (input: any) => Promise<any>;
};

/**
 * Connected-plan callers. Each routes to the EXISTING door for its object —
 * `createFocusSession`, the `projects.create` / `projects.update` router, the
 * session edge producers (`addSessionBlocker` / `recordSessionSpawn`), the
 * document door — built by ONE factory (`utils/plan-callers.ts`). Every call
 * THROWS on anything but a clean apply: inside a plan a skipped step is a
 * failed plan, never a warning.
 *
 * `compensate` is the undo half: it receives everything that DID apply and
 * retires it through the one undo engine (`revertProposalCreations`). A batch
 * with a plan op and no `planCallers` is refused before anything is written.
 */
export interface PlanCallers {
  projectCaller: {
    create: (input: {
      name: string;
      description?: string;
      /** Existing records the plan named as its evidence (provenance). */
      evidenceEntityIds?: string[];
    }) => Promise<{ id: string; linked: boolean }>;
    setSubject: (input: {
      projectId: string;
      subjectEntityId: string;
    }) => Promise<void>;
  };
  sessionCaller: {
    create: (input: {
      title: string | null;
      goal: string;
      subjectEntityId: string | null;
      projectId: string | null;
      expectedOutputs: Array<Record<string, unknown>>;
      /**
       * The session's acceptance criteria, PROPOSED by the plan's author for
       * the person to validate or rewrite. A plan is the architecture an agent
       * is committing to, so it is the moment it knows what "done" means —
       * carrying them here saves the second `update_session` round-trip the
       * plan door exists to remove.
       */
      criteria: Array<Record<string, unknown>>;
      /**
       * The step's parent when it already exists at this point: an existing
       * session (`parentSessionId`) or one this plan created earlier (P1 runs
       * parents first). Passed AT create, like a direct `start_session`, so the
       * child is born with what the door derives from its parent (project,
       * goal, space). P2 still writes the `spawned_from` edge, idempotently.
       */
      parentSessionId?: string | null;
      /**
       * P4 / B5: the step's birth and time. `awaitsBlockers` = this plan links
       * a `blocked_by` FROM it in P2 (after every session exists), so the
       * door births it planned as a start that names its blockers would be.
       */
      startNow?: boolean;
      awaitsBlockers?: boolean;
      plannedFor?: string | null;
      dueBy?: string | null;
      /** The goal it works toward (an existing id, or one this plan started). */
      trackId?: string | null;
      /** `linked` = the door reused an existing open session (never compensated). */
    }) => Promise<{ id: string; linked?: boolean }>;
    /**
     * A re-plan's change to an EXISTING step through THE session update door,
     * as the applying person. Returns the patched fields before and after.
     */
    update: (input: {
      sessionId: string;
      patch: {
        title?: string | null;
        goal?: string;
        status?: "active" | "paused";
      };
    }) => Promise<{
      before: MaterializeSessionUpdateResult["before"];
      after: MaterializeSessionUpdateResult["after"];
    }>;
  };
  /**
   * A goal through THE start-goal door (`startTrack`), as the plan's owner,
   * then its goal→goal `blocked_by` edges through THE governed dependency door.
   */
  trackCaller: {
    create: (input: {
      name: string;
      projectId: string;
      direction?: string;
      kpi?: Record<string, unknown>;
      criteria?: Array<Record<string, unknown>>;
      workKind?: string;
      endState?: string;
      /** The goal it serves, when it already exists (in-plan parents first). */
      parentGoalId?: string;
      /** From a template: its id, its answers and the template as filed. */
      id?: string;
      params?: Record<string, unknown>;
      goalOrigin?: Record<string, unknown>;
      uncertainty?: string;
      dropConditions?: string[];
    }) => Promise<{ id: string; linked: boolean }>;
    addBlockers: (input: {
      trackId: string;
      blockerTrackIds: string[];
    }) => Promise<{ linkIds: string[] }>;
  };
  linkCaller: {
    create: (input: {
      type: "blocked_by" | "spawned_from";
      fromSessionId: string;
      toSessionId: string;
    }) => Promise<{ linkId: string | null; preExisting: boolean }>;
    /** A step waits on a decision or a goal: THE governed dependency door. */
    createCrossKind: (input: {
      fromSessionId: string;
      toKind: "entity" | "track";
      toId: string;
      /** A decision's option: the step waits on that arm only. */
      option?: string;
    }) => Promise<{ linkId: string | null; preExisting: boolean }>;
    /** Drop an existing `blocked_by` edge through the door that owns it. */
    remove: (input: {
      fromSessionId: string;
      toKind: PlanBlockerKind;
      toId: string;
    }) => Promise<{ removed: boolean }>;
  };
  documentCaller: {
    create: (input: {
      title: string;
      content: string;
      entityId: string | null;
      sessionId: string | null;
      expectedLabel: string | null;
      /** Where the card said it goes and who reads it; null = the plan's own space. */
      home: PlanDocumentHome | null;
    }) => Promise<{ id: string }>;
  };
  compensate: (applied: MaterializeResult) => Promise<PlanCompensationReport>;
}

export interface MaterializeOptions {
  /**
   * Progress, for an approval applied in the background
   * (`services/proposals/approval-runs.ts`). Awaited after every record and
   * every connection settles, so the caller decides how often it writes —
   * throttle inside the callback, never by skipping calls. Absent ⇒ nothing
   * is counted, byte-identical to before.
   */
  onProgress?: (progress: MaterializeProgress) => void | Promise<void>;
  /**
   * Pin every created entity to the caller's active workspace, OVERRIDING any
   * profile pod-default `entityScope`. Imports set this so their data is
   * isolated to the target workspace (and is later purgeable on workspace
   * deletion). Interactive proposal approval leaves it false so pod-default
   * profiles keep their global graph.
   */
  workspaceScoped?: boolean;
  /**
   * Resolve/validate a relation type before creating it (e.g. fall back to a
   * generic type when a slug isn't a valid workspace relation_def). Defaults to
   * pass-through. Capture injects a workspace-aware validator here so the one
   * relation loop serves both the governed (router) and direct-write paths.
   */
  resolveRelationType?: (type: string) => string;
  /**
   * Source tag stamped on each created entity (governance/audit provenance).
   * Defaults to "system" (proposal-approve / import). Capture may pass its own.
   */
  source?: string;
  /**
   * Operation-keyed idempotency (U1). When present, each created entity is keyed
   * in an external-link store by `${namespace}:${op.ref}` where `namespace` is a
   * CLIENT-STABLE id (import proposalId / capture idempotencyKey). Before
   * creating an op with a `ref`, we `lookup(provider, externalId)`: a hit LINKS
   * the existing entity (retry-safe — no duplicate); a miss creates then
   * `register`s the key. Distinct ops have distinct `op.ref` → distinct keys →
   * both create (two same-named notes stay separate). Absent → behavior is
   * byte-identical to today (no idempotency).
   */
  idempotency?: {
    namespace: string;
    provider: string;
    lookup: (provider: string, externalId: string) => Promise<string | null>;
    register: (
      entityId: string,
      provider: string,
      externalId: string,
      /** Source-app url + producing connection for an op's declared `externalLinks`. */
      link?: {
        url?: string | null;
        connectionId?: string | null;
        syncHash?: string | null;
        sameAs?: string[];
      }
    ) => Promise<void>;
    // Relation-retry idempotency: skip an edge that already exists for the tenant.
    relationExists?: (
      sourceEntityId: string,
      targetEntityId: string,
      type: string
    ) => Promise<boolean>;
    /** See `EntityLinkIdempotency.ownsRetry` — lineage-checked retry hit. */
    ownsRetry?: (entityId: string) => Promise<boolean>;
    /** See `EntityLinkIdempotency.ownedRelationId`. */
    ownedRelationId?: (
      sourceEntityId: string,
      targetEntityId: string,
      type: string
    ) => Promise<string | null>;
  };
  /**
   * Facet attacher (Kind + Facets) — when provided, each create_entity op's
   * declared `facets` are attached right after that entity resolves (created
   * OR linked-existing). Omitted → ops carrying `facets` are silently
   * ignored, keeping every existing caller (which doesn't pass this) additive.
   */
  facetCaller?: FacetAttachCaller;
  /** Rule Loop (NS1) — see the caller types above. All three are optional. */
  skillCaller?: SkillCreateCaller;
  automationCaller?: AutomationCreateCaller;
  ruleCaller?: RuleCreateCaller;
  /** Process (`create_playbook`) — wired with the Rule Loop callers. */
  playbookCaller?: PlaybookCreateCaller;
  /** A domain (`create_workspace`, `define_kind`, `declare_lifecycle`) — likewise. */
  workspaceCaller?: WorkspaceCreateCaller;
  kindCaller?: KindDefineCaller;
  lifecycleCaller?: LifecycleDeclareCaller;
  /** List (`create_view`) — wired with the Rule Loop callers. */
  viewCaller?: ViewCreateCaller;
  /** A playbook's UI (`create_cell`, `bind_renderer`) — wired with the Rule Loop callers. */
  cellCaller?: CellDefineCaller;
  rendererCaller?: RendererBindCaller;
  /** Changes (`update_*`, a Library rebuild) — wired with the Rule Loop callers. */
  updateCaller?: CompositeUpdateCaller;
  /**
   * Connected plan (sessions / documents / projects / session edges). Required
   * the moment a batch carries a plan op — absent ⇒ the batch is refused before
   * any write, like the Rule Loop callers.
   */
  planCallers?: PlanCallers;
  /**
   * Per create-entity ref (the SAME key dispositions use). A missing key keeps
   * today's create. One entry is never applied to any other op.
   */
  identityResolutionByRef?: Record<string, IdentityResolutionInput>;
  /**
   * An APPROVAL of a reviewed graph (`apply-approval`): a create that meets a
   * same-name twin record refuses with its candidates unless the reviewer
   * resolved it (founder B2b). Absent for auto-apply and imports.
   */
  askReviewerOnDuplicate?: boolean;
  /**
   * A personal connection's approval (`private-landing.ts`): the guard each
   * op's matched record is asked about, right where it is written, and what
   * to keep when a record is held (the item <-> record association). Absent
   * for every other caller.
   */
  matchRule?: {
    guardFor(
      op: CompositeProposalOperation,
      ref: string
    ): EntityMatchGuard | undefined;
    held(
      op: CompositeProposalOperation,
      ref: string,
      entityId: string
    ): Promise<void>;
    /**
     * Asked once for the edges' ends, right before the edges are written: the
     * ids among them the rule no longer lets an edge touch (read by others).
     */
    edgeEnds(ends: { ref: string; id: string }[]): Promise<Set<string>>;
  };
  /**
   * With `askReviewerOnDuplicate`: per create-entity ref, the twin records
   * the review card SHOWED (`twinsShownOnCard`). A ref with no resolution
   * then keeps both for those twins (the reviewer saw them and approved as
   * proposed); a twin not shown still refuses, so the card asks (BLOCKER-2).
   */
  reviewedTwinIdsByRef?: Record<string, string[]>;
  /**
   * With `askReviewerOnDuplicate`: the reviewer's ONE answer for every
   * same-name twin that no per-ref choice covers — "Use existing records and
   * continue" / "Keep both and continue" after a large import stopped on a
   * record that already exists. `separate` keeps both. `keep_existing` links
   * the twin when the gate found exactly one, and leaves the record out
   * (`entitiesSkipped`) when it found several. Never applied inside a plan.
   */
  identityResolutionForTwins?: "keep_existing" | "separate";
  /**
   * A CAPTURE applies what it can (founder, 3 Dec 2026; revises the "stop at
   * the first failure" reading of decision D2 for captures): a create_entity
   * op that throws is recorded as a failed member and every op that does not
   * depend on it still applies. A relation with a failed endpoint WAITS (it
   * is not tried, and not reported as failed). The call still throws at the
   * end, with every failed member and every waiting op on its
   * {@link PartialMaterialization}, so each caller's failure writer records
   * the request as partly applied. Ignored inside a connected plan, which
   * stays all-or-none, and never applied to a same-name twin refusal (the
   * reviewer answers it first).
   */
  applyWhatItCan?: boolean;
  /**
   * Disposition ref for a create_entity op. Approve passes this because the
   * operations array may already have rejected ops removed, so `$opN` is NOT
   * the index in this array. Default: `op.ref ?? opRef(index)`.
   */
  entityRef?: (op: CompositeCreateEntityOp, index: number) => string;
}

/** Internal: stops a plan at its first failed step (never escapes the materializer). */
class PlanStepAbort extends Error {
  readonly failure: PlanStepFailure;
  /** `failure.reason` as a person may read it (`shownReason`). */
  readonly shown: string;
  constructor(failure: PlanStepFailure, shown: string) {
    super(failure.reason);
    this.failure = failure;
    this.shown = shown;
  }
}

/**
 * What a NON-plan materialization had done when it threw. Outside a plan a
 * throw keeps its historic meaning (it propagates, and whatever landed before
 * it stays), so the caller that records the failure needs to know WHAT stayed:
 * live 2026-10-22 (proposal e8fc00d6), a capture graph's fifth entity named a
 * kind missing in its space, four entities landed carrying the receipt's id,
 * and the receipt read "nothing was created".
 *
 * Carried on the thrown error through a side table (never a new error type:
 * callers test `instanceof TRPCError` and read `.cause`), read with
 * {@link readPartialMaterialization}.
 */
export interface PartialMaterialization {
  /** The ops this call was given (indexes below refer to this array). */
  operations: CompositeProposalOperation[];
  /** Everything that had applied when it threw. */
  result: MaterializeResult;
  /** The op being applied when it threw; -1 when none had started. */
  failedOpIndex: number;
  /**
   * `applyWhatItCan`: every member (create_entity op) that failed while the
   * rest went on, in op order, with what it threw. `failedOpIndex` is the
   * first of them.
   */
  memberFailures?: Array<{ opIndex: number; error: unknown }>;
  /**
   * `applyWhatItCan`: ops not tried because they depend on a failed member
   * (a relation with a failed endpoint), with the failed ops they wait on.
   */
  waiting?: Array<{ opIndex: number; on: number[] }>;
}

/** A same-name twin refusal: the reviewer answers it before anything goes on. */
function isWeakDedupConflict(err: unknown): boolean {
  return (
    err instanceof TRPCError &&
    err.code === "CONFLICT" &&
    readWeakDedupWire(err.cause) !== null
  );
}

const PARTIAL_BY_ERROR = new WeakMap<object, PartialMaterialization>();

/** The partial result a materializer throw carried, when it carried one. */
export function readPartialMaterialization(
  err: unknown
): PartialMaterialization | undefined {
  return err && typeof err === "object" ? PARTIAL_BY_ERROR.get(err) : undefined;
}

/**
 * What a plan's failure needs for its receipt, carried beside the error like
 * {@link PartialMaterialization}, but apart from it: a plan's rows were handed
 * to compensation, so they must never be recorded as what stayed.
 */
export interface FailedPlanRun {
  /** What had applied when the step failed (then rolled back). */
  applied: MaterializeResult;
  /** Why the step failed, SAFE to show. */
  shown: string;
}

const FAILED_PLAN_BY_ERROR = new WeakMap<object, FailedPlanRun>();

/** The run a failed plan's error carries, when the materializer threw it. */
export function readFailedPlanRun(
  err: CompositePlanApplyError
): FailedPlanRun | undefined {
  return FAILED_PLAN_BY_ERROR.get(err);
}

/** How compensation names an edge a `remove_link` op dropped. */
export function linkRemovalId(
  r: Pick<MaterializeLinkRemovalResult, "fromSessionId" | "toKind" | "toId">
): string {
  return `${r.fromSessionId}>${r.toKind}:${r.toId}`;
}

/** The ids a partial result names — what compensation must account for. */
function appliedRowsOf(
  result: MaterializeResult
): Array<{ kind: string; id: string }> {
  return [
    ...result.entities
      .filter((e) => !e.linked)
      .map((e) => ({ kind: "entity", id: e.entityId })),
    ...result.relations
      .filter((r) => r.relationId && !r.preExisting)
      .map((r) => ({ kind: "relation", id: r.relationId as string })),
    ...result.relations
      .filter((r) => r.linkId && !r.preExisting)
      .map((r) => ({ kind: "link", id: r.linkId as string })),
    ...result.facets.map((f) => ({ kind: "facet", id: f.facetId })),
    ...result.skills.map((s) => ({ kind: "skill", id: s.skillId })),
    ...result.automations.map((a) => ({
      kind: "automation",
      id: a.automationId,
    })),
    ...result.rules.map((r) => ({ kind: "rule", id: r.ruleId })),
    ...result.playbooks.map((p) => ({ kind: "playbook", id: p.playbookId })),
    ...(result.workspaces ?? [])
      .filter((w) => !w.linked)
      .map((w) => ({ kind: "workspace", id: w.workspaceId })),
    ...(result.kinds ?? [])
      .filter((k) => !k.linked)
      .map((k) => ({ kind: "profile", id: k.profileId })),
    ...(result.lifecycles ?? []).map((l) => ({
      kind: "lifecycle",
      id: l.propertyDefId,
    })),
    ...result.views.map((v) => ({ kind: "view", id: v.viewId })),
    ...(result.cells ?? [])
      .filter((c) => c.created)
      .map((c) => ({ kind: "cell", id: c.cellId })),
    ...(result.renderers ?? []).map((r) => ({
      kind: "renderer_binding",
      id: r.bindingId,
    })),
    ...result.updates.map((u) => ({ kind: `${u.op}`, id: u.targetId })),
    ...result.projects
      .filter((p) => !p.linked)
      .map((p) => ({ kind: "project", id: p.projectId })),
    ...result.sessions.map((s) => ({ kind: "session", id: s.sessionId })),
    ...result.links
      .filter((l) => l.linkId && !l.preExisting)
      .map((l) => ({ kind: "link", id: l.linkId as string })),
    ...result.documents.map((d) => ({ kind: "document", id: d.documentId })),
    ...(result.tracks ?? [])
      .filter((t) => !t.linked)
      .map((t) => ({ kind: "track", id: t.trackId })),
    ...(result.crossLinks ?? [])
      .filter((l) => l.linkId && !l.preExisting)
      .map((l) => ({ kind: "link", id: l.linkId as string })),
    ...(result.sessionUpdates ?? []).map((u) => ({
      kind: "session_update",
      id: u.sessionId,
    })),
    ...(result.linkRemovals ?? [])
      .filter((r) => r.removed)
      .map((r) => ({
        kind: "link_removal",
        id: linkRemovalId(r),
      })),
  ];
}

export async function materializeCompositeGraph(
  operations: CompositeProposalOperation[],
  entityCaller: EntityCreateCaller,
  relationCaller: RelationCreateCaller,
  onRelationError?: (err: unknown, type: string) => void,
  options?: MaterializeOptions
): Promise<MaterializeResult> {
  // ── PREFLIGHT — FAIL CLOSED on an unwired config caller ────────────────
  // The three Rule Loop arms below used to respond to a missing caller with
  // `logger.warn` + `continue`: a SILENT SKIP that reported success. Only ONE
  // of this function's five call sites wired the callers, so the SAME batch
  // would materialize its config ops on the GOVERNED (approval) path and
  // silently drop them on the AUTO-APPROVED (direct-write) path — behaviour
  // forking on governance state, which is exactly what a governance system
  // must never do.
  //
  // Checked UP FRONT, before pass 0 writes anything, so the refusal is atomic:
  // an unwirable batch materializes NOTHING rather than half of itself. Throwing
  // is the whole point — a future call site that forgets to wire cannot re-open
  // the fork quietly. (`facetCaller` is deliberately NOT checked here: a facet
  // is an additive soft attach whose omission is a documented, additive contract,
  // and capture attaches its facets out of band in a separate governed pass.)
  const missingConfigCaller = operations.find(
    (op) =>
      (op.op === "create_skill" && !options?.skillCaller) ||
      (op.op === "create_automation" && !options?.automationCaller) ||
      (op.op === "create_rule" && !options?.ruleCaller) ||
      (op.op === "create_playbook" && !options?.playbookCaller) ||
      (op.op === "create_workspace" && !options?.workspaceCaller) ||
      (op.op === "define_kind" && !options?.kindCaller) ||
      (op.op === "declare_lifecycle" && !options?.lifecycleCaller) ||
      (op.op === "create_view" && !options?.viewCaller) ||
      (op.op === "create_cell" && !options?.cellCaller) ||
      (op.op === "bind_renderer" && !options?.rendererCaller) ||
      (isUpdateOperation(op) && !options?.updateCaller)
  );
  if (missingConfigCaller) {
    throw new Error(
      `materializeCompositeGraph: batch contains a "${missingConfigCaller.op}" op but this caller wired no matching caller. ` +
        "Wire the Rule Loop callers (utils/rule-loop-callers.ts `buildRuleLoopCallers`) at this call site. " +
        "Refusing rather than skipping: a dropped config op reported as success is how materialization forks on governance state."
    );
  }

  // ── PREFLIGHT — FAIL CLOSED on an unwired PLAN ─────────────────────────
  // Same rule, same place: a connected plan (sessions / documents / projects /
  // session edges) reaching a call site that wired no `planCallers` is refused
  // before anything is written. The peer call sites (text-lane capture, both
  // import paths) never produce plan ops; if one ever does, it fails loud here
  // instead of materializing the entities and dropping the plan around them.
  // The provenance every door write is stamped with. Normalized HERE, once, so
  // no call site can hand an import FORMAT (`markdown`, `connector_sync`) to a
  // door whose `source` is the actor vocabulary (`PROPOSAL_SOURCES`) — that
  // failed approval with a zod `invalid_value`. Absent ⇒ "system".
  const materializeSource = normalizeProposalSource(
    options?.source ?? "system"
  );
  const planMode = isPlanBatch(operations);
  const planCallers = options?.planCallers;
  if (planMode && !planCallers) {
    const planOp = operations.find(isPlanOperation);
    throw new Error(
      `materializeCompositeGraph: batch contains a "${planOp?.op}" plan op but this caller wired no planCallers. ` +
        "Wire `buildPlanCallers` (utils/plan-callers.ts) at this call site. " +
        "Refusing before any write: a plan applies whole or not at all."
    );
  }

  // ── PLAN MODE: all-or-none ─────────────────────────────────────────────
  // Outside a plan every pass below keeps its per-op resilience (a failed
  // relation or facet is reported and skipped). INSIDE a plan a skipped step
  // breaks the structure the reviewer approved — a session whose blocker never
  // landed is not "mostly" the plan — so the first failed step stops the run
  // (`failPlanStep` throws), and everything that had applied is handed to
  // `planCallers.compensate`. There is no DB transaction across these doors
  // (each opens its own), so compensation IS the atomicity.
  let currentOpIndex = -1;
  // `applyWhatItCan` (outside a plan): the members that failed while the rest
  // went on, their refs (what a relation names them by), and the ops that
  // wait on them.
  const memberFailures: PartialMaterialization["memberFailures"] =
    options?.applyWhatItCan === true && !planMode ? [] : undefined;
  const failedMemberRefs = new Map<string, number>();
  /** Refs a personal connection's rule left out at approval: their edges are skipped, not failed. */
  const heldRefs = new Set<string>();
  const waitingOps: NonNullable<PartialMaterialization["waiting"]> = [];
  const opNotes: MaterializeOpNote[] = [];
  const leaveOut = (opIndex: number, reason: string): void => {
    opNotes.push({ opIndex, outcome: "skipped", reason });
  };
  // Outside a plan the op is left out and the run goes on: its reason is kept
  // for the receipt (ignored there when the op itself landed, e.g. an entity
  // whose facet did not attach).
  const failPlanStep = (
    opIndex: number,
    err: unknown,
    shown = shownReason(err)
  ): void => {
    if (!planMode) {
      leaveOut(opIndex, shown);
      return;
    }
    const op = operations[opIndex];
    const ref = (op as { ref?: unknown } | undefined)?.ref;
    throw new PlanStepAbort(
      {
        opIndex,
        ...(typeof ref === "string" && ref ? { ref } : {}),
        op: op?.op ?? "create_entity",
        reason: errorReason(err),
      },
      shown
    );
  };

  // Pass 1 — entities → ref→realId map. An op may LINK an existing entity
  // (existingEntityId) instead of creating one; in that case we register its
  // refs and skip creation.
  const refToRealId: Record<string, string> = {};
  const entities: MaterializeEntityResult[] = [];
  let primaryId = "";
  let created = 0;
  // Idempotency keys already handled in THIS materialize call. Guards against a
  // duplicate `op.ref` within ONE proposal silently merging two distinct
  // entities (a producer bug): a second op with the same key creates a separate
  // entity instead of linking to the first. Cross-CALL retries (key registered
  // in a prior call, absent here) still link correctly.
  const idemSeenThisCall = new Set<string>();
  // Records THIS approval made: created in this call, or created by an earlier
  // attempt it resumes (a lineage-checked retry hit). They are sibling items of
  // the graph the reviewer approved, never a same-name twin to ask about: an
  // import of two files that share a title (Writings/IA.md and Info/IA.md)
  // stopped on the second one, and "use existing" then merged the two notes
  // (finding 27dd4762, proposal 59631338).
  const madeByThisApproval = new Set<string>();
  // Progress (background approval). One counter set for the whole call.
  const progress: MaterializeProgress = {
    phase: "entities",
    done: 0,
    total: operations.length,
    created: 0,
    linked: 0,
    failed: 0,
  };
  const settle = async (
    phase: MaterializeProgress["phase"],
    outcome: MaterializeOpOutcome
  ): Promise<void> => {
    if (!options?.onProgress) return;
    progress.phase = phase;
    progress.done = Math.min(progress.done + 1, progress.total);
    if (outcome === "created") progress.created++;
    else if (outcome === "linked") progress.linked++;
    else if (outcome === "failed") progress.failed++;
    await options.onProgress({ ...progress });
  };
  // Facet-attach ops deferred to pass 1.5 (see below) — collected here so a
  // facet's `contextRef` can resolve against the FULL refToRealId map, not
  // just the entities created before it in operations[].
  const pendingFacetAttaches: Array<{
    opIndex: number;
    ref?: string;
    realId: string;
    facets: NonNullable<
      Extract<CompositeProposalOperation, { op: "create_entity" }>["facets"]
    >;
  }> = [];
  // The pass order below is what a session's approval follows across its
  // proposals (`sessionApprovalOrder`, types): keep the two in step.
  // ── Pass 0 — Rule Loop CONFIG ops (NS1) ────────────────────────────────
  // Skills and automations are created BEFORE entities so that (a) a
  // `create_rule` op in pass 3 can resolve `factRef` / `behaviourRefs` through
  // the SAME ref→realId map pass 2 uses, and (b) no second ref-resolution
  // scheme exists. Refs are registered with `registerEntityRef(..., false)` —
  // identical key shape ($opN + the op's own ref), minus the `$primary` claim,
  // which stays reserved for the first create_entity op.
  //
  // Per-op resilience matches the rest of this file: a failed op is logged and
  // skipped, never discarding what already succeeded.
  const skillResults: MaterializeSkillResult[] = [];
  const automationResults: MaterializeAutomationResult[] = [];
  const ruleResults: MaterializeRuleResult[] = [];
  const playbookResults: MaterializePlaybookResult[] = [];
  const viewResults: MaterializeViewResult[] = [];
  const cellResults: MaterializeCellResult[] = [];
  const rendererResults: MaterializeRendererResult[] = [];
  const updateResults: MaterializeUpdateResult[] = [];
  const facetResults: MaterializeFacetResult[] = [];
  let relations: MaterializeRelationResult[] = [];
  const relationsFailed: MaterializeRelationFailure[] = [];
  const entitiesSkipped: MaterializeSkippedTwin[] = [];
  const projectResults: MaterializeProjectResult[] = [];
  const sessionResults: MaterializeSessionResult[] = [];
  const linkResults: MaterializeLinkResult[] = [];
  const documentResults: MaterializeDocumentResult[] = [];
  const trackResults: MaterializeTrackResult[] = [];
  const workspaceResults: MaterializeWorkspaceResult[] = [];
  const kindResults: MaterializeKindResult[] = [];
  const lifecycleResults: MaterializeLifecycleResult[] = [];
  // The stored slug of each kind this batch defined, by its op ref.
  const kindSlugByRef = new Map<string, string>();
  // The space an op names: a space this batch made (`workspaceRef`), or an id.
  // A ref whose space did not land throws, so the op is skipped, named.
  const spaceOf = (op: {
    workspaceRef?: string;
    workspaceId?: string;
  }): string | undefined =>
    op.workspaceRef
      ? resolveCompositeRef(refToRealId, op.workspaceRef)
      : op.workspaceId;
  const kindSlugOf = (ref: string): string => {
    const slug = kindSlugByRef.get(ref);
    if (!slug) {
      throw new Error(
        `the kind "${ref}" was not defined, so there is nothing to name`
      );
    }
    return slug;
  };
  const crossLinkResults: MaterializeCrossLinkResult[] = [];
  const sessionUpdateResults: MaterializeSessionUpdateResult[] = [];
  const linkRemovalResults: MaterializeLinkRemovalResult[] = [];

  const buildResult = (): MaterializeResult => ({
    operations,
    opNotes,
    created,
    linked: relations.length,
    primaryId,
    refToRealId,
    entities,
    relations,
    relationsFailed,
    ...(entitiesSkipped.length > 0 ? { entitiesSkipped } : {}),
    facets: facetResults,
    skills: skillResults,
    automations: automationResults,
    rules: ruleResults,
    playbooks: playbookResults,
    ...(workspaceResults.length > 0 ? { workspaces: workspaceResults } : {}),
    ...(kindResults.length > 0 ? { kinds: kindResults } : {}),
    ...(lifecycleResults.length > 0 ? { lifecycles: lifecycleResults } : {}),
    views: viewResults,
    ...(cellResults.length > 0 ? { cells: cellResults } : {}),
    ...(rendererResults.length > 0 ? { renderers: rendererResults } : {}),
    updates: updateResults,
    projects: projectResults,
    sessions: sessionResults,
    links: linkResults,
    documents: documentResults,
    ...(trackResults.length > 0 ? { tracks: trackResults } : {}),
    ...(crossLinkResults.length > 0 ? { crossLinks: crossLinkResults } : {}),
    ...(sessionUpdateResults.length > 0
      ? { sessionUpdates: sessionUpdateResults }
      : {}),
    ...(linkRemovalResults.length > 0
      ? { linkRemovals: linkRemovalResults }
      : {}),
  });

  // One update op through the update caller. Per-op resilient like every
  // config op: a failed change is logged and skipped (inside a plan it fails
  // the plan). Its ref registers the row's id, so a relation in this batch
  // may target a reused container.
  const applyUpdateOp = async (
    i: number,
    op: CompositeUpdateOperation
  ): Promise<void> => {
    currentOpIndex = i;
    // A personal connection's change to a record: asked again right here.
    if (op.op === "update_entity" && options?.matchRule) {
      const guard = options.matchRule.guardFor(op, op.ref);
      if (guard && (await guard(op.entityId)) !== "own") {
        await options.matchRule.held(op, op.ref, op.entityId);
        heldRefs.add(op.ref);
        leaveOut(
          i,
          "This record isn't yours to change, so nothing was written on it."
        );
        return;
      }
    }
    if (!options?.updateCaller) {
      // Unreachable — the fail-closed preflight above already refused this
      // batch. Kept as a narrowing guard that THROWS (never skips).
      throw new Error(
        `materializeCompositeGraph: ${op.op} op reached pass execution with no updateCaller (preflight bypassed)`
      );
    }
    const targetId = updateOperationTargetId(op);
    try {
      const { before, after, documentEdit } =
        await options.updateCaller.apply(op);
      registerEntityRef(refToRealId, i, op.ref, targetId, false);
      updateResults.push({
        ref: op.ref,
        opIndex: i,
        op: op.op,
        targetId,
        before,
        after,
        ...(documentEdit ? { documentEdit } : {}),
      });
    } catch (err) {
      logger.warn(
        { err, ref: op.ref, op: op.op, targetId },
        "Skipping update op (batch continues)"
      );
      failPlanStep(i, err);
    }
  };

  // An update names a row that ALREADY exists, so its ref is known before any
  // write: registered up front, a `create_rule` can bind an updated Tool as
  // its fact (`factRef`) and a relation can hang off a reused container,
  // whatever pass the update itself runs in.
  operations.forEach((op, i) => {
    if (isUpdateOperation(op)) {
      registerEntityRef(
        refToRealId,
        i,
        op.ref,
        updateOperationTargetId(op),
        false
      );
    } else if (op.op === "update_session") {
      // A re-plan's step update names an existing session: its ref is known
      // before any write, so a `create_link` from it resolves.
      registerEntityRef(refToRealId, i, op.ref, op.sessionId, false);
    }
  });

  try {
    // ── Pass D — A DOMAIN: spaces, then kinds, then lifecycles ───────────
    // First of all, so every op after may live in a space this batch makes
    // and name a kind it defines.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_workspace") continue;
      currentOpIndex = i;
      const workspaceCaller = options?.workspaceCaller;
      if (!workspaceCaller) {
        throw new Error(
          "materializeCompositeGraph: create_workspace op reached pass execution with no workspaceCaller (preflight bypassed)"
        );
      }
      try {
        const made = await workspaceCaller.create({
          ref: op.ref,
          name: op.name,
          ...(op.description ? { description: op.description } : {}),
          ...(op.relationDefs?.length ? { relationDefs: op.relationDefs } : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, made.id, false);
        workspaceResults.push({
          ref: op.ref,
          opIndex: i,
          workspaceId: made.id,
          linked: made.linked,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_workspace op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "define_kind") continue;
      currentOpIndex = i;
      const kindCaller = options?.kindCaller;
      if (!kindCaller) {
        throw new Error(
          "materializeCompositeGraph: define_kind op reached pass execution with no kindCaller (preflight bypassed)"
        );
      }
      try {
        const workspaceId = spaceOf(op);
        const made = await kindCaller.define({
          ref: op.ref,
          slug: op.slug,
          displayName: op.displayName,
          ...(op.description ? { description: op.description } : {}),
          ...(op.icon ? { icon: op.icon } : {}),
          ...(op.entityScope ? { entityScope: op.entityScope } : {}),
          fields: op.fields ?? [],
          ...(workspaceId ? { workspaceId } : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, made.id, false);
        kindSlugByRef.set(op.ref, made.slug);
        kindResults.push({
          ref: op.ref,
          opIndex: i,
          profileId: made.id,
          slug: made.slug,
          linked: made.linked,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, slug: op.slug },
          "Skipping define_kind op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "declare_lifecycle") continue;
      currentOpIndex = i;
      const lifecycleCaller = options?.lifecycleCaller;
      if (!lifecycleCaller) {
        throw new Error(
          "materializeCompositeGraph: declare_lifecycle op reached pass execution with no lifecycleCaller (preflight bypassed)"
        );
      }
      try {
        const profileId = op.kindRef
          ? resolveCompositeRef(refToRealId, op.kindRef)
          : (op.profileId as string);
        const declared = await lifecycleCaller.declare({
          profileId,
          ...(op.property ? { property: op.property } : {}),
          options: op.options,
          ...(op.initialStatus ? { initialStatus: op.initialStatus } : {}),
        });
        registerEntityRef(
          refToRealId,
          i,
          op.ref,
          declared.propertyDefId,
          false
        );
        lifecycleResults.push({
          ref: op.ref,
          opIndex: i,
          profileId,
          propertyDefId: declared.propertyDefId,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref },
          "Skipping declare_lifecycle op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_skill") continue;
      currentOpIndex = i;
      if (!options?.skillCaller) {
        // Unreachable — the fail-closed preflight above already refused this
        // batch. Kept as a narrowing guard that THROWS (never skips), so the
        // silent-skip shape cannot come back by way of a refactor.
        throw new Error(
          "materializeCompositeGraph: create_skill op reached pass execution with no skillCaller (preflight bypassed)"
        );
      }
      try {
        const created = await options.skillCaller.create({
          name: op.name,
          slug: op.slug ?? null,
          body: op.body,
          scope: op.scope,
          agentTypes: op.agentTypes ?? null,
        });
        registerEntityRef(refToRealId, i, op.ref, created.id, false);
        skillResults.push({ ref: op.ref, opIndex: i, skillId: created.id });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_skill op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    // ── Pass 0p — PROCESSES (`create_playbook`) ───────────────────────────
    // Before the automations, so a flow may run a playbook this batch makes
    // by its name (`playbookName`, stamped to its id by the automation door).
    // Through the EXISTING `playbooks.create` door, which decides the status.
    // Per-op resilient like the Rule Loop config ops.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_playbook") continue;
      currentOpIndex = i;
      if (!options?.playbookCaller) {
        // Unreachable — the fail-closed preflight above already refused this
        // batch. Kept as a narrowing guard that THROWS (never skips).
        throw new Error(
          "materializeCompositeGraph: create_playbook op reached pass execution with no playbookCaller (preflight bypassed)"
        );
      }
      try {
        const profileSlug = op.subjectProfileRef
          ? kindSlugOf(op.subjectProfileRef)
          : op.subjectProfile?.profileSlug;
        const workspaceId = spaceOf(op);
        // The whole definition the op carries, passed through; only the
        // subject's kind is resolved (a kind this batch defined).
        const { subjectProfile: _subject, ...definition } =
          planPlaybookDefinition(op);
        const created = await options.playbookCaller.create({
          ...(definition as Partial<
            Omit<PlaybookDefinition, "status" | "subjectProfile">
          >),
          name: op.name,
          goalTemplate: op.goalTemplate,
          ...(profileSlug || op.subjectProfile
            ? {
                subjectProfile: {
                  ...(op.subjectProfile ?? {}),
                  ...(profileSlug ? { profileSlug } : {}),
                },
              }
            : {}),
          ...(op.status ? { status: op.status } : {}),
          ...(workspaceId ? { workspaceId } : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, created.id, false);
        playbookResults.push({
          ref: op.ref,
          opIndex: i,
          playbookId: created.id,
          status: created.status,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_playbook op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_automation") continue;
      currentOpIndex = i;
      if (!options?.automationCaller) {
        // Unreachable — the fail-closed preflight above already refused this
        // batch. Kept as a narrowing guard that THROWS (never skips), so the
        // silent-skip shape cannot come back by way of a refactor.
        throw new Error(
          "materializeCompositeGraph: create_automation op reached pass execution with no automationCaller (preflight bypassed)"
        );
      }
      try {
        const workspaceId = spaceOf(op);
        const created = await options.automationCaller.create({
          name: op.name,
          ...(op.description ? { description: op.description } : {}),
          triggerType: op.triggerType,
          flowDefinition: op.flowDefinition,
          ...(op.enabled === undefined ? {} : { enabled: op.enabled }),
          ...(workspaceId ? { workspaceId } : {}),
          ...(op.triggerConfig ? { triggerConfig: op.triggerConfig } : {}),
          ...(op.metadata ? { metadata: op.metadata } : {}),
          ...(op.state ? { state: op.state } : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, created.id, false);
        automationResults.push({
          ref: op.ref,
          opIndex: i,
          automationId: created.id,
          enabledRequested: op.enabled === true,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_automation op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    // ── Plan pass P0 — PROJECTS ─────────────────────────────────────────
    // First, so an entity (`projectRef`) or a session (`projectRef`) can be
    // filed into a project this same plan creates. The subject binding waits
    // for the entities (pass P0b below) — a subject may be an entity the plan
    // creates.
    //
    // An import's proposed project (`resilient`) is per-op: one that does not
    // apply (or a call site with no project door) is named and skipped, and
    // its members are filed into no project (below), never a refused batch.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_project") continue;
      currentOpIndex = i;
      if (!planCallers) {
        // Unreachable for a plan (refused at the preflight); a resilient
        // project with no project door is skipped, named.
        logger.warn(
          { ref: op.ref, name: op.name },
          "Skipping create_project op: this call site wired no project door (batch continues)"
        );
        leaveOut(i, "Projects cannot be created from here.");
        continue;
      }
      try {
        const project = await planCallers.projectCaller.create({
          name: op.name,
          ...(op.description ? { description: op.description } : {}),
          ...(op.evidenceEntityIds?.length
            ? { evidenceEntityIds: op.evidenceEntityIds }
            : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, project.id, false);
        projectResults.push({
          ref: op.ref,
          opIndex: i,
          projectId: project.id,
          linked: project.linked,
        });
      } catch (err) {
        if (op.resilient !== true) throw err;
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_project op (batch continues, its members file into no project)"
        );
        leaveOut(i, shownReason(err));
      }
    }
    // The refs of resilient projects that did not apply: what is filed into
    // one is filed into none, and a view pinned to one is not made.
    const projectNotMade = (ref: string | undefined): boolean =>
      !!ref &&
      refToRealId[ref] === undefined &&
      operations.some(
        (o) => o.op === "create_project" && o.ref === ref && o.resilient
      );

    for (let i = 0; i < operations.length; i++) {
      const asFiled = operations[i];
      // A personal connection's item pinned to a record at filing: asked
      // again right here (a colleague may have shared it since).
      if (
        asFiled.op === "create_entity" &&
        asFiled.existingEntityId &&
        options?.matchRule
      ) {
        const filedRef =
          options.entityRef?.(asFiled, i) ?? asFiled.ref ?? opRef(i);
        const guard = options.matchRule.guardFor(asFiled, filedRef);
        const pinned =
          refToRealId[asFiled.existingEntityId] ?? asFiled.existingEntityId;
        const verdict = guard ? await guard(pinned) : "own";
        if (verdict === "held") {
          await options.matchRule.held(asFiled, filedRef, pinned);
          heldRefs.add(filedRef);
          if (asFiled.ref) heldRefs.add(asFiled.ref);
          leaveOut(
            i,
            "This record isn't yours to change, so nothing was written on it."
          );
          await settle("entities", "skipped");
          continue;
        }
        if (verdict === "none") {
          operations[i] = { ...asFiled, existingEntityId: undefined };
        }
      }
      const op = operations[i];
      if (op.op !== "create_entity") continue;
      currentOpIndex = i;
      try {
        // Guard (narrow, exact-match): drop a materialized entity whose title OR
        // profileSlug EXACTLY equals a known relation slug (trimmed, case-insensitive)
        // — a misclassified edge-type from IS structure/import output. Skip + warn;
        // NEVER throw, so the rest of a multi-entity batch still materializes.
        // (Inside a PLAN the skip is a failed step — see PLAN MODE above.)
        const titleKey = op.title?.trim().toLowerCase();
        const slugKey = op.profileSlug?.trim().toLowerCase();
        if (
          (titleKey && RELATION_SLUGS.has(titleKey)) ||
          (slugKey && RELATION_SLUGS.has(slugKey))
        ) {
          logger.warn(
            {
              title: op.title,
              profileSlug: op.profileSlug,
              source: materializeSource,
            },
            "Skipping materialized entity: title/type collides with a known relation slug (likely misclassified edge-type from IS structure/import output)"
          );
          failPlanStep(
            i,
            `"${op.title ?? op.profileSlug}" collides with a relation type name and cannot be created as an entity`
          );
          await settle("entities", "failed");
          continue;
        }

        // A plan entity filed into a project the SAME plan creates.
        const opProjectId =
          op.projectId ??
          (op.projectRef && !projectNotMade(op.projectRef)
            ? resolveCompositeRef(refToRealId, op.projectRef)
            : undefined);

        let realId: string;
        let linkedExisting = false;
        let resultProfileSlug = op.profileSlug;
        let degradedFrom: string | undefined;
        let propertiesDropped: true | undefined;
        let refusedProperties: RefusedProperty[] | undefined;
        let contentDropped: true | undefined;
        let documentId: string | undefined;
        let propertyDiff: EntityPropertyDiff | undefined;
        let linkedByRetry: true | undefined;
        let identity: (IdentityReceipt & { ref: string }) | undefined;
        // Disposition key. `$opN` uses the caller's original index when approve
        // passed `entityRef` — this array may already have rejected ops removed.
        const resolvedRef = options?.entityRef?.(op, i) ?? op.ref ?? opRef(i);
        const resolution = options?.identityResolutionByRef?.[resolvedRef];
        // Operation-keyed idempotency (U1): if this op already materialized under
        // the caller's stable namespace (a retry), link the prior entity instead of
        // re-creating. Keyed by `${namespace}:${op.ref}` — distinct ops have
        // distinct refs, so two same-named entities never collide.
        //
        // An imported file's STABLE key (an `import:` link the op declares,
        // `import-stable-identity.ts`) is its key instead: the same file applied
        // again — this proposal retried, or a second run's proposal filed before
        // the first was approved — links the entity it already made, never a
        // second one. Its link is registered by the `externalLinks` pass below.
        const stableLink = options?.idempotency
          ? op.externalLinks?.find((l) => isImportSourceProvider(l.provider))
          : undefined;
        const idemProvider =
          stableLink?.provider ?? options?.idempotency?.provider;
        const idemExternalId = stableLink
          ? stableLink.externalId
          : options?.idempotency && op.ref
            ? `${options.idempotency.namespace}:${op.ref}`
            : undefined;
        const idemSeenKey =
          idemExternalId !== undefined
            ? stableLink
              ? `${stableLink.provider}\0${idemExternalId}`
              : idemExternalId
            : undefined;
        let idemHitId: string | null = null;
        if (
          options?.idempotency &&
          idemProvider &&
          idemExternalId &&
          idemSeenKey &&
          !op.existingEntityId &&
          // Only honor a hit from a PRIOR call (a real retry). A hit on a key already
          // created in THIS call is a within-proposal duplicate ref → do NOT merge.
          !idemSeenThisCall.has(idemSeenKey)
        ) {
          idemHitId = await options.idempotency.lookup(
            idemProvider,
            idemExternalId
          );
          // A record the first attempt made, read by others since: asked again.
          if (idemHitId && options.matchRule) {
            const guard = options.matchRule.guardFor(op, resolvedRef);
            if (guard && (await guard(idemHitId)) !== "own") {
              await options.matchRule.held(op, resolvedRef, idemHitId);
              heldRefs.add(resolvedRef);
              if (op.ref) heldRefs.add(op.ref);
              leaveOut(
                i,
                "This record isn't yours to change, so nothing was written on it."
              );
              await settle("entities", "skipped");
              continue;
            }
          }
        }

        // Resolve BEFORE the create/link branch so separate and the update verbs
        // share one helper. Absent key, an op-level existingEntityId link, or an
        // idempotent retry hit: unchanged (a resolution is never guessed onto them).
        let resolutionDecision:
          Awaited<ReturnType<typeof applyIdentityResolution>> | undefined;
        if (resolution && !op.existingEntityId && !idemHitId) {
          const ports = entityIdentityPorts(entityCaller);
          resolutionDecision = await applyIdentityResolution({
            resolution,
            proposed: {
              title: op.title ?? null,
              description: op.description ?? null,
              content: op.content ?? null,
              properties: op.properties ?? null,
            },
            load: ports.load,
            update: ports.update,
          });
        }

        if (op.existingEntityId) {
          // `existingEntityId` is normally a real entity UUID; a ref created
          // earlier in this call resolves through the map (no-op for a real
          // UUID, which is absent from it).
          realId = refToRealId[op.existingEntityId] ?? op.existingEntityId;
          linkedExisting = true;
        } else if (idemHitId) {
          // Same namespace + ref seen before → link the prior entity (retry-safe,
          // no duplicate). Treated exactly like the existingEntityId link branch.
          realId = idemHitId;
          linkedExisting = true;
          if (await options?.idempotency?.ownsRetry?.(idemHitId)) {
            linkedByRetry = true;
            madeByThisApproval.add(idemHitId);
          }
          if (idemSeenKey) idemSeenThisCall.add(idemSeenKey);
        } else if (resolutionDecision && !resolutionDecision.keepBoth) {
          realId = resolutionDecision.receipt.entityId;
          linkedExisting = true;
          identity = { ...resolutionDecision.receipt, ref: resolvedRef };
        } else {
          // Per-op workspace pin (multi-home import graphs): when the op carries
          // `targetWorkspaceId`, pass it through to entities.create (membership
          // validated there) and force workspaceScoped so the entity lands in that
          // workspace even for pod-default profiles. Ops without a pin keep the
          // caller's ambient flag (proposal.approve path unchanged).
          const opTargetWorkspaceId = op.targetWorkspaceId;
          let result: Awaited<ReturnType<EntityCreateCaller["create"]>>;
          const createInput = {
            profileSlug: op.profileSlug,
            title: op.title || "Untitled",
            description: op.description,
            properties: op.properties,
            content: op.content, // long-form body → linked document
            ...(op.bodyAsDocument ? { bodyAsDocument: true } : {}),
            ...(opProjectId ? { projectId: opProjectId } : {}),
            ...(opTargetWorkspaceId
              ? { targetWorkspaceId: opTargetWorkspaceId }
              : {}),
            ...(op.homeWorkspaceId
              ? { homeWorkspaceId: op.homeWorkspaceId }
              : {}),
            source: materializeSource,
            // Explicit workspace-scope request: pin to the target (or ambient)
            // workspace even for pod-default profiles. Per-op pin forces true;
            // otherwise imports may set options.workspaceScoped, while proposal
            // approve leaves it false so pod-default profiles stay global.
            workspaceScoped: opTargetWorkspaceId
              ? true
              : (options?.workspaceScoped ?? false),
            // The reviewer owns a same-name twin (B2b) on an APPROVAL:
            // `separate` ⇒ keep both; no verb ⇒ keep both for a twin the card
            // SHOWED, refuse (with candidates, so the card asks) a twin it did
            // not. Auto-apply and imports pass neither: the capture door
            // already checked at file time.
            ...(options?.askReviewerOnDuplicate
              ? {
                  approvalDuplicate: resolutionDecision?.keepBoth
                    ? ("keep_both" as const)
                    : ("ask_reviewer" as const),
                  ...(!resolutionDecision &&
                  options.reviewedTwinIdsByRef?.[resolvedRef]?.length
                    ? {
                        approvalReviewedTwinIds:
                          options.reviewedTwinIdsByRef[resolvedRef],
                      }
                    : {}),
                }
              : {}),
          };
          // Set when the reviewer's answer for every twin made this op keep both.
          let keptBothForTwins = false;
          const matchGuard = options?.matchRule?.guardFor(op, resolvedRef);
          const createGuarded = (input: typeof createInput) =>
            withEntityMatchGuard(matchGuard, () => entityCaller.create(input));
          try {
            result = await createGuarded(createInput);
          } catch (err) {
            // The create door matched a record others read: nothing was
            // written on it, and no second record is made.
            const heldId = matchGuard ? heldRecordOf(err) : null;
            if (heldId) {
              await options?.matchRule?.held(op, resolvedRef, heldId);
              heldRefs.add(resolvedRef);
              if (op.ref) heldRefs.add(op.ref);
              leaveOut(
                i,
                "This record isn't yours to change, so nothing was written on it."
              );
              await settle("entities", "skipped");
              continue;
            }
            // The same-name gate refused. Its candidates, less the records this
            // approval made itself (siblings, `madeByThisApproval`): those are
            // never twins, so a refusal naming only siblings keeps both.
            const conflictIds =
              !resolution &&
              !planMode &&
              err instanceof TRPCError &&
              err.code === "CONFLICT"
                ? (readWeakDedupWire(err.cause)?.candidates.map((c) => c.id) ??
                  null)
                : null;
            const outsideIds =
              conflictIds?.filter((id) => !madeByThisApproval.has(id)) ?? [];
            // The reviewer already answered for every twin no per-ref choice
            // covers (`identityResolutionForTwins`): only twins outside it.
            const twinIds = options?.identityResolutionForTwins
              ? outsideIds
              : null;
            if (
              conflictIds &&
              conflictIds.length > 0 &&
              outsideIds.length === 0
            ) {
              result = await createGuarded({
                ...createInput,
                approvalDuplicate: "keep_both" as const,
              });
            } else if (!twinIds || twinIds.length === 0) {
              rethrowIfWeakDedup(err, resolvedRef);
              throw err;
            } else if (options?.identityResolutionForTwins === "separate") {
              result = await createGuarded({
                ...createInput,
                approvalDuplicate: "keep_both" as const,
              });
              keptBothForTwins = true;
            } else if (twinIds.length === 1) {
              const decision = await applyIdentityResolution({
                resolution: {
                  verb: "keep_existing",
                  existingEntityId: twinIds[0],
                },
                proposed: {
                  title: op.title ?? null,
                  description: op.description ?? null,
                  content: op.content ?? null,
                  properties: op.properties ?? null,
                },
                ...entityIdentityPorts(entityCaller),
              });
              if (decision.keepBoth) throw err;
              identity = { ...decision.receipt, ref: resolvedRef };
              // Linked exactly like a strong-signal dedup below: counted as
              // already there, and a revert never deletes the existing record.
              result = { id: decision.receipt.entityId, deduplicated: true };
            } else {
              entitiesSkipped.push({
                ref: resolvedRef,
                title: op.title ?? null,
                existingIds: twinIds,
              });
              leaveOut(
                i,
                "A record with this name already exists, so it was left out."
              );
              await settle("entities", "skipped");
              continue;
            }
          }
          if (
            (resolutionDecision?.keepBoth || keptBothForTwins) &&
            (result as { id?: string }).id
          ) {
            identity = {
              verb: "separate",
              entityId: (result as { id: string }).id,
              ref: resolvedRef,
            };
          }
          // A door that answers "proposed" did not create anything. Inside a
          // plan it is a failed step. Outside one there is no entity to carry on
          // with: the old path kept going with an undefined id and died later on
          // whatever wrote it first (live 2026-10-18: "No values to set" from the
          // idempotency link), so the failure now names what happened.
          const proposedInstead =
            (result as { status?: string } | undefined)?.status === "proposed";
          if (planMode && proposedInstead) {
            failPlanStep(
              i,
              "the entity create was routed to a proposal instead of being created"
            );
          } else if (proposedInstead) {
            const filed = (result as { proposalId?: string }).proposalId;
            // A TRPCError, so the receipt's stored sentence IS this one (the
            // failure classifier keeps a tRPC message; a plain Error reads
            // "an internal error occurred") and its class is `conflict`.
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `"${op.title || op.profileSlug}" was routed to review${filed ? ` (proposal ${filed})` : ""} instead of being created, so this graph could not be applied.`,
            });
          }
          realId = (result as { id: string }).id;
          // A caller may report the ACTUAL profile it created (e.g. capture's
          // retry-as-note downgrades the slug); prefer it for the response.
          resultProfileSlug =
            (result as { profileSlug?: string }).profileSlug ?? op.profileSlug;
          // Carry caller-reported salvage/downgrade provenance through (additive).
          degradedFrom = (result as { degradedFrom?: string }).degradedFrom;
          propertiesDropped = (result as { propertiesDropped?: true })
            .propertiesDropped;
          refusedProperties = (
            result as { refusedProperties?: RefusedProperty[] }
          ).refusedProperties;
          // entities.create resolve-then-merge: a strong-signal dedup returns the
          // PRE-EXISTING entity with `deduplicated: true` (it enriched properties +
          // attached roles, but did NOT create a row). Treat it exactly like an
          // existingEntityId link so revert never DELETES the pre-existing entity and
          // the created-count stays honest. If this op carried a long-form `content`
          // body, the merge silently discards it (create only overwrites properties on
          // a dedup) — flag it so the body isn't lost without a trace.
          if ((result as { deduplicated?: boolean }).deduplicated === true) {
            linkedExisting = true;
            // What the merge overwrote on the matched entity (entities.create
            // reports it) — the only undoable trace of a merge.
            const reportedDiff = (
              result as { propertyDiff?: EntityPropertyDiff }
            ).propertyDiff;
            if (reportedDiff) propertyDiff = reportedDiff;
            // B3: entities.create now RECOVERS a dropped body onto the deduped entity
            // when it safely can (no existing body to clobber) and reports the
            // residual via `contentDropped`. Prefer that signal; fall back to the old
            // "any content on a dedup is dropped" heuristic only if an older door
            // omits it.
            const reportedDropped = (result as { contentDropped?: boolean })
              .contentDropped;
            if (reportedDropped !== undefined) {
              if (reportedDropped) contentDropped = true;
            } else if (op.content && op.content.trim().length > 0) {
              contentDropped = true;
            }
          } else {
            created++;
            madeByThisApproval.add(realId);
            // The body document minted with the entity. Direct-write callers
            // report it top-level; the entities.create door carries it on the
            // returned entity row.
            const reportedDocumentId =
              (result as { documentId?: unknown }).documentId ??
              (result as { entity?: { documentId?: unknown } | null }).entity
                ?.documentId;
            if (typeof reportedDocumentId === "string") {
              documentId = reportedDocumentId;
            }
          }
          // Register the op's stable key so a retry under the same namespace links
          // this entity instead of re-creating it. A stable import key is
          // registered with the op's other `externalLinks` below.
          if (options?.idempotency && idemExternalId && !stableLink) {
            await options.idempotency.register(
              realId,
              options.idempotency.provider,
              idemExternalId
            );
          }
          if (idemSeenKey) idemSeenThisCall.add(idemSeenKey);
        }

        // External records this entity mirrors (a connection sync's Google event,
        // contact, …) — registered through the same link door on EVERY resolution
        // path (created, retry-linked, deduped, pinned existing), so an approved
        // import carries its provider links + url + connection immediately instead
        // of waiting for a later sync to adopt the entity.
        if (op.externalLinks && op.externalLinks.length > 0) {
          if (options?.idempotency) {
            for (const link of op.externalLinks) {
              await options.idempotency.register(
                realId,
                link.provider,
                link.externalId,
                {
                  url: link.url ?? null,
                  connectionId: link.connectionId ?? null,
                  ...(link.syncHash ? { syncHash: link.syncHash } : {}),
                  ...(link.sameAs?.length ? { sameAs: link.sameAs } : {}),
                }
              );
            }
          } else {
            logger.warn(
              { ref: op.ref, count: op.externalLinks.length },
              "materialize-composite: op declares externalLinks but the caller passed no link door (idempotency) — links NOT registered"
            );
          }
        }

        registerEntityRef(refToRealId, i, op.ref, realId, !primaryId);
        if (!primaryId) primaryId = realId;
        entities.push({
          ref: op.ref,
          opIndex: i,
          entityId: realId,
          profileSlug: resultProfileSlug,
          linked: linkedExisting,
          ...(op.targetWorkspaceId
            ? { workspaceId: op.targetWorkspaceId }
            : {}),
          ...(opProjectId ? { projectId: opProjectId } : {}),
          ...(degradedFrom ? { degradedFrom } : {}),
          ...(propertiesDropped ? { propertiesDropped: true as const } : {}),
          ...(refusedProperties ? { refusedProperties } : {}),
          ...(contentDropped ? { contentDropped: true as const } : {}),
          ...(documentId ? { documentId } : {}),
          ...(propertyDiff ? { propertyDiff } : {}),
          ...(linkedByRetry ? { linkedByRetry } : {}),
          ...(identity ? { identity } : {}),
        });

        // Declared facets are attached in pass 1.5 below (once every create_entity
        // op has resolved), not here — a facet's `contextRef` may point at an
        // entity created LATER in this same batch, which pass 1 can't resolve yet.
        if (op.facets && op.facets.length > 0) {
          pendingFacetAttaches.push({
            opIndex: i,
            ...(op.ref ? { ref: op.ref } : {}),
            realId,
            facets: op.facets,
          });
        }
        await settle("entities", linkedExisting ? "linked" : "created");
      } catch (err) {
        // A CAPTURE MEMBER APPLIES ON ITS OWN (founder, 3 Dec 2026): a member
        // that cannot be filed is recorded and the rest goes on, instead of
        // stopping the whole capture at the first one ("1 filed · 3 not
        // tried"). Outside `applyWhatItCan`, and for a same-name twin (the
        // reviewer answers that one before anything goes on: B2b), the throw
        // keeps its historic meaning.
        if (!memberFailures || isWeakDedupConflict(err)) throw err;
        memberFailures.push({ opIndex: i, error: err });
        failedMemberRefs.set(`$op${i}`, i);
        if (op.ref) failedMemberRefs.set(op.ref, i);
        // `$primary` names the FIRST entity: when that one failed, an edge to
        // it waits rather than landing on whichever record comes next.
        if (!primaryId && !failedMemberRefs.has(PRIMARY_REF)) {
          failedMemberRefs.set(PRIMARY_REF, i);
        }
        logger.warn(
          { err, ref: op.ref, profileSlug: op.profileSlug },
          "Capture member not filed (the rest of the capture goes on)"
        );
        await settle("entities", "failed");
      }
    }

    // Pass 1.5 — declared facets (Kind + Facets), after every create_entity op
    // has resolved so refToRealId is fully populated: a facet's `contextRef` can
    // now point at ANY entity in the batch, including one created after it.
    // Additive — only ops carrying `facets` AND a caller that opted in via
    // options.facetCaller attach anything. A failed attach is logged and
    // skipped, never discarding the entity.
    //
    // Re-approval idempotency verdict: `FacetRepository.attach` (@synap/database)
    // catches the unique-index violation on (entityId, profileId, contextEntityId,
    // workspaceId) and returns the existing live row instead of throwing —
    // packages/database/src/repositories/facet-repository.ts:194-205. The
    // `entities.attachFacet` tRPC door (facetCaller here) surfaces that returned
    // row as its normal `{ status: "attached" }` success response — it never
    // inspects "was this a fresh insert or a conflict" —
    // packages/api/src/routers/entities.ts:1993-2046. So a same-(entity, profile,
    // context, workspace) facet attach replayed twice is already a no-op success,
    // not an error. In practice a full proposal re-approval can't reach this path
    // at all: `proposals.approve` rejects any non-PENDING proposal up front
    // (packages/api/src/routers/proposals.ts:2231-2235, "Already ${status}"), so
    // this idempotency only matters for a retry WITHIN one approve/import call
    // (e.g. materialize resumed after a partial failure) — no extra guard needed.
    if (options?.facetCaller) {
      for (const { opIndex, ref, realId, facets } of pendingFacetAttaches) {
        currentOpIndex = opIndex;
        for (const facetOp of facets) {
          try {
            const contextEntityId = facetOp.contextRef
              ? resolveCompositeRef(refToRealId, facetOp.contextRef)
              : undefined;
            const attached = await options.facetCaller.attachFacet({
              entityId: realId,
              profileSlug: facetOp.profileSlug,
              status: facetOp.status,
              properties: facetOp.properties,
              ...(contextEntityId ? { contextEntityId } : {}),
              source: materializeSource,
            });
            const facetId = (attached as { facetId?: unknown } | undefined)
              ?.facetId;
            const attachStatus = (attached as { status?: string } | undefined)
              ?.status;
            // `exists`: the entity already wore this role, and the door wrote
            // nothing. Not recorded as a facet THIS write created (its revert
            // must never detach a role the entity had before); still advanced
            // below when the op opted in.
            if (
              (attachStatus === "attached" || attachStatus === "exists") &&
              typeof facetId === "string"
            ) {
              if (attachStatus === "attached") {
                facetResults.push({
                  opIndex,
                  ...(ref ? { ref } : {}),
                  entityId: realId,
                  facetId,
                  profileSlug: facetOp.profileSlug,
                });
              }
              // A role the entity already wore came back unchanged; an
              // opted-in op moves it FORWARD only (never backwards).
              const facetRow = (attached as { facet?: unknown }).facet;
              if (
                facetOp.advanceExisting &&
                facetOp.status &&
                options.facetCaller.updateFacet &&
                facetRow &&
                typeof facetRow === "object"
              ) {
                // What did not apply is said on the receipt, never only
                // logged: the person approved this move and is told if it
                // did not happen (`notApplied` on the op's receipt entry).
                try {
                  const advanced = await advanceExistingFacet(
                    { updateFacet: options.facetCaller.updateFacet },
                    facetRow as AdvanceableFacet,
                    {
                      status: facetOp.status,
                      ...(facetOp.properties
                        ? { properties: facetOp.properties }
                        : {}),
                    },
                    materializeSource
                  );
                  if (advanced === "proposed") {
                    leaveOut(
                      opIndex,
                      `Its ${facetOp.profileSlug} stage did not move to ${facetOp.status}: the move waits for review.`
                    );
                  } else if (advanced === "unjudged") {
                    leaveOut(
                      opIndex,
                      `Its ${facetOp.profileSlug} stage did not move to ${facetOp.status}: its stages have no order to move forward in.`
                    );
                  }
                } catch (err) {
                  logger.warn(
                    { err, facetId, profileSlug: facetOp.profileSlug },
                    "Composite facet advance failed (role kept at its stage)"
                  );
                  leaveOut(
                    opIndex,
                    `Its ${facetOp.profileSlug} stage did not move to ${facetOp.status}: ${shownReason(err)}`
                  );
                }
              }
            } else if (planMode) {
              throw new Error(
                `facet ${facetOp.profileSlug} did not attach (${String((attached as { status?: unknown } | undefined)?.status ?? "no status")})`
              );
            }
          } catch (err) {
            logger.warn(
              { err, entityId: realId, profileSlug: facetOp.profileSlug },
              "Skipping composite facet attach (entity kept)"
            );
            failPlanStep(opIndex, err);
          }
        }
      }
    }

    // ── Plan pass P0b — PROJECT SUBJECTS ───────────────────────────────────
    // After the entities, so a subject may be an entity this plan creates.
    if (planCallers) {
      for (const project of projectResults) {
        const op = operations[project.opIndex];
        if (op.op !== "create_project") continue;
        const subjectEntityId =
          op.subjectEntityId ??
          (op.subjectRef
            ? resolveCompositeRef(refToRealId, op.subjectRef)
            : undefined);
        if (!subjectEntityId) continue;
        currentOpIndex = project.opIndex;
        // A REUSED project (the door matched an existing one by name) is
        // somebody's live project: rebinding its subject from this plan would
        // silently retitle it — the same reason `projects.create` skips the
        // bind on a dedup. The step fails instead of doing half of itself.
        // An import's project reused by name keeps its subject: its members
        // are filed into it, nothing else is touched.
        if (project.linked) {
          failPlanStep(
            project.opIndex,
            `an active project named "${op.name}" already exists (${project.projectId}); the plan would rebind its subject — rename the project step or drop its subject`
          );
          continue;
        }
        try {
          await planCallers.projectCaller.setSubject({
            projectId: project.projectId,
            subjectEntityId,
          });
          project.subjectEntityId = subjectEntityId;
        } catch (err) {
          if (op.resilient !== true) throw err;
          logger.warn(
            { err, ref: op.ref, projectId: project.projectId },
            "create_project: subject not bound (the project stays, with no subject)"
          );
        }
      }
    }

    // ── Pass 1u — ENTITY UPDATES (a Library rebuild's reused container) ───
    // Before relations, so a `parent_of` from the container to a new member
    // resolves through the ref this registers.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "update_entity") continue;
      await applyUpdateOp(i, op);
    }

    // Pass 2 — relations via the shared loop (resolution + create guarded
    // per-relation; a malformed/failed relation is reported and skipped, never
    // discarding the entities already created).
    const relationOpIndexes: number[] = [];
    const heldEdgeOps: number[] = [];
    const relationOps = operations
      .map((op, index) => ({ op, index }))
      .filter(({ op }) => op.op === "create_relation")
      .filter(({ op, index }) => {
        // An edge to a member that failed WAITS for it: not tried now, so it
        // is neither linked nor reported failed, and a later apply of the
        // same request lands it once the member is filed.
        const r = op as Extract<
          CompositeProposalOperation,
          { op: "create_relation" }
        >;
        // An edge to a record the rule left out is skipped, never failed.
        if (heldRefs.has(r.sourceRef) || heldRefs.has(r.targetRef)) {
          heldEdgeOps.push(index);
          return false;
        }
        const on = [r.sourceRef, r.targetRef]
          .map((ref) => failedMemberRefs.get(ref))
          .filter((at): at is number => at !== undefined);
        if (on.length === 0) return true;
        waitingOps.push({ opIndex: index, on: [...new Set(on)] });
        return false;
      })
      .map(({ op, index }) => {
        relationOpIndexes.push(index);
        const r = op as Extract<
          CompositeProposalOperation,
          { op: "create_relation" }
        >;
        return { sourceRef: r.sourceRef, targetRef: r.targetRef, type: r.type };
      });
    for (const index of heldEdgeOps) {
      opNotes.push({
        opIndex: index,
        outcome: "skipped",
        reason:
          "This record isn't yours to change, so no connection was added to it.",
      });
      await settle("relations", "skipped");
    }
    // Ops settle one by one, in `relationOps` order.
    let settledRelations = 0;
    let relationError: string | undefined;
    // A personal connection's edges: every end asked again, in one batch,
    // right before the edges are written.
    let heldEnds = new Set<string>();
    if (options?.matchRule && relationOps.length > 0) {
      const ends: { ref: string; id: string }[] = [];
      for (const r of relationOps) {
        for (const ref of [r.sourceRef, r.targetRef]) {
          try {
            ends.push({ ref, id: resolveCompositeRef(refToRealId, ref) });
          } catch {
            // an unresolvable ref fails in the loop below, as before
          }
        }
      }
      heldEnds = await options.matchRule.edgeEnds(ends);
    }
    relations = await createRelationsFromRefs(
      relationOps,
      refToRealId,
      relationCaller,
      {
        resolveRelationType: options?.resolveRelationType,
        onError: (err, type, refs) => {
          relationError = shownReason(err);
          relationsFailed.push({ ...refs, type, reason: errorReason(err) });
          onRelationError?.(err, type);
        },
        relationExists: options?.idempotency?.relationExists,
        ownedRelationId: options?.idempotency?.ownedRelationId,
        skipEdge: (from, to) => heldEnds.has(from) || heldEnds.has(to),
        onSettled: (outcome: MaterializeOpOutcome, why?: "held") => {
          const reason =
            outcome === "failed"
              ? relationError
              : why === "held"
                ? "This record isn't yours to change, so no connection was added to it."
                : outcome === "skipped"
                  ? "It would connect a record to itself."
                  : undefined;
          opNotes.push({
            opIndex: relationOpIndexes[settledRelations++]!,
            outcome,
            ...(reason ? { reason } : {}),
          });
          return settle("relations", outcome);
        },
      }
    );
    if (planMode && relationsFailed.length > 0) {
      const failed = relationsFailed[0];
      const at = relationOps.findIndex(
        (r) =>
          r.sourceRef === failed.sourceRef &&
          r.targetRef === failed.targetRef &&
          r.type === failed.type
      );
      const failedAt = relationOpIndexes[at] ?? relationOpIndexes[0];
      failPlanStep(
        failedAt,
        failed.reason,
        opNotes.find((n) => n.opIndex === failedAt)?.reason ??
          "The connection could not be made."
      );
    }

    if (planCallers) {
      // The steps that WAIT on something in this plan (a `blocked_by` FROM
      // them, P2 below): born planned unless they say startNow (P4).
      const waiting = new Set(
        planSessionEdges(operations)
          .filter((e) => e.type === "blocked_by")
          .flatMap((e) => ("ref" in e.from ? [e.from.ref] : []))
      );
      // A wait on a decision or a goal is a wait too (P4): a step whose ONLY
      // blocker is a cross-kind link is born planned, not active.
      for (const e of planCrossKindEdges(operations)) {
        if ("ref" in e.from) waiting.add(e.from.ref);
      }
      // ── Plan pass PT — GOALS, parents before children ──────────────────
      // Before every session, so a session's `trackRef` resolves AT create
      // (it is born in its goal, like `start_session` + `trackId`). The goal
      // it serves is passed at start when it exists (an existing id, or an
      // in-plan goal started earlier in this pass).
      for (const i of trackOpsRootFirst(operations)) {
        const op = operations[i];
        if (op.op !== "create_track") continue;
        currentOpIndex = i;
        const projectId =
          op.projectId ??
          (op.projectRef
            ? resolveCompositeRef(refToRealId, op.projectRef)
            : undefined);
        if (!projectId) {
          failPlanStep(i, "a goal lives in a project: none was given");
          continue;
        }
        // Added after filing, it was never filled in: its checks would be
        // missing, and nobody was shown that.
        if (op.playbookId && !op.goalOrigin) {
          failPlanStep(
            i,
            `goal "${op.name}" names a template that was not filled in when this was filed: file it again`
          );
          continue;
        }
        const parentGoalId =
          op.parentGoalId ??
          (op.parentRef
            ? trackResults.find((t) => t.ref === op.parentRef)?.trackId
            : undefined);
        const track = await planCallers.trackCaller.create({
          name: op.name,
          projectId,
          ...(op.direction ? { direction: op.direction } : {}),
          ...(op.kpi ? { kpi: op.kpi } : {}),
          ...(op.criteria ? { criteria: op.criteria } : {}),
          ...(op.workKind ? { workKind: op.workKind } : {}),
          ...(op.endState ? { endState: op.endState } : {}),
          ...(parentGoalId ? { parentGoalId } : {}),
          ...(op.uncertainty ? { uncertainty: op.uncertainty } : {}),
          ...(op.dropConditions ? { dropConditions: op.dropConditions } : {}),
          ...(op.goalOrigin
            ? { id: op.id, params: op.params, goalOrigin: op.goalOrigin }
            : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, track.id, false);
        trackResults.push({
          ref: op.ref,
          opIndex: i,
          trackId: track.id,
          ...(track.linked ? { linked: true } : {}),
        });
        // A LIVE goal of that name was handed back: somebody's goal. Placing
        // it or making it wait from this plan would change it silently — the
        // same reason a reused project's subject is never rebound.
        if (
          track.linked &&
          (parentGoalId ||
            (op.blockedByRefs?.length ?? 0) +
              (op.blockedByTrackIds?.length ?? 0) >
              0)
        ) {
          failPlanStep(
            i,
            `a live goal named "${op.name}" already exists in this project (${track.id}); the plan would place it or make it wait — rename the goal step, or file the sessions with its trackId`
          );
        }
      }
      // Goal → goal `blocked_by`, once every goal exists (either direction).
      for (const result of trackResults) {
        const op = operations[result.opIndex];
        if (op.op !== "create_track") continue;
        const blockerTrackIds = [
          ...(op.blockedByRefs ?? []).map((ref) =>
            resolveCompositeRef(refToRealId, ref)
          ),
          ...(op.blockedByTrackIds ?? []),
        ];
        if (blockerTrackIds.length === 0) continue;
        currentOpIndex = result.opIndex;
        const { linkIds } = await planCallers.trackCaller.addBlockers({
          trackId: result.trackId,
          blockerTrackIds,
        });
        result.blockerLinkIds = linkIds;
      }

      // ── Plan pass P1 — SESSIONS, parents before children ───────────────
      for (const i of sessionOpsRootFirst(operations)) {
        const op = operations[i];
        if (op.op !== "create_session") continue;
        currentOpIndex = i;
        // The parent, when it exists already: an existing id, or an in-plan
        // session created earlier in this pass (looked up among the sessions
        // only, so a ref naming another kind never reaches the door). A parent
        // not created yet falls back to the P2 edge alone.
        const inPlanParent = op.parentRef
          ? sessionResults.find((s) => s.ref === op.parentRef)
          : undefined;
        const parentSessionId =
          op.parentSessionId ?? inPlanParent?.sessionId ?? null;
        const session = await planCallers.sessionCaller.create({
          title: op.title ?? null,
          goal: op.goal,
          subjectEntityId:
            op.subjectEntityId ??
            (op.subjectRef
              ? resolveCompositeRef(refToRealId, op.subjectRef)
              : null),
          projectId:
            op.projectId ??
            (op.projectRef
              ? resolveCompositeRef(refToRealId, op.projectRef)
              : null),
          expectedOutputs: op.expectedOutputs ?? [],
          criteria: op.criteria ?? [],
          parentSessionId,
          ...(op.startNow === true ? { startNow: true } : {}),
          ...(waiting.has(op.ref) ? { awaitsBlockers: true } : {}),
          ...(op.plannedFor ? { plannedFor: op.plannedFor } : {}),
          ...(op.dueBy ? { dueBy: op.dueBy } : {}),
          trackId:
            op.trackId ??
            (op.trackRef
              ? resolveCompositeRef(refToRealId, op.trackRef)
              : null),
        });
        registerEntityRef(refToRealId, i, op.ref, session.id, false);
        sessionResults.push({
          ref: op.ref,
          opIndex: i,
          sessionId: session.id,
          ...(session.linked ? { linked: true } : {}),
        });
      }

      // ── Plan pass P2r — RE-PLAN EDITS on existing steps ─────────────────
      // BEFORE any edge is added: a re-plan that reverses a dependency drops
      // A → B before it adds B → A, so the cycle refusal never meets the edge
      // it is replacing. A step's own fields go through THE session update
      // door, then the blocked_by edges the re-plan drops.
      for (let i = 0; i < operations.length; i++) {
        const op = operations[i];
        if (op.op !== "update_session") continue;
        currentOpIndex = i;
        const { before, after } = await planCallers.sessionCaller.update({
          sessionId: op.sessionId,
          patch: op.patch,
        });
        sessionUpdateResults.push({
          ref: op.ref,
          opIndex: i,
          sessionId: op.sessionId,
          before,
          after,
        });
      }
      for (let i = 0; i < operations.length; i++) {
        const op = operations[i];
        if (op.op !== "remove_link") continue;
        currentOpIndex = i;
        const toKind: PlanBlockerKind = op.toEntityId
          ? "entity"
          : op.toTrackId
            ? "track"
            : "session";
        const toId = op.toEntityId ?? op.toTrackId ?? op.toSessionId ?? "";
        const { removed } = await planCallers.linkCaller.remove({
          fromSessionId: op.fromSessionId,
          toKind,
          toId,
        });
        linkRemovalResults.push({
          opIndex: i,
          fromSessionId: op.fromSessionId,
          toKind,
          toId,
          removed,
        });
      }

      // ── Plan pass P2 — SESSION EDGES (parent + blockers + link ops) ────
      // After EVERY session exists, so an edge may point either way in the
      // plan. One list, derived by the same function the preflight checked.
      for (const edge of planSessionEdges(operations)) {
        currentOpIndex = edge.opIndex;
        const endpoint = (end: PlanSessionEdge["from"]) =>
          "ref" in end
            ? resolveCompositeRef(refToRealId, end.ref)
            : end.sessionId;
        const fromSessionId = endpoint(edge.from);
        const toSessionId = endpoint(edge.to);
        const link = await planCallers.linkCaller.create({
          type: edge.type,
          fromSessionId,
          toSessionId,
        });
        linkResults.push({
          opIndex: edge.opIndex,
          type: edge.type,
          fromSessionId,
          toSessionId,
          requested: {
            from: "ref" in edge.from ? edge.from.ref : edge.from.sessionId,
            to: "ref" in edge.to ? edge.to.ref : edge.to.sessionId,
          },
          ...(link.linkId ? { linkId: link.linkId } : {}),
          ...(link.preExisting ? { preExisting: true as const } : {}),
        });
      }

      // ── Plan pass P2x — STEP → DECISION / GOAL edges ───────────────────
      // After every session and goal exists (P1, PT), and every entity (pass
      // 1): THE governed dependency door, approved by this plan.
      for (const edge of planCrossKindEdges(operations)) {
        currentOpIndex = edge.opIndex;
        const fromSessionId =
          "ref" in edge.from
            ? resolveCompositeRef(refToRealId, edge.from.ref)
            : edge.from.sessionId;
        const toId =
          "ref" in edge.to
            ? resolveCompositeRef(refToRealId, edge.to.ref)
            : edge.to.id;
        const link = await planCallers.linkCaller.createCrossKind({
          fromSessionId,
          toKind: edge.to.kind,
          toId,
          ...(edge.option ? { option: edge.option } : {}),
        });
        crossLinkResults.push({
          opIndex: edge.opIndex,
          fromSessionId,
          toKind: edge.to.kind,
          toId,
          requested: {
            from: "ref" in edge.from ? edge.from.ref : edge.from.sessionId,
            to: "ref" in edge.to ? edge.to.ref : edge.to.id,
          },
          ...(link.linkId ? { linkId: link.linkId } : {}),
          ...(link.preExisting ? { preExisting: true as const } : {}),
        });
      }

      // ── Plan pass P3 — DOCUMENTS ────────────────────────────────────────
      // Last of the plan's objects: a document may attach to an entity or be
      // recorded as a session's output, and nothing in the plan points AT a
      // document — so a failure here leaves the least to compensate.
      for (let i = 0; i < operations.length; i++) {
        const op = operations[i];
        if (op.op !== "create_document") continue;
        currentOpIndex = i;
        // A document on a record a personal connection's rule leaves alone.
        if (options?.matchRule) {
          const onHeld = !!op.entityRef && heldRefs.has(op.entityRef);
          const guard = op.entityId
            ? options.matchRule.guardFor(op, op.ref)
            : undefined;
          if (
            onHeld ||
            (guard && op.entityId && (await guard(op.entityId)) !== "own")
          ) {
            heldRefs.add(op.ref);
            leaveOut(
              i,
              "This record isn't yours to change, so nothing was written on it."
            );
            continue;
          }
        }
        const entityId =
          op.entityId ??
          (op.entityRef
            ? resolveCompositeRef(refToRealId, op.entityRef)
            : null);
        const sessionId =
          op.sessionId ??
          (op.sessionRef
            ? resolveCompositeRef(refToRealId, op.sessionRef)
            : null);
        const document = await planCallers.documentCaller.create({
          title: op.title,
          content: op.content,
          entityId,
          sessionId,
          expectedLabel: op.expectedLabel ?? null,
          home: op.home ?? null,
        });
        registerEntityRef(refToRealId, i, op.ref, document.id, false);
        documentResults.push({
          ref: op.ref,
          opIndex: i,
          documentId: document.id,
          ...(entityId ? { attachedEntityId: entityId } : {}),
          ...(sessionId ? { recordedOnSessionId: sessionId } : {}),
        });
      }
    }

    // ── Pass 3 — Rule Loop RULE ops (NS1) ──────────────────────────────────
    // Runs LAST so `factRef` / `behaviourRefs` resolve against the fully
    // populated map (skills + automations from pass 0, entities from pass 1).
    // Resolution is `resolveCompositeRef` — the same helper relations use — so a
    // ref may be an in-batch op ref OR a real UUID for a pre-existing object.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_rule") continue;
      currentOpIndex = i;
      if (!options?.ruleCaller) {
        // Unreachable — the fail-closed preflight above already refused this
        // batch. Kept as a narrowing guard that THROWS (never skips), so the
        // silent-skip shape cannot come back by way of a refactor.
        throw new Error(
          "materializeCompositeGraph: create_rule op reached pass execution with no ruleCaller (preflight bypassed)"
        );
      }
      try {
        const factSkillId = op.factRef
          ? resolveCompositeRef(refToRealId, op.factRef)
          : undefined;
        const automationIds = (op.behaviourRefs ?? []).map((behaviourRef) =>
          resolveCompositeRef(refToRealId, behaviourRef)
        );
        const created = await options.ruleCaller.create({
          intent: op.intent,
          scope: op.scope,
          ...(factSkillId ? { factSkillId } : {}),
          automationIds,
        });
        registerEntityRef(refToRealId, i, op.ref, created.id, false);
        ruleResults.push({
          ref: op.ref,
          opIndex: i,
          ruleId: created.id,
          ...(factSkillId ? { factSkillId } : {}),
          automationIds,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref },
          "Skipping create_rule op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    // ── Pass 5 — LISTS (`create_view`) ─────────────────────────────────────
    // LAST, so every member ref resolves against the fully populated map
    // (entities from pass 1, a group container included). Through the
    // EXISTING `views.create` door. Per-op resilient: a list that fails never
    // discards the things it was meant to list.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_view") continue;
      currentOpIndex = i;
      if (!options?.viewCaller) {
        // Unreachable — the fail-closed preflight above already refused this
        // batch. Kept as a narrowing guard that THROWS (never skips).
        throw new Error(
          "materializeCompositeGraph: create_view op reached pass execution with no viewCaller (preflight bypassed)"
        );
      }
      try {
        const entityIds = [
          ...new Set(
            (op.entityRefs ?? []).map((ref) =>
              resolveCompositeRef(refToRealId, ref)
            )
          ),
        ];
        const containerEntityId = op.containerRef
          ? resolveCompositeRef(refToRealId, op.containerRef)
          : undefined;
        // Pinned to an import's project that was not made: not made either.
        if (projectNotMade(op.projectRef)) {
          logger.warn(
            { ref: op.ref, projectRef: op.projectRef },
            "Skipping create_view op: its project was not made (batch continues)"
          );
          leaveOut(i, "Its project was not created.");
          continue;
        }
        const pinnedProjectId =
          op.projectId ??
          (op.projectRef
            ? resolveCompositeRef(refToRealId, op.projectRef)
            : undefined);
        const viewWorkspaceId = spaceOf(op);
        const created = await options.viewCaller.create({
          name: op.name,
          viewType: op.viewType,
          ...(viewWorkspaceId ? { workspaceId: viewWorkspaceId } : {}),
          ...(op.scopeProfileSlugs?.length
            ? { scopeProfileSlugs: op.scopeProfileSlugs }
            : {}),
          entityIds,
          ...(containerEntityId ? { containerEntityId } : {}),
          ...(op.config ? { config: op.config } : {}),
          ...(op.filters?.length ? { filters: op.filters } : {}),
          ...(pinnedProjectId ? { projectId: pinnedProjectId } : {}),
          ...(op.stableKey ? { stableKey: op.stableKey } : {}),
        });
        registerEntityRef(refToRealId, i, op.ref, created.id, false);
        viewResults.push({
          ref: op.ref,
          opIndex: i,
          viewId: created.id,
          entityIds,
          ...(containerEntityId ? { containerEntityId } : {}),
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_view op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    // ── Pass 5b — CELLS (`create_cell`, a playbook's UI) ──────────────────
    // Through the ONE cell door, which checks the source again (mount,
    // sandbox, no network). Per-op resilient: a cell that fails leaves the
    // views beside it, and the binding that names it is skipped below.
    const cellKeyByRef = new Map<string, string>();
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "create_cell") continue;
      currentOpIndex = i;
      if (!options?.cellCaller) {
        throw new Error(
          "materializeCompositeGraph: create_cell op reached pass execution with no cellCaller (preflight bypassed)"
        );
      }
      try {
        const defined = await options.cellCaller.define({
          name: op.name,
          rendererSource: op.rendererSource,
          ...(op.description ? { description: op.description } : {}),
          workspaceId: spaceOf(op) ?? null,
          ...(op.contentKind ? { contentKind: op.contentKind } : {}),
        });
        cellKeyByRef.set(op.ref, defined.typeKey);
        cellResults.push({
          ref: op.ref,
          opIndex: i,
          cellId: defined.id,
          typeKey: defined.typeKey,
          workspaceId: defined.workspaceId,
          created: defined.created,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref, name: op.name },
          "Skipping create_cell op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    // ── Pass 5c — BINDINGS (`bind_renderer`) ──────────────────────────────
    // After the cells, so a `cellRef` resolves to the key its cell got. A
    // binding whose cell did not land is skipped, named — never bound to a
    // key that names nothing.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (op.op !== "bind_renderer") continue;
      currentOpIndex = i;
      if (!options?.rendererCaller) {
        throw new Error(
          "materializeCompositeGraph: bind_renderer op reached pass execution with no rendererCaller (preflight bypassed)"
        );
      }
      try {
        const cellKey = op.cellRef ? cellKeyByRef.get(op.cellRef) : op.cellKey;
        if (!cellKey) {
          throw new Error(
            `bind_renderer "${op.ref}": its cell "${op.cellRef}" was not defined, so there is nothing to bind`
          );
        }
        // A target this batch made (`target.ref`) resolves to its real id.
        const targetId = op.target.ref
          ? resolveCompositeRef(refToRealId, op.target.ref)
          : (op.target.id as string);
        const bound = await options.rendererCaller.bind({
          targetKind: op.target.kind,
          targetId,
          slot: op.slot,
          scope: op.scope,
          workspaceId: spaceOf(op) ?? null,
          cellKey,
        });
        rendererResults.push({
          ref: op.ref,
          opIndex: i,
          bindingId: bound.bindingId,
          targetKind: op.target.kind,
          targetId,
          slot: op.slot,
          scope: op.scope,
          cellKey,
        });
      } catch (err) {
        logger.warn(
          { err, ref: op.ref },
          "Skipping bind_renderer op (batch continues)"
        );
        failPlanStep(i, err);
      }
    }

    // ── Pass 6 — CONFIG UPDATES (a Library rebuild) ───────────────────────
    // Last: a rebuild's change to the Tools / Templates / Rules / Lists an
    // earlier bundle made. Nothing in the batch points AT an update, so it
    // may run after every create.
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (!isUpdateOperation(op) || op.op === "update_entity") continue;
      await applyUpdateOp(i, op);
    }
  } catch (err) {
    // Outside a plan a throw keeps its historic meaning: it propagates, and
    // whatever landed before it stays (the per-op resilience above is what
    // limits that). Inside a plan, nothing is allowed to half-land.
    if (!planMode || !planCallers) {
      // Say what stayed, so the receipt records it (`PartialMaterialization`).
      if (!planMode && err && typeof err === "object") {
        PARTIAL_BY_ERROR.set(err, {
          operations,
          result: buildResult(),
          failedOpIndex: currentOpIndex,
          ...(memberFailures?.length ? { memberFailures } : {}),
          ...(waitingOps.length > 0 ? { waiting: waitingOps } : {}),
        });
      }
      throw err;
    }
    const failedOp = operations[currentOpIndex];
    const failedRef = (failedOp as { ref?: unknown } | undefined)?.ref;
    const failure: PlanStepFailure =
      err instanceof PlanStepAbort
        ? err.failure
        : {
            opIndex: currentOpIndex,
            ...(typeof failedRef === "string" && failedRef
              ? { ref: failedRef }
              : {}),
            op: failedOp?.op ?? "create_entity",
            reason: errorReason(err),
          };
    const applied = buildResult();
    let compensation: PlanCompensationReport;
    try {
      compensation = await planCallers.compensate(applied);
    } catch (compensateErr) {
      // The undo itself failed: name EVERY applied row as not compensated
      // rather than reporting a clean rollback that did not happen.
      logger.error(
        { err: compensateErr, failure },
        "materializeCompositeGraph: plan compensation failed — applied rows remain"
      );
      compensation = {
        undone: {},
        notCompensated: appliedRowsOf(applied).map((row) => ({
          ...row,
          reason: `compensation failed: ${errorReason(compensateErr)}`,
        })),
      };
    }
    const planError = new CompositePlanApplyError([failure], compensation);
    FAILED_PLAN_BY_ERROR.set(planError, {
      applied,
      shown: err instanceof PlanStepAbort ? err.shown : shownReason(err),
    });
    throw planError;
  }

  // Every remaining operation (config, plan, updates) has settled with the
  // call: `done` reaches `total` once, here.
  if (options?.onProgress) {
    progress.phase = "finishing";
    progress.done = progress.total;
    await options.onProgress({ ...progress });
  }
  // Applied what it could, but not all of it: the first failed member's own
  // error is thrown (its class and sentence are the request's), carrying what
  // landed, every failed member and every op waiting on one.
  const firstFailure = memberFailures?.[0];
  if (firstFailure) {
    const err =
      firstFailure.error && typeof firstFailure.error === "object"
        ? firstFailure.error
        : new Error(String(firstFailure.error));
    PARTIAL_BY_ERROR.set(err, {
      operations,
      result: buildResult(),
      failedOpIndex: firstFailure.opIndex,
      memberFailures: memberFailures!,
      ...(waitingOps.length > 0 ? { waiting: waitingOps } : {}),
    });
    throw err;
  }
  return buildResult();
}
