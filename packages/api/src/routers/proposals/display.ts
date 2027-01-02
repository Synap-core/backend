/**
 * Proposal DISPLAY enrichment — batch-joins entity/user/facet/event context
 * onto raw proposal rows and builds the reviewable diff/graph model
 * (`ProposalReviewModel`/`ProposalReviewGraph`) the frontend renders.
 * Extracted verbatim from proposals.ts (Wave 5 router-decomposition).
 */

// The ops a cell's source names: ONE derivation with the cell write door
// (`readsNamedInSource`), which stores the read half on a cell that states none.
import { cellBridgeOpsNamedIn } from "@synap-core/types/cell-bridge";
import {
  deletesItsTarget,
  isDeletion,
} from "../../services/proposals/deletion-target.js";
import {
  db,
  eq,
  and,
  or,
  inArray,
  isNull,
  sql,
  entities,
  users,
  focusSessions,
  EventRepository,
  isFacetVisibleForLens,
  resolveViewerSharedRoleIds,
  playbooks,
  projects,
  automations,
  workspaces,
  channels,
  skills,
  tools,
  liveRelationWhere,
  relations,
  automationRuns,
  drizzleSql,
} from "@synap/database";
import {
  ownerPrivateVisibleWhere,
  userVisibleWhere,
} from "../../utils/user-visible-where.js";
import { statusAtCreate } from "@synap-core/types/units";
import {
  reviewDataContract,
  reviewPlaybookExtras,
} from "./playbook-part-review.js";
import { skillObjectKind, skillTitleName } from "@synap-core/types/skill-rule";
import { AccessContext, scopedDb } from "../../access/index.js";
import { visibleSkillsWhere } from "../../services/skills/visibility.js";
import { listRunTracks } from "../../services/runs/index.js";
import type { RunGroup } from "../../services/runs/types.js";
import {
  capabilityRunVerbId,
  proposalClassFields,
  type ProposalClassFields,
} from "../../services/proposals/proposal-class.js";
import {
  newestSetAsideUntil,
  proposalFateFields,
  supersededByFields,
} from "../../services/proposals/proposal-fate.js";
import {
  proposalWaitsFields,
  resolveProposalWaits,
} from "../../services/proposals/proposal-waits.js";
import {
  proposalSetupFields,
  redactSecretParams,
  resolveProposalSetups,
  type ProposalSetup,
} from "../../services/proposals/proposal-setup.js";
import {
  readInstallReplaces,
  withInstallReplaces,
} from "../../services/proposals/install-replaces.js";
import {
  entityFacets,
  profiles,
  documents,
  agents,
  governanceRules,
  apps,
} from "@synap/database/schema";
import { visibleAgentsWhere } from "../hub-protocol/rest/link-endpoint-visibility.js";
import {
  sessionDocumentReadableWhere,
  sessionReadableWhere,
} from "../../access/session-visibility.js";
import { redactUnreadableSessionTargets } from "../../services/proposals/session-content-redaction.js";
import { placeDoublesOfPage } from "../../services/projects/place-double.js";
import type { PlaceDouble } from "@synap-core/types/proposals";
import {
  flowReach,
  readRequiredToolNames,
  readStepSkillLookups,
  skillReach,
  type StepSkillLookup,
} from "../../services/proposals/part-reach.js";
import { readEnableTurnsOn } from "../../services/proposals/enable-turns-on.js";
import { readToolRuns } from "../../services/proposals/tool-run.js";
import { readOutbound } from "../../services/proposals/outbound.js";
import {
  redactRevisionHistory,
  redactToolRunData,
} from "../../services/proposals/redact-tool-run-parameters.js";
import type { EventRecord } from "@synap/database";
import type {
  ProposalRemoval,
  ProposalReviewEvent,
  ProposalReviewChange,
  ProposalReviewModel,
  ProposalTrack,
  StoredProposalData,
} from "@synap-core/types";
import { resolveProposalAttention } from "@synap-core/types/proposals/attention";
import type {
  ProposalFate,
  ProposalWaits,
} from "@synap-core/types/proposals/fate";
import { isImportLeftOutDrop } from "@synap-core/types/proposals";
import { isSessionStartChange } from "@synap-core/types/proposals/intent";
import {
  isCaptureGraph,
  proposalHeading,
  readingKindOf,
} from "@synap-core/types/proposals/readings";
import { revertableForRow } from "./revert.js";
import {
  capabilityRunEntityId,
  withEntityVerbRunTitle,
} from "./capability-run-display.js";
import {
  isCompositeProposalData,
  isRequestShapedProposalData,
  buildRequestFromProposal,
  buildFallbackTitle,
  isLikelyUUID,
  isPlanBatch,
  isUpdateOperation,
  opRef,
  PRIMARY_REF,
  isPlaybookSessionStartProposal,
  readRunSubjectIds,
  isSystemReasoning,
  GOVERNANCE_POLICY_SENTENCES,
  defaultAskSentence,
  updateOperationTargetId,
  planDocumentHomeLine,
} from "@synap-core/types/proposals";
import {
  buildRunSessionStartTitle,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  planCrossKindEdges,
  planSessionEdges,
} from "../../services/capture-agent/capture-plan.js";
import type {
  UpdateRequest,
  ProposalReviewGraph,
  CompositeProposalData,
  CompositeCreateEntityOp,
  CompositeCreateProjectOp,
  CompositeCreateRelationOp,
  CompositeUpdateOperation,
  ProposalPartReach,
} from "@synap-core/types/proposals";
import type { FlowDefinition } from "@synap/database";
import { type proposals } from "@synap/database";
import {
  labelFromOperations,
  withRemainder,
} from "../../services/proposals/composite-summary.js";
import {
  humanizeToken,
  resolveActionLabel,
  resolveFormerObjectNouns,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveRecordKind,
  resolveRecordKindPlural,
} from "@synap-core/types/vocabulary";
import { installationTitleOf } from "../../services/installations/installation-title.js";
import {
  projectProposalDataForViewer,
  projectProposalRowForViewer,
} from "./failure-projection.js";
import { buildProposalChanges, type ReadsAs } from "./changes.js";
import { resolveObjectRefs, type ProposalObjectRef } from "./object-refs.js";
import {
  resolveLandedObjects,
  type ProposalLandedObject,
} from "../../services/proposals/landed-read.js";
import {
  MEASURE_REACH_SENTENCE,
  holdsMeasure,
} from "../../services/focus-sessions/own-checks.js";
import { resolveStatusMoves, type ProposalStatusMove } from "./status-move.js";
import {
  resolveSessionNames,
  type ProposalSessionName,
} from "./session-names.js";
import {
  resolveSessionBefore,
  withAgentOutputsLanding,
  type ProposalSessionBefore,
} from "./session-before.js";
import { guestProvenanceFor } from "../../services/forms/guest-provenance.js";
import {
  loadKeyComputerNames,
  loadMachineNames,
} from "../../services/machine-roster.js";
import {
  askedByFor,
  readStoredGovernanceDecision,
  type AskedBy,
} from "../../utils/proposal-governance-decision.js";
import { assertEveryOperationRendered } from "./renderable-ops.js";
import { isHtmlPageSource } from "@synap-core/types/renderables";
import {
  createNameResolvers,
  stringProp,
  displayNameForUser,
  actorDisplayName,
  displayLabelFromRecord,
  linkEndpointsFromPayload,
  resolveLinkEndpointName,
  referencedNameIds,
  type LinkEndpointNameContext,
  type ReferencedNameIds,
} from "./helper-functions.js";
import { blockCellKey, readLegacyBlock } from "@synap-core/types/blocks";

// Re-exported so existing external import sites (`routers/proposals.ts`,
// `services/focus-sessions/participants.ts`) are unaffected by moving the
// canonical implementations into `helper-functions.js` (done to let that
// module use them without importing back into this one, which imports it).
export {
  stringProp,
  displayNameForUser,
  actorDisplayName,
  displayLabelFromRecord,
};

type ProposalRow = typeof proposals.$inferSelect;

// Request with proposalType attached for filtering
type RequestWithProposalType = UpdateRequest & { proposalType: string };

/**
 * The three states of "is a human's identity behind this agent's act?", read
 * off `proposals.subjectUserId` (RFC 8693 delegation).
 *
 *   unresolved — the row predates migration 0248; the column is NULL. NOT the
 *                same as "no delegation" — we simply never recorded it, and a
 *                surface must say so rather than render a blank.
 *   global     — `subjectUserId === agentUserId`: the agent's key is pod-wide
 *                (`linkedUserId: null`), so it acted AS ITSELF. No human
 *                delegated this.
 *   delegated  — the effective user is somebody else: a human's identity is
 *                behind the act, and `name` is theirs (absent only when that
 *                user row is unreadable).
 *
 * ── IT CARRIES NO USER ID, BY CONSTRUCTION ─────────────────────────────────
 * This type is a LABEL and must never become a FILTER. The `delegated` branch
 * deliberately carries a `name` and NOT the `subjectUserId` it was derived
 * from, and that omission is load-bearing, not an oversight.
 *
 * A principal carrying a resolved user id would look irresistibly like the
 * right input to `routers/proposals/review-authority.ts:220-223`:
 *
 *     if (!isOwner && proposal.agentUserId) {
 *       isOwner = facts.agentCreatedByUserId === userId;
 *     }
 *
 * It is not. `subjectUserId` is the EFFECTIVE user of the acting principal, so
 * on a POD-WIDE agent (`apiKeys.linkedUserId === null`) it resolves to THE
 * AGENT ITSELF — feeding it into an owner check would let an agent's own id
 * satisfy the owner floor and re-open the self-approval hole closed in
 * `1ce38ef0`. The one-line defence is that the type STRUCTURALLY CANNOT be
 * used as a filter: there is no id on it to compare.
 *
 * Pinned by `src/__tripwires__/principal-is-a-label-not-a-filter.test.ts`.
 * Do not add an id-shaped member here. If a surface needs to FILTER by the
 * delegating human, it must read the column through the authority path, not
 * through this display label.
 */
export type ProposalPrincipal =
  | { kind: "unresolved" }
  | { kind: "global" }
  | { kind: "delegated"; name?: string };

/**
 * The principal reading of `proposals.subjectUserId` — PURE, so the branch that
 * used to be a false delegation claim is testable without a database.
 *
 * `resolveName` is the caller's already-batched user lookup; it is consulted
 * ONLY on the delegated branch, because that is the only branch that names a
 * person. `global` deliberately carries no name: naming the agent's creator
 * there is precisely the collapse this replaces.
 *
 * Returns `undefined` when no agent acted — a human-authored proposal has no
 * principal question to answer.
 */
export function deriveProposalPrincipal(input: {
  agentUserId: string | null;
  subjectUserId: string | null;
  resolveName: (userId: string) => string | undefined;
}): ProposalPrincipal | undefined {
  const { agentUserId, subjectUserId, resolveName } = input;
  if (!agentUserId) return undefined;
  if (!subjectUserId) return { kind: "unresolved" };
  if (subjectUserId === agentUserId) return { kind: "global" };
  const name = resolveName(subjectUserId);
  return name ? { kind: "delegated", name } : { kind: "delegated" };
}
/**
 * Which flow's track record a proposal row carries — `null` for every kind that
 * does not (re)run a flow. Reads the SAME ids the name batches resolve
 * (`referencedNameIds`), so a track can only attach where a name could.
 * A `focus_session` row carries one only when it STARTS a session
 * (`isSessionStartChange` on the request's change type — the same rule every
 * surface titles "Start …" by): a grant or stage gate acts on a session
 * already live, so it reruns nothing.
 * `capability.run` is deliberately absent: a DIRECT capability run records no
 * event when it fails (`executeCapability` returns before
 * `recordDirectCapabilityRun`), so its ledger can only ever say "all finished".
 */
export function trackFlowForRow(
  row: Pick<ProposalRow, "targetType" | "proposalType">,
  ids: ReferencedNameIds,
  changeType: string | undefined
): { flowType: "playbook" | "automation"; flowId: string } | null {
  if (
    row.targetType === "focus_session" &&
    isSessionStartChange(changeType) &&
    ids.playbook
  ) {
    return { flowType: "playbook", flowId: ids.playbook };
  }
  // A rule's run on a playbook starts a session too — same flow, same record.
  if (isPlaybookSessionStartProposal(row) && ids.playbook) {
    return { flowType: "playbook", flowId: ids.playbook };
  }
  if (
    row.targetType === "automation" &&
    (row.proposalType === "execute" ||
      row.proposalType === "automation.execute") &&
    ids.automation
  ) {
    return { flowType: "automation", flowId: ids.automation };
  }
  return null;
}

/** A run group → the wire track (a flow with no visible run → a measured zero). */
export function toProposalTrack(group: RunGroup | undefined): ProposalTrack {
  if (!group) {
    return { runs: 0, completed: 0, running: 0, durationSamples: 0 };
  }
  return {
    runs: group.runCount,
    completed: group.completedCount,
    running: group.runningCount,
    durationSamples: group.durationSampleCount,
    ...(group.medianDurationMs !== null
      ? { medianDurationMs: group.medianDurationMs }
      : {}),
    ...(group.lastDurationMs !== null
      ? { lastDurationMs: group.lastDurationMs }
      : {}),
  };
}

// `ProposalClassFields` is spread onto every row below (`proposalClassFields`),
// so it is part of the type: a spread the return type cannot see reaches
// clients at runtime but only through a cast.
type DisplayEnrichedProposal = ProposalRow &
  ProposalClassFields & {
    request: UpdateRequest;
    /**
     * What it is the twin of, for THIS reader (`placeDoublesOfPage`): asked with
     * their rights, never read off the request. Absent when there is none.
     */
    placeDoubles?: PlaceDouble[];
    /**
     * LEGACY, and a COALESCE: `agentUserId ?? createdBy ?? sourceId`. It answers
     * "a name to show" and deliberately cannot say WHICH role that name plays.
     * Prefer the three below for anything that attributes an action to a person.
     */
    authorName?: string;
    /** ACTOR — the agent that authored this proposal. Absent for human authors. */
    agentActorName?: string;
    /**
     * `"guest"` when the actor is a public form's (Sites W4): a stranger wrote
     * it, not a model — render it as a guest (`resolveProvenanceLabel("guest")`),
     * never as AI. Absent for every other proposal.
     */
    actorKind?: "guest";
    /** The form (`tools.id`) a guest filed through — the provenance door. */
    formId?: string;
    /**
     * @deprecated MIRROR ONLY — read `principal` instead.
     *
     * The human the acting agent belongs to (`users.createdByUserId` on the
     * agent's row). That column is the ACCOUNTABILITY anchor — who CREATED this
     * agent — and every agent has one, delegated or not. Rendering it as
     * "on behalf of" asserted a delegation that never happened for a pod-wide
     * agent, which is the exact claim the governance surface exists to disprove.
     * Kept so existing consumers keep compiling while they move to `principal`.
     */
    onBehalfOfName?: string;
    /**
     * PRINCIPAL — whether a human's identity is actually behind this agent's act,
     * discriminated rather than collapsed. Present iff there IS an agent actor.
     *
     * Derived from `proposals.subjectUserId`, the one column that carries the
     * LINKAGE fact (`apiKeys.linkedUserId ?? apiKeys.userId`); see the column
     * contract in `@synap/database` `schema/proposals.ts`. `createdByUserId`
     * cannot answer this — it is defined for every agent, so it can only ever
     * say "delegated".
     *
     * `unresolved` is a VALUE, not an absence: pre-0248 rows have a NULL column
     * and the honest answer is "we do not know", which the surface must SAY.
     *
     * A LABEL, never a filter.
     */
    principal?: ProposalPrincipal;
    /** APPROVER — the human who reviewed it. Absent while the proposal is pending. */
    approverName?: string;
    targetName?: string;
    /**
     * APP ATTRIBUTION (App Connect v1) — the resolved NAME of the application
     * whose key filed this proposal (its `public_id` rides the row as the
     * machine field `appId`, from `ProposalRow`), so a surface reads
     * "via synap.live" while `subjectUserId`/`authorName` still name the
     * connecting HUMAN. Absent when `appId` is null and when the viewer does not
     * own the app (never a raw id in its place).
     */
    appName?: string;
    /**
     * SETUP — the manifest-derived gap for a `capability.install` proposal
     * (params still owed, connection state, `blocking`). Declared here so the
     * tRPC-inferred wire type carries it: a spread the return type cannot see
     * reaches clients at runtime but only through a cast. ONE door:
     * `proposalSetupFields`.
     */
    setup?: ProposalSetup;
    /**
     * The NAME of the focus session that produced this proposal (its title, else
     * its goal's first line — `resolveSessionTitle`), when there is one and the
     * viewer may see it. Keyed `sessionGoal` for wire compatibility. A resolved display label exactly like
     * `authorName` — the review spine groups by `sessionId` and had nothing but
     * the raw uuid to head the group with.
     */
    sessionGoal?: string;
    /**
     * That session's status, when the viewer may read it: a failed approval
     * handed back to an AI whose session ended reads as the person's
     * (`effectiveFailureOwner`).
     */
    sessionStatus?: string;
    /**
     * The proposal came from a session the viewer may NOT read (decision D1: a
     * session's title/goal is content, readable by its owner and its room's
     * human roster). The spine renders the vocabulary's private-session label
     * with no door; `sessionGoal` is then absent. Absent when the session is
     * readable, gone, or there is none.
     */
    sessionPrivate?: true;
    // NEW: Resolved names for commonly referenced IDs across proposal kinds
    /** The focus_session proposal's subject entity — "Start {playbook} for
     * {subjectName}". Falls back to `projectName` when a session has no
     * subject (the renderer's choice, not derived here). */
    subjectName?: string;
    /** The subject's kind (its entity `type`, a profile slug) — the first
     * subject's, for a session-start run. Paints the subject chip's noun. */
    subjectKind?: string;
    /**
     * A session-start run's subjects (`targetType: "playbook"`, `run`) — one
     * session per subject on approval. Ids in payload order, capped at
     * {@link RUN_SUBJECTS_RESOLVED_MAX}; `name` / `kind` are null unless the
     * viewer may read the entity under this proposal's lens. Never a name
     * without its id, never an id dressed as a name.
     */
    subjects?: Array<{ id: string; name: string | null; kind: string | null }>;
    playbookName?: string;
    projectName?: string;
    /** The automation (rule) this proposal is about or was filed by, when the
     * viewer may read it. */
    automationName?: string;
    /**
     * The RULE that filed this proposal — the envelope's `automationId`, else
     * the automation of the envelope's `automationRunId`. Present only when
     * the viewer may read that automation (then `automationName` is too).
     */
    automationId?: string;
    /** The automation run that filed it (the envelope's `automationRunId`). */
    automationRunId?: string;
    /**
     * The POD's words about this proposal — never the proposer's WHY: a
     * producer's stored `policyReason` (an automation's "Automation proposed
     * …"), a legacy row whose `reasoning` the pod wrote (moved here, and
     * dropped from `request.reasoning` / `review.reasoning`), else the
     * engine's sentence for `governanceReason`. Absent when none applies.
     */
    policyReason?: string;
    /**
     * Every `*Id` / `*Ids` the payload names, resolved to its object, keyed by
     * payload path (`subjectId`, `parameters.automationId`, `entityIds.3`).
     * Only ids the viewer may read (under this proposal's lens) get an entry —
     * absent = unknown. See `object-refs.ts`.
     */
    objectRefs?: Record<string, ProposalObjectRef>;
    /**
     * What its approval landed — the objects it created, updated or linked —
     * that the viewer may read, each with its next step. Applied rows only.
     * See `landed-read.ts`.
     */
    landed?: ProposalLandedObject[];
    /**
     * A lifecycle move (`entity.transition`) read on the object: the status
     * property, from/to with the kind's own labels and categories, and the
     * subject. Only when the viewer may read the subject. See `status-move.ts`.
     */
    statusMove?: ProposalStatusMove;
    /**
     * A PENDING session update that rewrites criteria / expected outputs: the
     * session's CURRENT ones, for a before → after on the session card. See
     * `session-before.ts`.
     */
    before?: ProposalSessionBefore;
    /**
     * A session update's step (`currentStage`) by the name the session
     * declares for it, when the viewer may read the session. Absent = the
     * key's own words. See `session-names.ts`.
     */
    sessionStage?: ProposalSessionName;
    /**
     * The outputs a session update marks done or withdraws
     * (`completeOutput` / `retireOutput`), by the labels the session declares,
     * when the viewer may read it. See `session-names.ts`.
     */
    sessionOutputs?: ProposalSessionName[];
    capabilityCallLabel?: string;
    workspaceName?: string;
    channelName?: string;
    agentName?: string;
    /** Name of the channel the proposal was filed from (`thread_id`, read by
     * the frontend as `originChannelId`), when the viewer may see it. */
    originChannelName?: string;
    /** The flow's measured run history — see {@link ProposalTrack}. */
    track?: ProposalTrack;
    /**
     * The rule that let this write run without asking (an auto-approved
     * receipt stamped with `_autoApprove.governanceRuleId`), when the viewer
     * may read it. Absent when unknown or unreadable — never an id alone.
     */
    governanceRule?: ProposalGovernanceRule;
    /**
     * The id of the rule that let this write run without asking — read ONCE,
     * here, from the receipt's `_autoApprove.governanceRuleId` and kept only
     * when it is a uuid (`autoApproveRuleId`). Present even when the viewer
     * may not read the rule itself (then `governanceRule` is absent): it
     * answers "did a rule run this", never "which one". A machine field —
     * never rendered.
     */
    governanceRuleId?: string;
    /**
     * Why an agent's write ASKED, when the pod knows more than the reason
     * code (`_governanceDecision`, `proposal-governance-decision.ts`): which
     * pass of the host step decided — the agent, or the `computer` it runs on
     * (named, so the card can link to it) — and the `propose` rule that made
     * it ask, when the viewer may read it. Absent for every other row.
     */
    askedBy?: ProposalAskedBy;
    /** What happens on silence — PENDING rows only (`proposalFateFields`). */
    fate?: ProposalFate;
    /** Does an agent wait on it — and why (`resolveProposalWaits`). */
    waits: ProposalWaits;
    /** A withdrawn row replaced by a newer version: that proposal's id. */
    supersededBy?: string;
    review: ProposalReviewModel;
  };

/** The stored envelope (`proposals.data`) as a record — read for
 * envelope-level provenance only (`automationId`, `automationRunId`,
 * `policyReason`), never for the payload. */
function envelopeOf(row: {
  data?: unknown;
}): Record<string, unknown> | undefined {
  return row.data && typeof row.data === "object"
    ? (row.data as Record<string, unknown>)
    : undefined;
}

/** The same for criteria that hold a measure, with whose reach it counts. */
function criteriaAskSentence(
  reason: string | null | undefined,
  payload: unknown
): string | undefined {
  const sentence = governancePolicySentence(reason);
  return reason === "CRITERIA_CHANGE" && sentence && holdsMeasure(payload)
    ? `${sentence} ${MEASURE_REACH_SENTENCE}`
    : undefined;
}

/** The engine's sentence for a stored `governance_reason` code, if it is one. */
function governancePolicySentence(
  code: string | null | undefined
): string | undefined {
  if (!code) return undefined;
  return Object.prototype.hasOwnProperty.call(GOVERNANCE_POLICY_SENTENCES, code)
    ? GOVERNANCE_POLICY_SENTENCES[
        code as keyof typeof GOVERNANCE_POLICY_SENTENCES
      ]
    : undefined;
}

/** How many of a batch run's subjects one read resolves (the review caps its
 * list well below this and offers "Show all"). */
export const RUN_SUBJECTS_RESOLVED_MAX = 50;

/**
 * How long before its proposal a correlated event can be recorded. The
 * proposal's own `.requested` event is written while the proposal is built,
 * just before its row. Measured on the founder's pod (14 Dec 2026, 60 days,
 * 34,721 correlated events of 18,247 proposals): the earliest was 1 min 56 s
 * before its proposal's `created_at`, none an hour before. Later events (an
 * approval weeks after) are read: the bound is a floor only.
 */
export const CORRELATED_EVENT_LEAD_MS = 60 * 60 * 1000;

/**
 * The constant lower time bound of a page's correlated events read
 * (`getCorrelatedEventsBatch`): {@link CORRELATED_EVENT_LEAD_MS} before the
 * page's earliest proposal, so the `events` hypertable plans and scans only
 * the chunks those events can be in (finding cb8a0090).
 */
export function correlatedEventsSince(
  rows: ReadonlyArray<{ createdAt: Date | string }>
): Date {
  let earliest = Infinity;
  for (const r of rows) {
    const t = new Date(r.createdAt).getTime();
    if (Number.isFinite(t)) earliest = Math.min(earliest, t);
  }
  // A stored proposal always has one (`created_at` is NOT NULL): no date is a
  // broken row, said as an error, never read as "no history".
  if (!Number.isFinite(earliest)) {
    throw new Error("correlated events: no proposal on the page has a date");
  }
  return new Date(earliest - CORRELATED_EVENT_LEAD_MS);
}

export async function enrichProposalsForDisplay(
  inputRows: ProposalRow[],
  userId: string,
  /** `roster`: honour the session roster branch — a HUMAN door passes
   *  `rosterReadFor(ctx)`; default owner-only (decision D1). */
  opts: { roster?: boolean } = {}
): Promise<DisplayEnrichedProposal[]> {
  // Session content copied into a row at write time (goal as `targetName`, a
  // close's goal/summary as `data`) is withheld HERE, before any derivation
  // reads it, when the viewer may not read the target session (decision D1).
  const rows = await redactUnreadableSessionTargets(inputRows, {
    userId,
    roster: opts.roster ?? false,
  });
  const requests = rows.map((row) => {
    const req = buildRequestFromProposal(row);
    return {
      ...req,
      proposalType: row.proposalType,
    } as RequestWithProposalType;
  });

  // B2: entity ids referenced as RELATION ENDPOINTS — for standalone relation
  // proposals (`data.sourceEntityId`/`targetEntityId`) and for composite
  // `create_relation` ops whose source/target ref is a real (pre-existing) entity
  // UUID. Joined below so the graph / link preview can render real titles instead
  // of `entity <8hex>` shortIds.
  // B4: facet ids for facet-UPDATE proposals — so the live-current before-state
  // of the role's properties can be diffed against the proposed values.
  const relationEndpointIds: string[] = [];
  const facetIds: string[] = [];
  // Roles v2: entity ids for which the graph needs the entity's CURRENT roles
  // (isNew:false) — composite create_entity ops that link a PRE-EXISTING entity
  // (`existingEntityId`) rather than minting a new one. Batch-joined below.
  const existingRoleEntityIds: string[] = [];
  // `/links`-door proposals (POST /links, synap_project_use_workspace) carry
  // `data.fromType`/`fromId`/`toType`/`toId` — the polymorphic endpoint pair
  // the frontend's `sourceLabel`/`targetLabel` (same fields the relation path
  // above already populates) resolve names onto. Collected here, by endpoint
  // TYPE, so each type's id list can ride the SAME batched join that type
  // already has below (entity/session/playbook/project/automation/workspace/
  // channel/tool/skill/agent) — never a second, ungated read.
  const linkEndpointIdsByType = new Map<string, string[]>();
  const collectLinkEndpointId = (type: string, id: string): void => {
    if (!isLikelyUUID(id)) return;
    const bucket = linkEndpointIdsByType.get(type);
    if (bucket) bucket.push(id);
    else linkEndpointIdsByType.set(type, [id]);
  };
  rows.forEach((row, idx) => {
    const request = requests[idx]!;
    const payload =
      request.data && typeof request.data === "object"
        ? (request.data as Record<string, unknown>)
        : undefined;
    const linkEndpoint = linkEndpointsFromPayload(row, payload);
    if (linkEndpoint) {
      collectLinkEndpointId(linkEndpoint.fromType, linkEndpoint.fromId);
      collectLinkEndpointId(linkEndpoint.toType, linkEndpoint.toId);
    }
    const src = stringProp(payload, "sourceEntityId");
    const tgt = stringProp(payload, "targetEntityId");
    if (src && isLikelyUUID(src)) relationEndpointIds.push(src);
    if (tgt && isLikelyUUID(tgt)) relationEndpointIds.push(tgt);
    // A focus_session/create (or /update) proposal's subject — "Start
    // {playbook} for {subject}" — batched into the same entity join as the
    // relation endpoints above so its title is resolved the same way.
    if (row.targetType === "focus_session") {
      const subjectId = stringProp(payload, "subjectEntityId");
      if (subjectId && isLikelyUUID(subjectId))
        relationEndpointIds.push(subjectId);
    }
    // A run on a playbook starts one session per subject — the review names
    // each, so its ids ride the SAME batched entity join (bounded per row).
    if (isPlaybookSessionStartProposal(row)) {
      for (const id of readRunSubjectIds(payload).slice(
        0,
        RUN_SUBJECTS_RESOLVED_MAX
      )) {
        if (isLikelyUUID(id)) relationEndpointIds.push(id);
      }
    }
    const raw = row.data as StoredProposalData | null | undefined;
    if (isCompositeProposalData(raw)) {
      for (const op of raw.operations) {
        if (op.op === "create_relation") {
          if (isLikelyUUID(op.sourceRef))
            relationEndpointIds.push(op.sourceRef);
          if (isLikelyUUID(op.targetRef))
            relationEndpointIds.push(op.targetRef);
        } else if (
          op.op === "create_entity" &&
          op.existingEntityId &&
          isLikelyUUID(op.existingEntityId)
        ) {
          existingRoleEntityIds.push(op.existingEntityId);
          // Its real title, for an op whose own title is only its ref
          // ("p1"): same batched, name-floored entity join.
          relationEndpointIds.push(op.existingEntityId);
        } else if (op.op === "update_entity" && isLikelyUUID(op.entityId)) {
          // The record an update rewrites: its name, its kind and (while
          // pending) its values now, for the update's card. Same batched,
          // name-floored join.
          relationEndpointIds.push(op.entityId);
        }
      }
    }
    if (row.targetType === "facet" && row.proposalType === "update") {
      const fid = stringProp(payload, "facetId");
      if (fid && isLikelyUUID(fid)) facetIds.push(fid);
    }
  });

  const entityIds = uniqueStrings([
    ...requests
      .filter((request) => request.targetType === "entity")
      .map((request) => request.targetId)
      .filter(isLikelyUUID),
    ...relationEndpointIds,
    ...(linkEndpointIdsByType.get("entity") ?? []),
    // A core entity-verb RUN names its object in `parameters.entityId`.
    ...rows.map(capabilityRunEntityId),
  ]);
  /**
   * DOCUMENT titles — the target type with no path to a name at all.
   *
   * The `targetName` chain resolves an entity via the batch-joined `entities`
   * table, a `property_def` via TITLE_FIELD_OVERRIDES, and anything else via a
   * `title`/`name` field on the payload. A document proposal has none of those:
   * its target id is a `documents` PK (not an entity id) and its payload carries
   * only `changes` / `proposedContent`. So every document proposal fell through
   * to the generic fallback title — the founder's own example ("AI edit
   * documents" instead of the document's name).
   *
   * One batched query for the whole page, floored by `ownerPrivateVisibleWhere`:
   * `documents` is an ownerPrivate table (a NULL workspace means "personal to
   * the owner"), so a plain userVisibleWhere would hand another user's private
   * document title to every reviewer. A document the viewer may not see simply
   * resolves to no name and the fallback title is kept — never fabricated.
   */
  const documentIds = uniqueStrings([
    ...requests
      .filter((request) => request.targetType === "document")
      .map((request) => request.targetId)
      .filter(isLikelyUUID),
    ...(linkEndpointIdsByType.get("document") ?? []),
  ]);
  const uniqueFacetIds = uniqueStrings(facetIds);
  // REMOVAL: the entity targets of delete proposals on this page. Their roles
  // ride the role-facet batch below (same lens + owner floor); their link
  // counts get ONE grouped relations read.
  const removalEntityIds = uniqueStrings(
    rows.map((row, idx) =>
      isDeleteProposal(row, requests[idx]!) &&
      row.targetType === "entity" &&
      isLikelyUUID(row.targetId)
        ? row.targetId
        : undefined
    )
  );
  const uniqueRoleEntityIds = uniqueStrings([
    ...existingRoleEntityIds,
    ...removalEntityIds,
  ]);
  const userIds = uniqueStrings([
    ...rows.flatMap((row, idx) => [
      row.agentUserId ?? undefined,
      row.createdBy ?? undefined,
      requests[idx]?.sourceId || undefined,
      // The APPROVER. `reviewedBy` has been persisted since the review spine
      // shipped but was never resolved to a name here, so every surface over
      // this projection could say WHO PROPOSED and never WHO APPROVED.
      row.reviewedBy ?? undefined,
    ]),
  ]);
  // correlation_id is a uuid column — clamp to valid uuids so the batch query's
  // ::uuid[] cast can't throw on a legacy non-uuid value.
  const correlationIds = uniqueStrings(
    requests.map((request) => request.correlationId)
  ).filter(isLikelyUUID);
  // Session GOALS for the `sessionId` FK — one batched query for the whole page
  // (never per row). Most proposals carry no session, so the common case pays
  // nothing.
  /**
   * NAME BATCHES — every id a row names (playbook / project / automation /
   * skill / tool / workspace / channel, incl. `thread_id` → originChannelName)
   * comes from ONE derivation, `referencedNameIds`, the same one the resolvers
   * read, plus the `/links`-door endpoints collected above. Bounded by the page.
   *
   * VISIBILITY FLOOR — each batch below is AND-ed with the viewer's canonical
   * read predicate, so a name resolves only when the viewer could read the row
   * itself. Without it the page was a NAME ORACLE: `POST /links` (and any
   * payload an agent authors) can reference an id the agent cannot see, and
   * listing its own proposals read the name back. An id the viewer may not see
   * resolves to no name; the surface falls back to the object noun.
   *   - playbooks / projects / automations / tools / channels → the table's
   *     registered `VisibilityRule` via `scopedDb(access).predicate(table)`;
   *   - workspaces → `userVisibleWhere(workspaces.id)` (member / owner /
   *     pod-visible — the workspace-accessibility floor itself);
   *   - skills → `visibleSkillsWhere` (skills have no registry entry; this is
   *     their canonical read predicate), per proposal workspace.
   * The access context is user-wide (no lens): visibility, not focus.
   */
  const nameIdsByRow: ReferencedNameIds[] = rows.map((row, idx) => {
    const data = requests[idx]!.data;
    return referencedNameIds(
      row,
      data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : undefined
    );
  });
  const namedIds = (key: keyof ReferencedNameIds): string[] =>
    nameIdsByRow.map((ids) => ids[key]).filter((id): id is string => !!id);
  const nameAccess = scopedDb(AccessContext.operator({ userId }));

  const sessionIds = uniqueStrings([
    ...rows.map((row) => row.sessionId ?? undefined),
    ...(linkEndpointIdsByType.get("session") ?? []),
  ]).filter(isLikelyUUID);

  // THE RULE BEHIND IT — a propose-mode rule stamps `automationId` on the
  // envelope, but the automation WRITE gate (`proposeAutomationWrite`) stamps
  // only `automationRunId`. Those runs resolve to their automation here, ONE
  // batched read floored by the `automationRuns` VisibilityRule, skipped when
  // no row needs it; the automation's NAME then rides the floored automation
  // batch below like every other.
  const automationRunOnlyIds = uniqueStrings(
    rows.map((row) => {
      const envelope = envelopeOf(row);
      return stringProp(envelope, "automationId")
        ? undefined
        : stringProp(envelope, "automationRunId");
    })
  ).filter(isLikelyUUID);
  const automationIdByRunId = new Map<string, string>(
    automationRunOnlyIds.length > 0
      ? (
          await db
            .select({
              id: automationRuns.id,
              automationId: automationRuns.automationId,
            })
            .from(automationRuns)
            .where(
              and(
                inArray(automationRuns.id, automationRunOnlyIds),
                nameAccess.predicate(automationRuns)
              )
            )
        ).map((run) => [run.id, run.automationId] as const)
      : []
  );

  const eventRepo = new EventRepository(sql);
  const [
    entityRows,
    userRows,
    traceEntries,
    facetRows,
    roleFacetRows,
    viewerSharedRoleIds,
    sessionRows,
    documentRows,
    playbookRows,
    projectRows,
    automationRows,
    skillRows,
    toolRows,
    workspaceRows,
    channelRows,
    agentRows,
    removalRelationCounts,
    setups,
    receiptRuleRows,
    waitsByProposal,
    setAsideByProposal,
  ] = await Promise.all([
    entityIds.length > 0
      ? db
          .select({
            id: entities.id,
            title: entities.title,
            preview: entities.preview,
            type: entities.type,
            properties: entities.properties,
            workspaceId: entities.workspaceId,
            // Drift (update: live `documentId` vs snapshot) + removal (delete:
            // "a document" and its door).
            documentId: entities.documentId,
            // The review's before for a change of home space.
            homeWorkspaceId: entities.homeWorkspaceId,
          })
          .from(entities)
          // The entity `VisibilityRule` (access/registry.ts: owner-gated NULL
          // workspace + membership + exposure + facet lens). Without it a
          // NULL-workspace entity — owner-PRIVATE, not pod-wide — reached
          // every viewer's titles, target names and review-diff before-state.
          .where(
            and(inArray(entities.id, entityIds), nameAccess.predicate(entities))
          )
      : Promise.resolve([]),
    userIds.length > 0
      ? db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            userType: users.userType,
            agentMetadata: users.agentMetadata,
            // The actor's KIND column — `form:<id>` marks a public form's actor
            // (Sites W4), whose proposals are a GUEST's, not an AI's.
            agentType: users.agentType,
            // The agent's OWNER — the human it acts FOR (RFC 8693 `may_act`).
            // Read here so the three delegation roles can be projected without a
            // second shape: actor (this row, when userType='agent'), on-behalf-of
            // (this column), approver (`proposals.reviewedBy`).
            createdByUserId: users.createdByUserId,
            // The computer an agent runs on — "Claude Code on devbox"
            // (`actorDisplayName`).
            hostUserId: users.hostUserId,
          })
          .from(users)
          .where(inArray(users.id, userIds))
      : Promise.resolve([]),
    // ONE batched query for ALL correlation ids on this page (was N+1: one
    // round-trip per proposal → pool exhaustion). Grouped in memory below.
    correlationIds.length > 0
      ? eventRepo
          .getCorrelatedEventsBatch(
            correlationIds,
            userId,
            correlatedEventsSince(rows)
          )
          .then((events) => {
            const grouped = new Map<string, EventRecord[]>();
            for (const ev of events) {
              const key = ev.correlationId;
              if (!key) continue;
              const bucket = grouped.get(key);
              if (bucket) bucket.push(ev);
              else grouped.set(key, [ev]);
            }
            return Array.from(grouped.entries()) as Array<
              readonly [string, EventRecord[]]
            >;
          })
      : Promise.resolve([] as Array<readonly [string, EventRecord[]]>),
    // B4: current role-facet state for facet-UPDATE proposals (live-current
    // before→after). One batched query for every facetId on the page.
    uniqueFacetIds.length > 0
      ? db
          .select({
            id: entityFacets.id,
            status: entityFacets.status,
            properties: entityFacets.properties,
            workspaceId: entityFacets.workspaceId,
            userId: entityFacets.userId,
            profileId: entityFacets.profileId,
          })
          .from(entityFacets)
          .where(inArray(entityFacets.id, uniqueFacetIds))
      : Promise.resolve(
          [] as Array<{
            id: string;
            status: string | null;
            properties: unknown;
            workspaceId: string | null;
            userId: string;
            profileId: string;
          }>
        ),
    // Roles v2: CURRENT live role-facets of every pre-existing entity a composite
    // op links (`existingEntityId`), joined to profiles for the role slug. ONE
    // batched query for the whole page; the per-proposal workspace lens (MF2) is
    // applied in memory below so a role in another workspace can't leak.
    uniqueRoleEntityIds.length > 0
      ? db
          .select({
            entityId: entityFacets.entityId,
            profileSlug: profiles.slug,
            status: entityFacets.status,
            workspaceId: entityFacets.workspaceId,
            userId: entityFacets.userId,
            profileId: entityFacets.profileId,
          })
          .from(entityFacets)
          .innerJoin(profiles, eq(entityFacets.profileId, profiles.id))
          .where(
            and(
              inArray(entityFacets.entityId, uniqueRoleEntityIds),
              isNull(entityFacets.deletedAt)
            )
          )
      : Promise.resolve(
          [] as Array<{
            entityId: string;
            profileSlug: string;
            status: string | null;
            workspaceId: string | null;
            userId: string;
            profileId: string;
          }>
        ),
    // B4/Roles v2 + decision B: resolve ONCE for the whole page the roles whose
    // pod-wide facets are shared with the viewer (a pod member in a space the
    // role is granted to) — the SAME builders as the SQL facet floor — so the
    // `isFacetVisibleForLens` calls below admit a legitimately shared
    // facet/role, never one shared merely by pod membership. Only run when a
    // facet/role is actually being visibility-checked below.
    uniqueFacetIds.length > 0 || uniqueRoleEntityIds.length > 0
      ? resolveViewerSharedRoleIds(db, userId)
      : Promise.resolve(new Set<string>()),
    // Session titles through the ONE session read rule (decision D1): a
    // session's title/goal is content — its owner and (human door) its room's
    // human roster read it; a workspace colleague does not. A session the
    // viewer may not read resolves to no label and is marked `sessionPrivate`
    // below, so the spine shows a placeholder instead of the id.
    sessionIds.length > 0
      ? db
          .select({
            id: focusSessions.id,
            title: focusSessions.title,
            goal: focusSessions.goal,
            status: focusSessions.status,
          })
          .from(focusSessions)
          .where(
            and(
              inArray(focusSessions.id, sessionIds),
              sessionReadableWhere({ userId, roster: opts.roster ?? false })
            )
          )
      : Promise.resolve(
          [] as Array<{
            id: string;
            title: string | null;
            goal: string;
            status: string;
          }>
        ),
    // Document titles for `targetType: "document"` proposals — see the
    // `documentIds` note above. Owner-floored, batched, skipped entirely when
    // the page carries no document proposal.
    documentIds.length > 0
      ? db
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(
            and(
              inArray(documents.id, documentIds),
              ownerPrivateVisibleWhere(
                documents.workspaceId,
                documents.userId,
                userId
              ),
              // A session's document is titled with the session (D1).
              sessionDocumentReadableWhere(documents.id, {
                userId,
                roster: opts.roster ?? false,
              })
            )
          )
      : Promise.resolve([] as Array<{ id: string; title: string }>),
    // Playbooks — for playbookId in session, project, playbook proposals
    (() => {
      const playbookIds = uniqueStrings([
        ...namedIds("playbook"),
        ...(linkEndpointIdsByType.get("playbook") ?? []),
      ]);
      return playbookIds.length > 0
        ? db
            .select({
              id: playbooks.id,
              name: playbooks.name,
              goalTemplate: playbooks.goalTemplate,
            })
            .from(playbooks)
            .where(
              and(
                inArray(playbooks.id, playbookIds),
                nameAccess.predicate(playbooks)
              )
            )
        : Promise.resolve(
            [] as Array<{ id: string; name: string; goalTemplate: string }>
          );
    })(),
    // Projects — for projectId in session, project proposals
    (() => {
      const projectIds = uniqueStrings([
        ...namedIds("project"),
        ...(linkEndpointIdsByType.get("project") ?? []),
      ]);
      return projectIds.length > 0
        ? db
            .select({
              id: projects.id,
              name: projects.name,
              description: projects.description,
            })
            .from(projects)
            .where(
              and(
                inArray(projects.id, projectIds),
                nameAccess.predicate(projects)
              )
            )
        : Promise.resolve(
            [] as Array<{ id: string; name: string; description: string }>
          );
    })(),
    // Automations — for automationId in automation/execute, automation/activate
    (() => {
      const automationIds = uniqueStrings([
        ...namedIds("automation"),
        ...(linkEndpointIdsByType.get("automation") ?? []),
        ...automationIdByRunId.values(),
      ]);
      return automationIds.length > 0
        ? db
            .select({
              id: automations.id,
              name: automations.name,
            })
            .from(automations)
            .where(
              and(
                inArray(automations.id, automationIds),
                nameAccess.predicate(automations)
              )
            )
        : Promise.resolve([] as Array<{ id: string; name: string }>);
    })(),
    // Capabilities/Skills — for capabilityId/skillId in capability_run
    (() => {
      const capabilityIds = uniqueStrings([
        ...namedIds("skill"),
        // `/links`-door "skill" and "capability" endpoints both resolve
        // through `skills` — mirrors `resolveLinkEndpointName`'s skill-first
        // fallback for type "capability".
        ...(linkEndpointIdsByType.get("skill") ?? []),
        ...(linkEndpointIdsByType.get("capability") ?? []),
      ]);
      // Workspace-scoped skills are visible only under a named workspace, so
      // the floor is the union of `visibleSkillsWhere` over the page's
      // proposal workspaces (plus the no-workspace tiers: pod + own user).
      // `includeExpired`: this is a display NAME, not enforcement — an expired
      // rule must stay nameable, exactly as the owner-facing rule doors do.
      const skillWorkspaceIds = uniqueStrings(
        rows.map((row) => row.workspaceId)
      ).filter(isLikelyUUID);
      const skillFloor = or(
        visibleSkillsWhere(userId, undefined, { includeExpired: true }),
        ...skillWorkspaceIds.map((ws) =>
          visibleSkillsWhere(userId, ws, { includeExpired: true })
        )
      );
      return capabilityIds.length > 0
        ? db
            .select({
              id: skills.id,
              name: skills.name,
              slug: skills.slug,
            })
            .from(skills)
            .where(and(inArray(skills.id, capabilityIds), skillFloor))
        : Promise.resolve(
            [] as Array<{ id: string; name: string; slug: string }>
          );
    })(),
    // Tools — for toolId in capability_run (built-in tool calls)
    (() => {
      const toolIds = uniqueStrings([
        ...namedIds("tool"),
        ...(linkEndpointIdsByType.get("tool") ?? []),
        ...(linkEndpointIdsByType.get("capability") ?? []),
      ]);
      return toolIds.length > 0
        ? db
            .select({
              id: tools.id,
              name: tools.name,
            })
            .from(tools)
            .where(and(inArray(tools.id, toolIds), nameAccess.predicate(tools)))
        : Promise.resolve([] as Array<{ id: string; name: string }>);
    })(),
    // Workspaces — for workspaceId in workspace proposals
    (() => {
      const workspaceIds = uniqueStrings([
        ...namedIds("workspace"),
        ...(linkEndpointIdsByType.get("workspace") ?? []),
      ]);
      return workspaceIds.length > 0
        ? db
            .select({
              id: workspaces.id,
              name: workspaces.name,
            })
            .from(workspaces)
            .where(
              and(
                inArray(workspaces.id, workspaceIds),
                userVisibleWhere(workspaces.id, userId)
              )
            )
        : Promise.resolve([] as Array<{ id: string; name: string }>);
    })(),
    // Channels — channelId in governance.tighten_posture, every row's
    // originating thread (`thread_id` → originChannelName), `/links` endpoints
    (() => {
      const channelIds = uniqueStrings([
        ...namedIds("channel"),
        ...namedIds("originChannel"),
        ...(linkEndpointIdsByType.get("channel") ?? []),
      ]);
      return channelIds.length > 0
        ? db
            .select({
              id: channels.id,
              title: channels.title,
            })
            .from(channels)
            .where(
              and(
                inArray(channels.id, channelIds),
                nameAccess.predicate(channels)
              )
            )
        : Promise.resolve([] as Array<{ id: string; title: string }>);
    })(),
    // Agents — `/links` "agent" endpoints are `agents` REGISTRY rows (see
    // `LinkEndpointType`), never `users` rows: floored by the same
    // `visibleAgentsWhere` (built-ins + the viewer's own adjuncts) the write
    // door checks, so a stranger's agent — or a user id passed off as one —
    // resolves to no name.
    (() => {
      const agentIds = uniqueStrings(linkEndpointIdsByType.get("agent") ?? []);
      return agentIds.length > 0
        ? db
            .select({ id: agents.id, name: agents.name })
            .from(agents)
            .where(
              and(inArray(agents.id, agentIds), visibleAgentsWhere(userId))
            )
        : Promise.resolve([] as Array<{ id: string; name: string }>);
    })(),
    // REMOVAL link counts for every entity a delete on this page removes,
    // floored by the `relations` VisibilityRule (the same
    // `scopedDb(access).predicate` the name batches use), so a link the viewer
    // cannot see is not counted. Aggregated PER REMOVED ID in SQL — one grouped
    // read per end (a relation touches its entity from either end; the target
    // end skips a self-link, which the source end already counted) — so the
    // result is bounded by 2·|ids| rows however many links a hub entity has.
    removalEntityIds.length > 0
      ? Promise.all([
          db
            .select({
              entityId: relations.sourceEntityId,
              n: drizzleSql<number>`count(*)::int`,
            })
            .from(relations)
            .where(
              and(
                inArray(relations.sourceEntityId, removalEntityIds),
                nameAccess.predicate(relations),
                liveRelationWhere()
              )
            )
            .groupBy(relations.sourceEntityId),
          db
            .select({
              entityId: relations.targetEntityId,
              n: drizzleSql<number>`count(*)::int`,
            })
            .from(relations)
            .where(
              and(
                inArray(relations.targetEntityId, removalEntityIds),
                drizzleSql`${relations.sourceEntityId} is distinct from ${relations.targetEntityId}`,
                nameAccess.predicate(relations),
                liveRelationWhere()
              )
            )
            .groupBy(relations.targetEntityId),
        ]).then(([bySource, byTarget]) => [...bySource, ...byTarget])
      : Promise.resolve([] as Array<{ entityId: string | null; n: number }>),
    // SETUP — "what does this still need from a human", recomputed on EVERY
    // read from the capability's own manifest + live vault/Nango state, so
    // adding the missing key makes the gap disappear without touching the
    // proposal. A page with no `capability.install` row does no work at all.
    // See `services/proposals/proposal-setup.ts`.
    resolveProposalSetups(rows as unknown as Record<string, unknown>[], userId),
    // The rules behind this page's auto-approved receipts (names resolved
    // below, from the loaded users first).
    readReceiptRules(rows, userId),
    // WAITING ON IT: gate / owed slot / parked run — two batched
    // reads for the page, through the same session read rule as the titles.
    resolveProposalWaits(rows, { userId, roster: opts.roster ?? false }),
    // The newest Later of each row: the end clock counts it
    // (`unansweredEndsAt`), as the sweep does. One grouped read for the page.
    newestSetAsideUntil(
      rows.filter((row) => row.status === "pending").map((row) => row.id)
    ),
  ]);
  const relationCountByEntityId = countRelationsByEntity(
    removalRelationCounts,
    removalEntityIds
  );

  const entityById = new Map(entityRows.map((row) => [row.id, row]));
  const userById = new Map(userRows.map((row) => [row.id, row]));

  /**
   * DELEGATION NAMES (RFC 8693) — the second, small batched lookup that resolves
   * the humans the acting AGENTS act for.
   *
   * It cannot be folded into the query above: an agent's owner id is
   * `users.createdByUserId` on the AGENT's own row, so it is unknown until that
   * row has been read. One extra round-trip for the whole page (not per row),
   * run TOGETHER with the track record below (both need only the first batch),
   * and skipped entirely when there is nothing unloaded to name. It also loads
   * the agents a receipt's rule trusts, when the page did not already load them.
   */
  const ownerIds = uniqueStrings([
    ...rows.map((row) => {
      if (!row.agentUserId) return undefined;
      const agentRow = userById.get(row.agentUserId);
      if (!agentRow || userById.has(agentRow.createdByUserId ?? "")) {
        return undefined;
      }
      return agentRow.createdByUserId ?? undefined;
    }),
    // PRINCIPAL (0248): the DELEGATED human is `subjectUserId` — the effective
    // user of the acting principal — NOT `createdByUserId` above. The two are
    // the same person on a single-owner pod and different the moment an agent
    // acts for someone who did not create it, so both ids are resolved. Only
    // fetched when an agent actually acted and the id is neither the agent
    // itself (that is the `global` reading, which needs no name) nor already
    // loaded.
    ...rows.map((row) => {
      if (!row.agentUserId || !row.subjectUserId) return undefined;
      if (row.subjectUserId === row.agentUserId) return undefined;
      if (userById.has(row.subjectUserId)) return undefined;
      return row.subjectUserId;
    }),
    ...receiptRuleAgentIds(receiptRuleRows).filter((id) => !userById.has(id)),
  ]);
  const traceByCorrelationId = new Map<string, EventRecord[]>(traceEntries);
  const facetById = new Map(facetRows.map((row) => [row.id, row]));
  const sessionGoalById = new Map(
    sessionRows.map((row) => [row.id, resolveSessionTitle(row)])
  );
  const sessionStatusById = new Map(
    sessionRows.map((row) => [row.id, row.status])
  );
  // Sessions that EXIST but the viewer may not read — only ids are selected,
  // never a session column, so "private" never carries its title.
  const unreadSessionIds = uniqueStrings(
    rows.map((row) => row.sessionId ?? undefined)
  ).filter((id) => isLikelyUUID(id) && !sessionGoalById.has(id));
  const privateSessionIds = new Set(
    unreadSessionIds.length > 0
      ? (
          await db
            .select({ id: focusSessions.id })
            .from(focusSessions)
            .where(inArray(focusSessions.id, unreadSessionIds))
        ).map((row) => row.id)
      : []
  );
  const documentTitleById = new Map(
    documentRows.map((row) => [row.id, row.title])
  );
  const skillTargetById = await readSkillUpdateTargets(rows, userId);
  const playbookTargetById = await readPlaybookUpdateTargets(rows, nameAccess);
  // What the automations of a pending mixed proposal can reach: the skills
  // their steps would run, read through the run door's rule.
  const stepSkillsFor = await readStepSkillLookups(
    rows.filter((row) => isLiveProposalStatus(row.status)),
    userId
  );
  // What a pending enable request would turn on, each skill whole.
  const turnsOnById = await readEnableTurnsOn(
    rows.filter((row) => isLiveProposalStatus(row.status)),
    userId
  );
  const installReplaces = await readInstallReplaces(rows, userId);
  // What a tool run will call: its action, its tool, every argument's value.
  // Every status: a decided run still reads as the call it was.
  // Where a message sent outside or a tool run lands: the service, the
  // account it acts as, the recipient, within the viewer's floor. Read
  // beside the call (independent reads run together).
  const [toolRunById, outboundById] = await Promise.all([
    readToolRuns(rows, userId),
    readOutbound(rows, userId),
  ]);
  // NEW: Populate batch-joined lookup maps
  const playbookById = new Map<
    string,
    { name: string; goalTemplate: string }
  >();
  const projectById = new Map<
    string,
    { name: string; description: string | undefined }
  >();
  const automationById = new Map<string, { name: string }>();
  const skillById = new Map<string, { name: string; slug: string }>();
  const toolById = new Map<string, { name: string }>();
  const workspaceById = new Map<string, { name: string }>();
  const channelById = new Map<string, { title: string | undefined }>();
  const agentById = new Map(
    agentRows.map((row) => [row.id, { name: row.name }])
  );

  for (const row of playbookRows) {
    playbookById.set(row.id, {
      name: row.name!,
      goalTemplate: row.goalTemplate!,
    });
  }
  for (const row of projectRows) {
    projectById.set(row.id, {
      name: row.name!,
      description: row.description ?? undefined,
    });
  }
  for (const row of automationRows) {
    automationById.set(row.id, { name: row.name! });
  }
  for (const row of skillRows) {
    skillById.set(row.id, { name: row.name!, slug: row.slug! });
  }
  for (const row of toolRows) {
    toolById.set(row.id, { name: row.name! });
  }
  for (const row of workspaceRows) {
    workspaceById.set(row.id, { name: row.name! });
  }
  for (const row of channelRows) {
    channelById.set(row.id, { title: row.title ?? undefined });
  }

  // NEW: Create name resolver functions with all batch-joined maps
  const nameResolvers = createNameResolvers({
    playbookById,
    projectById,
    automationById,
    skillById,
    toolById,
    workspaceById,
    channelById,
    userById,
  });

  // Roles v2: group live role-facets by their entity id (unfiltered — the
  // workspace lens is applied per-proposal below via `rolesForLens`).
  const roleFacetsByEntityId = new Map<
    string,
    Array<{
      profileSlug: string;
      status: string | null;
      workspaceId: string | null;
      userId: string;
      profileId: string;
    }>
  >();
  for (const rf of roleFacetRows) {
    const bucket = roleFacetsByEntityId.get(rf.entityId);
    if (bucket) bucket.push(rf);
    else roleFacetsByEntityId.set(rf.entityId, [rf]);
  }
  // B2 + MF2 (workspace scoping): resolve a batch-joined entity title by id, but
  // ONLY when the endpoint entity is visible under the proposal's own workspace
  // lens — same workspace as the proposal, or NULL-workspace. A NULL-workspace
  // entity is owner-PRIVATE, not pod-wide: it is only in `entityById` at all
  // when the entity `VisibilityRule` admitted it for this viewer (the batch
  // query above), so another user's personal entity never resolves here. A
  // composite `create_relation` can name a pre-existing entity in a DIFFERENT
  // workspace the viewer cannot see; resolving its title here would leak it. Cross-workspace endpoints return undefined → caller falls back to the
  // `entity <8hex>` shortId. The viewer is already authorized for the proposal's
  // workspace (list/get access-check it), so same-workspace + pod-wide is safe.
  const resolveEntityTitle = (
    entityId: string,
    allowedWorkspaceId: string | null
  ): string | undefined => {
    const meta = entityById.get(entityId);
    if (!meta) return undefined;
    if (meta.workspaceId !== null && meta.workspaceId !== allowedWorkspaceId) {
      return undefined;
    }
    return meta.title ?? meta.preview ?? undefined;
  };
  // The same lens, for the subject chip: a kind beside the name.
  const resolveEntityKind = (
    entityId: string,
    allowedWorkspaceId: string | null
  ): string | undefined => {
    const meta = entityById.get(entityId);
    if (!meta) return undefined;
    if (meta.workspaceId !== null && meta.workspaceId !== allowedWorkspaceId) {
      return undefined;
    }
    return meta.type ?? undefined;
  };

  // TRACK RECORD — batched by flow id, like the names. Only ids whose NAME
  // resolved above are read: `playbookById` / `automationById` hold exactly the
  // rows the viewer's `scopedDb(access).predicate` admitted, so a flow the
  // viewer cannot see gets no track (and the runs themselves are user-floored
  // inside the aggregate). Skipped entirely when no row reruns a flow.
  const trackFlowByRow = rows.map((row, idx) =>
    trackFlowForRow(row, nameIdsByRow[idx]!, requests[idx]!.changeType)
  );
  const visibleTrackIds = (flowType: "playbook" | "automation") => {
    const visible = flowType === "playbook" ? playbookById : automationById;
    return uniqueStrings(
      trackFlowByRow.map((f) =>
        f?.flowType === flowType && visible.has(f.flowId) ? f.flowId : undefined
      )
    );
  };
  const trackPlaybookIds = visibleTrackIds("playbook");
  const trackAutomationIds = visibleTrackIds("automation");
  // SECOND ROUND — the reads that need the first batch, run together.
  //
  // APP ATTRIBUTION (App Connect v1): the `public_id`s of the apps whose keys
  // filed proposals on this page (`proposals.app_id`, read straight off the
  // row). Resolved to the app's NAME in the same round — one batched query for
  // the whole page, floored to the VIEWER's own apps (`owner_user_id = userId`),
  // so a proposal naming an app the viewer does not own resolves to no name and
  // never leaks a stranger's app label. An id the viewer cannot resolve falls
  // back to no name, exactly like every other name batch here; the raw `appId`
  // is still emitted as a machine field.
  const appPublicIds = uniqueStrings(rows.map((row) => row.appId ?? undefined));
  // The computers the acting agents run on, named by the roster's own rule,
  // in the same round — an agent on a computer is named through
  // `actorDisplayName` ("Claude Code on devbox").
  const hostUserIds = uniqueStrings(
    rows.flatMap((row) => [
      row.agentUserId
        ? (userById.get(row.agentUserId)?.hostUserId ?? undefined)
        : undefined,
      // The computer that made a proposal ask (stored at filing time).
      readStoredGovernanceDecision(row.data)?.computerUserId,
    ])
  );
  // The computer each filing KEY names (B7, `proposals.api_key_id` →
  // `api_keys.instance_label`), read LIVE so labelling a key later names
  // every proposal it filed. Only the label leaves this read — never the key.
  const apiKeyIds = uniqueStrings(rows.map((row) => row.apiKeyId ?? undefined));
  const [ownerRows, runTracks, appRows, hostNames, keyRows] = await Promise.all(
    [
      ownerIds.length > 0
        ? db
            .select({
              id: users.id,
              name: users.name,
              email: users.email,
              userType: users.userType,
              agentMetadata: users.agentMetadata,
              // Same shape as the first user batch (it lands in `userById`).
              agentType: users.agentType,
              createdByUserId: users.createdByUserId,
              hostUserId: users.hostUserId,
            })
            .from(users)
            .where(inArray(users.id, ownerIds))
        : Promise.resolve([]),
      trackPlaybookIds.length + trackAutomationIds.length > 0
        ? listRunTracks({
            userId,
            playbookIds: trackPlaybookIds,
            automationIds: trackAutomationIds,
          })
        : Promise.resolve(new Map<string, RunGroup>()),
      appPublicIds.length > 0
        ? db
            .select({ publicId: apps.publicId, name: apps.name })
            .from(apps)
            .where(
              and(
                inArray(apps.publicId, appPublicIds),
                eq(apps.ownerUserId, userId)
              )
            )
        : Promise.resolve([] as Array<{ publicId: string; name: string }>),
      loadMachineNames(hostUserIds),
      loadKeyComputerNames(apiKeyIds),
    ]
  );
  const keyComputerById = keyRows;
  for (const row of ownerRows) userById.set(row.id, row);
  const appNameByPublicId = new Map(
    appRows.map((row) => [row.publicId, row.name])
  );
  const receiptRules = toReceiptRules(receiptRuleRows, userById);
  const trackForRow = (idx: number): ProposalTrack | undefined => {
    const flow = trackFlowByRow[idx];
    if (!flow) return undefined;
    const visible =
      flow.flowType === "playbook" ? playbookById : automationById;
    if (!visible.has(flow.flowId)) return undefined;
    return toProposalTrack(runTracks.get(`${flow.flowType}:${flow.flowId}`));
  };

  // OBJECT REFS — every id the payload names, as a door: one batched,
  // viewer-floored read per table for the whole page (`object-refs.ts`).
  const objectRefsByRow = await resolveObjectRefs(
    rows.map((row, idx) => {
      const data = requests[idx]!.data;
      const payload =
        data && typeof data === "object" && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : undefined;
      return {
        workspaceId: row.workspaceId ?? null,
        payload: withPreviousPointers(
          payload,
          (row.data as ProposalPreviousDataCarrier | null)?.previousData,
          isLiveProposalStatus(row.status)
            ? entityById.get(requests[idx]!.targetId)
            : undefined
        ),
      };
    }),
    { userId, roster: opts.roster ?? false }
  );

  // LANDED — what an applied row's approval made, each with its next step.
  const landedByRow = await resolveLandedObjects(rows, {
    userId,
    roster: opts.roster ?? false,
  });

  // STATUS MOVES — a lifecycle move named by the kind's own options, for a
  // subject the viewer may read under the row's lens (same lens as
  // `resolveEntityTitle`).
  const statusMoveByRow = await resolveStatusMoves(
    rows.map((row, idx) => {
      const request = requests[idx]!;
      const payload =
        request.data &&
        typeof request.data === "object" &&
        !Array.isArray(request.data)
          ? (request.data as Record<string, unknown>)
          : undefined;
      const meta = entityById.get(
        stringProp(payload, "entityId") ?? request.targetId
      );
      const readable =
        !!meta &&
        (meta.workspaceId === null ||
          meta.workspaceId === (row.workspaceId ?? null));
      return {
        proposalType: row.proposalType,
        envelope: row.data,
        payload,
        targetId: request.targetId,
        workspaceId: row.workspaceId ?? null,
        ...(readable
          ? { subject: { name: meta.title ?? meta.preview ?? null } }
          : {}),
        pending: row.status === "pending",
      };
    })
  );

  // SESSION BEFORE — the current criteria/outputs a pending session update
  // rewrites, through the ONE session read rule (`session-before.ts`).
  const sessionBeforeByRow = await resolveSessionBefore(
    rows.map((row, idx) => {
      const request = requests[idx]!;
      return {
        status: row.status,
        targetType: row.targetType,
        targetId: request.targetId,
        payload:
          request.data &&
          typeof request.data === "object" &&
          !Array.isArray(request.data)
            ? (request.data as Record<string, unknown>)
            : undefined,
      };
    }),
    { userId, roster: opts.roster ?? false }
  );

  // SESSION NAMES — a session update's step and outputs by the names the
  // session declares, through the ONE session read rule (`session-names.ts`).
  const sessionNamesByRow = await resolveSessionNames(
    rows.map((row, idx) => {
      const request = requests[idx]!;
      return {
        changeType: request.changeType,
        targetType: row.targetType,
        targetId: request.targetId,
        payload:
          request.data &&
          typeof request.data === "object" &&
          !Array.isArray(request.data)
            ? (request.data as Record<string, unknown>)
            : undefined,
      };
    }),
    { userId, roster: opts.roster ?? false }
  );
  const doublesByRow = await placeDoublesOfPage(db, rows, userId);

  return rows.map((row, idx) => {
    // Legacy "Run entity.delete" rows re-derive to the action on the object,
    // named through the SAME floored + lens-scoped entity map as every title.
    const request = withEntityVerbRunTitle(row, requests[idx]!, (entityId) => {
      const meta = entityById.get(entityId);
      if (!meta) return undefined;
      if (meta.workspaceId !== null && meta.workspaceId !== row.workspaceId) {
        return undefined;
      }
      return { kind: meta.type, name: meta.title ?? meta.preview ?? null };
    });
    const rowSetup = setups.get(row.id);
    const payload =
      request.data && typeof request.data === "object"
        ? request.data
        : undefined;
    // A deletion's record is the row's own target, never the envelope's copy.
    const entityMeta = entityById.get(
      isDeletion(row) ? row.targetId : request.targetId
    );
    // A skill is named and NOUNED from its row as the viewer may read it now
    // (floored by `readSkillUpdateTargets`), through the one rule predicate:
    // a rule reads `Update Rule "work-units"`, never "Update Tool". Its row
    // wins over the stored name, which rows filed before 27 Nov 2026 hold as
    // the raw `rules_work_units` the title door drops.
    const skillTarget =
      row.targetType === "skill"
        ? skillTargetById.get(row.targetId)
        : undefined;
    const skillTitle = skillTarget
      ? {
          name: skillTitleName(skillTarget),
          kind: skillObjectKind({
            category: skillTarget.values.category as string | null,
            metadata: skillTarget.values.metadata,
            slug: skillTarget.slug,
            kind: skillTarget.values.kind as string | null,
          }),
        }
      : undefined;
    // A deletion is named by what its approval removes, as it is now, never
    // by the name stored on the request (which may be another record's). A row
    // withheld above (its record is not the viewer's to read) gets no name.
    const deletedName =
      rows[idx] !== inputRows[idx] ||
      !(isDeleteProposal(row, request) || isDeletion(row)) ||
      !deletesItsTarget(row)
        ? undefined
        : (row.targetType === "entity"
            ? (entityMeta?.title ?? entityMeta?.preview)
            : row.targetType === "document"
              ? documentTitleById.get(row.targetId)
              : row.targetType === "playbook"
                ? playbookById.get(row.targetId)?.name
                : row.targetType === "workspace"
                  ? workspaceById.get(row.targetId)?.name
                  : undefined) || undefined;
    const targetName =
      skillTitle?.name ??
      deletedName ??
      request.targetName ??
      titleFieldOverrideValue(request.targetType, payload) ??
      (request.targetType === "document"
        ? documentTitleById.get(request.targetId)
        : undefined) ??
      payloadObjectLabel(payload) ??
      // The row's own target (the request's `targetType` union has no
      // "playbook"); the id is the one `referencedNameIds` batch-joined.
      (row.targetType === "playbook"
        ? playbookById.get(row.targetId)?.name
        : undefined) ??
      (row.targetType === "workspace"
        ? workspaceById.get(row.targetId)?.name
        : undefined) ??
      entityMeta?.title ??
      entityMeta?.preview ??
      undefined;
    const profileSlug =
      stringProp(payload, "profileSlug") ??
      stringProp(payload, "type") ??
      entityMeta?.type ??
      skillTitle?.kind ??
      undefined;
    const governanceRuleId = autoApproveRuleId(row.data);
    const askedBy = askedByFor(
      readStoredGovernanceDecision(row.data),
      hostNames,
      receiptRules
    );
    const authorRow = userById.get(
      row.agentUserId ?? row.createdBy ?? request.sourceId
    );
    // The computer the filing key names — only for the row's OWN agent: the
    // key is the agent's, never a person's who merely approved it.
    const keyComputer = row.apiKeyId
      ? keyComputerById.get(row.apiKeyId)
      : undefined;
    const authorName = authorRow
      ? actorDisplayName(
          authorRow,
          hostNames,
          authorRow.id === row.agentUserId ? keyComputer : undefined
        )
      : undefined;

    // ── THE THREE DELEGATION ROLES, projected separately ────────────────────
    // `authorName` above is a COALESCE — `agentUserId ?? createdBy ?? sourceId`
    // — so it renders ONE name for what are three different people, and a
    // surface reading it cannot tell which one it got. That is the collapse the
    // founder objected to: "an agent never does something under my identity —
    // it should be an agent, possibly linked to me."
    //
    // RFC 8693 names them, and Synap already persists all three:
    //   actor        — the agent (`proposals.agent_user_id`)
    //   on-behalf-of — the human it acts FOR (`users.created_by_user_id` on the
    //                  agent's own row; the same human the agent KEY links to)
    //   approver     — the human who authorized it (`proposals.reviewed_by`)
    //
    // `authorName` is left exactly as it was: it has existing consumers, and
    // narrowing it would be a behaviour change disguised as a rename. These
    // three are ADDITIVE and each is `undefined` when the role does not apply —
    // a human-authored proposal has no actor and no on-behalf-of; a pending
    // proposal has no approver. Absent means ABSENT; nothing falls back to
    // another role's name, because a fallback here is how one name came to
    // stand for three in the first place.
    const agentActorRow = row.agentUserId
      ? userById.get(row.agentUserId)
      : undefined;
    const agentActorName = agentActorRow
      ? actorDisplayName(agentActorRow, hostNames, keyComputer)
      : undefined;
    // GUEST PROVENANCE (Sites W4/W5a): a proposal filed through a public form
    // carries the form's own actor as `agentUserId`, so everything keyed on
    // "has an agent" rendered a stranger's submission as AI work. The ONE rule
    // (`guestProvenanceFor`) reads the actor ROW's `agent_type`, never
    // `proposals.data` — the anonymous body cannot reach it.
    const guest = guestProvenanceFor(agentActorRow?.agentType);
    const onBehalfOfRow = agentActorRow?.createdByUserId
      ? userById.get(agentActorRow.createdByUserId)
      : undefined;
    const onBehalfOfName = onBehalfOfRow
      ? displayNameForUser(onBehalfOfRow)
      : undefined;
    // ── PRINCIPAL — the delegation question, ANSWERED rather than assumed ────
    // `onBehalfOfName` above reads `users.createdByUserId`, which is defined for
    // EVERY agent. So it can only ever say "delegated", and it said it for
    // pod-wide agents too: "Scout · for Antoine" on an act Antoine never
    // delegated — a false claim on the surface built to prove it cannot happen.
    //
    // `subjectUserId` is the only column on this row that carries the linkage
    // (it is stamped `ctx.userId` = `linkedUserId ?? keyOwner`), so it — and
    // only it — can distinguish the two. Three outcomes, all named; nothing
    // falls back to another role's name.
    const principal = deriveProposalPrincipal({
      agentUserId: row.agentUserId,
      subjectUserId: row.subjectUserId,
      resolveName: (id) => {
        const subjectRow = userById.get(id);
        return subjectRow ? displayNameForUser(subjectRow) : undefined;
      },
    });
    const approverRow = row.reviewedBy
      ? userById.get(row.reviewedBy)
      : undefined;
    const approverName = approverRow
      ? displayNameForUser(approverRow)
      : undefined;
    // A session-start run's subjects, resolved under THIS proposal's lens —
    // named in the title (the session's own name) and drawn as doors.
    const subjects = isPlaybookSessionStartProposal(row)
      ? readRunSubjectIds(payload)
          .slice(0, RUN_SUBJECTS_RESOLVED_MAX)
          .map((id) => ({
            id,
            name: isLikelyUUID(id)
              ? (resolveEntityTitle(id, row.workspaceId) ?? null)
              : null,
            kind: isLikelyUUID(id)
              ? (resolveEntityKind(id, row.workspaceId) ?? null)
              : null,
          }))
      : undefined;
    // MF2: bind the workspace-scoped resolver to THIS proposal's workspace lens
    // so an endpoint/facet in another workspace can never leak its title/props.
    const resolveEntityTitleScoped = (entityId: string): string | undefined =>
      resolveEntityTitle(entityId, row.workspaceId);

    // B2: for a standalone relation proposal, resolve the endpoint titles onto
    // the enriched payload. The frontend link preview prefers data.sourceLabel /
    // data.targetLabel over the raw UUID, so populating them here kills the
    // `entity <8hex>` shortId without any contract change.
    // Same floor on the `request.data` copy this projection also answers with
    // (and which feeds the review model) — `request.data` IS `row.data`, so
    // stripping only the top-level spread would have left the detail on the
    // wire under a second key.
    let enrichedData = projectProposalDataForViewer(request.data);
    const srcId = stringProp(payload, "sourceEntityId");
    const tgtId = stringProp(payload, "targetEntityId");
    if (payload && (srcId || tgtId)) {
      const srcLabel = srcId ? resolveEntityTitleScoped(srcId) : undefined;
      const tgtLabel = tgtId ? resolveEntityTitleScoped(tgtId) : undefined;
      if (srcLabel || tgtLabel) {
        enrichedData = {
          ...payload,
          ...(srcLabel ? { sourceLabel: srcLabel } : {}),
          ...(tgtLabel ? { targetLabel: tgtLabel } : {}),
        };
      }
    }
    // `/links`-door proposals (POST /links, synap_project_use_workspace) carry
    // `data.fromType`/`fromId`/`toType`/`toId` instead of `sourceEntityId`/
    // `targetEntityId` — resolved onto the SAME `sourceLabel`/`targetLabel`
    // fields the relation-endpoint block above populates, so the frontend
    // reads one pair of keys regardless of which door filed the proposal.
    // Entity endpoints go through the workspace-lens-scoped
    // `resolveEntityTitleScoped`, same as every other entity title on this
    // row; every other type resolves through the SAME batched maps that
    // type's own resolver above already reads (never a second, ungated read).
    // An unresolvable or unknown-type endpoint leaves its label undefined —
    // the frontend falls back to the object noun, never a raw id.
    const linkEndpoint = linkEndpointsFromPayload(row, payload);
    if (linkEndpoint) {
      const linkNameCtx: LinkEndpointNameContext = {
        resolveEntityTitle: resolveEntityTitleScoped,
        sessionTitleById: sessionGoalById,
        playbookById,
        projectById,
        automationById,
        workspaceById,
        channelById,
        toolById,
        skillById,
        documentTitleById,
        agentById,
      };
      const srcLabel = resolveLinkEndpointName(
        linkEndpoint.fromType,
        linkEndpoint.fromId,
        linkNameCtx
      );
      const tgtLabel = resolveLinkEndpointName(
        linkEndpoint.toType,
        linkEndpoint.toId,
        linkNameCtx
      );
      if (srcLabel || tgtLabel) {
        enrichedData = {
          ...enrichedData,
          ...(srcLabel ? { sourceLabel: srcLabel } : {}),
          ...(tgtLabel ? { targetLabel: tgtLabel } : {}),
        };
      }
    }
    // "Start {playbook} for {subject}" — the focus_session's subject entity,
    // batch-joined above alongside the relation endpoints. `projectName`
    // (resolved separately, below) is the caller's fallback when a session
    // has no subject.
    const subjectName =
      row.targetType === "focus_session"
        ? (() => {
            const subjectId = stringProp(payload, "subjectEntityId");
            return subjectId ? resolveEntityTitleScoped(subjectId) : undefined;
          })()
        : (subjects?.[0]?.name ?? undefined);
    const subjectKind = subjects?.[0]?.kind ?? undefined;
    // THE RULE BEHIND IT (see `automationIdByRunId`): named only when the
    // viewer may read the automation — never an id alone.
    const envelope = envelopeOf(row);
    const automationRunId = stringProp(envelope, "automationRunId");
    const originAutomationId = (() => {
      const stamped = stringProp(envelope, "automationId");
      const id =
        stamped ??
        (automationRunId
          ? automationIdByRunId.get(automationRunId)
          : undefined);
      return id && automationById.has(id) ? id : undefined;
    })();
    const automationName =
      nameResolvers.resolveAutomationName(row, payload) ??
      (originAutomationId
        ? automationById.get(originAutomationId)?.name
        : undefined);
    // WHO SAID IT: the pod's words are `policyReason`, never the WHY. A row the
    // pod wrote its own sentence into as `reasoning` (before producers moved
    // it) has it moved here and dropped from the reasoning the review draws.
    const systemReasoning = isSystemReasoning(request.reasoning)
      ? request.reasoning
      : undefined;
    const policyReason =
      stringProp(envelope, "policyReason") ??
      systemReasoning ??
      criteriaAskSentence(row.governanceReason, payload) ??
      governancePolicySentence(row.governanceReason) ??
      // The plain default ask, for a write whose title alone says nothing
      // about why it waits (a playbook run, dogfood e3c39721 §1).
      (row.governanceReason
        ? undefined
        : defaultAskSentence(row.targetType, row.proposalType));
    const reasoning = systemReasoning ? undefined : request.reasoning;
    // A SECRET install param's VALUE never reaches a reviewer — not in `data`,
    // not in `request.data`, and not in the review model built from it. An
    // agent may have inlined a raw key into `params`; a `secret` flag arriving
    // beside the unmasked key it marks is the severance this prevents. Applied
    // LAST so the `{...payload}` re-spread above cannot reinstate the value.
    if (rowSetup) enrichedData = redactSecretParams(enrichedData, rowSetup);
    // A tool run's credential arguments (`data.parameters`) the same way, and
    // wherever the revision chain repeats them: the verb's own `secret` marks
    // plus the name rule. Applied before the request and the review are built
    // from `enrichedData`, so neither can carry a value the card masks.
    const toolRunSecretKeys = new Set(
      (toolRunById.get(row.id)?.parameters ?? [])
        .filter((x) => x.secret)
        .map((x) => x.key)
    );
    enrichedData = redactToolRunData(enrichedData, toolRunSecretKeys);
    // A pending AGENT session update's outputs list, as it would land NOW
    // (stored as sent; `session-before.ts`), so the slots it keeps never read
    // as deletions.
    if (
      enrichedData &&
      typeof enrichedData === "object" &&
      !Array.isArray(enrichedData)
    ) {
      enrichedData =
        withAgentOutputsLanding(
          enrichedData as Record<string, unknown>,
          sessionBeforeByRow[idx],
          !!row.agentUserId
        ) ?? enrichedData;
    }

    // B4: for a facet-UPDATE proposal, the live-current before-state is the
    // role-facet's CURRENT properties (fetched batched above), not the parent
    // entity's columns. Feed it through the same `current` slot the entity-update
    // diff uses so property changes render before→after. MF2: only when the facet
    // sits under the proposal's own workspace lens (or pod-wide) — a facet in
    // another workspace must not leak its properties into this review.
    let reviewCurrent:
      | {
          title?: string | null;
          preview?: string | null;
          type?: string | null;
          documentId?: string | null;
          homeWorkspaceId?: string | null;
          properties?: unknown;
        }
      | undefined = entityMeta;
    if (row.targetType === "facet" && row.proposalType === "update") {
      const fid = stringProp(payload, "facetId");
      const facetRow = fid ? facetById.get(fid) : undefined;
      if (
        facetRow &&
        isFacetVisibleForLens(
          facetRow,
          row.workspaceId,
          userId,
          viewerSharedRoleIds
        )
      ) {
        reviewCurrent = { properties: facetRow.properties };
      }
    }

    // Roles v2: the CURRENT roles of every pre-existing entity this composite
    // links, filtered to THIS proposal's workspace lens + owner floor via the
    // shared `isFacetVisibleForLens` predicate (the in-memory twin of
    // `facetVisibilityConditions()` — SSOT, no hand-copied rule). Keyed by
    // entity id → `buildProposalGraph` attaches them to the matching
    // `existingEntityId` op as `isNew:false` roles.
    let existingRolesByEntityId:
      | Map<string, Array<{ profileSlug: string; status?: string | null }>>
      | undefined;
    if (
      roleFacetsByEntityId.size > 0 &&
      isCompositeProposalData(row.data as StoredProposalData | null | undefined)
    ) {
      const lensWorkspaceId = row.workspaceId;
      const scoped = new Map<
        string,
        Array<{ profileSlug: string; status?: string | null }>
      >();
      for (const [eid, facets] of roleFacetsByEntityId) {
        const visible = facets.filter((f) =>
          isFacetVisibleForLens(f, lensWorkspaceId, userId, viewerSharedRoleIds)
        );
        if (visible.length > 0) {
          scoped.set(
            eid,
            visible.map((f) => ({
              profileSlug: f.profileSlug,
              status: f.status,
            }))
          );
        }
      }
      if (scoped.size > 0) existingRolesByEntityId = scoped;
    }

    // The review first: the ONE title reader (`proposalDisplaySummary` →
    // `proposalHeading`) reads the SAME projection the client draws — a
    // capture's `graph`, a tool run's `toolRun` — plus the row's move and
    // refs, so this row's title and pod admin's page cannot differ.
    const review = buildProposalReviewModel({
      row,
      readsAs: {
        you: row.subjectUserId === userId,
        name: principal?.kind === "delegated" ? (principal.name ?? null) : null,
      },
      request: {
        ...request,
        data: enrichedData,
        targetName,
        reasoning,
      },
      authorName,
      targetName,
      current: reviewCurrent,
      removal: isDeleteProposal(row, request)
        ? buildProposalRemoval({
            row,
            name: deletedName,
            profileSlug: entityMeta?.type ?? undefined,
            entity:
              row.targetType === "entity" && deletesItsTarget(row)
                ? entityMeta
                : undefined,
            relationCount: relationCountByEntityId.get(row.targetId),
            roleSlugs:
              row.targetType === "entity"
                ? (roleFacetsByEntityId.get(row.targetId) ?? [])
                    .filter((f) =>
                      isFacetVisibleForLens(
                        f,
                        row.workspaceId,
                        userId,
                        viewerSharedRoleIds
                      )
                    )
                    .map((f) => f.profileSlug)
                : undefined,
          })
        : undefined,
      resolveEntityTitle: resolveEntityTitleScoped,
      existingRolesByEntityId,
      ...withEntityUpdateReads(
        skillUpdateReads(row, skillTargetById),
        (entityId) => {
          // The record an `update_entity` rewrites, on this proposal's lens
          // (the same floor as every entity title on this row).
          const meta = entityById.get(entityId);
          if (!meta) return undefined;
          if (
            meta.workspaceId !== null &&
            meta.workspaceId !== row.workspaceId
          ) {
            return undefined;
          }
          return meta;
        },
        isLiveProposalStatus(row.status)
      ),
      ...playbookUpdateReads(row, playbookTargetById),
      ...personalityUpdateReads(row, request.data),
      ...(isLiveProposalStatus(row.status)
        ? { stepSkills: stepSkillsFor(row.workspaceId) }
        : {}),
      turnsOn: turnsOnById.get(row.id),
      installReplaces: installReplaces.get(row.id),
      toolRun: toolRunById.get(row.id),
      outbound: outboundById.get(row.id),
      events: request.correlationId
        ? (traceByCorrelationId.get(request.correlationId) ?? [])
        : [],
    });
    // The ONE proposal display name — shared with the object graph's "came
    // from" rows (`graph-service`), so a lineage row and this proposal's own
    // row can never name the same decision two ways.
    const summary = proposalDisplaySummary({
      proposalType: row.proposalType,
      request,
      targetName,
      profileSlug,
      runSubjectNames: subjects?.map((subject) => subject.name ?? undefined),
      reading: {
        targetId: row.targetId,
        data: row.data,
        review,
        statusMove: statusMoveByRow[idx],
        objectRefs: objectRefsByRow[idx],
        agentActorName,
      },
    });

    return {
      // AGENT-ONLY FAILURE FIELDS are stripped here: `{...row}` spreads the
      // whole `data` JSONB, and `data.failure.detail` is the redacted RAW
      // executor error kept for the AI explanation path only. This spread is
      // the tRPC `proposals.list` / `proposals.get` answer (and, through
      // `proposals.get`, the Hub REST `GET /proposals/:id` answer).
      // See `failure-projection.ts`.
      ...projectProposalRowForViewer(row),
      ...(doublesByRow[idx]!.length > 0
        ? { placeDoubles: doublesByRow[idx] }
        : {}),
      revisionHistory: redactRevisionHistory(
        row.revisionHistory,
        toolRunSecretKeys
      ),
      // Decision CLASS + its lifetime, derived (never stored) from
      // proposalType × targetType. Serialized here so `proposals.list` and
      // `proposals.get` — and every surface over them — can render the
      // ephemeral countdown without a second call or a second copy of the
      // lifetime table. ONE door: `proposalClassFields`.
      ...proposalClassFields(
        row.proposalType,
        row.targetType,
        capabilityRunVerbId(row.data)
      ),
      // FATE on silence (pending only) and who WAITS on it:
      // the context card's "If you ignore it" and "Waiting on it" lines.
      // A request something waits on never ends unanswered (its fate says so).
      ...proposalFateFields({
        ...row,
        waits: waitsByProposal.get(String(row.id))?.waits ?? null,
        lastSetAsideUntil: setAsideByProposal.get(String(row.id)) ?? null,
      }),
      ...proposalWaitsFields(row.id, waitsByProposal),
      // REPLACED (supersede, `insertPendingProposal`): the newer proposal's id,
      // the door "Replaced by a newer version" opens. Withdrawn rows only.
      ...supersededByFields(row),
      // SETUP — the manifest-derived gap, plus the SAME row payload with every
      // secret param value stripped. ONE door: `proposalSetupFields`. Spread
      // AFTER `projectProposalRowForViewer(row)` so its `data` override wins.
      // Fed the ALREADY-VIEWER-PROJECTED payload (`enrichedData`), never the raw
      // `row.data` — passing the raw row here would quietly reinstate the
      // agent-only failure detail that projection just stripped.
      ...proposalSetupFields(row.id, enrichedData, setups),
      authorName,
      // APP ATTRIBUTION — the app whose key filed this proposal ("via <app>").
      // The machine field `appId` already rides the row spread above; this adds
      // the resolved NAME (present only when the viewer owns the app).
      ...(row.appId && appNameByPublicId.has(row.appId)
        ? { appName: appNameByPublicId.get(row.appId)! }
        : {}),
      // The three roles, each absent when it does not apply (see above).
      ...(agentActorName ? { agentActorName } : {}),
      ...(guest ? { actorKind: guest.actorKind, formId: guest.formId } : {}),
      ...(onBehalfOfName ? { onBehalfOfName } : {}),
      ...(principal ? { principal } : {}),
      ...(approverName ? { approverName } : {}),
      targetName,
      // The KIND of the entity a request changes, as the viewer may read it
      // (`entityById` is name-floored): rows say "Decision", "Finding", never
      // the generic "Entity" (`proposalSubjectKind`; review 0d30741a).
      ...(row.targetType === "entity" && entityMeta?.type
        ? { targetProfileSlug: entityMeta.type }
        : {}),
      ...(row.sessionId && sessionGoalById.has(row.sessionId)
        ? { sessionGoal: sessionGoalById.get(row.sessionId)! }
        : {}),
      ...(row.sessionId && sessionStatusById.has(row.sessionId)
        ? { sessionStatus: sessionStatusById.get(row.sessionId)! }
        : {}),
      ...(row.sessionId && privateSessionIds.has(row.sessionId)
        ? { sessionPrivate: true as const }
        : {}),
      ...(governanceRuleId ? { governanceRuleId } : {}),
      ...(governanceRuleId && receiptRules.has(governanceRuleId)
        ? { governanceRule: receiptRules.get(governanceRuleId)! }
        : {}),
      ...(askedBy ? { askedBy } : {}),
      // NEW: Resolved names for commonly referenced IDs across proposal kinds
      ...(subjectName ? { subjectName } : {}),
      ...(subjectKind ? { subjectKind } : {}),
      ...(subjects && subjects.length > 0 ? { subjects } : {}),
      ...(nameResolvers.resolvePlaybookName(row, payload)
        ? { playbookName: nameResolvers.resolvePlaybookName(row, payload)! }
        : {}),
      ...(nameResolvers.resolveProjectName(row)
        ? { projectName: nameResolvers.resolveProjectName(row)! }
        : {}),
      ...(automationName ? { automationName } : {}),
      ...(originAutomationId ? { automationId: originAutomationId } : {}),
      ...(automationRunId && isLikelyUUID(automationRunId)
        ? { automationRunId }
        : {}),
      ...(policyReason ? { policyReason } : {}),
      ...(objectRefsByRow[idx] ? { objectRefs: objectRefsByRow[idx] } : {}),
      ...(landedByRow[idx] ? { landed: landedByRow[idx] } : {}),
      ...(statusMoveByRow[idx] ? { statusMove: statusMoveByRow[idx] } : {}),
      ...(sessionBeforeByRow[idx] ? { before: sessionBeforeByRow[idx] } : {}),
      ...(sessionNamesByRow[idx] ?? {}),
      ...(nameResolvers.resolveCapabilityCallLabel(row, payload)
        ? {
            capabilityCallLabel: nameResolvers.resolveCapabilityCallLabel(
              row,
              payload
            )!,
          }
        : {}),
      ...(nameResolvers.resolveWorkspaceName(row, payload)
        ? { workspaceName: nameResolvers.resolveWorkspaceName(row, payload)! }
        : {}),
      ...(nameResolvers.resolveChannelName(row, payload)
        ? { channelName: nameResolvers.resolveChannelName(row, payload)! }
        : {}),
      ...(nameResolvers.resolveAgentName(row, payload)
        ? { agentName: nameResolvers.resolveAgentName(row, payload)! }
        : {}),
      ...(nameResolvers.resolveOriginChannelName(row)
        ? { originChannelName: nameResolvers.resolveOriginChannelName(row)! }
        : {}),
      ...(() => {
        const track = trackForRow(idx);
        return track ? { track } : {};
      })(),
      request: {
        ...request,
        data: enrichedData,
        targetName,
        summary,
        reasoning,
      },
      // The review's summary IS the display name (`summary` above), never
      // its own fallback.
      review: { ...review, summary },
    };
  });
}

/** `update` on a playbook row (a template or a method rewritten). */
function isPlaybookUpdateRow(row: ProposalRow): boolean {
  return (
    row.targetType === "playbook" &&
    row.proposalType.slice(row.proposalType.lastIndexOf(".") + 1) === "update"
  );
}

/**
 * The texts the PENDING playbook updates on the page rewrite, as they read
 * now, keyed as the update's payload names them: the review shows each one
 * before → after (the description, the goal, each stage's goal) instead of
 * only the new text. Read once, floored by the playbook visibility rule the
 * page's name reads use, so a review never quotes a playbook the viewer
 * cannot read. Once applied the row holds the proposed text, so an applied
 * proposal reads nothing.
 */
async function readPlaybookUpdateTargets(
  rows: readonly ProposalRow[],
  access: ReturnType<typeof scopedDb>
): Promise<Map<string, Record<string, unknown>>> {
  const ids = uniqueStrings(
    rows.flatMap((row) =>
      isPlaybookUpdateRow(row) && isLiveProposalStatus(row.status)
        ? [row.targetId]
        : []
    )
  ).filter(isLikelyUUID);
  if (ids.length === 0) return new Map();
  const found = await db
    .select({
      id: playbooks.id,
      description: playbooks.description,
      goalTemplate: playbooks.goalTemplate,
      stages: playbooks.stages,
    })
    .from(playbooks)
    .where(and(inArray(playbooks.id, ids), access.predicate(playbooks)));
  return new Map(found.map(({ id, ...values }) => [id, values]));
}

/** A pending playbook update's values now, for its before → after rows. */
function playbookUpdateReads(
  row: ProposalRow,
  playbookById: ReadonlyMap<string, Record<string, unknown>>
): { targetBefore?: Readonly<Record<string, unknown>> } {
  if (!isPlaybookUpdateRow(row) || !isLiveProposalStatus(row.status)) return {};
  const values = playbookById.get(row.targetId);
  return values ? { targetBefore: values } : {};
}

/**
 * A personality edit's fields as they stood when it was filed (`__before`,
 * stored by `services/personalities/propose-personality.ts`; its approval
 * refuses when they moved since): the before of each row, so the text agents
 * wear reads as a change (`OBJECT_TEXT_PATH`). Stored, so it holds after the
 * approval too.
 */
function personalityUpdateReads(
  row: ProposalRow,
  payload: unknown
): { targetBefore?: Readonly<Record<string, unknown>> } {
  if (row.targetType !== "personality") return {};
  if (row.proposalType.replace(/^personality\./, "") !== "update") return {};
  const before =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>).__before
      : undefined;
  return before && typeof before === "object" && !Array.isArray(before)
    ? { targetBefore: before as Record<string, unknown> }
    : {};
}

/** A skill as an update's review reads it: its name and its values now. */
type SkillTargetRead = {
  name: string;
  /** Its ref (`rules/work-units`): with the category and metadata among
   * `values`, what makes it a rule and what a rule is called by. */
  slug: string | null;
  values: Record<string, unknown>;
  /** The tools it declares it calls (`requires`), for its reach. */
  requiredTools?: string[];
};

/** `skill.update` (stored `update`) on a skill row. */
function isSkillUpdateRow(row: ProposalRow): boolean {
  return (
    row.targetType === "skill" &&
    row.proposalType.slice(row.proposalType.lastIndexOf(".") + 1) === "update"
  );
}

/**
 * The skills the page's updates rewrite — a `skill.update`'s target and a
 * composite's `update_skill` ops — read once, floored by the skill read rule
 * (`visibleSkillsWhere`, per proposal workspace) so the review never names or
 * quotes a skill the viewer cannot read. Columns are the ones a skill update
 * may patch (`skills.update`'s input), keyed as the patch names them.
 */
async function readSkillUpdateTargets(
  rows: readonly ProposalRow[],
  userId: string
): Promise<Map<string, SkillTargetRead>> {
  const ids = uniqueStrings(
    rows.flatMap((row) => {
      if (isSkillUpdateRow(row)) return [row.targetId];
      const data = row.data as StoredProposalData | null | undefined;
      if (!isCompositeProposalData(data)) return [];
      return data.operations.flatMap((op) =>
        isUpdateOperation(op) && op.op === "update_skill"
          ? [updateOperationTargetId(op)]
          : []
      );
    })
  ).filter(isLikelyUUID);
  if (ids.length === 0) return new Map();
  const workspaceIds = uniqueStrings(rows.map((row) => row.workspaceId)).filter(
    isLikelyUUID
  );
  const found = await db
    .select({
      id: skills.id,
      name: skills.name,
      slug: skills.slug,
      kind: skills.kind,
      scope: skills.scope,
      agentTypes: skills.agentTypes,
      description: skills.description,
      body: skills.body,
      code: skills.code,
      providerSpec: skills.providerSpec,
      parameters: skills.parameters,
      category: skills.category,
      executionMode: skills.executionMode,
      timeoutSeconds: skills.timeoutSeconds,
      metadata: skills.metadata,
    })
    .from(skills)
    .where(
      and(
        inArray(skills.id, ids),
        or(
          visibleSkillsWhere(userId, undefined, { includeExpired: true }),
          ...workspaceIds.map((ws) =>
            visibleSkillsWhere(userId, ws, { includeExpired: true })
          )
        )
      )
    );
  const required = await readRequiredToolNames(
    userId,
    found.map((row) => row.id)
  );
  return new Map(
    found.map(({ id, slug, ...values }) => [
      id,
      { name: values.name, slug, values, requiredTools: required.get(id) },
    ])
  );
}

/**
 * What a row's review reads of the skills it rewrites: the values NOW only
 * while it is still pending (once applied, the row holds the proposed value).
 */
function skillUpdateReads(
  row: ProposalRow,
  skillById: ReadonlyMap<string, SkillTargetRead>
): {
  resolveUpdateTarget?: UpdateTargetResolver;
  targetBefore?: Readonly<Record<string, unknown>>;
} {
  if (skillById.size === 0) return {};
  const live = isLiveProposalStatus(row.status);
  if (isSkillUpdateRow(row)) {
    const skill = skillById.get(row.targetId);
    return live && skill ? { targetBefore: skill.values } : {};
  }
  return {
    resolveUpdateTarget: (kind, targetId) => {
      const skill = kind === "skill" ? skillById.get(targetId) : undefined;
      if (!skill) return undefined;
      if (!live) return { name: skill.name };
      // What the skill it rewrites can reach (the patch never changes it).
      const reach = skillReach({
        ...skill.values,
        requiredTools: skill.requiredTools,
      });
      return reach ? { ...skill, reach } : skill;
    },
  };
}

/** What the review reads of a record an update rewrites (the entity batch row). */
interface EntityUpdateTargetRow {
  title: string | null;
  preview: string | null;
  type: string | null;
  properties: unknown;
}

/**
 * An `update_entity` names the record it rewrites (its title, its kind) and,
 * while still pending, what each of its fields holds now (its properties, its
 * title), so its card reads "Lantern · Folder: — → 5. Projects/…" instead of
 * "Entity" over a JSON object (S3 run 6121331d). Once applied the record
 * holds the proposed values: only the name is read. Composed after the skill
 * reads: a skill update keeps its own.
 */
function withEntityUpdateReads(
  reads: {
    resolveUpdateTarget?: UpdateTargetResolver;
    targetBefore?: Readonly<Record<string, unknown>>;
  },
  entityOf: (entityId: string) => EntityUpdateTargetRow | undefined,
  live: boolean
): {
  resolveUpdateTarget: UpdateTargetResolver;
  targetBefore?: Readonly<Record<string, unknown>>;
} {
  const skill = reads.resolveUpdateTarget;
  return {
    ...reads,
    resolveUpdateTarget: (kind, targetId) => {
      const fromSkill = skill?.(kind, targetId);
      if (fromSkill || kind !== "entity") return fromSkill;
      const row = entityOf(targetId);
      if (!row) return undefined;
      const name = row.title?.trim() || row.preview?.trim() || undefined;
      const properties =
        row.properties &&
        typeof row.properties === "object" &&
        !Array.isArray(row.properties)
          ? (row.properties as Record<string, unknown>)
          : {};
      return {
        ...(name ? { name } : {}),
        ...(row.type ? { profileSlug: row.type } : {}),
        ...(live
          ? {
              values: {
                ...(row.title ? { title: row.title } : {}),
                properties,
              },
            }
          : {}),
      };
    },
  };
}

function buildProposalReviewModel(params: {
  row: ProposalRow;
  /** Whom the request is for, to this reader. */
  readsAs: ReadsAs;
  request: UpdateRequest;
  authorName?: string;
  targetName?: string;
  /** Current state of the target entity (for update before→after diffs). */
  current?: {
    title?: string | null;
    preview?: string | null;
    type?: string | null;
    documentId?: string | null;
    homeWorkspaceId?: string | null;
    properties?: unknown;
  };
  /** Delete proposals only: what the removal takes with it. */
  removal?: ProposalRemoval;
  /** B2: resolve a real entity title by id for composite relation endpoints. */
  resolveEntityTitle?: (entityId: string) => string | undefined;
  /** Roles v2: CURRENT roles (lens-filtered) of pre-existing entities the graph
   * links, keyed by entity id — attached as `isNew:false` roles. */
  existingRolesByEntityId?: Map<
    string,
    Array<{ profileSlug: string; status?: string | null }>
  >;
  /** The rows a composite's `update_*` ops rewrite, as read now. */
  resolveUpdateTarget?: UpdateTargetResolver;
  /** A pending non-entity update: its target's values now (a skill's). */
  targetBefore?: Readonly<Record<string, unknown>>;
  /** Pending only: the skills an automation's steps would run, for its reach. */
  stepSkills?: StepSkillLookup;
  /** A pending `capability.enable` only: what it would turn on. */
  turnsOn?: ProposalReviewModel["turnsOn"];
  /** A pending `capability.install` only: what is here that it would replace. */
  installReplaces?: ProposalReviewChange;
  /** A `capability.run` only: the call it makes. */
  toolRun?: ProposalReviewModel["toolRun"];
  /** A message sent outside or a tool run: where it lands. */
  outbound?: ProposalReviewModel["outbound"];
  events: Awaited<ReturnType<EventRepository["getCorrelatedEvents"]>>;
}): ProposalReviewModel {
  const {
    row,
    request,
    authorName,
    targetName,
    current,
    removal,
    resolveEntityTitle,
    existingRolesByEntityId,
    resolveUpdateTarget,
    targetBefore,
    stepSkills,
    turnsOn,
    installReplaces,
    toolRun,
    outbound,
    events,
  } = params;
  const requestData =
    request.data && typeof request.data === "object" ? request.data : {};
  // Composite (graph) proposals store `{ operations: [...] }` in row.data, which
  // the flat `changes` model can't express. Detect and build a `graph` instead.
  const rawData = row.data as StoredProposalData | null | undefined;
  const graph = isCompositeProposalData(rawData)
    ? buildProposalGraph(
        rawData,
        resolveEntityTitle,
        existingRolesByEntityId,
        resolveUpdateTarget,
        stepSkills
      )
    : undefined;
  // Durable before-snapshot captured at proposal-creation time (entity updates).
  // Preferred over the live `current` entity so the diff survives approval and
  // concurrent edits. Absent on legacy proposals → falls back to `current`.
  // `previousData` is declared on RequestShapedProposalData in @synap-core/types
  // (src); read it via a local shape so this compiles against the published dist
  // until the types package rebuilds.
  const previousData = isRequestShapedProposalData(rawData)
    ? (rawData as ProposalPreviousDataCarrier).previousData
    : undefined;
  const reviewEvents = events.map(toProposalReviewEvent);
  const requestedEvent =
    reviewEvents.find((event) => event.phase === "requested") ??
    reviewEvents.find((event) => event.eventType.endsWith(".requested"));
  const validatedEvent =
    reviewEvents.find((event) => event.phase === "validated") ??
    reviewEvents.find((event) => event.eventType.endsWith(".validated"));
  const completedEvent =
    reviewEvents.find((event) => event.phase === "completed") ??
    reviewEvents.find((event) => event.eventType.endsWith(".completed"));

  return {
    summary:
      request.summary ??
      buildFallbackTitle({
        changeType: request.changeType,
        proposalType: row.proposalType,
        targetType: request.targetType,
        targetName,
      }),
    actorName: authorName,
    targetName,
    reasoning: request.reasoning,
    source: request.source,
    sourceId: request.sourceId,
    sourceMessageId: row.sourceMessageId,
    threadId: row.threadId,
    commandRunId: row.commandRunId,
    correlationId: request.correlationId,
    requestedEventId: request.requestedEventId ?? requestedEvent?.eventId,
    validatedEventId: request.validatedEventId ?? validatedEvent?.eventId,
    completedEventId: request.completedEventId ?? completedEvent?.eventId,
    // A composite's content IS its `operations` (`CompositeProposalData`),
    // drawn whole as `graph`; every other key on its envelope is transport
    // the materializer reads (`graphSource`, `homes`, `bindings`, a loop's
    // `replanOf`…), never a field a reviewer approves. The flat walk would
    // list them as changes ("Homes", "Bindings", "GraphSource").
    changes: graph
      ? []
      : withInstallReplaces(
          buildProposalChanges(
            requestData,
            request.changeType,
            current,
            previousData,
            // Drift is a question about a proposal NOT YET applied: once
            // applied, the live row holds the proposed value by construction.
            {
              measureDrift: isLiveProposalStatus(row.status),
              targetBefore,
              readsAs: params.readsAs,
            }
          ),
          row.proposalType,
          installReplaces
        ),
    ...(graph ? { graph } : {}),
    ...(removal ? { removal } : {}),
    ...(turnsOn ? { turnsOn } : {}),
    ...(toolRun ? { toolRun } : {}),
    ...(outbound ? { outbound } : {}),
    events: reviewEvents,
  };
}

/**
 * Build the reviewable graph for a composite proposal.
 *
 * Pass 1: walk the create_entity ops, assigning each a stable ref (its own `ref`
 * or the positional `$opN`) and recording ref→title so relations can show human
 * labels. ROLES v2: each entity carries its `roles[]` — a KIND wears its roles.
 * Inline `op.facets` become `isNew:true` roles (this proposal ATTACHES them);
 * for an op that links a PRE-EXISTING entity (`existingEntityId`), that entity's
 * CURRENT live roles (looked up in the lens-filtered `existingRolesByEntityId`
 * map built in `enrichProposalsForDisplay`) become `isNew:false` roles — showing
 * the entity's existing roles as context beside the new one.
 * Pass 2: map each create_relation's source/target refs to those titles; a ref
 * that is a real, pre-existing entity UUID resolves to that entity's real title
 * via `resolveEntityTitle` (B2 — was a bare `entity <8hex>` shortId). When an
 * endpoint is one of THIS proposal's entities, its canonical entity ref is also
 * emitted (`sourceRef`/`targetRef`) so the UI can link the row to the entity.
 *
 * `resolveEntityTitle` looks up a batch-joined entity title by id (populated in
 * `enrichProposalsForDisplay` for every UUID referenced as a relation endpoint).
 * Absent → falls back to the short `entity <8hex>` label as before.
 *
 * Emits the PINNED ProposalReviewGraph contract — keep in sync with the frontend.
 *
 * REFUSAL GUARD: both passes MARK the index of every op they render into
 * `renderedOpIndexes`, and `assertEveryOperationRendered` refuses the whole
 * graph if any op went unrendered (see `renderable-ops.ts` for the why). A new
 * pass that renders a further op kind must mark its indexes the same way — that
 * is what makes the renderable set DERIVED from this code rather than declared
 * beside it.
 */
export function buildProposalGraph(
  data: CompositeProposalData,
  resolveEntityTitle?: (entityId: string) => string | undefined,
  existingRolesByEntityId?: Map<
    string,
    Array<{ profileSlug: string; status?: string | null }>
  >,
  resolveUpdateTarget?: UpdateTargetResolver,
  /** The skills an automation's steps would run; absent ⇒ reach not drawn. */
  stepSkills?: StepSkillLookup
): ProposalReviewGraph {
  const refToTitle = new Map<string, string>();
  // Every ref alias ($opN / op `ref` / $primary / a linked entity's UUID) → the
  // CANONICAL entity ref (the value in `entities[].ref`), so a relation endpoint
  // that is one of this proposal's entities resolves to that entity's ref.
  const refAliasToCanonical = new Map<string, string>();
  const entities: ProposalReviewGraph["entities"] = [];
  let firstEntitySeen = false;
  /** Indexes of the ops these passes actually rendered — the guard's evidence. */
  const renderedOpIndexes = new Set<number>();

  data.operations.forEach((op, index) => {
    if (op.op !== "create_entity") return;
    renderedOpIndexes.add(index);
    const entityOp = op as CompositeCreateEntityOp;
    const ref = entityOp.ref ?? opRef(index);
    // An op that LINKS an existing record may carry no title, or only its ref
    // ("p1"): the review then named the record "p1". Its real title comes
    // from the batched entity join (viewer-floored); absent, the op's own.
    const ownTitle = entityOp.title?.trim();
    const titleIsOnlyRef =
      !ownTitle || ownTitle === entityOp.ref || ownTitle === opRef(index);
    const title =
      (entityOp.existingEntityId && titleIsOnlyRef
        ? resolveEntityTitle?.(entityOp.existingEntityId)
        : undefined) ??
      entityOp.title ??
      "Untitled";
    refToTitle.set(ref, title);
    // Positional ref always resolves too (a relation may reference $opN even
    // when the op carries its own ref).
    refToTitle.set(opRef(index), title);
    // Canonical-ref aliases: positional, own ref, $primary (first entity only),
    // and a linked pre-existing entity's UUID all point at this entity's ref.
    refAliasToCanonical.set(ref, ref);
    refAliasToCanonical.set(opRef(index), ref);
    if (entityOp.ref) refAliasToCanonical.set(entityOp.ref, ref);
    if (!firstEntitySeen) refAliasToCanonical.set(PRIMARY_REF, ref);
    if (entityOp.existingEntityId)
      refAliasToCanonical.set(entityOp.existingEntityId, ref);
    firstEntitySeen = true;

    // ROLES v2: a KIND carries its roles ON the entity. Existing roles first
    // (isNew:false, from live entity_facets of a linked pre-existing entity),
    // then the roles this proposal attaches (isNew:true, from inline op.facets).
    const roles: NonNullable<ProposalReviewGraph["entities"][number]["roles"]> =
      [];
    if (entityOp.existingEntityId) {
      for (const existing of existingRolesByEntityId?.get(
        entityOp.existingEntityId
      ) ?? []) {
        roles.push({
          profileSlug: existing.profileSlug,
          isNew: false,
          ...(existing.status ? { status: existing.status } : {}),
        });
      }
    }
    for (const facet of entityOp.facets ?? []) {
      roles.push({
        profileSlug: facet.profileSlug,
        isNew: true,
        ...(facet.status ? { status: facet.status } : {}),
      });
    }

    entities.push({
      ref,
      profileSlug: entityOp.profileSlug,
      title,
      propertyCount: Object.keys(entityOp.properties ?? {}).length,
      hasContent: !!entityOp.content,
      // The real id of a LINKED pre-existing record. `ref` above is symbolic by
      // construction, so this is the only thing that lets a review surface open
      // the entity. We already read this value for roles and ref-aliasing above;
      // not emitting it is what made every graph node unopenable on relay.
      ...(entityOp.existingEntityId
        ? { existingEntityId: entityOp.existingEntityId }
        : {}),
      ...(roles.length > 0 ? { roles } : {}),
      // A passage an import left out, not taken back: approving skips it.
      // The node stays (ordinals, restore); the counts leave it out.
      ...(isImportLeftOutDrop(data, ref) ? { leftOut: true as const } : {}),
    });
  });

  // A rebuild's REUSED container (`update_entity`) is not a new node, but a
  // relation hung off it must still read as the group, not as its ref.
  data.operations.forEach((op) => {
    if (op.op !== "update_entity") return;
    const title = op.patch?.title ?? resolveEntityTitle?.(op.entityId);
    if (title) {
      refToTitle.set(op.ref, title);
      refToTitle.set(op.entityId, title);
    }
  });

  const labelForRef = (ref: string): string => {
    const known = refToTitle.get(ref);
    if (known) return known;
    // A ref that is a real UUID is a pre-existing entity linked into the graph.
    // Resolve its real title from the batch join (B2); fall back to the shortId.
    if (isLikelyUUID(ref)) {
      const resolved = resolveEntityTitle?.(ref);
      if (resolved) return resolved;
      return `entity ${ref.slice(0, 8)}`;
    }
    return ref;
  };

  const relations: ProposalReviewGraph["relations"] = [];
  // $relN ordinal — the stable per-item address for a relation (N counts
  // create_relation ops in operations order). `approve` recomputes this exact
  // ordinal to map a `$relN` disposition back to the Nth create_relation op, so
  // the counter MUST increment per create_relation op (matching the same
  // iteration order over data.operations).
  let relOrdinal = 0;
  data.operations.forEach((op, index) => {
    if (op.op !== "create_relation") return;
    renderedOpIndexes.add(index);
    const relOp = op as CompositeCreateRelationOp;
    const itemRef = `$rel${relOrdinal}`;
    relOrdinal++;
    const sourceRef = refAliasToCanonical.get(relOp.sourceRef);
    const targetRef = refAliasToCanonical.get(relOp.targetRef);
    relations.push({
      type: relOp.type,
      sourceLabel: labelForRef(relOp.sourceRef),
      targetLabel: labelForRef(relOp.targetRef),
      ...(sourceRef ? { sourceRef } : {}),
      ...(targetRef ? { targetRef } : {}),
      itemRef,
    });
  });

  // ── CONNECTED PLAN steps ───────────────────────────────────────────────
  // Typed nodes + ONE edge list, so no client re-derives parent / blocker
  // lines from session fields. Additive: a graph with no plan op gets none of
  // these keys and renders byte-identically.
  const plan = buildPlanReviewGraph(data, renderedOpIndexes);

  // ── RULE LOOP config steps ─────────────────────────────────────────────
  // Runs for EVERY composite, not just a plan batch: skill/automation/rule are
  // resilient ops, so a batch may carry them with no plan op at all. Guarding
  // this on `isPlanBatch` (as the plan builder is) would leave exactly that
  // batch unrendered — and unrendered means the refusal below throws for the
  // whole page.
  const config = buildConfigReviewItems(
    data,
    renderedOpIndexes,
    resolveUpdateTarget,
    stepSkills
  );

  // REFUSE a composite whose ops this pipeline cannot fully render — no member
  // may reach a reviewer invisibly (and then apply undeniably).
  assertEveryOperationRendered(data.operations, renderedOpIndexes);

  // facetCount = number of NEWLY-attached roles across all entities (isNew).
  const facetCount = entities.reduce(
    (sum, entity) =>
      sum + (entity.roles?.filter((role) => role.isNew).length ?? 0),
    0
  );

  const leftOut = new Set(entities.filter((e) => e.leftOut).map((e) => e.ref));

  return {
    entities,
    relations,
    entityCount: entities.length - leftOut.size,
    relationCount: relations.filter(
      (r) => !leftOut.has(r.sourceRef ?? "") && !leftOut.has(r.targetRef ?? "")
    ).length,
    facetCount,
    ...plan,
    ...config,
  };
}

/**
 * The RULE LOOP half of the review graph: `create_skill` / `create_automation`
 * / `create_rule`. Unlike the plan builder this has NO batch guard — these ops
 * are per-op resilient, never plan ops, so they can arrive with no plan op
 * beside them.
 *
 * WHY THIS EXISTS: the three arms were declared in the op union, materialized
 * by `materializeCompositeGraph`, and finally given a PRODUCER
 * (`submit-capture-graph`, reachable from `synap_capture`'s `skills[]` /
 * `automations[]` / `rules[]`) while this pipeline still had no arm for them.
 * `assertEveryOperationRendered` then refused the whole review model, so one
 * such proposal made `proposals.list` throw for every row on the page — filed,
 * counted against the agent's cap, and impossible to read, approve or reject.
 * The guard was right; the renderer was missing.
 */
const SKILL_BODY_EXCERPT_CHARS = 280;
/** A cell's source is CODE a person approves: a longer excerpt than a skill's. */
const CELL_SOURCE_EXCERPT_CHARS = 1200;

type UpdateReviewKind = NonNullable<
  ProposalReviewGraph["updates"]
>[number]["kind"];

/** What the pod read of the row an `update_*` op rewrites, for this viewer. */
export interface UpdateTargetRead {
  name?: string;
  /** A record's kind (its profile slug). */
  profileSlug?: string;
  /** The row's values now, keyed as the op's `patch` names them. */
  values?: Readonly<Record<string, unknown>>;
  /** What the row can reach outside the pod, when it runs something. */
  reach?: ProposalPartReach;
}

export type UpdateTargetResolver = (
  kind: UpdateReviewKind,
  targetId: string
) => UpdateTargetRead | undefined;

/** A field value as review text, cut to the excerpt length. */
function excerptOf(
  value: unknown,
  max: number = SKILL_BODY_EXCERPT_CHARS
): { text: string; truncated: boolean } {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return {
    text: text.slice(0, max),
    truncated: text.length > max,
  };
}

/** A record's text an update rewrites, read whole enough to diff word by word. */
const ENTITY_UPDATE_BEFORE_CHARS = 4000;

/** Did the reviewer (or the import, `not_confirmed`) leave this item out? */
function leftOutRef(data: CompositeProposalData, ref: string): boolean {
  const map = (data as { dispositions?: unknown }).dispositions;
  if (!map || typeof map !== "object") return false;
  const d = (map as Record<string, unknown>)[ref];
  return (
    !!d &&
    typeof d === "object" &&
    (d as { status?: unknown }).status === "reject"
  );
}

const plainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The fields an update sets, each its own row. A record's `properties` patch
 * is drawn per property (its key, the value it sets, what it holds now),
 * never as one JSON object ("Changed: After: {"folder":…}", S3 run 6121331d).
 */
function updateReviewFields(
  op: CompositeUpdateOperation,
  target: UpdateTargetRead | undefined
): NonNullable<ProposalReviewGraph["updates"]>[number]["fields"] {
  const entity = op.op === "update_entity";
  // `read`: the pod read this field's value now (a record's properties, a
  // skill's columns), so an empty one is said empty, never "not read".
  const sets: Array<{
    key: string;
    value: unknown;
    now: unknown;
    read: boolean;
  }> = [];
  for (const [key, value] of Object.entries(
    (op.patch ?? {}) as Record<string, unknown>
  )) {
    if (value === undefined) continue;
    if (entity && key === "properties" && plainObject(value)) {
      const held = target?.values?.properties;
      const now = plainObject(held) ? held : {};
      for (const [property, set] of Object.entries(value)) {
        if (set !== undefined) {
          sets.push({
            key: property,
            value: set,
            now: now[property],
            read: plainObject(held),
          });
        }
      }
      continue;
    }
    const values = target?.values;
    sets.push({
      key,
      value,
      now: values?.[key],
      read: !entity && !!values && key in values,
    });
  }
  return sets.map(({ key, value, now, read }) => {
    // A body rewrite shows its new text, not its write envelope.
    const after = excerptOf(
      key === "body" && plainObject(value) && "content" in value
        ? value.content
        : value
    );
    const empty = now === undefined || now === null || now === "";
    const before = empty
      ? null
      : excerptOf(now, entity ? ENTITY_UPDATE_BEFORE_CHARS : undefined);
    return {
      key,
      value: after.text,
      truncated: after.truncated,
      ...(before
        ? { before: before.text, beforeTruncated: before.truncated }
        : {}),
      ...(empty && read ? { beforeEmpty: true } : {}),
    };
  });
}

function buildConfigReviewItems(
  data: CompositeProposalData,
  renderedOpIndexes: Set<number>,
  resolveUpdateTarget?: UpdateTargetResolver,
  stepSkills?: StepSkillLookup
): Partial<ProposalReviewGraph> {
  const skills: NonNullable<ProposalReviewGraph["skills"]> = [];
  const automations: NonNullable<ProposalReviewGraph["automations"]> = [];
  const rules: NonNullable<ProposalReviewGraph["rules"]> = [];
  const playbooks: NonNullable<ProposalReviewGraph["playbooks"]> = [];
  const views: NonNullable<ProposalReviewGraph["views"]> = [];
  const cells: NonNullable<ProposalReviewGraph["cells"]> = [];
  const updates: NonNullable<ProposalReviewGraph["updates"]> = [];
  /** `<record id>|<in|out>` → its card in `updates` (one card per record). */
  const entityUpdateAt = new Map<string, number>();
  const workspaces: NonNullable<ProposalReviewGraph["workspaces"]> = [];
  const kinds: NonNullable<ProposalReviewGraph["kinds"]> = [];
  const lifecycles: NonNullable<ProposalReviewGraph["lifecycles"]> = [];
  // The space a step names, when it names one (`ReviewStepSpace`).
  const spaceOf = (op: { workspaceRef?: string; workspaceId?: string }) => ({
    ...(op.workspaceRef ? { workspaceRef: op.workspaceRef } : {}),
    ...(op.workspaceId ? { workspaceId: op.workspaceId } : {}),
  });
  // A playbook naming a kind of this bundle shows that kind's slug.
  const kindSlugByRef = new Map(
    data.operations.flatMap((op) =>
      op.op === "define_kind" ? [[op.ref, op.slug] as const] : []
    )
  );
  /** `bind_renderer` ops, drawn under their cell once every cell is listed. */
  const bindOps: Array<{
    index: number;
    op: Extract<
      CompositeProposalData["operations"][number],
      { op: "bind_renderer" }
    >;
  }> = [];

  data.operations.forEach((op, index) => {
    if (isUpdateOperation(op)) {
      renderedOpIndexes.add(index);
      const kind = UPDATE_REVIEW_KIND[op.op];
      const targetId = updateOperationTargetId(op);
      // A rewrite names the row it rewrites and what each field holds now.
      const target = resolveUpdateTarget?.(kind, targetId);
      const fields = updateReviewFields(op, target);
      // ONE card per record: the updates of one record (an import's fill and
      // its text) merge, while they are decided alike (both kept or both left
      // out: a text filed off stays its own card, its own "Put back").
      if (op.op === "update_entity") {
        const key = `${targetId}|${leftOutRef(data, op.ref) ? "out" : "in"}`;
        const at = entityUpdateAt.get(key);
        const into = at === undefined ? undefined : updates[at];
        if (into) {
          const keys = new Set(fields.map((f) => f.key));
          into.fields = [
            ...into.fields.filter((f) => !keys.has(f.key)),
            ...fields,
          ];
          into.refs = [...(into.refs ?? [into.ref]), op.ref];
          return;
        }
        entityUpdateAt.set(key, updates.length);
      }
      updates.push({
        ref: op.ref,
        op: op.op,
        kind,
        targetId,
        ...(target?.name ? { targetName: target.name } : {}),
        ...(target?.profileSlug ? { profileSlug: target.profileSlug } : {}),
        ...(target?.reach ? { reach: target.reach } : {}),
        fields,
      });
      return;
    }
    switch (op.op) {
      case "create_skill": {
        renderedOpIndexes.add(index);
        const body = op.body ?? "";
        skills.push({
          ref: op.ref,
          name: op.name,
          scope: op.scope,
          ...(op.agentTypes !== undefined ? { agentTypes: op.agentTypes } : {}),
          bodyExcerpt: body.slice(0, SKILL_BODY_EXCERPT_CHARS),
          bodyTruncated: body.length > SKILL_BODY_EXCERPT_CHARS,
        });
        return;
      }
      case "create_automation":
        renderedOpIndexes.add(index);
        automations.push({
          ...spaceOf(op),
          ref: op.ref,
          name: op.name,
          ...(op.description ? { description: op.description } : {}),
          triggerType: op.triggerType,
          bornEnabled:
            statusAtCreate({
              requested:
                op.enabled === undefined
                  ? undefined
                  : op.enabled
                    ? "active"
                    : "draft",
              personApproved: true,
              actorIsAgent: true,
            }) === "active",
          ...(stepSkills
            ? { reach: flowReach(op.flowDefinition, stepSkills) }
            : {}),
          ...reviewDataContract(op.metadata),
        });
        return;
      case "create_rule":
        renderedOpIndexes.add(index);
        rules.push({
          ref: op.ref,
          intent: op.intent,
          scopeKind: op.scope.kind,
          ...(op.factRef ? { factRef: op.factRef } : {}),
          ...(op.behaviourRefs ? { behaviourRefs: op.behaviourRefs } : {}),
        });
        return;
      case "create_playbook": {
        renderedOpIndexes.add(index);
        const subjectProfileSlug =
          (op.subjectProfileRef
            ? kindSlugByRef.get(op.subjectProfileRef)
            : op.subjectProfile?.profileSlug) ?? "";
        playbooks.push({
          ...spaceOf(op),
          ref: op.ref,
          name: op.name,
          ...(op.description ? { description: op.description } : {}),
          goalTemplate: op.goalTemplate,
          subjectProfileSlug,
          ...(op.subjectProfile?.statusProperty
            ? { statusProperty: op.subjectProfile.statusProperty }
            : {}),
          bornStatus: statusAtCreate({
            requested: op.status,
            personApproved: true,
            actorIsAgent: true,
          }),
          // What starts it, who runs it, with what: approval makes it active.
          ...reviewPlaybookExtras(op, subjectProfileSlug),
        });
        return;
      }
      case "create_workspace":
        renderedOpIndexes.add(index);
        workspaces.push({ ref: op.ref, name: op.name });
        return;
      case "define_kind":
        renderedOpIndexes.add(index);
        kinds.push({
          ref: op.ref,
          slug: op.slug,
          displayName: op.displayName,
          fieldCount: op.fields?.length ?? 0,
          ...(op.entityScope ? { entityScope: op.entityScope } : {}),
          ...(op.workspaceRef ? { workspaceRef: op.workspaceRef } : {}),
        });
        return;
      case "declare_lifecycle":
        renderedOpIndexes.add(index);
        lifecycles.push({
          ref: op.ref,
          ...(op.kindRef ? { kindRef: op.kindRef } : {}),
          ...(op.profileId ? { profileId: op.profileId } : {}),
          property: op.property ?? "status",
          options: (op.options ?? []).map((o) => ({
            key: String(o.key ?? ""),
            category: String(o.category ?? ""),
          })),
          ...(op.initialStatus ? { initialStatus: op.initialStatus } : {}),
        });
        return;
      case "create_view": {
        renderedOpIndexes.add(index);
        const lifecycleOf =
          op.viewType === "pipeline" &&
          typeof op.config?.profileSlug === "string"
            ? op.config.profileSlug
            : undefined;
        const cells =
          op.viewType === "bento" && Array.isArray(op.config?.blocks)
            ? (op.config.blocks as unknown[]).flatMap((raw) => {
                // Either spelling of a cell tile (legacy `widgetType`, `cellKey`).
                const block = readLegacyBlock(raw);
                const key = block ? blockCellKey(block) : undefined;
                return key ? [key] : [];
              })
            : undefined;
        views.push({
          ...spaceOf(op),
          ref: op.ref,
          name: op.name,
          viewType: op.viewType,
          ...(op.scopeProfileSlugs?.length
            ? { scopeProfileSlugs: op.scopeProfileSlugs }
            : {}),
          memberCount: op.entityRefs?.length ?? 0,
          ...(op.containerRef ? { containerRef: op.containerRef } : {}),
          ...(lifecycleOf ? { lifecycleOf } : {}),
          // `widgets` is the old name of `cells`, kept one release.
          ...(cells ? { cells, widgets: cells } : {}),
        });
        return;
      }
      case "create_cell": {
        renderedOpIndexes.add(index);
        const source = op.rendererSource ?? "";
        cells.push({
          ...spaceOf(op),
          ref: op.ref,
          name: op.name,
          ...(op.description ? { description: op.description } : {}),
          ...(op.contentKind ? { contentKind: op.contentKind } : {}),
          mechanism: isHtmlPageSource(source) ? "page" : "module",
          sourceExcerpt: source.slice(0, CELL_SOURCE_EXCERPT_CHARS),
          sourceTruncated: source.length > CELL_SOURCE_EXCERPT_CHARS,
          sourceBytes: Buffer.byteLength(source, "utf8"),
          bridgeOps: cellBridgeOpsNamedIn(source),
          bindings: [],
        });
        return;
      }
      case "bind_renderer":
        renderedOpIndexes.add(index);
        bindOps.push({ index, op });
        return;
      default:
        return;
    }
  });
  // A binding is drawn under the cell it shows: an in-batch cell's entry, or
  // an entry of its own for a cell that already exists.
  for (const { op } of bindOps) {
    const binding = {
      ref: op.ref,
      targetKind: op.target.kind,
      targetId: op.target.id ?? op.target.ref ?? "",
      ...(op.target.ref ? { targetRef: op.target.ref } : {}),
      slot: op.slot,
      scope: op.scope,
    };
    const home = op.cellRef
      ? cells.find((cell) => cell.ref === op.cellRef && !cell.existingCellKey)
      : undefined;
    if (home) {
      home.bindings.push(binding);
    } else {
      const key = op.cellKey ?? op.cellRef ?? "";
      cells.push({
        ref: op.ref,
        name: key,
        existingCellKey: key,
        bindings: [binding],
      });
    }
  }

  return {
    ...(skills.length ? { skills } : {}),
    ...(automations.length ? { automations } : {}),
    ...(rules.length ? { rules } : {}),
    ...(playbooks.length ? { playbooks } : {}),
    ...(views.length ? { views } : {}),
    ...(cells.length ? { cells } : {}),
    ...(updates.length ? { updates } : {}),
    ...(workspaces.length ? { workspaces } : {}),
    ...(kinds.length ? { kinds } : {}),
    ...(lifecycles.length ? { lifecycles } : {}),
  };
}

const UPDATE_REVIEW_KIND = {
  update_skill: "skill",
  update_automation: "automation",
  update_rule: "rule",
  update_playbook: "playbook",
  update_view: "view",
  update_entity: "entity",
} as const satisfies Record<
  CompositeUpdateOperation["op"],
  NonNullable<ProposalReviewGraph["updates"]>[number]["kind"]
>;

/** One project's review item: the same shape in a plan and outside one. */
function projectReviewItem(
  op: CompositeCreateProjectOp
): NonNullable<ProposalReviewGraph["projects"]>[number] {
  return {
    ref: op.ref,
    name: op.name,
    ...(op.description ? { description: op.description } : {}),
    ...(op.subjectRef ? { subjectRef: op.subjectRef } : {}),
    ...(op.subjectEntityId ? { subjectEntityId: op.subjectEntityId } : {}),
    ...(op.existingProjectId
      ? { existingProjectId: op.existingProjectId }
      : {}),
    ...(op.evidence ? { evidence: op.evidence } : {}),
  };
}

/**
 * A batch with no plan op can still carry projects: a vault import files the
 * projects its folders become as `create_project` with `resilient: true`
 * (decision 99b638b1), which apply one by one and so are not plan ops
 * (`isPlanOperation`). They still need their review item, or the refusal
 * guard throws for the whole proposal (finding 69037f6d: every vault import
 * that proposed a project was unreadable). No `isPlan`: the batch is not
 * all-or-none, and the reviewer keeps unticking a project on its own.
 */
function resilientProjectReviewItems(
  data: CompositeProposalData,
  renderedOpIndexes: Set<number>
): Partial<ProposalReviewGraph> {
  const projects: NonNullable<ProposalReviewGraph["projects"]> = [];
  data.operations.forEach((op, index) => {
    if (op.op !== "create_project" || op.resilient !== true) return;
    renderedOpIndexes.add(index);
    projects.push(projectReviewItem(op));
  });
  return projects.length > 0 ? { projects } : {};
}

/**
 * The CONNECTED-PLAN half of the review graph: typed project / session /
 * document nodes and ONE session-edge list, derived by `planSessionEdges` —
 * the same function the preflight validates and the materializer applies, so
 * a reviewer sees exactly the edges approval would write. Marks every plan op
 * it renders (the refusal guard's evidence). A composite with no plan op gets
 * only its resilient projects (`resilientProjectReviewItems`), so an
 * entity/relation graph stays byte-identical.
 */
function buildPlanReviewGraph(
  data: CompositeProposalData,
  renderedOpIndexes: Set<number>
): Partial<ProposalReviewGraph> {
  if (!isPlanBatch(data.operations))
    return resilientProjectReviewItems(data, renderedOpIndexes);
  const projects: NonNullable<ProposalReviewGraph["projects"]> = [];
  const sessions: NonNullable<ProposalReviewGraph["sessions"]> = [];
  const documents: NonNullable<ProposalReviewGraph["documents"]> = [];
  const tracks: NonNullable<ProposalReviewGraph["tracks"]> = [];
  const sessionUpdates: NonNullable<ProposalReviewGraph["sessionUpdates"]> = [];
  const linkRemovals: NonNullable<ProposalReviewGraph["linkRemovals"]> = [];
  const sessionLabelByRef = new Map<string, string>();

  data.operations.forEach((op, index) => {
    switch (op.op) {
      case "create_project":
        renderedOpIndexes.add(index);
        projects.push(projectReviewItem(op));
        return;
      case "create_session": {
        renderedOpIndexes.add(index);
        const displayTitle = resolveSessionTitle({
          title: op.title ?? null,
          goal: op.goal,
        });
        sessionLabelByRef.set(op.ref, displayTitle);
        sessions.push({
          ref: op.ref,
          title: op.title ?? null,
          displayTitle,
          goal: op.goal,
          ...(op.projectRef ? { projectRef: op.projectRef } : {}),
          ...(op.projectId ? { projectId: op.projectId } : {}),
          ...(op.subjectRef ? { subjectRef: op.subjectRef } : {}),
          ...(op.subjectEntityId
            ? { subjectEntityId: op.subjectEntityId }
            : {}),
          ...(op.trackRef ? { trackRef: op.trackRef } : {}),
          ...(op.trackId ? { trackId: op.trackId } : {}),
        });
        return;
      }
      case "create_track":
        renderedOpIndexes.add(index);
        tracks.push({
          ref: op.ref,
          name: op.name,
          ...(op.direction ? { direction: op.direction } : {}),
          ...(op.projectRef ? { projectRef: op.projectRef } : {}),
          ...(op.projectId ? { projectId: op.projectId } : {}),
          ...(op.parentRef ? { parentRef: op.parentRef } : {}),
          ...(op.parentGoalId ? { parentGoalId: op.parentGoalId } : {}),
          blockedBy: [
            ...(op.blockedByRefs ?? []),
            ...(op.blockedByTrackIds ?? []),
          ],
        });
        return;
      case "create_document":
        renderedOpIndexes.add(index);
        documents.push({
          ref: op.ref,
          title: op.title,
          ...(op.entityRef ? { entityRef: op.entityRef } : {}),
          ...(op.entityId ? { entityId: op.entityId } : {}),
          ...(op.sessionRef ? { sessionRef: op.sessionRef } : {}),
          ...(op.sessionId ? { sessionId: op.sessionId } : {}),
          ...(op.expectedLabel ? { expectedLabel: op.expectedLabel } : {}),
          ...(op.home ? { storedIn: planDocumentHomeLine(op.home)! } : {}),
        });
        return;
      case "create_link":
        renderedOpIndexes.add(index);
        return;
      case "update_session":
        renderedOpIndexes.add(index);
        sessionLabelByRef.set(
          op.ref,
          (typeof op.patch?.title === "string" && op.patch.title) ||
            `session ${op.sessionId.slice(0, 8)}`
        );
        sessionUpdates.push({
          ref: op.ref,
          sessionId: op.sessionId,
          ...(op.patch?.title !== undefined ? { title: op.patch.title } : {}),
          ...(op.patch?.goal !== undefined ? { goal: op.patch.goal } : {}),
          ...(op.patch?.status !== undefined
            ? { status: op.patch.status }
            : {}),
        });
        return;
      case "remove_link": {
        renderedOpIndexes.add(index);
        const toKind = op.toEntityId
          ? ("entity" as const)
          : op.toTrackId
            ? ("track" as const)
            : ("session" as const);
        linkRemovals.push({
          fromSessionId: op.fromSessionId,
          toKind,
          toId: op.toEntityId ?? op.toTrackId ?? op.toSessionId ?? "",
          itemRef: `$unlink${linkRemovals.length}`,
        });
        return;
      }
      default:
        return;
    }
  });

  const endpoint = (end: { ref: string } | { sessionId: string }) =>
    "ref" in end
      ? {
          ref: end.ref,
          label: sessionLabelByRef.get(end.ref) ?? end.ref,
        }
      : {
          sessionId: end.sessionId,
          label: `session ${end.sessionId.slice(0, 8)}`,
        };
  const links: NonNullable<ProposalReviewGraph["links"]> = planSessionEdges(
    data.operations
  ).map((edge, ordinal) => {
    const from = endpoint(edge.from);
    const to = endpoint(edge.to);
    return {
      type: edge.type,
      ...("ref" in from
        ? { fromRef: from.ref }
        : { fromSessionId: from.sessionId }),
      ...("ref" in to ? { toRef: to.ref } : { toSessionId: to.sessionId }),
      fromLabel: from.label,
      toLabel: to.label,
      itemRef: `$link${ordinal}`,
    };
  });
  // A step that waits on a decision or a goal: the same list, its target
  // kind named, so a reviewer sees what each step waits on.
  const entityLabelByRef = new Map<string, string>();
  for (const op of data.operations) {
    if (op.op === "create_entity" && op.ref)
      entityLabelByRef.set(op.ref, op.title ?? op.ref);
  }
  const trackLabelByRef = new Map(tracks.map((t) => [t.ref, t.name]));
  for (const edge of planCrossKindEdges(data.operations)) {
    const from = endpoint(edge.from);
    const kindWord = edge.to.kind === "entity" ? "decision" : "goal";
    const toLabel =
      "ref" in edge.to
        ? ((edge.to.kind === "entity"
            ? entityLabelByRef.get(edge.to.ref)
            : trackLabelByRef.get(edge.to.ref)) ?? edge.to.ref)
        : `${kindWord} ${edge.to.id.slice(0, 8)}`;
    links.push({
      type: "blocked_by",
      ...("ref" in from
        ? { fromRef: from.ref }
        : { fromSessionId: from.sessionId }),
      toKind: edge.to.kind,
      ...("ref" in edge.to
        ? { toRef: edge.to.ref }
        : edge.to.kind === "entity"
          ? { toEntityId: edge.to.id }
          : { toTrackId: edge.to.id }),
      ...(edge.option ? { option: edge.option } : {}),
      fromLabel: from.label,
      toLabel,
      itemRef: `$link${links.length}`,
    });
  }

  return {
    isPlan: true,
    planStepCount:
      projects.length +
      tracks.length +
      sessions.length +
      documents.length +
      sessionUpdates.length +
      linkRemovals.length +
      data.operations.filter((op) => op.op === "create_link").length,
    projects,
    sessions,
    documents,
    links,
    ...(tracks.length > 0 ? { tracks } : {}),
    ...(sessionUpdates.length > 0 ? { sessionUpdates } : {}),
    ...(linkRemovals.length > 0 ? { linkRemovals } : {}),
  };
}

// ---------------------------------------------------------------------------

function toProposalReviewEvent(event: {
  id: string;
  eventType: string;
  subjectType: string;
  subjectId: string;
  timestamp: Date;
  userId: string;
  source?: string;
  correlationId?: string;
}): ProposalReviewEvent {
  const parts = event.eventType.split(".");
  return {
    eventId: event.id,
    eventType: event.eventType,
    subjectType: event.subjectType,
    subjectId: event.subjectId,
    action: parts.length >= 2 ? parts[1] : undefined,
    phase: parts.length >= 3 ? parts[2] : undefined,
    timestamp: event.timestamp.toISOString(),
    userId: event.userId,
    source: event.source,
    correlationId: event.correlationId,
  };
}

/** Before-snapshot persisted on an UPDATE proposal's stored data. Mirrors the
 * `previousData` field declared on RequestShapedProposalData in @synap-core/types. */
export interface ProposalPreviousData {
  title?: string | null;
  description?: string | null;
  profileSlug?: string | null;
  documentId?: string | null;
  properties?: Record<string, unknown>;
  homeWorkspaceId?: string | null;
}
/** Local read-shape so the persisted snapshot is accessible against the published
 * @synap-core/types dist before it rebuilds with the new field. */
type ProposalPreviousDataCarrier = { previousData?: ProposalPreviousData };

/**
 * The payload with what a repointed column held before, so the same floored
 * read names it (`previousHomeWorkspaceId`, `previousDocumentId`).
 */
function withPreviousPointers(
  payload: Record<string, unknown> | undefined,
  previous: ProposalPreviousData | undefined,
  live: { homeWorkspaceId?: string | null } | undefined
): Record<string, unknown> | undefined {
  if (!payload) return payload;
  return {
    ...payload,
    ...("homeWorkspaceId" in payload
      ? {
          previousHomeWorkspaceId:
            previous?.homeWorkspaceId !== undefined
              ? previous.homeWorkspaceId
              : live?.homeWorkspaceId,
        }
      : {}),
    ...("documentId" in payload
      ? { previousDocumentId: previous?.documentId }
      : {}),
  };
}

/**
 * Per-subjectType override for which flat payload field names the proposal card.
 * Consulted when resolving a proposal's `targetName` so a non-entity subject
 * (e.g. a flat `property_def` payload that carries no title/name) still gets a
 * human title (its slug) instead of falling through to "Untitled". Backend-local
 * — deliberately NOT a new published type field (reuses existing plumbing).
 */
const TITLE_FIELD_OVERRIDES: Record<string, string> = {
  property_def: "slug",
};

/** Resolve the title-override field value for a proposal's target type, if any. */
function titleFieldOverrideValue(
  targetType: string | undefined,
  payload: Record<string, unknown> | undefined
): string | undefined {
  if (!targetType) return undefined;
  const field = TITLE_FIELD_OVERRIDES[targetType];
  if (!field) return undefined;
  return stringProp(payload, field);
}

/**
 * THE display name of a proposal — the sentence every proposal row leads with
 * (`review.summary`, which the client's `presentation.title` reads first).
 *
 * ONE derivation for every door that names a proposal: the proposal read doors
 * (`enrichProposalsForDisplay`) and the object graph's "came from" neighbours
 * (`graph-service` temporal + receipt rows), which used to name a decision by
 * its bare verb ("Graph", "Created") while the proposal's own row said what it
 * did to what.
 *
 * ── A GENERIC STORED SUMMARY LOSES TO A DERIVATION THAT NAMES THE OBJECT ──
 * `request.summary ?? buildFallbackTitle(...)` meant the stored string ALWAYS
 * won, forever. Two rows on the founder's pod (2026-09-03) carry
 * `summary: "Create entity"` while their own `operations[]` carry
 * `title: "Raycast V1 focus lens (product decision Focus A)"` — everything
 * needed to name the object was in the payload; nothing looked, because a
 * string was present. The producer has since been fixed
 * (`buildProposalSummary` reads `operations[]`), but a stored summary is
 * durable: those rows would read "Create entity" for the rest of their life.
 *
 * The test is `summaryNamesTheObject` — derived from the vocabulary door, NOT
 * a blocklist of strings. A summary made only of this proposal's own action
 * verb and kind noun carries no object identity, so a derivation that DOES
 * name the object is strictly more informative and wins. Anything else — a
 * human-written summary, the JOIN-gate sentence, a rule's intent — carries a
 * word the derivation could not have produced and is kept untouched.
 *
 * `targetName` / `profileSlug` are what the caller could resolve (the read
 * door joins entities/documents; the graph passes what the payload carries).
 * Callers MUST pass rows already through `redactUnreadableSessionTargets` —
 * the summary quotes session content otherwise.
 */
export function proposalDisplaySummary(params: {
  proposalType: string;
  request: Pick<
    UpdateRequest,
    "summary" | "changeType" | "targetType" | "data"
  >;
  targetName?: string;
  profileSlug?: string;
  /** A session-start run's subject names, as resolved by the caller (payload
   * order; `undefined` where the viewer may not read one). */
  runSubjectNames?: ReadonlyArray<string | undefined>;
  /**
   * What the pod projected on the row, handed to the ONE title reader
   * (`proposalHeading`) as its inputs: the review (a capture's `graph`, a
   * tool run's `toolRun`), the lifecycle move, the resolved refs, the agent's
   * name and the stored envelope. A caller with none of them still gets the
   * readings the payload alone carries (a deploy, a ship verb, an app's ask,
   * held writes).
   */
  reading?: {
    targetId?: string | null;
    data?: unknown;
    review?: unknown;
    statusMove?: unknown;
    objectRefs?: unknown;
    agentActorName?: string | null;
  };
}): string {
  const { proposalType, request, targetName, profileSlug, reading } = params;
  const payload =
    request.data && typeof request.data === "object"
      ? (request.data as Record<string, unknown>)
      : undefined;
  // ONE title (plan 3.1, wave 2): a type the shared reader reads (a capture's
  // "Save 3 decisions", a lifecycle move, a deploy, a ship verb, a tool run,
  // an app's ask, held writes) is titled by it, exactly as pod admin's page,
  // History and the needs-you row say it. The reader gets the STORED
  // summary (a goal's, written by the pod for this reader), never this
  // door's output. Only a type it reads generically falls to the arms below.
  const read = proposalHeading(
    {
      targetType: request.targetType,
      targetId: reading?.targetId ?? null,
      targetName: targetName ?? null,
      objectRefs: reading?.objectRefs,
      proposalType,
      agentActorName: reading?.agentActorName ?? null,
      review: reading?.review,
      statusMove: reading?.statusMove,
      data: reading?.data,
      request: { data: request.data, summary: request.summary ?? null },
    },
    request.data
  );
  if (!read.generic) return read.heading;
  // A run on a playbook STARTS A SESSION: it is named by the session it
  // creates — the same derivation the pod names that session with on
  // approval (`buildRunSessionName`). Outranks any stored summary: the rule's
  // `Run Template "…"` sentence named the mechanism, not the object.
  if (
    targetName &&
    isPlaybookSessionStartProposal({
      targetType: request.targetType,
      proposalType,
    })
  ) {
    return buildRunSessionStartTitle({
      playbookName: targetName,
      subjectNames: params.runSubjectNames,
      subjectCount: readRunSubjectIds(payload).length,
    });
  }
  // A capability asked for one of the person's computers names the
  // capability and the computer, from what the ask stored
  // (`requestInstallation`). Outranks a stored summary, like a run's.
  const installation = installationTitleFor(request.targetType, payload);
  if (installation) return installation;
  const compositeLabel = labelFromOperations(
    (payload as { operations?: unknown } | undefined)?.operations
  );
  const derivedName = targetName ?? compositeLabel?.objectName;
  const derivedSummary = withRemainder(
    buildFallbackTitle({
      changeType: request.changeType,
      proposalType,
      profileSlug: profileSlug ?? compositeLabel?.objectKind,
      targetType: request.targetType,
      targetName: derivedName,
    }),
    compositeLabel?.extraCount ?? 0
  );
  const storedSummary =
    request.summary && !SYNTHETIC_RELATION_TITLE.test(request.summary)
      ? request.summary
      : undefined;
  return storedSummary &&
    // Only ever REPLACED by something strictly richer: the stored string must
    // name no object AND the derivation must name one.
    !(
      derivedName &&
      !summaryNamesTheObject(storedSummary, {
        changeType: request.changeType,
        proposalType,
        profileSlug: profileSlug ?? compositeLabel?.objectKind,
        targetType: request.targetType,
      })
    )
    ? storedSummary
    : derivedSummary;
}

/**
 * The review projection the title reader needs, for a caller that does not
 * build the whole review model (the needs-you clusters, the object graph's
 * names): a capture's records (`buildProposalGraph`, no name resolvers: a
 * record the graph only links to is not counted, so its title is not read).
 * Built only for a graph a capture filed (`isCaptureGraph`, the reader's own
 * check) whose ops are all records and links, the graph the
 * capture reading accepts (`captureView`); any other row (the same type filed
 * by "propose app from playbook") gets none and reads generic, as a row
 * arriving with no projection does.
 */
export function proposalTitleReview(row: {
  proposalType: string;
  targetType: string;
  data: unknown;
}): { graph: ProposalReviewGraph } | undefined {
  if (readingKindOf(row) !== "capture") return undefined;
  const data = row.data as StoredProposalData | null | undefined;
  if (!isCompositeProposalData(data)) return undefined;
  if (!isCaptureGraph(undefined, data)) return undefined;
  const recordsOnly = data.operations.every(
    (op) => op.op === "create_entity" || op.op === "create_relation"
  );
  return recordsOnly ? { graph: buildProposalGraph(data) } : undefined;
}

/** An `installation/request` names the capability and the computer. */
function installationTitleFor(
  targetType: string | null | undefined,
  payload: Record<string, unknown> | undefined
): string | null {
  return targetType === "installation" ? installationTitleOf(payload) : null;
}

/**
 * The "<id8> --type--> <id8>" string `relations.create` stored as a relation
 * proposal's `title` (and so its summary) until 2026-10-14. It names nothing —
 * two raw id prefixes — and a stored row keeps it for life, so the read treats
 * it as absent: the edge is named by its endpoints (`sourceLabel` /
 * `targetLabel`, `objectRefs`), never by ids.
 */
const SYNTHETIC_RELATION_TITLE = /\b[0-9a-f]{8} --[\w.-]+--> [0-9a-f]{8}\b/;

/** The payload's own label (`title`/`name`/…), unless it is the synthetic edge id string. */
function payloadObjectLabel(
  payload: Record<string, unknown> | undefined
): string | undefined {
  const label = displayLabelFromRecord(payload);
  return label && !SYNTHETIC_RELATION_TITLE.test(label) ? label : undefined;
}

/**
 * The target name a proposal's OWN payload carries — no join. What a door that
 * does not batch-join entities/documents (the object graph) can name.
 */
export function proposalPayloadTargetName(
  request: Pick<UpdateRequest, "targetName" | "targetType" | "data">
): string | undefined {
  const payload =
    request.data && typeof request.data === "object"
      ? (request.data as Record<string, unknown>)
      : undefined;
  return (
    request.targetName ??
    titleFieldOverrideValue(request.targetType, payload) ??
    payloadObjectLabel(payload)
  );
}

/**
 * Does a stored proposal summary NAME the object it is about, or does it only
 * restate the action and the kind?
 *
 * ── Why this is not a list of bad strings ──────────────────────────────────
 * The obvious "fix" is `if (summary === "Create entity") …`. That is a second
 * label table: it rots the moment a producer spells one differently, and it can
 * only ever catch the two strings someone happened to see on a live pod.
 *
 * The principled test is a PROPERTY of the string: a summary that carries no
 * object identity is made ENTIRELY of words the proposal's own metadata could
 * have produced — its action verb (either mood) and its kind noun (curated,
 * pluralised, humanized, or raw). Nothing else. If even one word survives that
 * subtraction, the summary says something the metadata alone could not, and it
 * must be kept: a human wrote it, or it names the object, or it is a sentence
 * (a rule's `intent`) that a computed title would
 * destroy.
 *
 * Every word it subtracts comes from `@synap-core/types/vocabulary` — the same
 * SSOT that BUILDS the title — so the comparison can never drift from the
 * builder's own output. Both moods are subtracted because a producer may have
 * written either ("Create entity" / "Created entity"), and the raw token is
 * subtracted because older producers interpolated `subjectType` verbatim.
 *
 * Deliberately conservative in one direction only: an object whose real name
 * happens to be its own kind (an entity titled "Task") is judged identity-free
 * and the derivation replaces it — with the identical string, since the
 * derivation resolves that same name. There is no case where this loses a word.
 */
export function summaryNamesTheObject(
  summary: string,
  parts: {
    changeType?: string;
    proposalType?: string;
    profileSlug?: string;
    targetType?: string;
  }
): boolean {
  const wordsOf = (value: string): string[] =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);

  // "Proposal" is the builder's own no-action head (`buildFallbackTitle`), so it
  // is metadata too — not a name.
  const identityFree = new Set<string>(["proposal"]);
  const subtract = (phrase: string | undefined | null): void => {
    if (!phrase) return;
    for (const word of wordsOf(phrase)) identityFree.add(word);
  };

  for (const action of [parts.proposalType, parts.changeType]) {
    if (!action) continue;
    subtract(resolveActionLabel(action, "imperative"));
    subtract(resolveActionLabel(action, "past"));
    subtract(action);
  }
  for (const kind of [
    parts.profileSlug,
    parts.targetType,
    parts.proposalType,
  ]) {
    if (!kind) continue;
    subtract(resolveObjectNoun(kind));
    subtract(resolveObjectNounPlural(kind));
    subtract(resolveRecordKind(kind));
    subtract(resolveRecordKindPlural(kind));
    subtract(humanizeToken(kind));
    subtract(kind);
    // A durable summary filed before a kind was renamed spells its OLD noun
    // ("Update Template" for a playbook, now a "Process"): still metadata.
    for (const former of resolveFormerObjectNouns(kind)) subtract(former);
  }

  return wordsOf(summary).some((word) => !identityFree.has(word));
}

/**
 * A DELETE proposal — the row the removal preview describes. Same reading the
 * revert planner makes (`planProposalRevert`: the stored `changeType`, else
 * `proposalType`), and never a composite graph, which only creates.
 */
function isDeleteProposal(
  row: Pick<ProposalRow, "proposalType" | "data">,
  request: Pick<UpdateRequest, "changeType">
): boolean {
  if (isCompositeProposalData(row.data as StoredProposalData | null)) {
    return false;
  }
  return row.proposalType === "delete" || request.changeType === "delete";
}

/**
 * A proposal still awaiting its verdict — the population drift is measured
 * for. The attention table's own "decide" statuses (pending, approval_failed),
 * so the two readings of "not yet applied" cannot diverge.
 */
function isLiveProposalStatus(status: string): boolean {
  return resolveProposalAttention({ status }) === "decide";
}

/**
 * Sum the per-end `(entityId, n)` relation counts into one link count per id
 * in `ids`. A relation counts once for each removed entity it touches (the SQL
 * already skips a self-link's second end). An id with no visible relation
 * reads 0 — it WAS measured, by the query that asked about it.
 */
export function countRelationsByEntity(
  perEnd: ReadonlyArray<{ entityId: string | null; n: number }>,
  ids: readonly string[]
): Map<string, number> {
  const counts = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const { entityId, n } of perEnd) {
    if (entityId && counts.has(entityId)) {
      counts.set(entityId, counts.get(entityId)! + Number(n));
    }
  }
  return counts;
}

/** A property value that is actually THERE (a key holding null / "" / [] is not). */
function isFilledValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * What a delete proposal removes. Counts are measured ONLY for an entity
 * target the viewer could read (`entity` = the floored batch row); otherwise
 * every count stays ABSENT — never 0, never guessed.
 *
 * `recoverable` is `revertableForRow` — the exact answer `proposals.list`
 * serves as `revertable` — so the preview's undo claim and the list's can
 * never disagree.
 */
export function buildProposalRemoval(params: {
  row: Pick<
    ProposalRow,
    "status" | "targetType" | "targetId" | "proposalType" | "data"
  >;
  name?: string;
  profileSlug?: string;
  entity?: {
    properties?: unknown;
    documentId?: string | null;
  };
  relationCount?: number;
  roleSlugs?: string[];
}): ProposalRemoval {
  const { row, name, profileSlug, entity, relationCount, roleSlugs } = params;
  const recoverable = revertableForRow({
    status: row.status,
    targetType: row.targetType,
    targetId: row.targetId,
    proposalType: row.proposalType,
    data: row.data,
  });
  const base: ProposalRemoval = {
    ...(name ? { name } : {}),
    kind:
      row.targetType === "entity"
        ? (profileSlug ?? row.targetType)
        : row.targetType,
    recoverable,
  };
  if (row.targetType !== "entity" || !entity) return base;

  const props =
    entity.properties && typeof entity.properties === "object"
      ? (entity.properties as Record<string, unknown>)
      : {};
  return {
    ...base,
    entityId: row.targetId,
    propertyCount: Object.values(props).filter(isFilledValue).length,
    ...(relationCount !== undefined ? { relationCount } : {}),
    hasDocument: !!entity.documentId,
    ...(entity.documentId ? { documentId: entity.documentId } : {}),
    roles: uniqueStrings(roleSlugs ?? []).map((slug) =>
      resolveRecordKind(slug)
    ),
  };
}

export function uniqueStrings(
  values: Array<string | null | undefined>
): string[] {
  return Array.from(
    new Set(values.filter((value): value is string => Boolean(value)))
  );
}

/**
 * Find a flow node by id in an automation's live definition. Tolerant of a
 * missing/partial definition or an unknown nodeId (returns null). Used by
 * `proposals.source` to read the producing node's skill / playbook ref.
 */
export function findFlowNode(
  flowDefinition: FlowDefinition | null | undefined,
  nodeId: string | undefined
): { type: string; data?: unknown } | null {
  if (!nodeId) return null;
  const nodes = flowDefinition?.nodes;
  if (!Array.isArray(nodes)) return null;
  for (const n of nodes) {
    if (n && typeof n === "object" && (n as { id?: unknown }).id === nodeId) {
      return n as { type: string; data?: unknown };
    }
  }
  return null;
}

export function labelFromPath(path: string): string {
  return path
    .replace(/^properties\./, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function valueTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * WHICH RULE let an auto-approved write run without asking. The rules store
 * (`governance_rules`, migration 0215) has no label column, so the rule is
 * named by what it matches (`targetPattern`, worded client-side by the shared
 * `describeWritePattern`) and, for an agent-principal rule, whose it is.
 */
/** See `askedBy` on the display row (`proposal-governance-decision.ts`). */
export type ProposalAskedBy = AskedBy<ProposalGovernanceRule>;

export interface ProposalGovernanceRule {
  id: string;
  targetPattern: string;
  /** The agent the rule trusts — its NAME only; absent when it has none. */
  agentName?: string;
  /** Who, what and which answer, so a surface names the rule in the words
   *  its "Always" said (`alwaysRuleName`, `@synap-core/types/trust-ladder`). */
  principalKind?: string;
  targetKind?: string;
  targetProfile?: string;
  verdict?: string;
}

/** The rung-2.8 rule id the auto-approve path stamped on a receipt, if any. */
export function autoApproveRuleId(data: unknown): string | undefined {
  const marker =
    data && typeof data === "object"
      ? (data as { _autoApprove?: unknown })._autoApprove
      : undefined;
  const ruleId =
    marker && typeof marker === "object"
      ? (marker as { governanceRuleId?: unknown }).governanceRuleId
      : undefined;
  return typeof ruleId === "string" && isLikelyUUID(ruleId)
    ? ruleId
    : undefined;
}

type ReceiptRuleRow = Pick<
  typeof governanceRules.$inferSelect,
  | "id"
  | "targetPattern"
  | "principalKind"
  | "agentUserId"
  | "targetKind"
  | "targetProfile"
  | "verdict"
>;

/**
 * The rules behind a page's receipts — ONE batched read, floored by the SAME
 * predicate the rules editor's `governanceRules.listAll` uses
 * (`userVisibleWhere` on `workspace_id`: pod-scope rules ∪ rules of the
 * viewer's workspaces). A rule the viewer may not read, or one that no longer
 * exists, is simply ABSENT — the surface keeps its generic wording, never an
 * id. Revoked rules are kept on purpose: a revoked rule still is the reason
 * that past write ran.
 */
async function readReceiptRules(
  rows: ReadonlyArray<Pick<ProposalRow, "data">>,
  userId: string
): Promise<ReceiptRuleRow[]> {
  // The rule that let a receipt act, and the rule that made a proposal ask.
  const ruleIds = uniqueStrings(
    rows.flatMap((row) => [
      autoApproveRuleId(row.data),
      readStoredGovernanceDecision(row.data)?.governanceRuleId,
    ])
  );
  if (ruleIds.length === 0) return [];
  return db
    .select({
      id: governanceRules.id,
      targetPattern: governanceRules.targetPattern,
      principalKind: governanceRules.principalKind,
      agentUserId: governanceRules.agentUserId,
      targetKind: governanceRules.targetKind,
      targetProfile: governanceRules.targetProfile,
      verdict: governanceRules.verdict,
    })
    .from(governanceRules)
    .where(
      and(
        inArray(governanceRules.id, ruleIds),
        userVisibleWhere(governanceRules.workspaceId, userId)
      )
    );
}

/** The agents the page's rules trust — the ids whose names the rules need. */
function receiptRuleAgentIds(rules: readonly ReceiptRuleRow[]): string[] {
  return uniqueStrings(
    rules.map((r) =>
      r.principalKind === "agent" ? (r.agentUserId ?? undefined) : undefined
    )
  );
}

/**
 * Rule rows → the wire shape, naming an agent-principal rule's agent from the
 * page's loaded users. Names only: a user row with no name contributes
 * nothing (never its id).
 */
function toReceiptRules(
  rules: readonly ReceiptRuleRow[],
  userById: ReadonlyMap<string, { name: string | null }>
): Map<string, ProposalGovernanceRule> {
  const out = new Map<string, ProposalGovernanceRule>();
  for (const rule of rules) {
    if (!rule.targetPattern) continue;
    const agentName =
      rule.principalKind === "agent" && rule.agentUserId
        ? userById.get(rule.agentUserId)?.name?.trim() || undefined
        : undefined;
    out.set(rule.id, {
      id: rule.id,
      targetPattern: rule.targetPattern,
      ...(agentName ? { agentName } : {}),
      principalKind: rule.principalKind,
      targetKind: rule.targetKind,
      ...(rule.targetProfile ? { targetProfile: rule.targetProfile } : {}),
      verdict: rule.verdict,
    });
  }
  return out;
}
