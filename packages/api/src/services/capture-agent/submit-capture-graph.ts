/**
 * submitCaptureGraph — the shared core of the `POST /api/hub/capture/graph` door.
 *
 * Extracted from the Hono route handler (routers/hub-protocol/rest/capture.ts) so
 * BOTH the HTTP door AND in-process producers (the Cal.com booking webhook, the
 * Cal.com backfill poller) create the SAME one-reviewable-composite proposal
 * through the SAME code path — within-batch dedup → persisted-entity dedup → the
 * governed composite proposal. No hand-rolled entity writer.
 *
 * The route keeps its own request parsing + ref validation and calls this with
 * already-validated arrays. In-process callers build the arrays via a mapper
 * (which guarantees valid refs) and call this directly.
 *
 * TWO TERMINALS, ONE CORE (mode DERIVED from identity, never a caller flag):
 *   - agent mode (`agentUserId` present): the graph is scored against the ONE
 *     agent policy evaluator (`resolveAgentGovernanceDecision`). All-or-nothing:
 *     when EVERY op auto-approves (and there are no channel bindings) it is
 *     MATERIALIZED now as a direct operator write + recorded `auto_approved`
 *     (revertible). Any non-approvable op → the whole graph proposes.
 *   - pending (webhooks/cron, agent-propose, and the human confirm door): the
 *     durable `import.graph` pending proposal — the plan the human confirms via
 *     `proposals.approve`. This is what makes an abandoned plan a VISIBLE
 *     uncommitted proposal instead of a silent false-success.
 */

import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { boundRawSourceText } from "./capture-narrative.js";
import {
  materializedReceiptState,
  type CaptureReceiptState,
} from "./capture-receipt-state.js";

import {
  db,
  extractIdentitySignals,
  and,
  eq,
  or,
  inArray,
  isNull,
  entities,
  proposals,
  ProposalStatus,
  ownerPrivateVisibleWhere,
  getWorkspaceMembership,
  ProfileResolutionService,
  PropertyValidationService,
  moveMisnamedLifecycle,
  resolveGraphWorkspaceFromSlugs,
  reservedEntityKindReason,
  type WorkspacePlacement,
  type ModeledField,
  deriveProposalProjectId,
  assertNoUnfiledAskDefinition,
} from "@synap/database";
import {
  authoredByUser,
  getAgentFocusProjectId,
} from "../agent-identity-service.js";
import type { PendingWorkspaceSwitch } from "../../lib/workspace-decision.js";
import { createLogger } from "@synap-core/core";
import {
  isDomainOperation,
  type HubWriteSource,
  type CompositeProposalOperation,
  type CompositeCreateAutomationOp,
  type CompositeCreateDocumentOp,
  type CompositeCreateLinkOp,
  type CompositeCreateProjectOp,
  type CompositeCreateRuleOp,
  type CompositeCreatePlaybookOp,
  type CompositeCreateViewOp,
  type CompositeCreateCellOp,
  type CompositeBindRendererOp,
  type CompositeCreateWorkspaceOp,
  type CompositeDefineKindOp,
  type CompositeDeclareLifecycleOp,
  type CompositeUpdateOperation,
  type CompositeCreateSessionOp,
  type CompositeCreateSkillOp,
  type CompositeCreateTrackOp,
  type CompositeRemoveLinkOp,
  type CompositeUpdateSessionOp,
  type PlaceDouble,
  type PlanProjectEvidence,
} from "@synap-core/types/proposals";
import { buildPlanCallers } from "../../utils/plan-callers.js";
import { onceApproved } from "../document-home/document-home.js";
import { preflightPlanOperations } from "./capture-plan-preflight.js";
import { doublesInPlan, placeDoubleReply } from "../projects/place-double.js";
import { completeKnowledgeProposalProperties } from "../proposals/complete-knowledge-proposal.js";
import {
  CAPTURE_PLAN_KEYS,
  hasComposedSteps,
  planOperationKeyProblems,
  planStepSummaries,
  type CapturePlanProblem,
  type PlanStepSummary,
} from "./capture-plan.js";
import {
  createEventBackedProposal,
  createAutoApprovedProposal,
} from "../../utils/event-backed-proposal.js";
import {
  materializeCompositeGraph,
  readPartialMaterialization,
  type MaterializeRelationFailure,
} from "../../utils/materialize-composite.js";
import {
  memberRepairsOf,
  partialApplyOf,
  type ProposalPartialApply,
} from "../proposals/member-fixes.js";
import { makeExternalLinkIdempotency } from "../../utils/entity-link-idempotency.js";
import {
  computeCaptureGraphIdempotencyKey,
  findPriorCaptureGraphProposal,
} from "../../utils/pending-capture-dedup.js";
import {
  requiredLinkWarnings,
  type DuplicateCheck,
  type RequiredLinkCheck,
} from "@synap-core/types/proposals";
import { checkRequiredLinksForGraph } from "../links/required-links.js";
import {
  findDuplicateCandidates,
  loadOwnPendingCreates,
  mergeDuplicateChecks,
  type PendingQueue,
} from "../duplicates/find-duplicate-candidates.js";
import { openLink } from "../../utils/deep-links.js";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";
import {
  assertCaptureMayBeFiled,
  captureGraphMemberVerdict,
  readCaptureSessionRule,
} from "./capture-graph-governance.js";
import {
  AGENT_PERSON_NOT_MEMBER,
  gateAdmitsWorkspace,
  refuseAtAgentPendingCap,
} from "../../utils/permission-check.js";
import {
  FencedPlanStepError,
  fenceCaptureGraphOperations,
  fencedCaptureDefaultSpace,
  grantMayLinkRecord,
} from "./fenced-capture-graph.js";
import { teamRoleCaptureDenial } from "../../utils/team-role-write-check.js";
import { fillPlanGoalTemplates } from "./plan-goal-templates.js";
import { buildRuleLoopCallers } from "../../utils/rule-loop-callers.js";
import {
  buildMaterializedRecord,
  materializedIdsOf,
  runMaterializationUnderReceipt,
  stampMaterialized,
  type MaterializedIds,
} from "../proposals/stamp-materialized.js";
import { loadRelationTypeValidator } from "../../utils/relation-types.js";
import {
  assertCaptureProjectPinVisible,
  resolveCaptureProjectRef,
} from "./resolve-capture-project.js";
import {
  storedScopeOfProposal,
  type StoredCaptureScope,
} from "./stored-capture-scope.js";
import {
  nearTwinAdvice,
  nearTwinAdviceWarnings,
  nearTwinEvidenceOps,
  nearTwinRefusal,
  nearTwinWarnings,
  withoutDeclaredDistinct,
  type NearTwinAdvice,
  type NearTwinRefusal,
} from "./capture-near-twin.js";
import { refusingTwins } from "../duplicates/near-twin.js";
import {
  collapseDuplicateEntities,
  type CaptureGraphEntity,
  type CaptureGraphRelation,
  type CaptureGraphBinding,
} from "../../routers/hub-protocol/rest/_capture-graph-dedup.js";
import {
  computeImportHomes,
  stampScopeAwareHomesOnOps,
} from "../import/structuring.js";

const logger = createLogger({ module: "submit-capture-graph" });

/** One flagged create_entity op that fails its EFFECTIVE schema at propose time. */
export interface CaptureGraphInvalidEntity {
  /** Human label for the reviewer/agent (op title, falling back to its ref). */
  label: string;
  profileSlug: string;
  /** Validator messages, each already naming a missing-required/type violation. */
  errors: string[];
}

/**
 * A create_entity op carrying property keys its profile does not model. They
 * are still STORED verbatim (the validator's flexible-schema tolerance), so
 * this is advisory, never a rejection. A capture used to accept them in
 * silence — that is how `knowledgeform` (for `knowledgeForm`) reached a pod as
 * a key nothing reads. Same entries the entity doors put on their receipt.
 */
export interface CaptureGraphUnmodeledEntity {
  label: string;
  profileSlug: string;
  /** `movedTo`: the kind's status field, where the pod stored the value. */
  unmodeled: Array<{ key: string; didYouMean?: string; movedTo?: string }>;
}

/**
 * What each kind in the graph DOES model, by profile slug, through the lens
 * the graph was validated in — the validator's own `modeled` list. Without it
 * an `unmodeled` report only said what was wrong, never what was right.
 */
export type CaptureGraphModeledFields = Record<string, ModeledField[]>;

/** The `modeledFields` entries for the kinds an `unmodeled` report names. */
function modeledFieldsFor(
  unmodeled: CaptureGraphUnmodeledEntity[],
  modeledFields: CaptureGraphModeledFields
): CaptureGraphModeledFields {
  const out: CaptureGraphModeledFields = {};
  for (const u of unmodeled) {
    const fields = modeledFields[u.profileSlug];
    if (fields) out[u.profileSlug] = fields;
  }
  return out;
}

/**
 * A capture graph carried a `create_entity` op that CANNOT materialize — a
 * required property is missing (or a value fails its type/constraint). A graph
 * is atomic, so the WHOLE graph is rejected and NOTHING is queued: the failure
 * is raised HERE, at submit, instead of surfacing when the human approves.
 *
 * The message is model-facing (MCP renders `.message` via `toSafeToolError`;
 * the REST door returns it as a 400) — it names each flagged entity + its
 * missing required property, with a soft hint for the artifact-backed case.
 */
export class CaptureGraphValidationError extends Error {
  readonly invalidEntities: CaptureGraphInvalidEntity[];
  /** Plan structure / ownership problems (connected plans only). */
  readonly planProblems: CapturePlanProblem[];
  constructor(
    invalidEntities: CaptureGraphInvalidEntity[],
    planProblems: CapturePlanProblem[] = []
  ) {
    const n = invalidEntities.length;
    const planLines = planProblems.map(
      (p) =>
        `• ${p.op === "create_relation" ? "relation" : "plan step"} ${p.op}${
          p.ref ? ` "${p.ref}"` : ""
        } (#${p.opIndex}): ${p.message}`
    );
    const lines = invalidEntities.map((e) => {
      const needsArtifact = e.errors.some((m) =>
        /'storageKey' is required/.test(m)
      );
      const hint = needsArtifact
        ? " — this profile needs an uploaded artifact; it can't be created by reference (capture it as a note, or upload the file first)"
        : "";
      return `• "${e.label}" (${e.profileSlug}): ${e.errors.join("; ")}${hint}`;
    });
    super(
      n > 0
        ? `Capture rejected — ${n} entit${n === 1 ? "y" : "ies"} can't be created as described, so nothing was queued:\n${[...lines, ...planLines].join("\n")}\nFix or drop the flagged entit${n === 1 ? "y" : "ies"} and resubmit.`
        : `Plan rejected — ${planProblems.length} problem${planProblems.length === 1 ? "" : "s"}, so nothing was queued:\n${planLines.join("\n")}\nFix every step above and resubmit.`
    );
    this.name = "CaptureGraphValidationError";
    this.invalidEntities = invalidEntities;
    this.planProblems = planProblems;
  }
}

/**
 * A connected PLAN riding a capture graph: the non-entity steps, each with a
 * `ref` in the SAME namespace as `entities[].ref`. Shapes are the composite
 * ops minus their discriminant (see `CompositeCreateSessionOp` et al.).
 */
export interface CapturePlanInput {
  sessions?: Array<Omit<CompositeCreateSessionOp, "op">>;
  documents?: Array<Omit<CompositeCreateDocumentOp, "op">>;
  /** `evidence` is server-stamped; the capture doors refuse a caller's. */
  projects?: Array<Omit<CompositeCreateProjectOp, "op" | "evidence">>;
  links?: Array<Omit<CompositeCreateLinkOp, "op">>;
  /** Goals (`create_track`), started before the sessions that join them. */
  tracks?: Array<Omit<CompositeCreateTrackOp, "op">>;
  /**
   * RE-PLAN edits on existing steps (`update_session`, `remove_link`),
   * carried WITH their discriminant. Both capture doors (`synap_capture`
   * declares them; Hub REST); `synap_revise_proposal` takes them as
   * operations.
   */
  edits?: Array<CompositeUpdateSessionOp | CompositeRemoveLinkOp>;
  /**
   * ── Rule Loop config steps (NS1) ─────────────────────────────────────
   * The FACT (an instruction `skills` row), the BEHAVIOUR (an `automations`
   * row) and the `rule` that remembers the pair. They ride the SAME proposal
   * and the SAME `ref` namespace as everything above, which is the point: a
   * `create_automation` whose flow names a skill this batch creates resolves,
   * because the materializer runs pass 0a (skills) to completion before pass
   * 0b (automations) and the automation door's catalog check is a live read.
   *
   * `enabled` on an automation is the status asked for: a person's approval
   * of the batch keeps it (absent = active); an agent's automation no person
   * approved is born draft.
   */
  skills?: Array<Omit<CompositeCreateSkillOp, "op">>;
  automations?: Array<Omit<CompositeCreateAutomationOp, "op">>;
  rules?: Array<Omit<CompositeCreateRuleOp, "op">>;
  /**
   * DRAFT processes for a kind ("Draft a process for this"). Always born
   * `draft`; materialized through `playbooks.create`.
   */
  playbooks?: Array<Omit<CompositeCreatePlaybookOp, "op">>;
  /**
   * Lists over this bundle's things (import Build). `entityRefs` /
   * `containerRef` share the entity ref namespace; materialized through
   * `views.create`.
   */
  views?: Array<Omit<CompositeCreateViewOp, "op">>;
  /**
   * A playbook's UI: generated cells and the object pages they show on. A
   * renderer's `target.ref` / `cellRef` name steps of this plan.
   */
  cells?: Array<Omit<CompositeCreateCellOp, "op">>;
  renderers?: Array<Omit<CompositeBindRendererOp, "op">>;
  /**
   * A domain: its space, its kinds and their lifecycles. Every other step may
   * live in the space (`workspaceRef`) and name the kinds (`subjectProfileRef`,
   * `kindRef`); the person approves the whole domain once.
   */
  workspaces?: Array<Omit<CompositeCreateWorkspaceOp, "op">>;
  kinds?: Array<Omit<CompositeDefineKindOp, "op">>;
  lifecycles?: Array<Omit<CompositeDeclareLifecycleOp, "op">>;
  /**
   * Changes to rows an earlier bundle made (a Library rebuild): a Tool's
   * body, a Template's goal, a List's name, the group container's note.
   * Carried WITH their discriminant — each names its own door. Never a twin:
   * a rebuild that finds its earlier row updates it.
   */
  updates?: CompositeUpdateOperation[];
}

/** One plan step on a submit receipt — self-describing for the reviewer/agent. */
export interface CapturePlanStepReceipt extends PlanStepSummary {
  /**
   * `pending`: nothing exists yet, `id` is null — ids are assigned when the
   * plan applies, and are then read off the proposal's
   * `data.materialized.byOp[ref]`. `applied`: `id` is the live row.
   */
  state: "pending" | "applied";
  id: string | null;
  /** `create_project` only: the pod's evidence verdict. */
  evidence?: PlanProjectEvidence;
  /** The space (or project) this step is the twin of, and the sentence. */
  doubles?: PlaceDouble & { say: string };
  /** An applied skill step with a slug: the call that loads it. */
  loadWith?: string;
}

// The one list of step arrays (`capture-plan.ts`) names exactly this input's
// keys, in both directions.
const _planKeysAreInputKeys: ReadonlyArray<keyof CapturePlanInput> =
  CAPTURE_PLAN_KEYS;
void _planKeysAreInputKeys;
type _EveryPlanKeyListed =
  Exclude<
    keyof CapturePlanInput,
    (typeof CAPTURE_PLAN_KEYS)[number]
  > extends never
    ? true
    : never;
const _everyPlanKeyListed: _EveryPlanKeyListed = true;
void _everyPlanKeyListed;

/** True when a plan input carries any step. */
export function hasPlanSteps(plan: CapturePlanInput | undefined): boolean {
  return CAPTURE_PLAN_KEYS.some((key) => (plan?.[key]?.length ?? 0) > 0);
}

/**
 * Rewire plan refs that pointed at an entity the within-batch collapse dropped
 * onto its survivor — the same rewrite relations get, so no ref dangles.
 */
function rewritePlanEntityRefs(
  plan: CapturePlanInput | undefined,
  rewrites: Record<string, string>
): CapturePlanInput | undefined {
  if (!plan || Object.keys(rewrites).length === 0) return plan;
  const r = (ref: string | undefined) =>
    ref === undefined ? undefined : (rewrites[ref] ?? ref);
  return {
    ...plan,
    sessions: plan.sessions?.map((s) => ({
      ...s,
      ...(s.subjectRef ? { subjectRef: r(s.subjectRef) } : {}),
    })),
    documents: plan.documents?.map((d) => ({
      ...d,
      ...(d.entityRef ? { entityRef: r(d.entityRef) } : {}),
    })),
    views: plan.views?.map((v) => ({
      ...v,
      ...(v.entityRefs
        ? {
            entityRefs: [...new Set(v.entityRefs.map((x) => r(x) as string))],
          }
        : {}),
      ...(v.containerRef ? { containerRef: r(v.containerRef) } : {}),
    })),
    projects: plan.projects?.map((p) => ({
      ...p,
      ...(p.subjectRef ? { subjectRef: r(p.subjectRef) } : {}),
      ...(p.evidenceRefs
        ? {
            evidenceRefs: [
              ...new Set(p.evidenceRefs.map((x) => r(x) as string)),
            ],
          }
        : {}),
    })),
  };
}

/** Receipt steps for a set of ops — pending (ids null) unless `ids` names them. */
function planStepReceipts(
  operations: CompositeProposalOperation[],
  idsByOpIndex?: Map<number, string>
): CapturePlanStepReceipt[] {
  return planStepSummaries(operations).map((step) => {
    const op = operations[step.opIndex];
    const id = idsByOpIndex?.get(step.opIndex) ?? null;
    return {
      ...step,
      state: idsByOpIndex ? "applied" : "pending",
      id,
      ...(op.op === "create_project" && op.evidence
        ? { evidence: op.evidence }
        : {}),
      ...(idsByOpIndex && step.slug
        ? { loadWith: `synap_load_skill({ ref: "${step.slug}" })` }
        : {}),
    };
  });
}

export interface SubmitCaptureGraphInput {
  /** The proposing/acting user (operator or the Capture agent actor). */
  userId: string;
  /**
   * The acting AGENT user id, when an agent key drove this call (MCP). Its
   * PRESENCE is what enables agent-mode auto-apply (derived mode — never a
   * caller-chosen flag): the graph is scored against the ONE agent policy
   * evaluator and, when EVERY op auto-approves (and there are no channel
   * bindings), it is materialized immediately as a direct operator write +
   * recorded `auto_approved`. Absent (webhooks/cron/human confirm door) → always
   * a pending proposal, exactly as before.
   */
  agentUserId?: string | null;
  /** Workspace to scope the proposal to (null = pod-wide). */
  workspaceId?: string | null;
  /** Existing project to file each newly-created graph entity into on approval. */
  projectId?: string | null;
  /**
   * A project NAME-ref (piece D). Resolved to `projectId` via an EXACT slug
   * match on the caller's OWN projects (a rung-1 pin). No match → the whole
   * capture is REFUSED (`CaptureProjectNotFoundError`, naming the closest
   * projects), like an unknown id (B9e). Ignored when `projectId` is set.
   */
  projectName?: string | null;
  /** Origin signal carried through the proposal into entity materialization. */
  source?: HubWriteSource;
  sourceMessageId?: string;
  /**
   * Channel/thread that originated this graph — the SAME field name +
   * `proposals.thread_id` (FK → `channels.id`) column the REST `POST
   * /proposals` door already maps `channelId` onto (see
   * `routers/hub-protocol/rest/proposals.ts`: `threadId: body.channelId`).
   * Threaded through here so a channel-sourced producer (e.g. `message.
   * interpret`) that has a channel but no `sourceMessageId` still leaves a
   * back-reference a UI can deep-link from.
   */
  channelId?: string | null;
  sessionId?: string;
  /** How `sessionId` was arrived at — see `SessionSource` (@synap/database). */
  sessionSource?: "explicit" | "derived";
  /**
   * The originating input (the user's instruction, the webhook body, the
   * captured text) retained ONLY in proposal data for review/retry. Not a
   * materialized source entity/document or shared provenance artifact after
   * approval.
   *
   * `rawText` is bounded HERE, by this function, to `RAW_SOURCE_MAX_CHARS`
   * (capture-narrative.ts) — callers do NOT need to slice, and must not invent
   * their own cap. This doc used to assert a bound the function never applied,
   * which is exactly how three different caller-side caps (100_000 / 8_000 /
   * none) came to exist.
   */
  rawSource?: {
    rawText?: string;
    sourceUrl?: string;
    label?: string;
    mimeType?: string;
    hash?: string;
    idempotencyKey?: string;
  };
  /**
   * The staged raw capture documents (`stageIntakeSource`) this graph was made
   * from. Written as `data.sourceDocumentIds` on the pending proposal AND the
   * auto-applied receipt, where `stampMaterialized` reads it. Unlike `rawSource`
   * (a bounded review copy) these ARE the raw. Empty/absent ⇒ omitted, never `[]`.
   */
  sourceDocumentIds?: string[];
  entities: CaptureGraphEntity[];
  relations?: CaptureGraphRelation[];
  bindings?: CaptureGraphBinding[];
  /**
   * A connected plan (sessions / documents / projects / session edges) filed
   * in the SAME proposal as the entities — one reviewable unit that applies
   * all-or-none. Refs share the entity ref namespace.
   */
  plan?: CapturePlanInput;
  summary?: string;
  /**
   * A proposal the POD files (a loop: the pathway re-plan), never a person's
   * own act nor an agent's: `author` is the row's `createdBy`, and `data`
   * carries the loop's own facts (what its budget and one-pending rule
   * count). Always the pending path: refused with an agent key.
   */
  filedByPod?: { author: `system:${string}`; data: Record<string, unknown> };
}

/**
 * The caller's own pending proposals the graph's new entities already wait in,
 * one per item's first twin, when EVERY checked item has one; null otherwise.
 * A `proposal` candidate comes only from the pending leg, which reads the
 * caller's own queue (`loadOwnPendingCreates`, owner-floored).
 */
export function ownPendingTwinProposalIds(
  checks: DuplicateCheck[]
): string[] | null {
  if (checks.length === 0) return null;
  const ids: string[] = [];
  for (const check of checks) {
    const twin = check.candidates.find((c) => c.ref === "proposal");
    if (!twin) return null;
    if (!ids.includes(twin.id)) ids.push(twin.id);
  }
  return ids;
}

export interface SubmitCaptureGraphResult {
  proposalId: string | undefined;
  entityCount: number;
  relationCount: number;
  bindingCount: number;
  reviewUrl: string | undefined;
  summary: string;
  /** True when the graph was materialized immediately (agent-mode auto-apply). */
  applied: boolean;
  /**
   * Connected plan only: every step (entities and relations included), with
   * its ref, kind and label. Pending steps carry `id: null` — ids exist only
   * once the plan applies. Omitted for a graph with no plan step.
   */
  plan?: {
    steps: CapturePlanStepReceipt[];
    /**
     * Applied plans only: each step's ref → the real id it produced (the
     * map a proposal read gives once a pending plan applies). Absent while
     * pending: refs never map to guessed ids.
     */
    materializedIds?: MaterializedIds;
  };
  /** The session this proposal was filed in (its room is where it is discussed). */
  sessionId?: string | null;
  /**
   * Where the write was STORED — read off the proposal row the insert returned
   * (or, on a re-submit, the PRIOR row), never the call's inputs: the insert
   * runs the project ladder (incl. declared focus) and may mint an agent
   * receipt session. Only when an auto-apply's receipt row failed to insert
   * (no row exists) does it fall back to the values the entities were
   * materialized with.
   */
  scope: StoredCaptureScope;
  /** True when this call returned a PRIOR proposal instead of filing one. */
  deduped?: true;
  /**
   * Set when that prior proposal is the caller's own pending TWIN (D3): a
   * different payload whose entities already wait there, not an identical
   * re-send. The MCP door's hint says which (`ok()` in mcp/handlers/shared.ts).
   */
  dedupedAs?: "own_pending_twin";
  /**
   * How the graph was placed when the caller gave no workspace (D14): each
   * entity resolves on its OWN kind and roles; unanimous → placed, split →
   * abstain (`workspaceId` null) with every workspace the entities named in
   * `candidates`, most entities first. Omitted when the caller pinned a
   * workspace (rung 1), on a re-submit (the prior row's `scope` is what
   * landed), and when the resolver failed (logged; the graph stays pod-wide).
   */
  placement?: Pick<
    WorkspacePlacement,
    "workspaceId" | "rung" | "reason" | "candidates"
  >;
  /**
   * The graph abstained between workspaces: nothing was moved, it stays
   * pod-wide. The SAME shape the text lane returns — to place it, re-file with
   * `workspaceId` set to `suggestedWorkspaceId` (the workspace most entities
   * named). Omitted when the graph was placed or no workspace was named.
   */
  pendingWorkspaceSwitch?: PendingWorkspaceSwitch;
  /**
   * ADVISORY: entities whose properties carry keys their profile does not
   * model (stored verbatim, not queryable), with a `didYouMean` when a real
   * property is close. Omitted when every key is modelled.
   */
  unmodeledProperties?: CaptureGraphUnmodeledEntity[];
  /**
   * What the kinds named in `unmodeledProperties` DO model (key, type,
   * options, limits). Present exactly when `unmodeledProperties` is.
   */
  modeledFields?: CaptureGraphModeledFields;
  /**
   * The duplicate door's answer for this graph (B2), each candidate tagged
   * with the item it is for (`forRef`/`forTitle`): a same-kind record or one
   * of the caller's own pending creates with the same name or strong identity.
   * NEVER auto-linked (only a strong identity on a record links). An agent's
   * graph with a `possible` twin is filed for review (POSSIBLE_DUPLICATE),
   * unless every new entity waits in the caller's own queue: that proposal
   * is then returned (`deduped`), with this check naming each twin.
   * Omitted when the door found nothing (`clear`).
   */
  duplicateCheck?: DuplicateCheck;
  /**
   * The required-link check (`checkRequiredLinksForGraph`): links the new
   * records' kinds require that no edge of this graph carries. Warned, never
   * refused (D3.2). Omitted when nothing is missing (`clear`).
   */
  requiredLinks?: RequiredLinkCheck;
  /** Where each document of a named session goes, by its `ref`. */
  documentHomes?: Array<{ ref: string; said: string }>;
  /**
   * One sentence per item refused onto an open near-twin (`nearTwinWarnings`,
   * founder decision a74280cf), one per record an item may be the same as
   * (`nearTwinAdviceWarnings`, never refused), then one per missing required
   * link (`requiredLinkWarnings`).
   */
  warnings?: string[];
  /**
   * Per-coordinate PROJECT outcome — `linked` when a real pin stamped
   * membership. Omitted when no project was requested. Neither a dead UUID
   * pin nor an unmatched project NAME gets here: the whole capture is refused
   * (`CaptureProjectNotFoundError`), so this core no longer produces
   * `not_linked`; the member stays because the receipt type is shared.
   */
  project?:
    | { status: "linked"; projectId: string }
    | { status: "not_linked"; reason: string };
  /**
   * Relation ops that were SUBMITTED (via `relations`/`operations`) but never
   * created (bad ref, DB failure). Only ever populated on the `applied: true`
   * path — a `pending` proposal hasn't materialized anything yet, so nothing
   * can have failed. Omitted when nothing failed.
   */
  relationsFailed?: MaterializeRelationFailure[];
  /**
   * A capture that applied PART of itself (`writeReceipt.state: "partial"`,
   * founder 3 Dec 2026): what landed (`filed` of `total`), each member that
   * could not be filed with the fix to offer and why, and how many links
   * wait on them. Omitted when the whole graph landed.
   */
  partial?: ProposalPartialApply & {
    failed: Array<{
      key: string;
      title?: string;
      errorClass: string;
      reason: string;
    }>;
  };
  writeReceipt: {
    /**
     * `partial` is the Hub Protocol receipt word for exactly this shape (see
     * `CreateWriteReceipt` in routers/hub-protocol/write-receipt.ts): "storage
     * changed for SOME sub-writes and failed for others — the primary write
     * landed and a non-atomic follow-up errored. Never a claim of rollback."
     *
     * A capture graph's relations ARE that non-atomic follow-up: pass 1 creates
     * the entities, pass 2 creates each edge independently, and a relation whose
     * TYPE does not resolve fails alone. Before this, such a graph returned
     * `applied` with `relationCount: 0` and the failures buried in
     * `relationsFailed[]` — a caller that did not read that array believed the
     * whole graph landed. Same class as `status ?? "installed"`: a partial
     * success reported as a clean success, and the reader has to opt IN to the
     * bad news. The word is reused, not invented — no new enum, no label map.
     */
    state: CaptureReceiptState;
    proposalId?: string;
    reviewUrl?: string;
    effectiveWorkspaceId: string | null;
    projectId?: string;
    project?:
      | { status: "linked"; projectId: string }
      | { status: "not_linked"; reason: string };
    source: string;
    /** applied path only: fresh-created vs linked-existing counts + ids. */
    created?: number;
    linked?: number;
    entityIds?: string[];
  };
}

/**
 * Build + file the composite graph proposal. Callers MUST have validated that
 * every relation/binding ref exists among `entities` (the HTTP door does this;
 * mappers construct refs by hand so they're always valid).
 */

type CaptureGraphDb = typeof db;

/** Who names a goal template in a plan: it must be one they may use. */
const planGoalActor = (input: {
  userId: string;
  agentUserId?: string | null;
}) => ({
  userId: input.userId,
  agentUserId: input.agentUserId ?? null,
  isHubProtocol: true,
});

/**
 * THE composite ops a capture graph files, with scope-aware homes stamped.
 * Extracted from `submitCaptureGraph` (which calls it) so the `validate: true`
 * dry run validates the SAME ops a real submit would — never a second mapping.
 */
export async function buildCaptureGraphOperations(
  database: CaptureGraphDb,
  input: {
    entities: CaptureGraphEntity[];
    relations: CaptureGraphRelation[];
    projectId: string | null;
    workspaceId: string | null;
    plan?: CapturePlanInput;
  }
): Promise<CompositeProposalOperation[]> {
  const { entities: graphEntities, relations, workspaceId } = input;
  const resolvedProjectId = input.projectId;
  const plan = input.plan;
  const operations: CompositeProposalOperation[] = [
    ...graphEntities.map((e) => ({
      op: "create_entity" as const,
      ref: e.ref,
      profileSlug: e.profileSlug,
      // A plan's own project wins over the call-level project pin.
      ...(e.projectRef
        ? { projectRef: e.projectRef }
        : resolvedProjectId
          ? { projectId: resolvedProjectId }
          : {}),
      title: e.title ?? e.ref,
      ...(e.description ? { description: e.description } : {}),
      ...(e.content ? { content: e.content } : {}),
      // Knowledge's required `knowledgeForm` / `ek_claim` are derived here, as
      // the text lane and the approval executor do, so the preflight below
      // validates what will land instead of refusing fields no caller is
      // asked for (ticket 091f412e). A supplied value is never touched.
      properties: e.existingEntityId
        ? (e.properties ?? {})
        : (completeKnowledgeProposalProperties({
            profileSlug: e.profileSlug,
            properties: e.properties,
            title: e.title ?? e.ref,
            description: e.description,
            content: e.content,
          }) ?? {}),
      ...(e.existingEntityId ? { existingEntityId: e.existingEntityId } : {}),
      ...(e.facets ? { facets: e.facets } : {}),
      // Per-op pin when the producer already multi-homed (parity with import).
      ...(e.targetWorkspaceId
        ? { targetWorkspaceId: e.targetWorkspaceId }
        : {}),
    })),
    ...relations.map((r) => ({
      op: "create_relation" as const,
      sourceRef: r.sourceRef,
      targetRef: r.targetRef,
      type: r.type,
    })),
    // ── Connected plan steps ─────────────────────────────────────────────
    // `evidence` is dropped here and stamped by the preflight — never trusted.
    ...(plan?.projects ?? []).map(
      ({
        evidence: _ignored,
        ...p
      }: Omit<CompositeCreateProjectOp, "op"> & {
        evidence?: unknown;
      }) => ({ op: "create_project" as const, ...p })
    ),
    // Goals: the call-level project pin files a goal that names none.
    ...(plan?.tracks ?? []).map((t) => ({
      op: "create_track" as const,
      ...t,
      ...(!t.projectRef && !t.projectId && resolvedProjectId
        ? { projectId: resolvedProjectId }
        : {}),
    })),
    ...(plan?.sessions ?? []).map((sess) => ({
      op: "create_session" as const,
      ...sess,
      // The call-level project pin files a session that names none — unless
      // it joins a goal, which implies its project.
      ...(!sess.projectRef &&
      !sess.projectId &&
      !sess.trackRef &&
      !sess.trackId &&
      resolvedProjectId
        ? { projectId: resolvedProjectId }
        : {}),
    })),
    ...(plan?.documents ?? []).map((d) => ({
      op: "create_document" as const,
      ...d,
    })),
    ...(plan?.links ?? []).map((l) => ({ op: "create_link" as const, ...l })),
    // Re-plan edits keep their own discriminant (only these two).
    ...(plan?.edits ?? []).filter(
      (e) => e.op === "update_session" || e.op === "remove_link"
    ),
    // ── Rule Loop config steps (NS1) ─────────────────────────────────────
    // Emitted in fact → behaviour → rule order so the array reads the way the
    // materializer applies it. Apply order is fixed by its passes, not by
    // position here (see `CompositeProposalData.operations`), so this is
    // legibility, not a dependency.
    ...(plan?.skills ?? []).map((s) => ({ op: "create_skill" as const, ...s })),
    ...(plan?.automations ?? []).map((a) => ({
      op: "create_automation" as const,
      ...a,
    })),
    ...(plan?.rules ?? []).map((r) => ({ op: "create_rule" as const, ...r })),
    ...(plan?.playbooks ?? []).map((p) => ({
      op: "create_playbook" as const,
      ...p,
    })),
    ...(plan?.views ?? []).map((v) => ({ op: "create_view" as const, ...v })),
    ...(plan?.cells ?? []).map((c) => ({ op: "create_cell" as const, ...c })),
    ...(plan?.renderers ?? []).map((b) => ({
      op: "bind_renderer" as const,
      ...b,
    })),
    ...(plan?.workspaces ?? []).map((w) => ({
      op: "create_workspace" as const,
      ...w,
    })),
    ...(plan?.kinds ?? []).map((k) => ({ op: "define_kind" as const, ...k })),
    ...(plan?.lifecycles ?? []).map((l) => ({
      op: "declare_lifecycle" as const,
      ...l,
    })),
    ...(plan?.updates ?? []),
  ];

  // Scope-aware homes (shared with import): stamp process kinds into the graph
  // home; leave pod-scope identity unpinned. Replaces blanket workspaceScoped
  // on materialize — pin ≠ exclusive for person/company/knowledge.
  if (workspaceId) {
    const homeScope = new ProfileResolutionService(database);
    await stampScopeAwareHomesOnOps(operations, workspaceId, (slug) =>
      homeScope.getEntityScope(slug, workspaceId)
    );
  }
  return operations;
}

/**
 * The kinds a plan defines (`define_kind` steps), by the slug a record names
 * them with: the step's slug, and the slug the kind door stores
 * (`slugifyPropertyKey`, the one normalisation), each with the field slugs it
 * declares required (`checkFieldSpec`, the door's own field check).
 */
async function planDefinedKinds(
  operations: CompositeProposalOperation[]
): Promise<Map<string, { required: string[] }>> {
  const kinds = new Map<string, { required: string[] }>();
  const defined = operations.filter(
    (op): op is CompositeDefineKindOp => op.op === "define_kind"
  );
  if (defined.length === 0) return kinds;
  const [{ slugifyPropertyKey }, { checkFieldSpec }] = await Promise.all([
    import("@synap/database"),
    import("../../routers/hub-protocol/define-profile.js"),
  ]);
  for (const op of defined) {
    if (typeof op.slug !== "string" || !op.slug) continue;
    const required = (Array.isArray(op.fields) ? op.fields : []).flatMap(
      (spec) => {
        const checked = checkFieldSpec(spec);
        return "field" in checked &&
          checked.field.required === true &&
          checked.field.defaultValue === undefined
          ? [checked.field.slug]
          : [];
      }
    );
    kinds.set(op.slug, { required });
    kinds.set(slugifyPropertyKey(op.slug) || op.slug, { required });
  }
  return kinds;
}

/**
 * PREFLIGHT: never queue what can't materialize. Validates every NEW
 * `create_entity` op against its EFFECTIVE schema with the SAME
 * `validateProperties` path the materializer runs. The ONE implementation —
 * `submitCaptureGraph` throws `CaptureGraphValidationError` on
 * `invalidEntities`; the dry run reports them.
 *
 * `unmodeledProperties` lists ops carrying keys their profile does not model —
 * advisory, reported by both the dry run and the submit result.
 *
 * `modeledFields` is what every RESOLVED kind in the graph models, by slug.
 *
 * `unresolvedProfiles` lists ops whose profile did not resolve for the lens.
 * Submit does NOT reject on it (a cold profile lens can fail open, and
 * unknown-slug graphs are a separate guard); the dry run reports it.
 */
export async function preflightCaptureGraphOperations(
  database: CaptureGraphDb,
  operations: CompositeProposalOperation[],
  userId: string,
  workspaceId: string | null,
  /** The agent that wrote it: places its documents (`documentHomeFor`). */
  agentUserId?: string | null
): Promise<{
  invalidEntities: CaptureGraphInvalidEntity[];
  unmodeledProperties: CaptureGraphUnmodeledEntity[];
  modeledFields: CaptureGraphModeledFields;
  unresolvedProfiles: Array<{ label: string; profileSlug: string }>;
  /** Every key nothing applies, and a plan's structure / ownership problems. */
  planProblems: CapturePlanProblem[];
  /** The ops to file — plan `create_project` steps carry the stamped evidence. */
  operations: CompositeProposalOperation[];
  /** Where each placed document of a plan goes, said to its author. */
  documentHomes?: Array<{ ref: string; said: string }>;
}> {
  const unresolvedProfiles: Array<{ label: string; profileSlug: string }> = [];
  const profileResolution = new ProfileResolutionService(database);
  const propertyValidation = new PropertyValidationService(profileResolution);
  const invalidEntities: CaptureGraphInvalidEntity[] = [];
  const unmodeledProperties: CaptureGraphUnmodeledEntity[] = [];
  const modeledFields: CaptureGraphModeledFields = {};
  const planKinds = await planDefinedKinds(operations);
  for (const op of operations) {
    if (op.op !== "create_entity") continue;
    // Linking an existing entity materializes nothing new — no props to check.
    if (op.existingEntityId) continue;
    // A record of a kind THIS plan defines (report 678f3b): the kind does not
    // exist until the plan applies (its step runs before every record), so it
    // resolves against the plan, never against the pod. Its required fields
    // are the ones the plan declares; the kind door judges the rest.
    const planKind = planKinds.get(op.profileSlug);
    if (planKind) {
      const props = op.properties ?? {};
      const missing = planKind.required.filter(
        (slug) => props[slug] === undefined || props[slug] === null
      );
      if (missing.length > 0)
        invalidEntities.push({
          label: op.title || op.ref || op.profileSlug,
          profileSlug: op.profileSlug,
          errors: missing.map(
            (slug) =>
              `"${slug}" is required by the kind "${op.profileSlug}" this plan defines`
          ),
        });
      continue;
    }
    // RESERVED KINDS (e.g. `project`) are refused HERE, with the floor's own
    // wording — not filed as a proposal that `entities.create` refuses at
    // approve. A project is a plan step, never an entity.
    const reservedReason = reservedEntityKindReason(op.profileSlug);
    if (reservedReason) {
      invalidEntities.push({
        label: op.title || op.ref || op.profileSlug,
        profileSlug: op.profileSlug,
        errors: [
          `${reservedReason} In a capture, send it as a \`projects[]\` step instead (a plan step, filed in the same proposal).`,
        ],
      });
      continue;
    }
    const profile = await profileResolution.resolveProfile(
      op.profileSlug,
      userId,
      workspaceId
    );
    // Unknown profile ⇒ don't NEWLY reject here (a cold profile lens can
    // fail-open, and unknown-slug graphs are a separate guard). Required-prop
    // preflight is scoped to KNOWN profiles — exactly the materializer's check.
    if (!profile) {
      unresolvedProfiles.push({
        label: op.title || op.ref || op.profileSlug,
        profileSlug: op.profileSlug,
      });
      continue;
    }
    // `content` is folded in the way the materializer does (a long body becomes
    // a linked document, a short one inlines to properties.content) so a profile
    // that required `content` isn't falsely flagged when a body was provided.
    // The body is not a key the caller invented: when the profile does not
    // model `content`, it must not come back as `unmodeled` (it becomes the
    // linked body document). A `content` the caller put in `properties` still
    // reports — that one IS a property key.
    const bodyFolded = !!op.content && !("content" in (op.properties ?? {}));
    const {
      valid,
      errors,
      unmodeled: reported,
      modeled,
      moved,
    } = await propertyValidation.validateEntityCreateForProposal(
      {
        ...(op.properties ?? {}),
        ...(op.content ? { content: op.content } : {}),
      },
      profile.id,
      workspaceId,
      {
        ...(op.title !== undefined ? { title: op.title } : {}),
        profileDefaults:
          (profile.defaultValues as Record<string, unknown>) ?? {},
      }
    );
    // The kind's status sent under another key is filed under its field (the
    // validator checked it there; `movedTo` on the report says so).
    if (moved.length > 0 && op.properties) {
      op.properties = moveMisnamedLifecycle(op.properties, moved).properties;
    }
    modeledFields[op.profileSlug] ??= modeled;
    if (!valid) {
      invalidEntities.push({
        label: op.title || op.ref || op.profileSlug,
        profileSlug: op.profileSlug,
        errors,
      });
    }
    const unmodeled = bodyFolded
      ? reported.filter((u) => u.key !== "content")
      : reported;
    if (unmodeled.length > 0) {
      unmodeledProperties.push({
        label: op.title || op.ref || op.profileSlug,
        profileSlug: op.profileSlug,
        unmodeled,
      });
    }
  }
  // CONNECTED PLAN: ref integrity, cycles, limits, ownership of every named
  // session/entity/project, and the project evidence verdict — the SAME check
  // on submit, on the dry run, and on every revision of a pending plan.
  if (hasComposedSteps(operations)) {
    const plan = await preflightPlanOperations(database, operations, userId, {
      workspaceId,
      agentUserId,
    });
    return {
      invalidEntities,
      unmodeledProperties,
      modeledFields,
      unresolvedProfiles,
      planProblems: plan.problems,
      operations: plan.operations,
      documentHomes: plan.documentHomes,
    };
  }
  return {
    invalidEntities,
    unmodeledProperties,
    modeledFields,
    unresolvedProfiles,
    // Entities and relations only: a revised graph still names every key its
    // approval would drop.
    planProblems: planOperationKeyProblems(operations),
    operations,
  };
}

/**
 * Validate a composite's STORED operations — the check a revision of a pending
 * graph or plan must pass (`mergeProposalRevision`). The SAME preflight a
 * submit runs (property validation, reserved kinds, plan refs / cycles /
 * limits / ownership / evidence) plus relation types through the one relation
 * vocabulary validator. Every problem at once, as sentences; `operations` is
 * the version to store (plan project steps carry the pod's evidence verdict).
 */
/**
 * Relation slugs of a built op set, through the ONE relation vocabulary
 * validator — shared by the `validate` door AND the filing door, so a slug
 * that fails the dry run can never be FILED by submit.
 *
 * NO ROLE HINT. Three implementations tried to add "that slug is a ROLE, use
 * `facets[]`" — a raw `profiles` select, then `ProfileResolutionService`, then
 * the same with a workspace-less fallback. All three shipped green unit tests
 * and produced NOTHING in production against two real roles (`client`,
 * `grp-interrogation`), for a reason the source does not explain. The refusal
 * below already names the offending slug and lists every valid relation type,
 * which is what a caller needs; the hint was a nicety that cost three cycles
 * and a profile lookup per failed capture. Do not add a fourth without first
 * measuring `resolveProfile` against a live pod.
 *
 * Why it exists: `submitCaptureGraph` preflighted `create_entity` ops but not
 * `create_relation` ones, so a graph whose edges named a non-existent relation
 * def filed a PENDING proposal that then FAILED at approve — the exact class
 * the entity preflight above was written to kill, one op type over. Observed:
 * an agent used a ROLE slug (`grp-interrogation`) as a relation type; the
 * proposal was unapprovable and sat in the queue.
 *
 * A role slug gets a named hint, because that was the actual mistake and the
 * bare "unknown relation type" list does not point at the fix (`facets[]`).
 */
export interface CaptureRelationProblem extends CapturePlanProblem {
  op: "create_relation";
  sourceRef: string;
  targetRef: string;
  type: string;
  /** The validator's own sentence, without the op prefix. */
  reason: string;
}

export async function validateCaptureRelationTypes(
  database: CaptureGraphDb,
  workspaceId: string | null,
  operations: CompositeProposalOperation[]
): Promise<CaptureRelationProblem[]> {
  const relationOps = operations
    .map((op, opIndex) => ({ op, opIndex }))
    .filter(
      (
        e
      ): e is {
        op: Extract<CompositeProposalOperation, { op: "create_relation" }>;
        opIndex: number;
      } => e.op.op === "create_relation"
    );
  if (relationOps.length === 0) return [];

  const validateRelationType = await loadRelationTypeValidator(
    database,
    workspaceId,
    operations.flatMap((op) =>
      op.op === "create_workspace"
        ? (op.relationDefs ?? []).map((d) => d.slug)
        : []
    )
  );
  const problems: CaptureRelationProblem[] = [];
  const badSlugs = new Set<string>();
  for (const { op, opIndex } of relationOps) {
    try {
      validateRelationType(op.type);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      badSlugs.add(op.type);
      problems.push({
        opIndex,
        op: "create_relation",
        sourceRef: op.sourceRef,
        targetRef: op.targetRef,
        type: op.type,
        reason,
        message: `${op.sourceRef} -> ${op.targetRef}: ${reason}`,
      });
    }
  }
  return problems;
}

export async function validateCompositeOperations(
  database: CaptureGraphDb,
  input: {
    operations: CompositeProposalOperation[];
    userId: string;
    workspaceId: string | null;
    agentUserId?: string | null;
  }
): Promise<{ problems: string[]; operations: CompositeProposalOperation[] }> {
  const { invalidEntities, planProblems, operations } =
    await preflightCaptureGraphOperations(
      database,
      input.operations,
      input.userId,
      input.workspaceId,
      input.agentUserId
    );
  const problems = [
    ...invalidEntities.map(
      (e) => `"${e.label}" (${e.profileSlug}): ${e.errors.join("; ")}`
    ),
    ...planProblems.map(
      (p) =>
        `${p.op}${p.ref ? ` "${p.ref}"` : ""} (#${p.opIndex}): ${p.message}`
    ),
  ];
  const relationProblems = await validateCaptureRelationTypes(
    database,
    input.workspaceId,
    operations
  );
  problems.push(
    ...relationProblems.map((p) => `${p.op} (#${p.opIndex}) ${p.message}`)
  );
  return { problems, operations };
}

/**
 * The `validate: true` dry run of a capture graph: within-batch collapse →
 * the SAME ops builder → the SAME preflight → relation slugs through the ONE
 * relation vocabulary validator. Writes nothing.
 *
 * The key's fence runs too, as filing runs it (`fenceCaptureGraphOperations`,
 * before preflight, in the space filing would use): a step the key may not
 * file comes back as a plan problem, a whole-graph refusal as `fenceRefusal`.
 * Before, the dry run said `valid` and the real send was refused.
 *
 * NOT seen (decided only at write time): identity dedup against EXISTING
 * entities (a match links instead of creating, which would skip the property
 * check for that entity), workspace re-routing of a lens-less graph, project
 * name-ref resolution, and governance.
 */
export async function dryRunCaptureGraph(
  database: CaptureGraphDb,
  input: {
    userId: string;
    workspaceId: string | null;
    entities: CaptureGraphEntity[];
    relations: CaptureGraphRelation[];
    plan?: CapturePlanInput;
    /** Channel bindings the send carries (Hub REST only): the fence reads it. */
    bindingCount?: number;
  }
): Promise<{
  invalidEntities: CaptureGraphInvalidEntity[];
  unmodeledProperties: CaptureGraphUnmodeledEntity[];
  /** Every resolved kind's modelled fields — the dry run is the place to ask. */
  modeledFields: CaptureGraphModeledFields;
  unresolvedProfiles: Array<{ label: string; profileSlug: string }>;
  relationsFailed: MaterializeRelationFailure[];
  entityCount: number;
  relationCount: number;
  /** Connected plan only (empty otherwise). */
  planProblems: CapturePlanProblem[];
  /** Connected plan only: the steps as they would be filed (pending). */
  planSteps?: CapturePlanStepReceipt[];
  /**
   * The key's fence, or the person's team role, refused the whole graph (no
   * step named): its words.
   */
  fenceRefusal?: string;
}> {
  const collapsed = collapseDuplicateEntities(
    input.entities,
    input.relations,
    []
  );
  const builtOperations = await buildCaptureGraphOperations(database, {
    entities: collapsed.entities,
    relations: collapsed.relations,
    projectId: null,
    workspaceId: input.workspaceId,
    plan: rewritePlanEntityRefs(input.plan, collapsed.refRewrites),
  });
  await fillPlanGoalTemplates(builtOperations, planGoalActor(input));
  // The fence filing runs, in the space filing would land in (a pod-wide
  // graph from a key not limited to spaces goes to the default space).
  const fenceProblems: CapturePlanProblem[] = [];
  let fenceRefusal: string | undefined;
  try {
    await fenceCaptureGraphOperations(builtOperations, {
      workspaceId:
        input.workspaceId ?? (await fencedCaptureDefaultSpace(input.userId)),
      bindingCount: input.bindingCount ?? 0,
    });
  } catch (err) {
    if (err instanceof FencedPlanStepError) {
      const op = builtOperations[err.step.index];
      fenceProblems.push({
        opIndex: err.step.index,
        ...(err.step.ref ? { ref: err.step.ref } : {}),
        op: (op?.op ?? err.step.op) as CapturePlanProblem["op"],
        message: err.message,
      });
    } else if (err instanceof TRPCError && err.code === "FORBIDDEN") {
      fenceRefusal = err.message;
    } else throw err;
  }
  // The person's team role, as filing asks it: never OK here where filing
  // refuses.
  fenceRefusal ??=
    (await teamRoleCaptureDenial(
      input.userId,
      builtOperations,
      input.workspaceId
    )) ?? undefined;
  const {
    invalidEntities,
    unmodeledProperties,
    modeledFields,
    unresolvedProfiles,
    planProblems: preflightProblems,
    operations,
  } = await preflightCaptureGraphOperations(
    database,
    builtOperations,
    input.userId,
    input.workspaceId
  );
  // The SAME helper submit runs — so a slug the dry run reports is exactly the
  // slug that would block filing, and neither door can drift from the other.
  const relationsFailed: MaterializeRelationFailure[] = (
    await validateCaptureRelationTypes(database, input.workspaceId, operations)
  ).map(({ sourceRef, targetRef, type, reason }) => ({
    sourceRef,
    targetRef,
    type,
    reason,
  }));
  return {
    invalidEntities,
    unmodeledProperties,
    modeledFields,
    unresolvedProfiles,
    relationsFailed,
    entityCount: collapsed.entities.length,
    relationCount: collapsed.relations.length,
    planProblems: [...fenceProblems, ...preflightProblems],
    ...(hasComposedSteps(operations)
      ? { planSteps: planStepReceipts(operations) }
      : {}),
    ...(fenceRefusal ? { fenceRefusal } : {}),
  };
}

export async function submitCaptureGraph(
  input: SubmitCaptureGraphInput
): Promise<SubmitCaptureGraphResult> {
  const { userId } = input;
  let workspaceId = input.workspaceId ?? null;
  if (input.filedByPod && input.agentUserId) {
    // An agent key would auto-apply what the pod may only propose.
    throw new Error("A proposal the pod files carries no agent key.");
  }
  // The session's rule, read ONCE (the single-write gate's reader): a TRIAL
  // run's capture is refused whole before anything is read or filed, as its
  // single writes are; a session whose writes are proposals decides below.
  const sessionRule = input.agentUserId
    ? await readCaptureSessionRule(input.sessionId)
    : undefined;
  if (sessionRule) assertCaptureMayBeFiled(sessionRule);

  // PROJECT NAME-REF (piece D). A plan may name a project instead of passing a
  // UUID. Resolve it here, at the submit boundary, with the SAME precedence as a
  // rung-1 explicit pin — but ONLY on an exact slug match on the caller's own
  // projects. No match ⇒ the WHOLE capture is refused here, before dedup and
  // before any proposal, naming the closest projects (B9e) — never a guess,
  // never an unlinked write. An explicit `projectId` always wins over a name.
  let resolvedProjectId = input.projectId ?? null;
  if (!resolvedProjectId && input.projectName?.trim()) {
    resolvedProjectId = (
      await resolveCaptureProjectRef(db, {
        userId,
        projectName: input.projectName,
      })
    ).projectId;
  }
  // An EXPLICIT UUID pin (`input.projectId`) is trusted by no one: it must
  // name a project the caller can see, or the WHOLE capture is refused here —
  // before dedup, before any proposal — naming the closest visible projects.
  // (It used to write every entity unlinked and report `applied`.) The ONE
  // check, shared with tRPC `capture.execute`.
  if (resolvedProjectId && input.projectId) {
    await assertCaptureProjectPinVisible(db, {
      userId,
      projectId: resolvedProjectId,
    });
  }
  // Per-coordinate project outcome, surfaced on the result + writeReceipt so a
  // caller (the CLI) can state what actually happened on the project axis.
  const projectOutcome:
    | { status: "linked"; projectId: string }
    | { status: "not_linked"; reason: string }
    | undefined = resolvedProjectId
    ? { status: "linked", projectId: resolvedProjectId }
    : undefined;

  // WITHIN-BATCH DEDUP: the producer may list the same person/company under two
  // different `ref`s (neither persisted yet). Collapse those before resolving
  // against the DB — same key + rewrite semantics as the HTTP door.
  const collapsed = collapseDuplicateEntities(
    input.entities,
    input.relations ?? [],
    input.bindings ?? []
  );
  const graphEntities = collapsed.entities;
  const relations = collapsed.relations;
  const bindings = collapsed.bindings;
  // A plan's refs to a collapsed duplicate follow it onto the survivor.
  const planInput = hasPlanSteps(input.plan)
    ? rewritePlanEntityRefs(input.plan, collapsed.refRewrites)
    : undefined;

  // WORKSPACE PLACEMENT (D14): `workspaceId` null here means the caller
  // supplied no explicit lens/focus (see `input.workspaceId ?? ctx.workspaceId ??
  // null` upstream) — run the shared graph-placement helper (ONE door), which
  // resolves EACH entity on its own kind + roles. Unanimous → the WHOLE graph
  // is re-lensed into that workspace; split / no signal ABSTAINS — staying
  // pod-wide (null) is the honest default over an arbitrary guess, and the
  // receipt says why (`placement`) and offers the switch (same contract as the
  // text lane's `pendingWorkspaceSwitch`).
  let placement: SubmitCaptureGraphResult["placement"];
  let pendingWorkspaceSwitch: PendingWorkspaceSwitch | undefined;
  if (workspaceId === null) {
    try {
      const resolved = await resolveGraphWorkspaceFromSlugs(db, {
        userId,
        entities: graphEntities.map((e) => ({
          kindSlug: e.profileSlug,
          facetSlugs: e.facets?.map((f) => f.profileSlug) ?? [],
        })),
        sessionId: input.sessionId,
      });
      workspaceId = resolved.workspaceId;
      placement = {
        workspaceId: resolved.workspaceId,
        rung: resolved.rung,
        reason: resolved.reason,
        candidates: resolved.candidates,
      };
      const suggested = resolved.candidates[0];
      if (resolved.workspaceId === null && suggested) {
        pendingWorkspaceSwitch = {
          suggestedWorkspaceId: suggested.id,
          suggestedWorkspaceName: suggested.name || null,
          reason: resolved.reason,
          confidence: null,
        };
      }
    } catch (err) {
      logger.warn(
        { err, userId },
        "capture/graph: workspace placement resolve failed — staying pod-wide"
      );
    }
  }
  // A key limited by its grant files nothing pod-wide (the fence refuses it):
  // a graph placement left pod-wide lands in the person's default space (a
  // fresh pod's general space), said on the receipt, never silent.
  if (workspaceId === null) {
    const fallback = await fencedCaptureDefaultSpace(userId);
    if (fallback) {
      workspaceId = fallback;
      placement = {
        workspaceId: fallback,
        rung: 6,
        reason:
          "This key files into a space, and no space was named or inferred: it went to your default space.",
        candidates: placement?.candidates ?? [],
      };
      pendingWorkspaceSwitch = undefined;
    }
  }
  const placementReceipt = {
    ...(placement ? { placement } : {}),
    ...(pendingWorkspaceSwitch ? { pendingWorkspaceSwitch } : {}),
  };

  const bindingNote = bindings.length
    ? `, ${bindings.length} channel bind${bindings.length === 1 ? "" : "s"}`
    : "";
  const planNote = planInput
    ? [
        [planInput.projects?.length ?? 0, "project"],
        [planInput.sessions?.length ?? 0, "session"],
        [planInput.documents?.length ?? 0, "document"],
      ]
        .filter(([n]) => (n as number) > 0)
        .map(([n, noun]) => `, ${n} ${noun}${n === 1 ? "" : "s"}`)
        .join("")
    : "";
  const summary =
    input.summary ??
    `Proposed ${planInput ? "plan" : "graph"}: ${graphEntities.length} entit${graphEntities.length === 1 ? "y" : "ies"}, ${relations.length} link${relations.length === 1 ? "" : "s"}${planNote}${bindingNote}`;
  const source = input.source ?? "intelligence";

  // ── RE-SUBMIT IDEMPOTENCY (piece 1a) ──────────────────────────────────────
  // A masked failure (MCP timeout, an agent misreading a governed "proposed" as
  // "no approval") drives a RETRY of the exact same graph. Without a stable key,
  // entities lacking a strong signal aren't deduped → a DUPLICATE proposal. The
  // key is an explicit caller-supplied id when present (the declared rawSource.
  // idempotencyKey hook), else a CONTENT hash — so NO caller has to change and
  // two genuinely-different captures can't collide (every content field folds
  // in). A prior proposal under the same key (still pending, or already
  // auto-applied) is RETURNED as-is instead of filing a second row. Best-effort:
  // a lookup hiccup must never block a real capture (it falls through to file).
  //
  // SCOPE (honest limit): this catches SEQUENTIAL retries — the actual failure
  // mode (an agent re-emitting after a masked "no approval") is sequential, so
  // it's covered. It does NOT catch two TRULY-CONCURRENT submits racing between
  // this lookup and the insert; closing that needs a partial unique index on
  // (created_by, data->>'idempotencyKey'), a later hardening. Advisory v1.
  const idempotencyKey =
    input.rawSource?.idempotencyKey ??
    computeCaptureGraphIdempotencyKey({
      workspaceId,
      projectId: resolvedProjectId,
      entities: graphEntities,
      relations,
      bindings,
      ...(planInput ? { plan: planInput } : {}),
    });
  // A prior proposal returned instead of filing: the re-submit below, and an
  // agent graph whose every new entity already waits in the caller's own queue.
  const priorProposalReceipt = (
    prior: typeof proposals.$inferSelect
  ): SubmitCaptureGraphResult => {
    const priorData = prior.data as {
      operations?: CompositeProposalOperation[];
    };
    const priorOps = Array.isArray(priorData?.operations)
      ? priorData.operations
      : [];
    // A single-entity `create` twin carries no operations: it is one entity.
    const priorEntityCount =
      prior.proposalType === "create"
        ? 1
        : priorOps.filter((o) => o.op === "create_entity").length;
    const priorRelationCount = priorOps.filter(
      (o) => o.op === "create_relation"
    ).length;
    const priorApplied = prior.status === "auto_approved";
    const priorReviewUrl = priorApplied ? undefined : openLink(prior.id);
    // What the PRIOR row stored — not this call's session/project/workspace.
    // A re-send from another session returns the first send's proposal, and
    // that proposal stays where the first send filed it.
    const priorScope = storedScopeOfProposal(prior);
    return {
      proposalId: prior.id,
      entityCount: priorEntityCount,
      relationCount: priorRelationCount,
      bindingCount: bindings.length,
      reviewUrl: priorReviewUrl,
      summary,
      applied: priorApplied,
      ...(hasComposedSteps(priorOps)
        ? { plan: { steps: planStepReceipts(priorOps) } }
        : {}),
      sessionId: priorScope.sessionId,
      scope: priorScope,
      // Reuses the flag the MCP `ok()` shaper already reads: a deduped
      // PENDING proposal surfaces as `status: "duplicate"` with a
      // stop-re-proposing hint.
      deduped: true,
      ...(projectOutcome ? { project: projectOutcome } : {}),
      writeReceipt: {
        state: priorApplied ? "applied" : "pending",
        proposalId: prior.id,
        ...(priorReviewUrl ? { reviewUrl: priorReviewUrl } : {}),
        effectiveWorkspaceId: priorScope.workspaceId,
        ...(priorScope.projectId ? { projectId: priorScope.projectId } : {}),
        ...(projectOutcome ? { project: projectOutcome } : {}),
        source,
      },
    };
  };
  try {
    const prior = await findPriorCaptureGraphProposal(db, {
      userId,
      idempotencyKey,
    });
    if (prior) return priorProposalReceipt(prior);
  } catch (err) {
    logger.warn(
      { err, userId },
      "capture/graph: prior-proposal idempotency lookup failed (filing fresh)"
    );
  }

  // THE duplicate door (B2), once per NEW entity. A strong identity atom on
  // a record LINKS (link, don't create) — the only automatic outcome. A
  // same-kind name or an in-flight twin in the caller's own pending queue is
  // a `possible` duplicate: never auto-linked (the old weak exact-title link
  // silently merged two different things), filed for the reviewer instead.
  // Weak matches are scoped to this workspace's rows + pod-wide ones, and
  // only ever rows the CALLER may see (FB1020 review M3): `entities` is
  // owner-private, and a bare `isNull(workspaceId)` admitted every user's
  // pod-personal rows — their titles then rode the proposal and the receipt.
  const itemChecks: DuplicateCheck[] = [];
  const nearTwinRefusals: NearTwinRefusal[] = [];
  const nearTwinAdvised: NearTwinAdvice[] = [];
  const toResolve = graphEntities.filter((e) => !e.existingEntityId);
  if (toResolve.length > 0) {
    const weakScope = and(
      ownerPrivateVisibleWhere(entities.workspaceId, entities.userId, userId),
      workspaceId
        ? or(
            eq(entities.workspaceId, workspaceId),
            isNull(entities.workspaceId)
          )
        : isNull(entities.workspaceId)
    );
    // One read of the caller's pending queue for the whole graph. A failed
    // read is left to the door, which then reports `unchecked` per item.
    let pending: PendingQueue | undefined;
    try {
      pending = await loadOwnPendingCreates(db, userId);
    } catch (err) {
      logger.warn({ err, userId }, "capture/graph: pending queue read failed");
    }
    for (const e of toResolve) {
      const answer = await findDuplicateCandidates(db, {
        subject: "entity",
        userId,
        profileSlug: e.profileSlug,
        title: e.title ?? null,
        signals: extractIdentitySignals(e.properties, {
          kind: e.profileSlug,
        }),
        properties: e.properties,
        description: e.description ?? null,
        recordScope: weakScope,
        forRef: e.ref,
        ...(pending ? { pending } : {}),
      });
      if (answer.identity?.match === "strong" && answer.identity.entity) {
        // The strong index is pod-wide by design: link only onto a record the
        // caller may write, as the entity door does — never wire the graph to
        // (or name) another user's private record. An invisible match falls
        // through to a normal create.
        const [visible] = await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.id, answer.identity.entity.id),
              isNull(entities.deletedAt),
              entityWriteVisibleWhere(userId)
            )
          )
          .limit(1);
        // A key limited to spaces links only a record its grant may edit.
        if (visible && (await grantMayLinkRecord(visible.id))) {
          e.existingEntityId = visible.id; // link, don't create
          continue;
        }
      }
      // NEAR-TWIN (founder decision a74280cf, "refuse twins"): an AGENT's
      // item that says what an OPEN record of its kind already says is not
      // filed beside it. It is linked onto that record (its relations land
      // there, none of its fields are written) and its evidence is appended
      // to the record by an `update_entity` op of this same graph, governed
      // with it. The caller reads why in `warnings`; `distinctFrom` naming
      // the twin files it as new. A person's own capture is never refused.
      const checked =
        answer.nearTwins?.status === "checked" ? answer.nearTwins : null;
      const refusing =
        input.agentUserId && checked
          ? refusingTwins(checked.twins, e.distinctFrom)
          : [];
      const twin = refusing[0];
      if (checked && twin && (await grantMayLinkRecord(twin.id))) {
        nearTwinRefusals.push(
          nearTwinRefusal(e, twin, checked.posture.appendTo)
        );
        logger.info(
          {
            userId,
            agentUserId: input.agentUserId,
            forRef: e.ref,
            kind: e.profileSlug,
            twinId: twin.id,
            similarity: twin.similarity,
          },
          "capture/graph: near-twin refused onto the existing record"
        );
        e.existingEntityId = twin.id;
        e.properties = {};
        delete e.description;
        delete e.content;
        delete e.facets;
        continue;
      }
      // A twin the caller declared distinct is not a duplicate question.
      const distinct = new Set(
        (e.distinctFrom ?? []).map((id) => id.toLowerCase())
      );
      // What it may be the same as, without being refused: said, not reviewed.
      if (answer.nearTwins?.status === "checked") {
        nearTwinAdvised.push(
          ...nearTwinAdvice(e, answer.nearTwins.twins, distinct)
        );
      }
      itemChecks.push(
        distinct.size === 0
          ? answer.check
          : withoutDeclaredDistinct(answer.check, distinct)
      );
    }
  }
  const duplicateCheck =
    itemChecks.length > 0
      ? mergeDuplicateChecks("entity", itemChecks)
      : undefined;
  const possibleDuplicate = duplicateCheck?.status === "possible";

  // D3 (founder, 2026-10-29): an agent's graph whose EVERY new entity is
  // already waiting in the caller's OWN pending queue files nothing — that
  // proposal is returned (`deduped`, so the MCP door answers `duplicate`). One
  // new entity with no pending twin, a plan step or a channel bind: filed as
  // before, POSSIBLE_DUPLICATE. Only an agent: a webhook or cron reads no
  // receipt, so its new content would be dropped unseen.
  const twinIds = ownPendingTwinProposalIds(itemChecks);
  if (input.agentUserId && twinIds && !planInput && bindings.length === 0) {
    try {
      // The pending leg is owner-floored already; re-read through the same
      // floor so a twin decided since then is never handed back. Every twin
      // must still wait, or an entity whose twin was decided would be lost.
      const twins = await db
        .select()
        .from(proposals)
        .where(
          and(
            inArray(proposals.id, twinIds),
            eq(proposals.status, ProposalStatus.PENDING),
            authoredByUser(userId)
          )
        );
      const first = twins.find((t) => t.id === twinIds[0]);
      if (first && twins.length === twinIds.length) {
        return {
          ...priorProposalReceipt(first),
          duplicateCheck,
          dedupedAs: "own_pending_twin",
        };
      }
    } catch (err) {
      logger.warn(
        { err, userId },
        "capture/graph: own pending twin read failed (filing it)"
      );
    }
  }

  // Ops + scope-aware homes: the ONE builder, shared with the dry run.
  const builtOperations = await buildCaptureGraphOperations(db, {
    entities: graphEntities,
    relations,
    projectId: resolvedProjectId,
    workspaceId,
    ...(planInput ? { plan: planInput } : {}),
  });
  await fillPlanGoalTemplates(builtOperations, planGoalActor(input));
  // A refused near-twin's evidence, appended to the record it was linked onto.
  builtOperations.push(...nearTwinEvidenceOps(nearTwinRefusals));
  // A key limited to spaces captures only inside its grant, on BOTH terminals
  // (auto-apply and pending): each record and plan step pinned to the graph's
  // space and checked by the gate's rung 0; a skill, automation or playbook,
  // a project or goal, a new space and any arm not decided yet are refused. A
  // key with no space limit files those its grant holds, but no new space.
  await fenceCaptureGraphOperations(builtOperations, {
    workspaceId,
    bindingCount: bindings.length,
  });
  // The person's team role, op by op (design 0c7c93e2, step 4): approval
  // writes every op AS the person, so what their role may not write is
  // refused here, a capture's and an import's alike.
  const roleDenied = await teamRoleCaptureDenial(
    userId,
    builtOperations,
    workspaceId
  );
  if (roleDenied)
    throw new TRPCError({ code: "FORBIDDEN", message: roleDenied });

  // ── PREFLIGHT: never queue what can't materialize ────────────────────────
  // Required-property validation runs only at MATERIALIZE (EntityRepository.
  // create). Without this, a graph missing a required prop (a `file` with no
  // `storageKey`, say) filed a PENDING proposal that then FAILED at approve.
  // Validate every create_entity op against its EFFECTIVE schema HERE — the
  // SAME `validateProperties` the materializer runs — so an un-materializable
  // graph is rejected at submit, before EITHER terminal (auto-apply OR pending).
  // Atomic graph ⇒ all-or-nothing: any invalid op rejects the WHOLE graph.
  const {
    invalidEntities,
    unmodeledProperties,
    modeledFields,
    planProblems,
    operations,
    documentHomes = [],
  } = await preflightCaptureGraphOperations(
    db,
    builtOperations,
    userId,
    workspaceId,
    input.agentUserId
  );
  // Relation slugs go through the SAME validator the `validate` door runs, and
  // land in the SAME rejection: an edge naming a non-existent relation def is
  // un-materializable, so filing it would queue an unapprovable proposal.
  const relationProblems = await validateCaptureRelationTypes(
    db,
    workspaceId,
    operations
  );
  const submitProblems = [...planProblems, ...relationProblems];
  if (invalidEntities.length > 0 || submitProblems.length > 0) {
    // Rejected BEFORE any proposal is filed — pending-proposal-one-door untouched.
    throw new CaptureGraphValidationError(invalidEntities, submitProblems);
  }
  // A plan files no question: an agent's `create_document` step or entity
  // body holding a question DEFINITION is refused here, before any proposal
  // (the approval writers refuse a plan filed before this, too).
  assertNoUnfiledAskDefinition(
    operations.flatMap((op) =>
      (op.op === "create_document" || op.op === "create_entity") &&
      typeof (op as { content?: unknown }).content === "string"
        ? [(op as { content: string }).content]
        : []
    ),
    input.agentUserId
  );
  const homes = computeImportHomes(operations);
  const isPlan = hasComposedSteps(operations);

  // ── WORKSPACE JOIN: the whole graph, or nothing (finding 590ca76a) ───────
  // A graph lands all or nothing: an agent whose person may not write in a
  // space the graph lands in is refused before anything is written.
  if (input.agentUserId) {
    const spaces = new Set(
      [
        workspaceId,
        ...operations.map(
          (op) =>
            (op as { targetWorkspaceId?: string | null }).targetWorkspaceId
        ),
      ].filter((w): w is string => typeof w === "string")
    );
    for (const space of spaces) {
      if (
        !(await gateAdmitsWorkspace({
          userId,
          workspaceId: space,
          action: "create",
        }))
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: AGENT_PERSON_NOT_MEMBER,
        });
      }
    }
  }
  // A project step below the agent evidence floor is shown to a human with
  // its marker — it can never be auto-applied past that human.
  // A domain's space, kinds and lifecycles are a person's: their own doors
  // always propose for an agent (a lifecycle for a person too).
  // So is a project that is the twin of a space: said to the caller here, and
  // to whoever looks at the request, never stored on it.
  const doubles = await doublesInPlan(db, {
    userId,
    workspaceId: workspaceId ?? null,
    operations,
  });
  const planNeedsReview =
    doubles.size > 0 ||
    operations.some(
      (op) =>
        (op.op === "create_project" && op.evidence?.belowAgentFloor === true) ||
        isDomainOperation(op)
    );

  // NOTE: `summary`, `source`, `bindingNote` are computed ABOVE (before the
  // re-submit idempotency lookup, which needs them); not re-declared here.

  // ── DUPLICATE CHECK, PERSISTED ───────────────────────────────────────────
  // The door's answer rides the proposal (both terminals, so the two cannot
  // drift) and is read back with `readDuplicateCheck` by the review card.
  // Duplication IS this proposal type's blast radius, so the check is the one
  // risk signal a capture review has. ABSENT means the door did not run (no new
  // entity); `clear` is stored too — "we looked" is not "we did not look".
  const duplicateAdvisory = duplicateCheck ? { duplicateCheck } : {};

  // ── REQUIRED LINKS (D3.2: warned, never refused) ─────────────────────────
  // Each new record's kind may require links its template declares; an edge
  // in THIS graph meets one. Persisted beside `duplicateCheck` (both
  // terminals) and returned with one `warnings[]` sentence per missing link.
  const requiredLinks = await checkRequiredLinksForGraph(operations, db);
  const requiredLinkAdvisory =
    requiredLinks.status !== "clear" ? { requiredLinks } : {};
  const replyWarnings = [
    ...nearTwinWarnings(nearTwinRefusals),
    ...nearTwinAdviceWarnings(nearTwinAdvised),
    ...(requiredLinks.status !== "clear"
      ? requiredLinkWarnings(requiredLinks)
      : []),
  ];
  const requiredLinkReply = {
    ...(requiredLinks.status !== "clear" ? { requiredLinks } : {}),
    ...(replyWarnings.length > 0 ? { warnings: replyWarnings } : {}),
  };

  // Reusable proposal-provenance block (rawSource is bounded, proposal-data-only).
  const proposalProvenance = input.rawSource
    ? {
        proposalProvenance: {
          kind: "raw_capture_input" as const,
          storage: "proposal_data_only" as const,
          rawSource: {
            ...input.rawSource,
            // ENFORCE the bound this field's doc promises. Previously the doc
            // said "bounded" and nothing enforced it, so the cap lived in each
            // caller — three call sites, three different numbers, one of which
            // (message.interpret) had none at all.
            ...(input.rawSource.rawText !== undefined
              ? { rawText: boundRawSourceText(input.rawSource.rawText) }
              : {}),
          },
        },
      }
    : {};

  // ── AGENT-MODE AUTO-APPLY (piece A) ──────────────────────────────────────
  // A composite graph is ATOMIC → all-or-nothing: it may auto-apply ONLY when
  // EVERY op is auto-approvable under the ONE agent policy evaluator
  // (`decideAgentPolicy`, via `resolveAgentGovernanceDecision`). This aligns
  // capture with how `create_entity` already behaves (whitelisted → executes).
  //
  // Gated on `agentUserId` (so this only fires on agent doors; webhooks/cron/
  // human confirm door pass none → the pending path below, unchanged). Channel
  // bindings force the pending path: they are applied by the approve flow AFTER
  // materialization, so an auto-apply that skipped them would silently drop the
  // binds.
  // A possible twin is never auto-applied for an agent (B2c): the graph is
  // filed for review with POSSIBLE_DUPLICATE and the reviewer decides per item.
  // Why a scored member proposed (its `reasonCode`), for the pending row.
  let memberReason: string | null = null;
  if (
    input.agentUserId &&
    bindings.length === 0 &&
    !planNeedsReview &&
    !possibleDuplicate
  ) {
    // Every member scored by the ONE resolver with the signals its own door
    // gates on — governance by kind AND the born-status lifecycle floor — so
    // this never says "execute" where the create door it runs says "propose".
    // Any non-execute → the WHOLE graph proposes.
    // The session's proposal rule too: a run whose session asks first files
    // its whole graph as ONE proposal, as each single write in it proposes.
    const memberVerdict = await captureGraphMemberVerdict({
      agentUserId: input.agentUserId,
      userId,
      workspaceId,
      operations,
      ...(sessionRule ? { sessionRule } : {}),
    });
    memberReason = memberVerdict.reasonCode;
    const allAutoApprove = !memberVerdict.proposes;

    if (allAutoApprove) {
      // Materialize NOW as a DIRECT OPERATOR write, through the EXACT composite
      // caller shape `proposals.approve` builds: `{ db, authenticated, userId,
      // workspaceId, workspaceRole, sessionId }` with NO `source` field — so
      // `entities.create`'s gate falls through to a granted first-party write
      // (never the legacy AI-source whitelist, whose per-workspace autoApproveFor
      // could disagree with the agent-metadata decision above and silently turn a
      // create back into a proposal). The governance decision already happened
      // (policy said execute); this is the authorized EXECUTION.
      const membershipRole = workspaceId
        ? (await getWorkspaceMembership(db, workspaceId, userId))?.role
        : "owner";
      // No membership for a workspace-pinned graph ⇒ can't materialize as this
      // user ⇒ fall through to the pending path (reviewable) instead of failing.
      if (!membershipRole) {
        logger.warn(
          { userId, workspaceId },
          "capture auto-apply: no workspace membership — filing pending instead"
        );
      } else {
        // Pre-allocate the auto_approved receipt id BEFORE materializing, so the
        // `entity.create.completed` events the create door writes below can name
        // the proposal that authorized them (`events.proposal_id`), AND so the
        // created rows can carry `entities.source_proposal_id = this id`. Until
        // this linkage existed the receipt was created with a fresh id
        // afterwards and nothing joined it to the entities: every
        // capture-created entity read as an authorizer-less write, and the object
        // graph's `via: "governed"` fold returned no proposal neighbour for it.
        //
        // ⚠️ ORDERING IS LOAD-BEARING — the id is a FOREIGN KEY, not a label.
        // `entities.source_proposal_id → proposals(id)` has existed since
        // migration 0107, and `entities.create` stamps it from
        // `ctx.governanceProposalId`. Inserting the receipt AFTER materialization
        // (as this did between 233112b3 and this fix) made the FIRST entity
        // insert die with `entities_source_proposal_id_fkey` and roll the whole
        // capture back — every structured MCP `synap_capture` write failed, and
        // the MCP layer reported it as a "storage layer" fault.
        //
        // So: insert the receipt FIRST (with an empty materialized set), then
        // materialize, then UPDATE the SAME row with the real ids. NO outer
        // transaction wraps any of this — deliberately. `EntityRepository.create`
        // opens its OWN `this.db.transaction` on the shared handle, so a receipt
        // insert held open in an uncommitted outer tx would be invisible to the
        // FK check inside it and fail exactly the same way. The receipt row must
        // be COMMITTED before the first entity insert runs, which plain
        // autocommit gives us.
        const captureProposalId = randomUUID();

        // PROJECT LENS parity with the PENDING path (A3). The pending row runs
        // `insertPendingProposal`'s ladder (explicit → session → channel →
        // declared focus); this receipt used to stamp only the caller's pin, so
        // the SAME graph landed in a project when proposed and in none when
        // auto-applied. Same shared derivation, same inputs — including
        // `sessionSource`, so a DERIVED session places neither terminal (A1).
        const receiptProjectId = await deriveProposalProjectId(
          {
            projectId: resolvedProjectId,
            sessionId: input.sessionId ?? null,
            sessionSource: input.sessionSource,
            threadId: input.channelId ?? null,
            // Rung 3.5, read exactly as `createPendingProposal` reads it.
            focusProjectId:
              !resolvedProjectId && input.agentUserId
                ? await getAgentFocusProjectId(input.agentUserId)
                : null,
          },
          db
        );

        // Receipt first. If this insert fails we must NOT stamp the id onto the
        // writes — an id naming no row is the FK failure above. The graph then
        // materializes unstamped (the capture still lands, just without the
        // governance join), which is strictly better than losing the capture.
        let captureReceipt:
          | {
              id?: string;
              data?: Record<string, unknown>;
              workspaceId?: string | null;
              projectId?: string | null;
              sessionId?: string | null;
            }
          | undefined;
        try {
          const { proposal } = await createAutoApprovedProposal({
            id: captureProposalId,
            userId,
            // The AGENT that captured this: the policy above judged ITS write,
            // so the receipt names it (as the pending path's row does). Without
            // it every auto-applied capture read as the person's own write.
            agentUserId: input.agentUserId,
            workspaceId,
            targetType: "entity",
            targetId: randomUUID(),
            proposalType: "capture.graph",
            action: "graph",
            // `source` must be a valid EventSource — the capture-origin
            // discriminator lives in `data.source` + the proposalType.
            source: "api",
            summary,
            ...(input.channelId ? { threadId: input.channelId } : {}),
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            // The LADDER's verdict (above), not only the caller's pin — the
            // same project the pending row would have stored.
            ...(receiptProjectId ? { projectId: receiptProjectId } : {}),
            data: {
              operations,
              source,
              graphSource: "capture",
              homes,
              // Filled in by the UPDATE below, once materialization has told us
              // what actually landed. Empty here is the HONEST value: nothing
              // has been created yet. `revert` treats an empty set as "no
              // materialized record" and refuses rather than deleting the wrong
              // rows, so the sub-second window before the update is safe.
              materialized: { entityIds: [] as string[] },
              // Stored so a re-submit of the same graph resolves to THIS record
              // via findPriorCaptureGraphProposal (queries data->>'idempotencyKey').
              idempotencyKey,
              ...(input.sourceDocumentIds?.length
                ? { sourceDocumentIds: input.sourceDocumentIds }
                : {}),
              ...proposalProvenance,
              ...duplicateAdvisory,
              ...requiredLinkAdvisory,
              ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
            },
          });
          captureReceipt = proposal as NonNullable<typeof captureReceipt>;
        } catch (err) {
          logger.warn(
            { err, userId },
            "capture auto-apply: auto_approved receipt insert failed (materializing unstamped)"
          );
        }

        const compositeCtx = {
          db,
          authenticated: true as const,
          userId,
          workspaceId,
          workspaceRole: membershipRole,
          sessionId: input.sessionId ?? null,
          // Internal composite-caller channel read by `entities.create` — never
          // set from HTTP. See the note at its `entity.create` fact.
          // Only set when the receipt row EXISTS (FK, see above).
          ...(captureReceipt?.id
            ? { governanceProposalId: captureProposalId }
            : {}),
        };
        let materialized: Awaited<
          ReturnType<typeof materializeAgentGraphUnderReceipt>
        >;
        try {
          materialized = await materializeAgentGraphUnderReceipt(compositeCtx, {
            receipt: captureReceipt,
            operations,
            agentUserId: input.agentUserId ?? null,
            source,
            idempotencyKey,
          });
        } catch (err) {
          // PART of it landed (`applyWhatItCan`): the receipt already records
          // what landed, each member that could not be filed and what waits
          // (`runMaterializationUnderReceipt`). The caller is told exactly
          // that, never the first member's error as if nothing landed.
          const partialReply = captureReceipt?.id
            ? await readCapturePartial(captureReceipt.id, err)
            : null;
          if (!partialReply) throw err;
          const scope: StoredCaptureScope = storedScopeOfProposal(
            captureReceipt!
          );
          return {
            proposalId: captureReceipt!.id,
            entityCount: graphEntities.length,
            relationCount: partialReply.relationCount,
            bindingCount: bindings.length,
            reviewUrl: undefined,
            summary,
            applied: true,
            sessionId: scope.sessionId,
            scope,
            ...(projectOutcome ? { project: projectOutcome } : {}),
            ...placementReceipt,
            partial: partialReply.partial,
            writeReceipt: {
              state: "partial",
              proposalId: captureReceipt!.id,
              effectiveWorkspaceId: scope.workspaceId,
              ...(scope.projectId ? { projectId: scope.projectId } : {}),
              ...(projectOutcome ? { project: projectOutcome } : {}),
              source,
              entityIds: partialReply.entityIds,
            },
          };
        }

        // Complete the receipt inserted BEFORE materialization: fill in what
        // actually landed, so the row is traceable, shows in the Proposals app,
        // and can be REVERTED (revert reads `data.materialized.entityIds`;
        // proposalType `capture.graph` is the recognized auto-approved-capture
        // shape). An UPDATE, not a second insert — the row already exists and
        // the created entities' `source_proposal_id` points at it. Merged over
        // the row's OWN stored `data` so the fields the recorder folded in
        // (correlationId, requestedEventId, summary) survive. Best-effort: a
        // recording hiccup must never fail the already-committed capture.
        const recordId: string | undefined = captureReceipt?.id;
        // Stored scope: the receipt row as the insert returned it. When that
        // insert FAILED there is no row — the entities were materialized under
        // exactly these values, so they are what was stored.
        const appliedScope: StoredCaptureScope = captureReceipt?.id
          ? storedScopeOfProposal(captureReceipt)
          : {
              workspaceId,
              projectId: receiptProjectId,
              sessionId: input.sessionId ?? null,
            };
        if (captureReceipt?.id) {
          try {
            // The COMPLETE record (relations, facets, config rows, merge
            // overwrites — not only entity ids), merged into the row's own data
            // by the one writer every materializer uses.
            await stampMaterialized({
              proposalId: captureReceipt.id,
              record: buildMaterializedRecord(materialized),
              baseData: captureReceipt.data,
            });
          } catch (err) {
            logger.warn(
              { err, userId, proposalId: captureReceipt.id },
              "capture auto-apply: receipt materialized-ids update failed (capture preserved)"
            );
          }
        }

        // Every step's ref → the id it got, read off the record the receipt
        // row carries (the SAME map a proposal read gives once a pending plan
        // applies): report 251a3e.
        const appliedIds = isPlan
          ? materializedIdsOf({
              materialized: buildMaterializedRecord(materialized),
            })
          : undefined;
        return {
          proposalId: recordId,
          entityCount: graphEntities.length,
          // The ACTUALLY CREATED relation count, not the submitted one — this
          // graph was just materialized above, so `materialized.relations` is
          // the honest number. `relations.length` (submitted) diverges the
          // moment any relation op fails to resolve/create.
          relationCount: materialized.relations.length,
          bindingCount: bindings.length,
          reviewUrl: undefined,
          summary,
          applied: true,
          ...(isPlan
            ? {
                plan: {
                  steps: planStepReceipts(
                    operations,
                    new Map<number, string>([
                      ...materialized.entities.map(
                        (e) => [e.opIndex, e.entityId] as [number, string]
                      ),
                      ...materialized.projects.map(
                        (p) => [p.opIndex, p.projectId] as [number, string]
                      ),
                      ...materialized.sessions.map(
                        (x) => [x.opIndex, x.sessionId] as [number, string]
                      ),
                      ...materialized.documents.map(
                        (d) => [d.opIndex, d.documentId] as [number, string]
                      ),
                      ...materialized.playbooks.map(
                        (p) => [p.opIndex, p.playbookId] as [number, string]
                      ),
                      ...materialized.views.map(
                        (v) => [v.opIndex, v.viewId] as [number, string]
                      ),
                      // Rule Loop config rows: a skill used to read `id: null`
                      // as `applied`, leaving nothing to load or update it by.
                      ...materialized.skills.map(
                        (s) => [s.opIndex, s.skillId] as [number, string]
                      ),
                      ...materialized.automations.map(
                        (a) => [a.opIndex, a.automationId] as [number, string]
                      ),
                      ...materialized.rules.map(
                        (r) => [r.opIndex, r.ruleId] as [number, string]
                      ),
                    ])
                  ),
                  ...(appliedIds ? { materializedIds: appliedIds } : {}),
                },
              }
            : {}),
          sessionId: appliedScope.sessionId,
          scope: appliedScope,
          ...(unmodeledProperties.length > 0
            ? {
                unmodeledProperties,
                modeledFields: modeledFieldsFor(
                  unmodeledProperties,
                  modeledFields
                ),
              }
            : {}),
          ...(duplicateCheck && duplicateCheck.status !== "clear"
            ? { duplicateCheck }
            : {}),
          ...requiredLinkReply,
          ...(documentHomes.length > 0 ? { documentHomes } : {}),
          ...(projectOutcome ? { project: projectOutcome } : {}),
          // Relation ops submitted but never created (bad ref / DB failure) —
          // named, not just a shortfall between relationCount and the
          // requested count. Empty on the happy path.
          ...(materialized.relationsFailed.length
            ? { relationsFailed: materialized.relationsFailed }
            : {}),
          ...placementReceipt,
          writeReceipt: {
            // The entities landed; if any submitted edge did NOT, this graph is
            // `partial`, not `applied`. Derived from the SAME array the response
            // carries (`materialized.relationsFailed`), so the state and the
            // detail can never disagree — the state is not a second opinion.
            state: materializedReceiptState(
              materialized.relationsFailed.length
            ),
            ...(recordId ? { proposalId: recordId } : {}),
            effectiveWorkspaceId: appliedScope.workspaceId,
            ...(appliedScope.projectId
              ? { projectId: appliedScope.projectId }
              : {}),
            ...(projectOutcome ? { project: projectOutcome } : {}),
            source,
            created: materialized.created,
            linked: materialized.entities.filter((e) => e.linked).length,
            entityIds: materialized.entities.map((e) => e.entityId),
          },
        };
      }
    }
  }

  // ── PENDING PATH (confirm mode + agent-propose + machine callers) ─────────
  // An agent's graph meets the SAME pending budget as its single writes: its
  // rows always counted against the cap, and it now stops at it too.
  if (input.agentUserId) {
    const refusal = await refuseAtAgentPendingCap({
      attributionAgentUserId: input.agentUserId,
      userId,
      workspaceId,
      subjectType: "entity",
      action: "create",
      correlationId: randomUUID(),
    });
    if (refusal) {
      throw new TRPCError({ code: "FORBIDDEN", message: refusal.reason });
    }
  }
  const { proposal: created } = await createEventBackedProposal({
    userId,
    workspaceId,
    targetType: "entity",
    targetId: randomUUID(),
    proposalType: "import.graph",
    action: "create",
    // `events.source` is the door (`EVENT_SOURCES`), as on the auto-applied
    // path above; the caller's origin (`HubWriteSource`) is `data.source`.
    source: "api",
    summary,
    // D3: input.agentUserId is the genuine agent-key signal (see the field's
    // doc comment above) — already used to derive agent-mode auto-apply, but
    // never threaded into THIS proposal. Without it, an agent-driven capture
    // that falls through to the pending path (a non-auto-approving op, or
    // channel bindings present) filed an unattributed proposal that bypassed
    // dedup. A webhook/cron/human-confirm caller still has no agentUserId, so
    // it stays correctly unattributed.
    ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
    // The pod's own proposal (a loop): its machine author, not the person.
    ...(input.filedByPod ? { createdBy: input.filedByPod.author } : {}),
    // Why an agent's graph waits: the duplicate door (B2c), else the reason
    // the first proposing member was given, as the single-entity gate stores.
    ...(input.agentUserId && (possibleDuplicate || memberReason)
      ? {
          governanceReason: possibleDuplicate
            ? "POSSIBLE_DUPLICATE"
            : memberReason,
        }
      : {}),
    ...(input.sourceMessageId
      ? { sourceMessageId: input.sourceMessageId }
      : {}),
    ...(input.channelId ? { threadId: input.channelId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    // A1: the pending insert runs the SAME ladder the receipt above does.
    ...(input.sessionSource ? { sessionSource: input.sessionSource } : {}),
    ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
    // `bindings` rides alongside operations; the approve flow applies them after
    // materialization (resolving entityRef → real id).
    data: {
      // The loop's own facts first: nothing it says can replace the plan.
      ...(input.filedByPod?.data ?? {}),
      operations,
      // This is the actual origin stamped at materialization; graph is a
      // transport shape, not an origin the entity router understands.
      source,
      graphSource: "capture",
      bindings,
      // Same homes summary import proposals carry — multi-home review UI reuses.
      homes,
      // Stored so a re-submit of the same graph resolves to THIS proposal via
      // findPriorCaptureGraphProposal (queries data->>'idempotencyKey') instead
      // of filing a second row — the core of the anti-duplicate fix.
      idempotencyKey,
      ...(input.sourceDocumentIds?.length
        ? { sourceDocumentIds: input.sourceDocumentIds }
        : {}),
      ...proposalProvenance,
      ...duplicateAdvisory,
      ...requiredLinkAdvisory,
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
    },
  });

  const proposalId = (created as { id?: string })?.id;
  const reviewUrl = proposalId ? openLink(proposalId) : undefined;
  // Stored scope, off the row the insert returned: `insertPendingProposal`
  // runs the project ladder (session → channel → declared focus), and an agent
  // write with no session is packaged into a receipt session it MINTS — neither
  // is visible in `input`.
  const pendingScope = storedScopeOfProposal(
    (created ?? {}) as Parameters<typeof storedScopeOfProposal>[0]
  );

  return {
    proposalId,
    entityCount: graphEntities.length,
    relationCount: relations.length,
    bindingCount: bindings.length,
    reviewUrl,
    summary,
    applied: false,
    ...(isPlan
      ? {
          plan: {
            steps: planStepReceipts(operations).map((step) => ({
              ...step,
              ...placeDoubleReply(doubles.get(step.opIndex)),
            })),
          },
        }
      : {}),
    sessionId: pendingScope.sessionId,
    scope: pendingScope,
    ...(unmodeledProperties.length > 0
      ? {
          unmodeledProperties,
          modeledFields: modeledFieldsFor(unmodeledProperties, modeledFields),
        }
      : {}),
    ...(duplicateCheck && duplicateCheck.status !== "clear"
      ? { duplicateCheck }
      : {}),
    ...requiredLinkReply,
    ...(documentHomes.length > 0
      ? {
          documentHomes: documentHomes.map((d) => ({
            ...d,
            said: onceApproved(d.said),
          })),
        }
      : {}),
    ...(projectOutcome ? { project: projectOutcome } : {}),
    ...placementReceipt,
    writeReceipt: {
      state: "pending",
      ...(proposalId ? { proposalId } : {}),
      ...(reviewUrl ? { reviewUrl } : {}),
      effectiveWorkspaceId: pendingScope.workspaceId,
      ...(pendingScope.projectId ? { projectId: pendingScope.projectId } : {}),
      ...(projectOutcome ? { project: projectOutcome } : {}),
      source,
    },
  };
}

/**
 * The composite ctx an agent graph materializes under when the policy let it
 * execute: a DIRECT operator write, `governanceProposalId` naming its
 * `auto_approved` receipt only once that row exists (the FK).
 */
export interface AgentGraphMaterializeCtx {
  db: typeof db;
  authenticated: true;
  userId: string;
  workspaceId: string | null;
  workspaceRole: string;
  sessionId: string | null;
  governanceProposalId?: string;
}

/**
 * What a capture that applied part of itself answers its caller, read off its
 * receipt as the failure path stamped it (`runMaterializationUnderReceipt`):
 * the same reading the approve door answers a person with (`partialApplyOf`),
 * plus each failed member's reason, the records that landed and the links.
 * Null when the materializer's throw was not a partial apply (`err` carries
 * no member failure), or the receipt records no failed member: the caller
 * then re-throws, as before.
 */
export async function readCapturePartial(
  proposalId: string,
  err: unknown
): Promise<{
  partial: NonNullable<SubmitCaptureGraphResult["partial"]>;
  entityIds: string[];
  relationCount: number;
} | null> {
  if (!readPartialMaterialization(err)?.memberFailures?.length) return null;
  const [row] = await db
    .select({ data: proposals.data })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  const partial = row ? partialApplyOf(row.data) : null;
  if (!row || !partial) return null;
  const materialized = (row.data as { materialized?: Record<string, unknown> })
    .materialized;
  const ids = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  return {
    partial: {
      ...partial,
      failed: memberRepairsOf(row.data).map((m) => ({
        key: m.key,
        ...(m.title ? { title: m.title } : {}),
        errorClass: m.errorClass,
        reason: m.reason,
      })),
    },
    entityIds: ids(materialized?.entityIds),
    relationCount: ids(materialized?.relationIds).length,
  };
}

/**
 * Materialize an executing agent graph under its receipt, through the
 * composite callers this door wires (entities, relations, facets, plan steps,
 * Rule Loop config). Shared by the auto-apply above and the re-decide of an
 * agent's own revision (`redecide-graph-revision.ts`), so the two cannot
 * materialize differently. A throw marks the receipt `approval_failed`.
 */
export async function materializeAgentGraphUnderReceipt(
  compositeCtx: AgentGraphMaterializeCtx,
  input: {
    receipt: { id?: string; data?: Record<string, unknown> } | undefined;
    operations: CompositeProposalOperation[];
    agentUserId: string | null;
    source: string;
    idempotencyKey: string;
  }
): Promise<Awaited<ReturnType<typeof materializeCompositeGraph>>> {
  const { userId, workspaceId, workspaceRole, sessionId } = compositeCtx;
  const { receipt, operations, agentUserId, source, idempotencyKey } = input;
  const { entitiesRouter } = await import("../../routers/entities.js");
  const { relationsRouter } = await import("../../routers/relations.js");
  const entityCaller = entitiesRouter.createCaller(
    compositeCtx as unknown as Parameters<typeof entitiesRouter.createCaller>[0]
  );
  const relationCaller = relationsRouter.createCaller(
    compositeCtx as unknown as Parameters<
      typeof relationsRouter.createCaller
    >[0]
  );

  return runMaterializationUnderReceipt(receipt, () =>
    materializeCompositeGraph(
      operations,
      entityCaller,
      relationCaller,
      (err, type) =>
        logger.warn(
          { err, type },
          "capture auto-apply: relation create failed (entities kept)"
        ),
      {
        source,
        // A capture applies what it can: a member that cannot be filed is
        // recorded on the receipt, the rest lands (founder, 3 Dec 2026).
        applyWhatItCan: true,
        // Homes are per-op via stampScopeAwareHomesOnOps (targetWorkspaceId
        // on workspace-scoped kinds only). Do NOT blanket workspaceScoped —
        // that re-pinned pod identity into the graph home (folder prison).
        // materializeCompositeGraph forces pin only when op.targetWorkspaceId
        // is set; pod kinds stay null via entities.create entityScope.
        // The composite ctx's `attachFacet` door — same governance context,
        // so a policy-approved graph attaches facets directly.
        facetCaller: entityCaller,
        // Connected-plan callers — the SAME doors approval wires, with
        // the capturing human as the sessions' owner (auto-apply has no
        // separate approver).
        planCallers: buildPlanCallers({
          database: db,
          userId,
          sessionOwnerUserId: userId,
          workspaceId,
          workspaceRole,
          entityCaller,
          proposal: {
            id: receipt?.id ?? null,
            sessionId,
            agentUserId,
          },
        }),
        // Rule Loop callers — the SAME three canonical doors proposal
        // approval wires. Without them a config op in an auto-applied
        // graph would be silently dropped here while the identical graph
        // materialized it on the approval path.
        ...buildRuleLoopCallers({
          database: db,
          userId,
          workspaceId: workspaceId ?? null,
          auditSource: "rule_loop_capture_auto_apply",
          // The AGENT authored this graph and no person reviewed it
          // (a rule or its own space let every member execute), so
          // its skills are born unapproved, as at `skills.create`.
          skillAuthor: {
            agentUserId,
            personApproved: false,
          },
        }),
        // RE-SUBMIT IDEMPOTENCY (piece 1a): key every created entity in the
        // external-link store by `${userId}:${idempotencyKey}:${op.ref}`. If
        // the SAME graph is auto-applied twice (a retry that races the
        // auto_approved record write, so the early proposal lookup missed
        // it), the second materialize LINKS the already-created entities
        // instead of duplicating them. userId-prefixed so a client-supplied
        // key can't collide with another tenant on the global links index —
        // exactly the pattern the tRPC capture door uses.
        idempotency: makeExternalLinkIdempotency(db, {
          namespace: `${userId}:${idempotencyKey}`,
          provider: "capture",
          userId,
        }),
      }
    )
  );
}
