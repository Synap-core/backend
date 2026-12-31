/**
 * `@synap-core/types/lifecycle` — the ONE lifecycle model the surfaces read
 * (work model L1/L2, W12–W14).
 *
 * A kind or a role declares at most one lifecycle: a select property whose
 * options carry a FIXED category (`open · active · paused · done · lost`).
 * Surfaces read the category for anything structural (terminal, column
 * grouping, tone) and never guess from an option's name.
 *
 * The pod reads these same declarations (`@synap/database`
 * `utils/lifecycle-model.ts` re-exports them); there is no second copy.
 */
import type {
  LifecycleCategory,
  LifecycleOption,
  TransitionWait,
} from "./option.js";
import type { RecordedHold } from "./hold.js";

export {
  LIFECYCLE_CATEGORIES,
  LIFECYCLE_CATEGORY_TONE,
  lifecycleOptionLabel,
  lifecycleOptionTone,
  type LifecycleCategory,
  type LifecycleOption,
  type LifecycleOptionWaits,
  LIFECYCLE_REQUIREMENT_DIRECTIONS,
  LIFECYCLE_REQUIREMENT_OWNERS,
  type LifecycleOptionRequirement,
  type LifecycleRequirementDirection,
  type LifecycleRequirementOwner,
  requirementProperties,
  transitionWaitOf,
  type TransitionWait,
} from "./option.js";

export const TERMINAL_LIFECYCLE_CATEGORIES: readonly LifecycleCategory[] = [
  "done",
  "lost",
];

export interface LifecycleDeclaration {
  /** The lifecycle property's slug — the key of the read projection. */
  propertySlug: string;
  options: LifecycleOption[];
}

/**
 * The board column (and status read) holding things no declared option names:
 * NO status at all (never set — the column's `unset` count), or a value no
 * option declares (written before the lifecycle was declared, or left behind
 * by an option rename). Both are "no declared status"; neither is called an
 * undeclared VALUE when it is simply unset (homes X2). Never dropped, never
 * droppable onto. Words:
 * `resolveStatusLabel(UNCLASSIFIED_STATUS)`; why it exists:
 * {@link UNCLASSIFIED_STATUS_HINT}.
 */
export const UNCLASSIFIED_STATUS = "__unclassified";

/** The EXPLAIN line for the unclassified column (both surfaces). */
export const UNCLASSIFIED_STATUS_HINT =
  "No status yet, or a value outside this lifecycle's statuses. Open one to set its status.";

export function isTerminalLifecycleCategory(
  category: LifecycleCategory | null | undefined
): boolean {
  return category != null && TERMINAL_LIFECYCLE_CATEGORIES.includes(category);
}

export function findLifecycleOption(
  decl: Pick<LifecycleDeclaration, "options"> | null | undefined,
  key: string | null | undefined
): LifecycleOption | undefined {
  if (!decl || key == null) return undefined;
  return decl.options.find((o) => o.key === key);
}

/**
 * What a transition is ABOUT. An entity (a kind's lifecycle, or a role's on
 * its facet) moves through the `moveStatus` door; a goal (`project_tracks`)
 * through its own compare-and-set; a focus session through `setSessionStatus`;
 * a playbook run through `setRunStatus`; a proposal through
 * `transitionProposal`; an owed slot (a session's declared output, whose
 * status is DERIVED, `slotStatusOf`) through the slot doors, which owe a move
 * when its derived status changes; a link (`links.state`, the types
 * reactions use) through the link door's release, a compare-and-set
 * (`releaseLinks`). All seven write the SAME shape below, through the same
 * outbox.
 */
export const TRANSITION_SUBJECT_TYPES = [
  "entity",
  "track",
  "focus_session",
  "playbook_run",
  "proposal",
  "slot",
  "link",
] as const;
export type TransitionSubjectType = (typeof TRANSITION_SUBJECT_TYPES)[number];

/**
 * WHY a move happened when another move caused it: the reaction that fired, the
 * transition that fired it, the chain it belongs to and how deep in that chain
 * it is. Absent on a move nobody's move caused. It says why, never whether: the
 * reactions guards read its chain and depth, the history shows it, and it is
 * never part of what makes a move a move.
 *
 * THE ONE CAUSE RECORD (reactions plan R1): an automation's hop is the same
 * record, `by: "automation"`. On the wire it still travels under its older
 * names (`automationContext`, {@link AutomationChainCause}), read as this
 * record through {@link causeOfAutomationChain}. The chain is capped by
 * `MAX_AUTOMATION_CHAIN_DEPTH` (`@synap-core/types/automations`).
 */
export interface TransitionCause {
  /**
   * Which engine fired the move. Absent means `"reaction"`: every cause
   * stored before R1 was a reaction's. Only a reaction's cause names a rule
   * the reactions guards look up (`causedBy`, `not_chained`).
   */
  by?: "reaction" | "automation" | "wait";
  /** The reaction that fired (`by` reaction). */
  reactionId?: string;
  /** The automation that fired (`by: "automation"`). */
  automationId?: string;
  /** The Wait that fired (`by: "wait"`, Waits plan W1): one row of `waits`. */
  waitId?: string;
  /** What fired it: a move's transition, or the automation run that wrote. */
  transitionId: string;
  /** The chain's first link: the first move's transition, or the root run. */
  chainId: string;
  /** How many links deep: 1 for the first caused move. */
  depth: number;
  /**
   * The automations already in this chain, the self-cycle list: an automation
   * named here never fires again in the same chain. Automation hops only.
   */
  seenAutomationIds?: string[];
  /**
   * The chain began at, or passed through, a source that proved only a
   * shared secret (an inbound delivery, an `asserted` fact). Set once and
   * carried on every later hop, so a fact an automation records further down
   * the chain is `asserted` too, whoever owns that automation: a hop that is
   * not itself an observation cannot launder it.
   */
  unverified?: true;
}

/** Whether a reaction fired this move (an absent `by` is a reaction's). */
export function isReactionCause(cause: TransitionCause): boolean {
  return (cause.by ?? "reaction") === "reaction";
}

/**
 * The cause record as an automation's hop carries it on the wire
 * (`automationContext` on an emit, an execution job, a playbook run, and
 * `automationChainContext` in a session's metadata), kept so payloads already
 * queued or stored still read. The only type that declares `chainDepth`
 * (tripwire `one-cause-shape`). Removed in R2, once queued jobs drain and
 * `automationChainContext` is rewritten.
 */
export interface AutomationChainCause {
  /** The run that wrote (`TransitionCause.transitionId`). */
  automationRunId: string;
  /** The automation that run belongs to (`TransitionCause.automationId`). */
  automationId: string;
  /** How many automation hops deep (`TransitionCause.depth`). */
  chainDepth: number;
  /** The run that began the chain (`TransitionCause.chainId`). */
  rootRunId?: TransitionCause["chainId"];
  /** The self-cycle list (`TransitionCause.seenAutomationIds`). */
  chainAutomationIds?: string[];
  /** The chain passed through an unverified source (`TransitionCause.unverified`). */
  unverified?: true;
}

/**
 * An automation's hop with every field a run reads set, the unverified mark
 * excepted: it is present only on a chain that passed through an unverified
 * source. What `Required<AutomationChainCause>` was before the mark existed.
 */
export type AutomationChainHop = Required<
  Omit<AutomationChainCause, "unverified">
> &
  Pick<AutomationChainCause, "unverified">;

/**
 * Read an automation's hop as THE cause record. A hop with no root run is
 * its own chain's root; one with no list has seen no automation yet.
 */
export function causeOfAutomationChain(
  hop: AutomationChainCause
): TransitionCause {
  return {
    by: "automation",
    automationId: hop.automationId,
    transitionId: hop.automationRunId,
    chainId: hop.rootRunId ?? hop.automationRunId,
    depth: hop.chainDepth,
    seenAutomationIds: hop.chainAutomationIds ?? [],
    ...(hop.unverified ? { unverified: true as const } : {}),
  };
}

/**
 * An automation's hop under its wire names, from THE cause record: the
 * inverse of {@link causeOfAutomationChain}, for the code inside a run that
 * still reads its chain under those names. `null` for a cause that is not an
 * automation's (a reaction's names no run).
 */
export function automationChainOfCause(
  cause: TransitionCause
): AutomationChainHop | null {
  if (cause.by !== "automation" || !cause.automationId) return null;
  return {
    automationRunId: cause.transitionId,
    automationId: cause.automationId,
    chainDepth: cause.depth,
    rootRunId: cause.chainId,
    chainAutomationIds: cause.seenAutomationIds ?? [],
    ...(cause.unverified ? { unverified: true as const } : {}),
  };
}

/**
 * THE chain a payload carries (reactions plan R2): its `cause`, else, for one
 * release, the older wire form `automationContext` that jobs queued before R2
 * still hold. `null` = nothing caused it (a person's or an agent's own act).
 * Every reader of a queued chain goes through this, so removing the old form
 * is one deletion here.
 */
export function chainCauseOf(
  payload:
    | {
        cause?: TransitionCause | null;
        automationContext?: AutomationChainCause | null;
      }
    | null
    | undefined
): TransitionCause | null {
  if (payload?.cause) return payload.cause;
  return payload?.automationContext
    ? causeOfAutomationChain(payload.automationContext)
    : null;
}

/**
 * ONE TRANSITION SHAPE (status-flow plan W1): what every status move carries,
 * whatever moved. Emitted as `<subjectType>.transition.completed`
 * (`entity.transition.completed`, `track.…`, `focus_session.…`).
 */
export interface TransitionBase {
  transitionId: string;
  subjectType: TransitionSubjectType;
  subjectId: string;
  /** The status property (`status` for a goal or a session). */
  property: string;
  from: string | null;
  to: string;
  fromCategory: LifecycleCategory | null;
  category: LifecycleCategory;
  /** How the move was governed and compare-and-set (who wins a race). */
  actorKind: "human" | "agent" | "system";
  /**
   * Who made it, for attribution: `actorKind`, except a move made with an
   * APP's key (`grants.client_id`, the same attribution `events.app_id`
   * carries, 0310) is the app's: the CRM app moving a deal is neither the
   * person who connected it nor an agent.
   */
  actorClass: TransitionActorClass;
  /** The app's `public_id` when `actorClass` is `app`, else null. */
  appId: string | null;
  /** The person the move is attributed to (the owner of an agent's move). */
  userId: string;
  agentUserId: string | null;
  sessionId: string | null;
  reason: string | null;
  /** A person moved it from a value they had not seen ("moved meanwhile"). */
  staleExpected: boolean;
  proposalId: string | null;
  /**
   * The person whose approval of a proposal applied this move (the
   * proposal's `reviewedBy`); absent when no one approved it. What the move
   * sets off acts as them (founder, 17 Nov 2026: the approver acts), while
   * `agentUserId` keeps the agent that proposed it.
   */
  approvedBy?: string | null;
  /** The lens the move happened in. */
  workspaceId: string | null;
  /**
   * When it happened (ISO): now, or up to 30 days back when the mover says so
   * (`resolveOccurredAt`). Time in a status is measured from here.
   */
  occurredAt: string;
  /** When it was recorded (ISO), stamped at the move, never at delivery. */
  recordedAt: string;
  /** `occurredAt` was given and lies before `recordedAt`. */
  backdated: boolean;
  /**
   * What a move into a paused status waits on (`./hold.ts`); null for any
   * other move. The transition log is the hold's only store.
   */
  hold: RecordedHold | null;
  /**
   * The wait the target step declares (`LifecycleOption.waits`), stamped by
   * the mover; absent when the step declares none (and on goal and session
   * moves, whose statuses declare no waits).
   */
  wait?: TransitionWait;
  /** The move that caused this one; absent otherwise. */
  cause?: TransitionCause;
}

/** Who made a move, for attribution (`TransitionBase.actorClass`). */
export type TransitionActorClass = "human" | "agent" | "app" | "system";

/**
 * The payload of `entity.transition.completed` — the ONE event every entity
 * status move emits (the `moveStatus` door). `role` is the role-profile slug
 * when the status is a role's (stored on the facet), null for the kind's own
 * lifecycle. `subjectId` is the entity.
 */
export interface LifecycleTransitionPayload extends TransitionBase {
  subjectType: "entity";
  entityId: string;
  profileSlug: string | null;
  role: string | null;
  facetId: string | null;
}

/**
 * The payload of `track.transition.completed` / `focus_session.transition.
 * completed`: a goal's or a session's status moved. `subjectId` is the goal or
 * the session; `projectId` / `trackId` say where it sits (a goal's `trackId`
 * is itself).
 */
export interface WorkUnitTransitionPayload extends TransitionBase {
  subjectType: "track" | "focus_session";
  projectId: string | null;
  trackId: string | null;
}

/**
 * The payload of `playbook_run.transition.completed`: a run's status moved
 * (`setRunStatus`). `subjectId` is the run; `sessionId` the session it drives
 * (null once that session is gone); `stopReason` why a run that stopped
 * early stopped (`budget`, `stages_left`), so a reaction or a breaker can
 * filter on it.
 */
export interface RunTransitionPayload extends TransitionBase {
  subjectType: "playbook_run";
  playbookId: string;
  projectId: string | null;
  trackId: string | null;
  stopReason: string | null;
}

/**
 * The document section a `document/*` proposal addresses: the document it
 * patches and the section ids its ops name (empty when the ops name none).
 */
export interface ProposalSectionRef {
  documentId: string;
  sectionIds: string[];
}

/**
 * The payload of `proposal.transition.completed`: a proposal's status moved
 * (`transitionProposal`). `subjectId` is the proposal; `proposalId` is the
 * same id. `section` is set for a `document/*` proposal (a proposed section
 * joins the door as its proposal).
 */
export interface ProposalTransitionPayload extends TransitionBase {
  subjectType: "proposal";
  proposalType: string;
  targetType: string;
  targetId: string;
  section: ProposalSectionRef | null;
}

/**
 * The payload of `slot.transition.completed`: an owed slot's DERIVED status
 * moved (`slotStatusOf`). `subjectId` is `<session id>/<slot key>`;
 * `sessionId` the session that declares it.
 */
export interface SlotTransitionPayload extends TransitionBase {
  subjectType: "slot";
  slotKey: string;
  projectId: string | null;
  trackId: string | null;
}

/**
 * The payload of `link.transition.completed`: a link's state moved (the link
 * door's release or void, links plan L3). `subjectId` is the `links` row;
 * `property` is `state`; the edge is named so a reaction can filter on it
 * without reading the row. Only the types reactions use transition
 * (`TRANSITIONING_LINK_TYPES`, `@synap-core/types/units`).
 */
export interface LinkTransitionPayload extends TransitionBase {
  subjectType: "link";
  linkType: string;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  /** The link that replaces it, when one does. */
  replacedBy: string | null;
}

/** Any transition, discriminated on `subjectType`. */
export type AnyTransitionPayload =
  | LifecycleTransitionPayload
  | WorkUnitTransitionPayload
  | RunTransitionPayload
  | ProposalTransitionPayload
  | SlotTransitionPayload
  | LinkTransitionPayload;

export {
  HOLD_DEV_MOVES_HELP,
  HOLD_AI_MOVES,
  HOLD_DEV_TO,
  HOLD_ON,
  HOLD_REQUIRED_MESSAGE,
  HOLD_UNSPECIFIED_BY_AGENT_MESSAGE,
  HOLD_WAIT_MOVES_HELP,
  HOLD_WAIT_NOT_YOURS_MESSAGE,
  HOLD_WAIT_SLOT_MAX,
  HOLD_WAKE_HELP,
  HOLD_WAKE_NOT_A_SESSION_MESSAGE,
  MOVE_FACTS_IGNORED_NOTICE,
  OCCURRED_AT_NOT_A_MOVE_MESSAGE,
  moveFactsWithoutMoveMessage,
  HOLD_NOT_A_PAUSE_MESSAGE,
  HOLD_REVIEW_DAYS,
  OCCURRED_AT_MAX_PAST_DAYS,
  UNSPECIFIED_HOLD,
  decideMoveHold,
  holdProblem,
  holdResumesAt,
  holdDevMovesRef,
  holdDevRefLabel,
  untilFactLabel,
  holdWokenBy,
  parseHoldDevRef,
  parseHoldMovesRef,
  parseHoldWaitRef,
  holdWaitMovesRef,
  holdWaitSlotMatches,
  recordHold,
  resolveOccurredAt,
  type Hold,
  type HoldDevRef,
  type HoldOn,
  type HoldReviewBase,
  type HoldUntil,
  type HoldWaitRef,
  type MoveHoldDecision,
  type RecordedHold,
} from "./hold.js";

export {
  STATUS_SIGNALS,
  DATE_APPROACHING_DAYS,
  dateDueAt,
  dateSignalOf,
  isStatusSignal,
  type StatusSignal,
} from "./signal.js";

export {
  STEP_POSITIONS,
  stepTone,
  stepsFromLifecycle,
  stepsFromTrackStages,
  trackStageStepTone,
  currentStep,
  nextMainPathStep,
  offPathChoices,
  type StepPosition,
  type StepMark,
  type StepChoice,
} from "./steps.js";

export {
  moveOutcomeOfResult,
  moveOutcomeOfError,
  moveOutcomeMessage,
  moveRequest,
  undoMoveOf,
  type MoveStatusOutcome,
  type MoveStatusSubject,
  type MoveStatusArgs,
  type MoveStatusRequest,
} from "./move.js";

export {
  kindCurrentStatus,
  thingStatusStrips,
  type ThingLifecycle,
  type ThingLifecycleRead,
  type ThingStatusRole,
  type ThingStatusStrip,
} from "./thing.js";

export {
  FORWARD_REFUSALS,
  decideForwardMove,
  movePathOf,
  planPathApproval,
  mergeMovePath,
  type ForwardRefusal,
  type ForwardMoveDecision,
} from "./forward.js";
