/**
 * REACTIONS — "when X moves, move Y": the ONE registry of the rules the
 * `reactions` reactor applies, and the pure guards it decides with. The person
 * calls them "Rules" (decision D8); "reaction" is an internal word.
 *
 * A reaction is WHEN (a subject type, statuses or categories it lands on) →
 * VIA (one existing link from what moved to what it moves) → DO (one effect,
 * applied through the TARGET's own door, as the `system`, with a `cause`).
 *
 * WHO DECLARES THEM. Built-in reactions are declared in code below
 * (`BUILT_IN_REACTIONS`: the pod defaults 3 and 4). Declarations compiled
 * elsewhere (a relation's roll-up, api `relation-reactions.ts`) join the SAME
 * list through {@link registerReactionSource}; the person's pause of any of
 * them through {@link registerReactionStateSource}. Nothing else holds rules:
 * there is no reactions table (a rules table was rejected, api
 * `services/rules/index.ts`).
 *
 * THE GUARDS ({@link decideDispatch}, pure, shared with the automation
 * matcher since R2), from the prior art:
 *   - chaining is off by default: a move a reaction made fires further
 *     reactions only when THAT reaction declares `chains: true` (Jira's
 *     opt-in), and never deeper than {@link MAX_REACTION_DEPTH} (the depth
 *     rides `cause.depth`, so the stop is attributable). The chain is ONE
 *     across both engines: an automation's move carries its cause, and a
 *     reaction's move reaches the matcher with its own, so a loop through
 *     reactions and automations stops at the same cap;
 *   - one fixed order per move (`order`, then `id`);
 *   - two reactions writing the same target with DIFFERENT values is a
 *     conflict: logged, nothing applied to that target (DMN UNIQUE);
 *   - a reaction's move into done or lost is a PROPOSAL unless the reaction
 *     opts out (`terminal: "apply"`, decision D3);
 *   - a person's move always wins: the effect's write is a compare-and-set
 *     from the status the plan read, and a conflict is a logged skip (D6),
 *     decided by the worker (`workers/reactions.ts`), not here;
 *   - every skip is logged with its reason (`recordReactionOutcomes`).
 */
import {
  isReactionCause,
  type AnyTransitionPayload,
  type LifecycleCategory,
  type ProposalTransitionPayload,
  type TransitionCause,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import { PROPOSAL_STATUS_DECLARATION } from "@synap-core/types/units";
import { MAX_AUTOMATION_CHAIN_DEPTH } from "@synap-core/types/automations";
import { sessionStatusesIn } from "@synap-core/types/focus-sessions";
import { REPEAT_PROPERTY } from "@synap-core/types/repeat";
import {
  OperationalEventTypes,
  type EventDefinition,
} from "@synap/events/event-types";

/**
 * How many moves deep a chain of reactions may go (Jira caps at 10; D7 keeps
 * it short): THE chain-depth cap, the same one the automation matcher stops
 * at (`MAX_AUTOMATION_CHAIN_DEPTH`, reactions plan R1).
 */
export const MAX_REACTION_DEPTH = MAX_AUTOMATION_CHAIN_DEPTH;

/** WHEN: the move a reaction listens to. Empty `to` and `category` = any move. */
export interface ReactionMoveWhen {
  /** A move (the default: absent means a move). */
  on?: "move";
  subjectType: TransitionSubjectType;
  /** The move lands on one of these statuses. */
  to?: readonly string[];
  /** …or in one of these categories. */
  category?: readonly LifecycleCategory[];
  /**
   * Things only: the move is of one of these kinds' OWN lifecycle (a kind's
   * slug; a role's move, on its facet, is not the kind's). Absent: any.
   */
  profileSlug?: readonly string[];
  /**
   * Things only: the kind's OWN lifecycle, whatever the kind (a role's move,
   * on its facet, is not the thing's). `profileSlug` implies it.
   */
  ownLifecycle?: true;
  /**
   * The move does NOT start in one of these categories: a close is a move
   * INTO done or lost from an open one, never between two closed options.
   */
  notFromCategory?: readonly LifecycleCategory[];
  /**
   * Things only: the rule is about a thing that CARRIES this property (a
   * `repeat`). NOT a move filter: a move's payload holds no properties, so
   * the matcher cannot read it; the effect's plan reads it on the row, and a
   * reader that holds the row (the status panel) lists the rule only on a
   * thing that carries it.
   */
  carries?: string;
}

/**
 * WHEN (R4): a DURABLE FACT a reaction listens to: an event owed through the
 * event outbox and delivered in full (`oweEvent`, `delivery: "full"`), by
 * its catalog type (`<subjectType>.<action>.completed`). Only a type the
 * catalog marks a `fact` that reaches the `fan-out` is ever matched
 * ({@link isReactableFactType}); a logged-only type, a projection signal or
 * an uncatalogued string matches nothing.
 *
 * Its rule's effect acts on the fact's subject (`via: subject`) and must be
 * an explicit-target act or move that does not read a move's statuses (the
 * effects with `planFact`): a fact has no `from` or `to`.
 *
 * Not here, on purpose: the watcher's hourly signals and "a date is reached"
 * (the time plan replaces the watcher's dates with owner-zone date Waits, so
 * date triggers come as Waits).
 */
export interface ReactionFactWhen {
  on: "fact";
  /** The catalog types it listens to (`proposal.created.completed`). */
  type: readonly string[];
}

/** WHEN: a move (the default) or a durable fact (R4). */
export type ReactionWhen = ReactionMoveWhen | ReactionFactWhen;

/** Does this rule listen to a durable fact (R4)? Pure. */
export function isFactWhen(w: ReactionWhen): w is ReactionFactWhen {
  return w.on === "fact";
}

/**
 * A durable fact as a rule reads it (R4): the `events` row the outbox
 * delivered, with the chain its outbox row recorded. `transitionId` is the
 * fact's id (the events row's): it stands where a move's transition id
 * stands, as "what fired it" (the cause's link, the log's source), as a born
 * receipt's own id does.
 */
export interface ReactionFact {
  kind: "fact";
  transitionId: string;
  /** Its catalog type. */
  type: string;
  subjectType: string;
  subjectId: string;
  userId: string;
  workspaceId: string | null;
  sessionId: string | null;
  agentUserId: string | null;
  /** When it happened (the events row's timestamp, when it was owed). */
  occurredAt: string;
  cause?: TransitionCause;
  data: Record<string, unknown>;
}

/** What fired a rule: a move, or a durable fact (R4). */
export type ReactionTrigger = AnyTransitionPayload | ReactionFact;

/**
 * The fact types a rule may listen to: catalog entries that are a `fact`
 * (never a projection signal) and reach the `fan-out` (a logged-only type
 * reaches no reactor). Derived from the catalog, never listed.
 */
const REACTABLE_FACT_TYPES: ReadonlySet<string> = new Set(
  // The fields it reads only: a cast to the whole EventDefinition makes the
  // checker compare every entry's zod payload schema.
  Object.values(
    OperationalEventTypes as Record<
      string,
      Pick<EventDefinition, "type" | "class" | "reach">
    >
  )
    .filter((e) => e.class === "fact" && e.reach === "fan-out")
    .map((e) => e.type)
);

/** May a rule listen to this fact type (R4)? Pure. */
export function isReactableFactType(type: string): boolean {
  return REACTABLE_FACT_TYPES.has(type);
}

/** Is this trigger a durable fact? Pure. */
export function isReactionFact(t: ReactionTrigger): t is ReactionFact {
  return (t as { kind?: unknown }).kind === "fact";
}

/**
 * VIA: the ONE existing link a reaction walks from what moved to what it
 * moves. A closed union: a declaration names a link, never an expression.
 * The relation arm carries the roll-ups a link declares.
 */
export type ReactionVia =
  /**
   * The thing that moved IS the target: the effect acts on it (resumes it,
   * notifies its owner, starts a run about it). The explicit-target effects
   * (R3: `notify`, `resume`, `close_ask`, `run_flow`, `start_playbook`)
   * resolve their target this way; a Wait names its own (`then.target`).
   */
  | { link: "subject" }
  /** An approved proposal → every outcome (slot) whose own `ref` names its target. */
  | { link: "outcome_ref" }
  /** A run → the session it drives. */
  | { link: "run_session" }
  /** A slot → the stage of its session that declares it, and that session's subject. */
  | { link: "slot_stage" }
  /**
   * A session → the ONE output of its parent it was spawned FOR (a lane,
   * work model W7: `spawned_from` with `forOutput`, recorded only when the
   * spawner may write the parent). The `roll_up` effect meets that output
   * when the lane closed done with its own output of the same key
   * delivered (api `focus-sessions/lane-rollup.ts`).
   */
  | { link: "spawned_for" }
  /**
   * A thing → the thing(s) a declared relation links it to (a
   * relation's `reactions`, `@synap-core/types/relations`). `parent` names
   * the end that moves: `target` for `part_of` (child → parent), `source`
   * for `parent_of`. The profile ids pin the declaring pair.
   */
  | {
      link: "relation";
      relation: string;
      parent: "target" | "source";
      relationDefId: string;
      sourceProfileId: string;
      targetProfileId: string;
    };

/** DO: the one effect, applied through the target's own door. Closed. */
export type ReactionDo =
  /** Meet the outcome (the done door, `satisfy-expected-output.ts`). */
  | { effect: "meet_outcomes" }
  /** Pause the session with a hold on the person (`setSessionStatus`). */
  | { effect: "pause_session" }
  /** Move the subject to the stage's `onApproved` (the status door, `moveStatus`). */
  | { effect: "reach_stage_status" }
  /** Advance the session to its next stage (the one advance door, W6). */
  | { effect: "advance_stage" }
  /**
   * Roll the parent up. Along a declared relation (decision D5): when every
   * non-lost part is done and at least one is, the parent moves to `to`,
   * else to its next status (`moveStatus`, the thing's own door). Along
   * `spawned_for` (a lane, R5b): the parent's output the lane was spawned
   * for is met by the lane's delivery (`satisfyStageSlotsFromChild`, the
   * done door of a child's delivery); `to` is not read.
   */
  | { effect: "roll_up"; to?: string }
  // ── The explicit-target effects (R3): each acts on ONE target its via
  // names, through the target's own door, and is shared with the Waits that
  // name the same effect (`then.kind`).
  /**
   * Tell the target's owner (the one notification door,
   * `NotificationService.create`). `notification` names a registry type
   * whose notice the api builds from the target's rows (`registerReactionNotice`),
   * never from the move's payload. It moves nothing.
   */
  | { effect: "notify"; notification: string }
  /** Resume the target's pause through its own door (`resumeHeldThing`). */
  | { effect: "resume" }
  /**
   * Close the target question (a slot): retired `resolved`, with the move as
   * its receipt, through the one slot door (`close-ask.ts`). No answer is
   * written.
   */
  | { effect: "close_ask" }
  /**
   * Run this automation's steps about the target, through the one starter
   * (`fireAutomationRun`): the matcher's claim, daily cap and caused-runs
   * guard apply. It moves nothing itself.
   */
  | { effect: "run_flow"; automationId: string }
  /**
   * Start this playbook on the target thing through the one run door
   * (`runPlaybook`), at most one live run per thing. It moves nothing itself.
   */
  | { effect: "start_playbook"; playbookId: string }
  /**
   * Make the target's next occurrence: a repeating thing (its `repeat`
   * property) closed gets its ONE next item through THE next-item door
   * (`createNextOccurrence`, @synap/database), whose unique index (0523)
   * lets exactly one exist. It moves nothing itself.
   */
  | { effect: "create_next_occurrence" }
  // ── The questions (R5c): one registry keyed on the question KIND (api
  // `answer-router.ts`) asks and routes. Both are acts: each moves nothing
  // itself, the question kind's own doors do.
  /**
   * Ask the target's owner the question of this kind about the target
   * (`askQuestion`): the kind decides, from the target's rows, whether
   * there is anything to ask now, and asks through its own ask door.
   */
  | { effect: "ask"; question: string }
  /**
   * The person answered a question (a `slot_answered` fact): the answer
   * goes to the code of its question KIND (`routeAnswer`), which acts on it
   * through its own doors. One router for every kind; a slot no kind
   * recognizes routes nowhere.
   */
  | { effect: "route_answer" }
  /**
   * The target ask (a slot), or the session holding it, is over: the asks
   * other sessions merged into it are settled by the same answer, or one of
   * them becomes the card (api `focus-sessions/merged-asks.ts`). An act: the
   * asks' own doors move them.
   */
  | { effect: "settle_merged_asks" };

export type ReactionEffectKey = ReactionDo["effect"];

export interface ReactionDeclaration {
  /** Stable: the dedupe key, the log's subject and the cause's `reactionId`. */
  id: string;
  /** Plain words, as the person's Rules list shows it. */
  title: string;
  when: ReactionWhen;
  via: ReactionVia;
  do: ReactionDo;
  /** Lower runs first; ties by `id`. */
  order: number;
  /** A move this reaction makes may fire further reactions (off by default). */
  chains?: boolean;
  /**
   * This rule also hears a move that ANOTHER rule made without `chains`
   * (a stage's approved work moving its thing to done, a roll-up closing a
   * parent). Honoured for its ACTS only (`PlannedWrite.kind: "act"`): an act
   * moves no status, so it cannot extend a chain of moves; a move it plans is
   * still skipped `not_chained`, and the depth cap applies to both.
   */
  hearsUnchained?: true;
  /**
   * `false`: NOT under the chain-depth cap ({@link MAX_REACTION_DEPTH}). Only
   * for the system finishing a structure something DECLARED (a playbook's
   * lanes), never for a rule reacting: the cap stops rules from looping, and
   * such a rule's loop must be bounded by the structure itself. The same
   * exemption as the stage-child settle (#2004, `moves: false`).
   */
  underChainGuard?: false;
  /**
   * D3: a move into done or lost is PROPOSED unless this says `apply`. The
   * reason it is safe to apply goes in `terminalWhy`.
   */
  terminal?: "propose" | "apply";
  terminalWhy?: string;
  /** Where it was declared. */
  source: "built_in" | "declared";
  /** Built-in rules are on unless their owner paused them. */
  enabled: boolean;
  /**
   * Core plumbing: the rule cannot be paused. Pausing it would not stop a
   * feature, it would make a door silently do nothing (an answer recorded and
   * never acted on, a stuck run nobody is asked about). `why` is the
   * refusal's reason, as the person reads it; the rule is read on whatever
   * its row says ({@link listReactions}).
   */
  alwaysOn?: { why: string };
  /**
   * A declared rule: who declared it, in the person's words (the relation and
   * the kinds at its two ends), for the Rules list. Absent on a built-in.
   */
  declaredOn?: {
    kind: "relation";
    relation: string;
    relationName: string;
    source: { profileId: string; slug: string; name: string };
    target: { profileId: string; slug: string; name: string };
    workspaceId: string | null;
    /** The person who declared it (the relation's author). */
    userId: string | null;
  };
}

/**
 * A session that ENDED while its work stood: every done or lost status but
 * `cancelled` (cancelling ends the obligation, so it is never news).
 */
const ENDED_NOT_CANCELLED = sessionStatusesIn(["done", "lost"]).filter(
  (s) => s !== "cancelled"
);

const SETTLE_MERGED_ALWAYS_ON =
  "Sessions that ask for the same thing share one card: paused, the others would wait on an answer that never reaches them.";

/**
 * The pod's built-in rules: defaults 3 (an outcome is met wherever it was
 * filed) and 4 (a run that stops early goes to Needs you), and the reactors
 * converted into rules (R5). A thing's roll-up (default 1) is declared on a
 * relation; a lane's roll-up into its parent session is built in (R5b).
 */
export const BUILT_IN_REACTIONS: readonly ReactionDeclaration[] = [
  {
    id: "builtin:outcome-met-where-filed",
    title: "An outcome is met wherever it was filed",
    when: { subjectType: "proposal", to: ["approved", "auto_approved"] },
    via: { link: "outcome_ref" },
    do: { effect: "meet_outcomes" },
    order: 10,
    // An outcome it meets may complete a stage's work: that slot's move must
    // reach the stage's status (`builtin:approved-output-reaches-status`,
    // decision D2; review 6bf3101d M2b). Its moves are slots only, so the
    // only rule they fire is that one.
    chains: true,
    terminal: "apply",
    terminalWhy:
      "The approval is already the person's decision: meeting the outcome it delivers asks nothing new.",
    source: "built_in",
    enabled: true,
  },
  {
    id: "builtin:stopped-run-needs-you",
    title: "A run that stops early goes to Needs you",
    when: { subjectType: "playbook_run", to: ["waiting_on_you"] },
    via: { link: "run_session" },
    do: { effect: "pause_session" },
    order: 20,
    source: "built_in",
    enabled: true,
  },
  {
    // R5c: was the `run-blocked-ask` reactor on the run's move. The run
    // reaper moves a run nobody claimed to `blocked`; the question kind
    // re-reads the run (still blocked, no card of its automation open) and
    // asks through the one run ask door, keyed so a redelivery asks once.
    id: "builtin:blocked-run-asks-you",
    title: "A run nobody started asks you who should run it",
    when: { subjectType: "playbook_run", to: ["blocked"] },
    via: { link: "subject" },
    do: { effect: "ask", question: "run_blocked" },
    order: 25,
    // The reactor it replaces heard every move to blocked: an act, it
    // moves no status.
    hearsUnchained: true,
    source: "built_in",
    enabled: true,
    alwaysOn: {
      why: "It is how a run nobody started reaches you: paused, such a run would sit blocked with no one asked about it.",
    },
  },
  {
    // Decision D2, approval signal 1: a stage's `onApproved` is reached when
    // its declared outputs are all delivered — whichever door delivered the
    // last one (an approval, an attestation, an answer, evidence, a merge, a
    // child run, default 3 meeting it by its ref).
    id: "builtin:approved-output-reaches-status",
    title: "A stage's approved work moves its thing to the stage's result",
    when: { subjectType: "slot", category: ["done"] },
    via: { link: "slot_stage" },
    do: { effect: "reach_stage_status" },
    order: 30,
    source: "built_in",
    enabled: true,
  },
  {
    // W6 (decision D5 a): a step advances by itself once every required
    // outcome of the stage the session stands on is met. A grade is not a
    // move: the grade doors fire this same rule as a fact
    // (`advance-if-stage-met.ts`). Never into a stage a person gates, never
    // out of one waiting for a named approval. After the reach above, so a
    // stage's approved status lands before the next stage's.
    id: "builtin:stage-met-advances",
    title: "A step whose work is all met moves on to the next step",
    when: { subjectType: "slot", category: ["done"] },
    via: { link: "slot_stage" },
    do: { effect: "advance_stage" },
    order: 40,
    // The subject move the advance makes may fire the rules on that thing
    // (a roll-up), as a person's advance does; MAX_REACTION_DEPTH bounds it.
    chains: true,
    source: "built_in",
    enabled: true,
  },
  {
    // R5d: was the `session-criteria-unmet-notify` reactor on the close
    // door's event. The notice re-derives the verdict from the session's
    // rows (api `session-criteria-unmet-notice.ts`) and says nothing when
    // every required criterion is met; `cancelled` is not in WHEN on
    // purpose (cancelling ends the obligation).
    id: "builtin:ended-with-criteria-unmet-told",
    title: "A session that ends with required criteria unmet tells you",
    when: { subjectType: "focus_session", to: ENDED_NOT_CANCELLED },
    via: { link: "subject" },
    do: { effect: "notify", notification: "session.closed.criteria_unmet" },
    order: 50,
    source: "built_in",
    enabled: true,
  },
  {
    // Recurring items, the close half: was the `repeat-next` reactor on the
    // status door's event. The effect reads the thing again (it must still
    // carry a `repeat` and stand closed) and the door makes at most one next
    // item, so a redelivered move answers `exists`. The past-due half stays
    // the hourly sweep (`workers/repeat-next.ts`).
    id: "builtin:closed-repeat-makes-next",
    title: "A repeating item that is closed makes its next one",
    when: {
      subjectType: "entity",
      category: ["done", "lost"],
      ownLifecycle: true,
      notFromCategory: ["done", "lost"],
      // The effect re-reads it (`create-next-occurrence-effect.ts`).
      carries: REPEAT_PROPERTY,
    },
    via: { link: "subject" },
    do: { effect: "create_next_occurrence" },
    order: 60,
    // The reactor it replaces heard every close, whoever made it: a stage's
    // approved work or a roll-up closing a repeating thing must still make
    // its next one. Safe: the effect is an act and moves no status.
    hearsUnchained: true,
    source: "built_in",
    enabled: true,
  },
  {
    // R5b: was the `lane-rollup` reactor on the close door's event. A lane
    // closed done meets the ONE parent output it was spawned for; the
    // effect re-reads both sessions (the lane's `closedAs` from its row,
    // the parent's slot still open), and the done door is a compare-and-set.
    id: "builtin:lane-delivers-to-parent",
    title: "A lane that delivers its output meets its parent's",
    when: { subjectType: "focus_session", to: sessionStatusesIn(["done"]) },
    via: { link: "spawned_for" },
    do: { effect: "roll_up" },
    order: 70,
    // NOT under the chain-depth cap (lead decision on #2025, the same as the
    // stage-child settle on #2004). The cap stops a RULE's reactions from
    // looping; this roll-up is the system finishing a structure the playbook
    // declared (its lanes, each spawned for one parent output). Under the
    // cap, a lane whose close came deep in a causal chain would never meet
    // its parent's output: the parent stuck, which the `lane-rollup` reactor
    // it replaces never did. Bounded without it: each roll-up goes one step
    // up the finite spawned-for tree, and a lane closes done once. (The
    // parent's own next moves stay under the cap: what its met output fires
    // past it is skipped `chain_depth`, said in the log.)
    underChainGuard: false,
    // The met output may complete the parent's step: its move must reach
    // the step rules (`builtin:approved-output-reaches-status`,
    // `builtin:stage-met-advances`), as the reactor's uncaused move did.
    chains: true,
    terminal: "apply",
    terminalWhy:
      "The parent named this output for this lane when it started it: the lane's delivery is the evidence, as a step's child run's is.",
    source: "built_in",
    enabled: true,
  },
  {
    // R5c: was four reactors on the answer's event, each matching a slot
    // kind or a label (`run-blocked-answer`, `agent-choice-redispatch`,
    // `agent-template-answer`, `pod-care-answer`). One router: the answered
    // slot's question KIND picks the code that asked it.
    id: "builtin:answer-reaches-its-question",
    title: "Your answer reaches what asked the question",
    when: {
      on: "fact",
      type: [OperationalEventTypes.FOCUS_SESSION_SLOT_ANSWERED.type],
    },
    via: { link: "subject" },
    do: { effect: "route_answer" },
    order: 80,
    // The reactors it replaces heard every answer, whoever relayed it: an
    // act, it moves no status itself.
    hearsUnchained: true,
    source: "built_in",
    enabled: true,
    alwaysOn: {
      why: "It is how your answers reach what asked them: paused, every answer would be recorded and nothing would act on it.",
    },
  },
  {
    // S4: several sessions asked for one thing and share its card. Every way
    // an ask stops being the person's: answered, done, retired, handed back.
    id: "builtin:ended-ask-settles-merged",
    title: "Doing something once settles it for every session that asked",
    when: {
      subjectType: "slot",
      to: ["answered", "done", "retired", "pending"],
    },
    via: { link: "subject" },
    do: { effect: "settle_merged_asks" },
    order: 90,
    hearsUnchained: true,
    source: "built_in",
    enabled: true,
    alwaysOn: { why: SETTLE_MERGED_ALWAYS_ON },
  },
  {
    // …and the session holding the card ended with the ask still owed.
    id: "builtin:ended-session-frees-merged",
    title: "A session that ends hands its shared card to the next that asked",
    when: { subjectType: "focus_session", category: ["done", "lost"] },
    via: { link: "subject" },
    do: { effect: "settle_merged_asks" },
    order: 91,
    hearsUnchained: true,
    source: "built_in",
    enabled: true,
    alwaysOn: { why: SETTLE_MERGED_ALWAYS_ON },
  },
];

/** Pod rule: a run nobody started asks its person who should run it. */
export const BLOCKED_RUN_ASK_REACTION_ID = "builtin:blocked-run-asks-you";

/** Pod rule: a lane closed done meets the parent output it was spawned for. */
export const LANE_ROLLUP_REACTION_ID = "builtin:lane-delivers-to-parent";

/** Pod rule: an answer reaches the code of its question kind. */
export const ANSWER_ROUTER_REACTION_ID = "builtin:answer-reaches-its-question";

/** Pod rule: a repeating item that is closed makes its next one. */
export const REPEAT_NEXT_REACTION_ID = "builtin:closed-repeat-makes-next";

/** Pod rule: an ended session with required criteria unmet tells its owner. */
export const CRITERIA_UNMET_REACTION_ID =
  "builtin:ended-with-criteria-unmet-told";

/** Pod rules: what ends a shared ask settles or frees the ones merged into it. */
export const ENDED_ASK_REACTION_ID = "builtin:ended-ask-settles-merged";
export const ENDED_SESSION_MERGED_REACTION_ID =
  "builtin:ended-session-frees-merged";

/** A step's own advance is fired by a grade too (not a transition). */
export const STAGE_MET_REACTION_ID = "builtin:stage-met-advances";

/** A pull request merge is not a transition: default 3's other trigger. */
export const OUTCOME_MET_REACTION_ID = "builtin:outcome-met-where-filed";

// ── The registry: built-ins + what other declarers register ───────────────

/**
 * A source of compiled declarations (a relation's roll-ups). `subjectTypes` is what its declarations listen to, so the
 * reactor queues a job only for a move some rule can match.
 */
export interface ReactionSource {
  id: string;
  subjectTypes: readonly TransitionSubjectType[];
  /** The fact types its declarations listen to (R4), so the reactor queues a job only for those. */
  factTypes?: readonly string[];
  list(): Promise<readonly ReactionDeclaration[]>;
}

/** Who paused which rule (backed by the rule list's own pause, api). */
export type ReactionStateSource = () => Promise<ReadonlyMap<string, boolean>>;

const sources: ReactionSource[] = [];
let stateSource: ReactionStateSource | null = null;

/** Add a source of declarations to the ONE list (idempotent by `id`). */
export function registerReactionSource(source: ReactionSource): void {
  const at = sources.findIndex((s) => s.id === source.id);
  if (at >= 0) sources[at] = source;
  else sources.push(source);
}

/** Back the enabled flag (rule id → enabled) with the person's pause. */
export function registerReactionStateSource(fn: ReactionStateSource): void {
  stateSource = fn;
}

/** Tests only: forget what was registered. */
export function resetReactionRegistryForTests(): void {
  sources.length = 0;
  stateSource = null;
}

/** The subject types the DECLARED rules (registered sources) listen to. */
export function declaredSubjectTypes(): ReadonlySet<TransitionSubjectType> {
  return new Set(sources.flatMap((s) => s.subjectTypes));
}

/** The fact types some rule listens to: the built-ins' and every source's (R4). */
export function listenedFactTypes(): ReadonlySet<string> {
  return new Set([
    ...BUILT_IN_REACTIONS.flatMap((r) =>
      isFactWhen(r.when) ? r.when.type : []
    ),
    ...sources.flatMap((s) => s.factTypes ?? []),
  ]);
}

/**
 * THE ONE READ of every rule the reactor applies, in its fixed order:
 * built-in and declared, each with its enabled flag. The person's Rules list
 * renders this; the reactor decides from it.
 */
export async function listReactions(): Promise<ReactionDeclaration[]> {
  const declared = (await Promise.all(sources.map((s) => s.list()))).flat();
  const state = stateSource ? await stateSource() : new Map<string, boolean>();
  const seen = new Set<string>();
  const all: ReactionDeclaration[] = [];
  for (const r of [...BUILT_IN_REACTIONS, ...declared]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    // An always-on rule is on whatever its row says (a pause from before
    // it was marked, or written past the door's refusal).
    const enabled = r.alwaysOn ? true : (state.get(r.id) ?? r.enabled);
    all.push({ ...r, enabled });
  }
  return all.sort(byReactionOrder);
}

/**
 * Why this rule cannot be paused, or null when it can. THE one check the
 * pause door's refusal reads (`setReactionRuleOn`, api).
 */
export function reactionAlwaysOnWhy(id: string): string | null {
  return BUILT_IN_REACTIONS.find((r) => r.id === id)?.alwaysOn?.why ?? null;
}

/** Is this rule on (its owner did not pause it)? */
export async function isReactionEnabled(id: string): Promise<boolean> {
  const r = (await listReactions()).find((x) => x.id === id);
  return r?.enabled ?? false;
}

function byReactionOrder(
  a: Pick<ReactionDeclaration, "order" | "id">,
  b: Pick<ReactionDeclaration, "order" | "id">
): number {
  return a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Does this rule listen to this move? Pure. */
export function reactionMatches(
  r: Pick<ReactionDeclaration, "when">,
  t: Pick<AnyTransitionPayload, "subjectType" | "to" | "category"> & {
    profileSlug?: string | null;
    role?: string | null;
    fromCategory?: LifecycleCategory | null;
  }
): boolean {
  if (isFactWhen(r.when)) return false;
  const w = r.when;
  if (w.subjectType !== t.subjectType) return false;
  const kinds = w.profileSlug;
  if (kinds && kinds.length > 0) {
    // A kind's own lifecycle only: a role's move (its facet) is not the kind's.
    if (t.role || !t.profileSlug || !kinds.includes(t.profileSlug)) {
      return false;
    }
  }
  if (w.ownLifecycle && t.role) return false;
  if (t.fromCategory && w.notFromCategory?.includes(t.fromCategory)) {
    return false;
  }
  const byTo = w.to && w.to.length > 0;
  const byCategory = w.category && w.category.length > 0;
  if (!byTo && !byCategory) return true;
  return Boolean(
    (byTo && w.to!.includes(t.to)) ||
    (byCategory && w.category!.includes(t.category))
  );
}

/** Does this rule listen to this durable fact (R4)? Pure. */
export function factReactionMatches(
  r: Pick<ReactionDeclaration, "when">,
  f: Pick<ReactionFact, "type">
): boolean {
  return isFactWhen(r.when) && r.when.type.includes(f.type);
}

// ── The plan and the guards (pure) ────────────────────────────────────────

/** One write a reaction's effect would make, read BEFORE anything is written. */
export interface PlannedWrite {
  /** What it moves: the subject of the transition the write will owe. */
  target: { subjectType: TransitionSubjectType; subjectId: string };
  to: string;
  toCategory: LifecycleCategory;
  /** The status the plan read: the compare-and-set's `from`. */
  expectedFrom: string | null;
  /** The person the target belongs to (the log's owner). */
  ownerUserId: string;
  /**
   * `move` (the default): the target lands on `to`, a status, so two rules
   * writing it differently conflict and a move into done or lost is
   * proposed (D3). `act`: the write sends something (a notice, a run) and
   * moves no status; `to` names the act (`notify:<type>`, `run_flow:<id>`),
   * so the same act twice is one (`same_write`), two different acts on one
   * target both apply, and D3 never applies.
   */
  kind?: "move" | "act";
  /** The effect's own facts (the session, the slot, the hold). */
  detail: Record<string, unknown>;
  /**
   * The person's words for it: the target's own name (an outcome's label, a
   * session's title) and the sentence its log row says once it is applied.
   */
  say: { name: string; applied: string };
}

export type ReactionSkipCode =
  /** The rule's owner paused it. */
  | "paused"
  /** The chain would go deeper than {@link MAX_REACTION_DEPTH}. */
  | "chain_depth"
  /** A reaction made this move, and it does not chain. */
  | "not_chained"
  /** Another rule writes a different value to the same target. */
  | "conflict"
  /** An earlier rule already writes the same value to it. */
  | "same_write"
  /** The target moved since the plan read it (a person's move wins). */
  | "moved_meanwhile"
  /** A done/lost move must be proposed and this effect cannot propose. */
  | "needs_proposal"
  /** The effect is not available in this process (its slot is unfilled). */
  | "effect_unavailable"
  /** The target's door refused the move. */
  | "refused"
  /** Applying it threw (the job is retried). */
  | "failed";

export interface DecidedWrite {
  reaction: ReactionDeclaration;
  write: PlannedWrite;
  /** `propose`: a move into done or lost from a rule that did not opt out. */
  mode: "apply" | "propose";
  cause: TransitionCause;
}

export interface SkippedWrite {
  reaction: ReactionDeclaration;
  write: PlannedWrite;
  code: ReactionSkipCode;
  /** In the person's words (`reactionReason`): the Rules list shows it. */
  reason: string;
  /** The machine's detail (statuses, values, an error), never shown as is. */
  detail?: string | null;
  cause: TransitionCause;
}

/** Every code a reaction's log row carries. */
export type ReactionLogCode = ReactionSkipCode | "applied" | "proposed";

/**
 * THE WORDS of a reaction's log row, in the person's language: the Rules list
 * (D8) shows them. The target is named by its own name (an outcome's label, a
 * session's title), never by a type and an id; no internal word ("door",
 * "transition", "reaction", a status key). The machine's facts ride beside
 * them (`code`, `target`, `detail`). Pure.
 */
export function reactionReason(
  code: ReactionSkipCode | "proposed",
  name: string | null,
  extra: { others?: readonly string[] } = {}
): string {
  const it = name ? `\u201c${name}\u201d` : "it";
  const kept = `Left ${it} as it was`;
  const others = (extra.others ?? []).map((t) => `\u201c${t}\u201d`);
  switch (code) {
    case "proposed":
      return `Asked you before closing ${it}: closing it is your call.`;
    case "paused":
      return `${kept}: this automation is paused.`;
    case "not_chained":
      return `${kept}: another automation made the change, and automations do not set each other off.`;
    case "chain_depth":
      return `${kept}: automations had already changed ${MAX_REACTION_DEPTH} things in a row.`;
    case "conflict":
      return `${kept}: ${others.join(" and ") || "two automations"} would change it in different ways.`;
    case "same_write":
      return `Nothing more to do on ${it}: ${others[0] ?? "another automation"} already changes it the same way.`;
    case "moved_meanwhile":
      return `${kept}: it changed since, and that change wins.`;
    case "needs_proposal":
      return `${kept}: closing it needs your approval, and this automation cannot ask for it yet.`;
    case "effect_unavailable":
      return "Did not run this time: this automation is not available right now.";
    case "refused":
      return `${kept}: it could not be changed.`;
    case "failed":
      return `Could not change ${it} this time: it will be tried again.`;
  }
}

/**
 * The cause a reaction's move carries, one link deeper than the move that
 * fired it, in the same chain. The automations already in that chain stay in
 * it (R2): an automation the chain already ran never fires again through a
 * reaction's move.
 */
export function nextCause(
  reactionId: string,
  source: Pick<AnyTransitionPayload, "transitionId" | "cause">
): TransitionCause {
  const seen = source.cause?.seenAutomationIds ?? [];
  return {
    reactionId,
    transitionId: source.transitionId,
    chainId: source.cause?.chainId ?? source.transitionId,
    depth: nextLinkDepth(source.cause),
    ...(seen.length > 0 ? { seenAutomationIds: [...seen] } : {}),
  };
}

// ── THE DISPATCHER: one event, both engines (reactions plan R2) ───────────

/**
 * How deep the next link of a chain would be: one deeper than what `cause`
 * caused. A move or an event nothing caused is link 0.
 */
export function nextLinkDepth(
  cause: Pick<TransitionCause, "depth"> | null | undefined
): number {
  return (cause?.depth ?? 0) + 1;
}

/**
 * THE depth gate, one rule for both engines: may this chain make one more
 * link? A reaction's move and an automation's run are each a link, and the
 * chain carries its depth across both (the cause record), so a loop through
 * both engines stops at {@link MAX_AUTOMATION_CHAIN_DEPTH} like a loop
 * through one.
 */
export function chainAllowsNextLink(
  cause: Pick<TransitionCause, "depth"> | null | undefined
): boolean {
  return nextLinkDepth(cause) <= MAX_AUTOMATION_CHAIN_DEPTH;
}

/**
 * An automation the event could start, with its trigger decision read only
 * once the chain gates pass (the matcher's own order). `match` is
 * `matchingTriggerView` (`automation-trigger-matcher.ts`: origin, pattern,
 * filters, trigger-specific filters, rule scope, in that order), or the fixed
 * reading of a subscription-bound one. `null` = no match.
 */
export interface AutomationCandidate<V> {
  id: string;
  match: () => V | null;
}

/** Why an automation does not run for this event. */
export type AutomationSkipCode =
  /** The chain would go deeper than the cap. */
  | "chain_depth"
  /** This automation already ran in this chain (the self-cycle list). */
  | "cycle"
  /** Its trigger does not match the event. */
  | "no_match";

/** The reading of the event a candidate's trigger matched. */
export type MatchedView<C extends AutomationCandidate<unknown>> = NonNullable<
  ReturnType<C["match"]>
>;

export interface DecidedRun<C extends AutomationCandidate<unknown>> {
  candidate: C;
  view: MatchedView<C>;
}

export interface SkippedRun<C> {
  candidate: C;
  code: AutomationSkipCode;
  detail: string;
}

/**
 * THE ONE DISPATCHER (reactions plan R2): an event and what could react to it
 * in, decisions out, for both engines. Pure.
 *
 * The gates, in order, are one list:
 *   reactions   paused → not chained → chain depth (unless `underChainGuard:
 *               false`) → conflict / same write
 *               → done or lost is proposed (D3);
 *   automations chain depth → self-cycle → trigger match.
 * The chain depth is the same gate for both ({@link chainAllowsNextLink}),
 * read off the same cause record. What is NOT here are facts about the run
 * ledger, read at fire time by the matcher (`fireAutomation`): the
 * exactly-once claim, the daily cap and the caused-runs rate guard.
 *
 * `reactions`: every matching rule with the writes its effect planned, and
 * the rule that made the source move when one did (`causedBy`). Only a
 * reaction's cause is "made by a rule" here: a move an automation caused
 * (`by: "automation"`) fires its reactions, one link deeper in its chain.
 * `automations`: the event's candidates, in the order they are tried.
 */
export function decideDispatch<
  C extends AutomationCandidate<unknown> = AutomationCandidate<unknown>,
>(input: {
  cause: TransitionCause | null;
  reactions?: {
    source: Pick<AnyTransitionPayload, "transitionId" | "cause">;
    planned: ReadonlyArray<{
      reaction: ReactionDeclaration;
      writes: readonly PlannedWrite[];
    }>;
    causedBy: ReactionDeclaration | null;
  };
  automations?: readonly C[];
}): {
  reactions: { decided: DecidedWrite[]; skipped: SkippedWrite[] };
  runs: Array<DecidedRun<C>>;
  skippedRuns: Array<SkippedRun<C>>;
} {
  const runs: Array<DecidedRun<C>> = [];
  const skippedRuns: Array<SkippedRun<C>> = [];
  const seen = new Set(input.cause?.seenAutomationIds ?? []);
  for (const candidate of input.automations ?? []) {
    if (!chainAllowsNextLink(input.cause)) {
      skippedRuns.push({
        candidate,
        code: "chain_depth",
        detail: `depth ${nextLinkDepth(input.cause)} > ${MAX_AUTOMATION_CHAIN_DEPTH}, chain ${input.cause?.chainId ?? "-"}`,
      });
      continue;
    }
    if (seen.has(candidate.id)) {
      skippedRuns.push({
        candidate,
        code: "cycle",
        detail: `already in chain ${input.cause?.chainId ?? "-"}`,
      });
      continue;
    }
    const view = candidate.match() as MatchedView<C> | null;
    if (view === null || view === undefined) {
      skippedRuns.push({ candidate, code: "no_match", detail: "trigger" });
      continue;
    }
    runs.push({ candidate, view });
  }
  return {
    reactions: input.reactions
      ? decideReactions({ ...input.reactions, cause: input.cause })
      : { decided: [], skipped: [] },
    runs,
    skippedRuns,
  };
}

const targetKey = (w: PlannedWrite) =>
  `${w.target.subjectType}:${w.target.subjectId}`;

/**
 * What two writes must share to compete: a move, its target (two values on
 * one target conflict); an act, its target AND the act (the same act twice is
 * one; different acts never conflict).
 */
const competesOn = (w: PlannedWrite) =>
  w.kind === "act" ? `act:${targetKey(w)}:${w.to}` : targetKey(w);

/**
 * The reactions half of {@link decideDispatch}, for a caller that has only
 * rules to decide (its tests). Same decisions, same order.
 */
export function decideReactionWrites(
  input: Omit<Parameters<typeof decideReactions>[0], "cause">
): { decided: DecidedWrite[]; skipped: SkippedWrite[] } {
  return decideDispatch({
    cause: input.source.cause ?? null,
    reactions: input,
  }).reactions;
}

/**
 * THE REACTION GUARDS, pure: which planned writes apply, which are proposed,
 * which are skipped and why. `planned` is every matching rule with the
 * writes its effect planned (an empty list: nothing to do, nothing logged).
 *
 * `cause` is the ONE cause the dispatcher was given (`decideDispatch`
 * `input.cause`), read for every guard and every write's next link: the
 * source move's own cause today, and a caller that knows the chain another
 * way (a session's stamp, a wait's cause) hands it here without the source
 * move being rewritten. The move's `transitionId` still names the link.
 */
function decideReactions(input: {
  source: Pick<AnyTransitionPayload, "transitionId" | "cause">;
  cause: TransitionCause | null;
  planned: ReadonlyArray<{
    reaction: ReactionDeclaration;
    writes: readonly PlannedWrite[];
  }>;
  causedBy: ReactionDeclaration | null;
}): { decided: DecidedWrite[]; skipped: SkippedWrite[] } {
  const decided: DecidedWrite[] = [];
  const skipped: SkippedWrite[] = [];
  const sourceCause = input.cause;
  const link = {
    transitionId: input.source.transitionId,
    cause: sourceCause ?? undefined,
  };
  const ruleCause =
    sourceCause && isReactionCause(sourceCause) ? sourceCause : null;
  const live: Array<{
    reaction: ReactionDeclaration;
    write: PlannedWrite;
    cause: TransitionCause;
  }> = [];
  const ordered = [...input.planned].sort((a, b) =>
    byReactionOrder(a.reaction, b.reaction)
  );
  for (const { reaction, writes } of ordered) {
    const cause = nextCause(reaction.id, link);
    const skipAll = (code: ReactionSkipCode, detail: string) => {
      for (const write of writes) {
        skipped.push({
          reaction,
          write,
          code,
          reason: reactionReason(code, write.say.name),
          detail,
          cause,
        });
      }
    };
    if (!reaction.enabled) {
      skipAll("paused", "rule disabled");
      continue;
    }
    let heard = writes;
    if (ruleCause && !(input.causedBy?.chains === true)) {
      const detail = `caused by ${input.causedBy?.id ?? ruleCause.reactionId ?? "unknown"}, which does not chain`;
      // An opted-in rule's acts still go on (see `hearsUnchained`).
      heard = reaction.hearsUnchained
        ? writes.filter((w) => w.kind === "act")
        : [];
      for (const write of writes) {
        if (heard.includes(write)) continue;
        skipped.push({
          reaction,
          write,
          code: "not_chained",
          reason: reactionReason("not_chained", write.say.name),
          detail,
          cause,
        });
      }
      if (heard.length === 0) continue;
    }
    if (
      reaction.underChainGuard !== false &&
      !chainAllowsNextLink(sourceCause)
    ) {
      for (const write of heard) {
        skipped.push({
          reaction,
          write,
          code: "chain_depth",
          reason: reactionReason("chain_depth", write.say.name),
          detail: `depth ${cause.depth} > ${MAX_REACTION_DEPTH}, chain ${cause.chainId}`,
          cause,
        });
      }
      continue;
    }
    for (const write of heard) live.push({ reaction, write, cause });
  }

  // Conflicts: two rules writing one target with different values (an act
  // competes only with the same act, `competesOn`).
  const byTarget = new Map<string, typeof live>();
  for (const l of live) {
    const k = competesOn(l.write);
    byTarget.set(k, [...(byTarget.get(k) ?? []), l]);
  }
  for (const group of byTarget.values()) {
    const values = new Set(group.map((g) => g.write.to));
    if (values.size > 1) {
      const titles = [...new Set(group.map((g) => g.reaction.title))];
      for (const g of group) {
        skipped.push({
          ...g,
          code: "conflict",
          reason: reactionReason("conflict", g.write.say.name, {
            others: titles,
          }),
          detail: `${group.map((x) => `${x.reaction.id}=${x.write.to}`).join(", ")}`,
        });
      }
      continue;
    }
    const [first, ...rest] = group;
    for (const g of rest) {
      skipped.push({
        ...g,
        code: "same_write",
        reason: reactionReason("same_write", g.write.say.name, {
          others: [first!.reaction.title],
        }),
        detail: `${first!.reaction.id} writes ${g.write.to}`,
      });
    }
    // D3 is about a status landing in done or lost: an act moves none.
    const terminal =
      first!.write.kind !== "act" &&
      (first!.write.toCategory === "done" ||
        first!.write.toCategory === "lost");
    decided.push({
      ...first!,
      mode:
        terminal && first!.reaction.terminal !== "apply" ? "propose" : "apply",
    });
  }
  return { decided, skipped };
}

// ── A receipt born decided ────────────────────────────────────────────────

/** The proposal row a receipt is read from (`proposals`). */
export interface BornReceiptRow {
  id: string;
  status: string;
  proposalType: string;
  targetType: string;
  targetId: string;
  sessionId: string | null;
  workspaceId: string | null;
  subjectUserId: string | null;
  createdBy: string | null;
  agentUserId: string | null;
  createdAt: Date | string | null;
}

/**
 * A receipt born `auto_approved`, as the move it stands for: `null` →
 * `auto_approved`, by the system (the policy decided). Its insert owes no
 * transition (a birth is not a move, `proposal-transition.ts`), so there is
 * no transition id: the receipt's own id stands for it (the cause's
 * `transitionId` and the log's source name the receipt). `null` once it no
 * longer stands `auto_approved` (its write failed, it was reverted). Pure.
 */
export function bornReceiptTransition(
  row: BornReceiptRow
): ProposalTransitionPayload | null {
  if (row.status !== "auto_approved") return null;
  const at = (
    row.createdAt ? new Date(row.createdAt) : new Date()
  ).toISOString();
  return {
    transitionId: row.id,
    subjectType: "proposal",
    subjectId: row.id,
    property: "status",
    from: null,
    to: "auto_approved",
    fromCategory: null,
    category: PROPOSAL_STATUS_DECLARATION.auto_approved.category,
    actorKind: "system",
    actorClass: "system",
    appId: null,
    userId: row.subjectUserId ?? row.createdBy ?? "system",
    agentUserId: row.agentUserId ?? null,
    sessionId: row.sessionId ?? null,
    reason: null,
    staleExpected: false,
    proposalId: row.id,
    workspaceId: row.workspaceId ?? null,
    occurredAt: at,
    recordedAt: at,
    backdated: false,
    hold: null,
    proposalType: row.proposalType,
    targetType: row.targetType,
    targetId: row.targetId,
    section: null,
  };
}
