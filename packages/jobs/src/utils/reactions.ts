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
import {
  isObservationFactType,
  OperationalEventTypes,
  type EventDefinition,
} from "@synap/events/event-types";
import { BUILT_INS_BY_AREA } from "./reactions/built-ins/index.js";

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
  /**
   * What moved. `"*"`: any subject's move (a rule that reacts to whatever
   * moved, its effect deciding from the rows whether there is anything to
   * do). The other filters still apply on top of it. A built-in names the
   * subject types it needs: a `"*"` queues a job for every move there is.
   */
  subjectType: TransitionSubjectType | "*";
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
  /**
   * The catalog types it listens to (`proposal.created.completed`). A family of
   * outside facts (`dev.*`) hears every type under it.
   */
  type: readonly string[];
  /**
   * Equality on the fact's TOP-LEVEL `data` keys: every key named must hold
   * one of its listed strings (`{ toStage: ["post"] }`). A key the fact does
   * not carry, or carries as anything but a string, does not match. Read by
   * the reactor's queue gate and again by the job
   * ({@link factReactionMatches}), so a fact that misses it queues nothing.
   */
  where?: Readonly<Record<string, readonly string[]>>;
  /**
   * The rule runs this many seconds after the fact, not at once. The fact's
   * ONE job waits, so every rule that hears it waits as long: only for a type
   * no other built-in hears (the shape test checks it).
   */
  afterSeconds?: number;
  /**
   * Not a sync's bulk mirror (`origin: "sync"`, `SideEffectPayload.origin`): a
   * first sync of 200 contacts is no news about any of them.
   */
  skipsSync?: true;
  /**
   * A condition the fact does not carry, read by the reactor BEFORE it queues
   * the job: one indexed probe, for a type too frequent to queue a job each
   * time (every edit). The effect reads it again, since another rule may have
   * queued the job.
   */
  onlyIf?: "named_in_a_room";
  /**
   * Outside facts only: the ones their writer marked as something the pod acts
   * on (`OwedEventPayload.podActs`). A family holds many more, which only the
   * person's automations hear.
   */
  podActs?: true;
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
  /** A sync's bulk mirror, or a merge's moved role (`SideEffectPayload.origin`). */
  origin?: "sync" | "merge";
  /**
   * It came from a source the pod does not trust (a shared secret, no key and
   * no agent). Read off its outbox row by the job, never off its data. No rule
   * may act on it: {@link decideDispatch} proposes every write it plans
   * (decision bc17d17f).
   */
  unverified?: true;
  /** The pod itself acts on it (`OwedEventPayload.podActs`). */
  podActs?: true;
  /** An outside fact: the grant of the key that posted it, and its own key. */
  outside?: {
    grant: { scopes: unknown[]; clientId: string | null } | null;
    factKey: string | null;
  };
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

/** May a rule listen to this fact type (R4)? An outside fact, by its family. Pure. */
export function isReactableFactType(type: string): boolean {
  return REACTABLE_FACT_TYPES.has(type) || isObservationFactType(type);
}

/** Does this listed type, or family (`dev.*`), name the fact's type? Pure. */
function namesFactType(listed: string, type: string): boolean {
  return (
    listed === type ||
    (listed.endsWith(".*") &&
      isObservationFactType(type) &&
      type.startsWith(listed.slice(0, -1)))
  );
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
  /**
   * When you last spoke to the people it names moves forward (api
   * `note-interaction-effect.ts`): a link an interaction is read from was
   * made, or an outreach was sent or answered. An act: no status moves.
   */
  | { effect: "note_interaction" }
  /**
   * The other rooms that name the edited thing or document are told it changed,
   * each once (api `tell-other-rooms-effect.ts`). An act: a line in each room.
   */
  | { effect: "tell_other_rooms" }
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
   * A decision an agent proposed asks its person once, over its alternatives; a
   * decided one stops asking (api `ask-decision-effect.ts`). An act.
   */
  | { effect: "ask_decision" }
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
  | { effect: "settle_merged_asks" }
  // ── Areas `proposals`, `imports`: what a decision settles and a move makes
  // moot. Each is an act: what it moves goes through that thing's own door.
  /**
   * A decided proposal settles (api `settle-proposal-effect.ts`): its bell
   * rows are actioned (THE bell-settle door) and, for an approval, a
   * rejection or a withdrawal, the room it came from is told (one
   * `proposal-reviewed-notify` job, its id derived from the move).
   */
  | { effect: "settle_proposal" }
  /**
   * The undecided proposals the move made moot are retired, with their
   * reason (`retireProposalsSatisfiedBy`, through the proposal door), and
   * leave the bell (api `retire-moot-effect.ts`). Its target is the
   * thing that moved (an entity, or a session's slot); the proposals' own door
   * moves them.
   */
  | { effect: "retire_moot" }
  /**
   * An import run closes when none of its proposals is left to decide, or
   * reaches `commit` when one was applied (api
   * `close-declined-import-run-effect.ts`): the run's own rules, through the
   * close door and the run's stage door.
   */
  | { effect: "close_declined_import_run" }
  /**
   * An approved import of a connection whose owner chose to keep it syncing:
   * its next syncs apply by themselves (api
   * `keep-connection-syncing-effect.ts`). An act: it earns one standing rule.
   */
  | { effect: "keep_connection_syncing" }
  /**
   * The assistant sums up, in the person's own chat, what an import they
   * reviewed brought in (api `welcome-import-effect.ts`). An act: one message,
   * its id derived from the fact.
   */
  | { effect: "welcome_import" }
  // ── Notices and access: a push, a lift, a telling, a re-check. All ACTS.
  /** Push the hand-over an agent owed the person (`needs_you_raised` fact). */
  | { effect: "push_needs_you" }
  /** A decided access request lifts the blocks that named it (the blocks door). */
  | { effect: "lift_access_block" }
  /**
   * The subject (a session closed, a thing delivered, a goal ended) no longer
   * holds what waited on it: whoever has nothing else open is woken and told;
   * whoever waited on a dropped goal is told to plan again (api
   * `notifications/session-unblock-reactor.ts`).
   */
  | { effect: "tell_unblocked" }
  /** Re-check the output or criterion a person's answer named. */
  | { effect: "recheck_answer" }
  // ── What a session's end owes. All acts (none moves a status),
  // each safe on a second job.
  /** Queue the ONE grading of an ended run the pod ran. */
  | { effect: "grade_ended_run" }
  /** Write the closing report into the session's document. */
  | { effect: "write_closing_report" }
  /** Queue the ONE recap of a session whose event is over (queue `session-recap`). */
  | { effect: "recap_session" }
  /**
   * Something happened outside (a build ended, a change landed): the work it is
   * about is met, withdrawn or checked again; a fact from a source the pod does
   * not trust asks its person instead (api `record-observation.ts`). An act:
   * what it moves goes through that thing's own door, inside the grant of the
   * key that posted the fact.
   */
  | { effect: "follow_outside_fact" }
  /** Bind the wake Waits a run's end or a close owes (`createWait`). */
  | { effect: "wake_session_news" }
  /**
   * The goal that changed, or the one the ended session was filed into, looks
   * again (propose, never start).
   */
  | { effect: "run_goal_loop" }
  /**
   * The goal of the approved proposal's session has its counted checks
   * measured again shortly after (queue `goal-count`). An act: it writes a
   * grade, only when the answer changed.
   */
  | { effect: "count_goal" }
  /**
   * A proposal filed with no session while its person had no Pod care yet
   * (`data.sessionBindPending`): open that session and bind the row to it,
   * after the filing committed. An act: no status moves. Plans nothing on a
   * row that is not marked.
   */
  | { effect: "bind_session" }
  /**
   * A proposal that belongs to no space, still undecided: the pod's owner and
   * admins are told, each once (api `notify-pod-wide-proposal.ts`). An act.
   * Plans nothing on a proposal of a space, whose members are told as it is
   * filed.
   */
  | { effect: "tell_pod_admins" }
  /**
   * The pod turned an automation off: its space's members (its owner, when it
   * applies to all spaces) are told once per breakage (api
   * `scan-broken-automations.ts`). An act.
   */
  | { effect: "tell_automation_broken" }
  /**
   * The session that moved (or whose slot moved, or that the fact is about):
   * its room's question cards are converged on its asks (api
   * `focus-sessions/room-projector.ts`). An act: it moves no status.
   */
  | { effect: "converge_asks" }
  /**
   * A playbook left `active`: RETIRE the starts it made (`applyPlaybookActivators`,
   * `retireOnly`, as its owner). An act: it moves no status of its own.
   */
  | { effect: "retire_playbook_starts" };

export type ReactionEffectKey = ReactionDo["effect"];

/**
 * The part of the pod a rule belongs to: the Rules list groups (and pauses)
 * by it, and the built-ins live in one file per area
 * (`reactions/built-ins/<area>.ts`) so lanes adding rules to different
 * areas never edit one list. Closed: a new area is a decision, added here.
 */
export const REACTION_AREAS = [
  "sessions",
  "proposals",
  "goals",
  "questions",
  "things",
  "imports",
  "access",
] as const;
export type ReactionArea = (typeof REACTION_AREAS)[number];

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
   *
   * `"moves"`: its MOVES are heard too (a rule that retires what another
   * rule's move made moot must move the proposal it retires). Only with a
   * `hearsWhy` saying why the move cannot loop (the lint test checks it);
   * the depth cap still applies, and the move it makes does not chain on
   * unless the rule declares `chains`.
   */
  hearsUnchained?: true | "moves";
  /** Why this rule's moves may follow a move another rule made (`hearsUnchained: "moves"`). */
  hearsWhy?: string;
  /**
   * `false`: NOT under the chain-depth cap ({@link MAX_REACTION_DEPTH}). Only
   * for the system finishing a structure something DECLARED (a playbook's
   * lanes), never for a rule reacting: the cap stops rules from looping, and
   * such a rule's loop must be bounded by the structure itself. The same
   * exemption as the stage-child settle (#2004, `moves: false`). Also for
   * an ACT that replaced a reactor which heard every close whatever its
   * depth: it moves no status, so it cannot extend a chain.
   */
  underChainGuard?: false;
  /**
   * `true`: plumbing with nothing to tell a person about one subject (the retire
   * rules). It still runs and is still listed in the rules; a subject's status
   * panel leaves it out.
   */
  quiet?: true;
  /**
   * D3: a move into done or lost is PROPOSED unless this says `apply`. The
   * reason it is safe to apply goes in `terminalWhy`.
   */
  terminal?: "propose" | "apply";
  terminalWhy?: string;
  /** Where it was declared. */
  source: "built_in" | "declared";
  /**
   * The area it belongs to ({@link REACTION_AREAS}). Every built-in names it
   * (its file's type requires it, {@link BuiltInReaction}), and so does every
   * compiled source (a relation's roll-up: `things`); the lint test over the
   * built-ins checks it. Optional on the general shape only so a hand-built
   * declaration (a test's) still type-checks.
   */
  area?: ReactionArea;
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

/** A built-in rule: it names its area, and its file is that area's. */
export type BuiltInReaction<A extends ReactionArea = ReactionArea> =
  ReactionDeclaration & { area: A; source: "built_in" };

/**
 * The pod's built-in rules: defaults 3 (an outcome is met wherever it was
 * filed) and 4 (a run that stops early goes to Needs you), and the reactors
 * converted into rules (R5). A thing's roll-up (default 1) is declared on a
 * relation; a lane's roll-up into its parent session is built in (R5b).
 * Declared one file per area (`reactions/built-ins/<area>.ts`), joined here
 * in the fixed order (`order`, then `id`).
 */
export const BUILT_IN_REACTIONS: readonly BuiltInReaction[] = (
  Object.values(BUILT_INS_BY_AREA) as ReadonlyArray<readonly BuiltInReaction[]>
)
  .flat()
  .sort(byReactionOrder);

/** Pod rule: a run nobody started asks its person who should run it. */
export const BLOCKED_RUN_ASK_REACTION_ID = "builtin:blocked-run-asks-you";

/** Pod rule: a lane closed done meets the parent output it was spawned for. */
export const LANE_ROLLUP_REACTION_ID = "builtin:lane-delivers-to-parent";

/** Pod rule: an answer reaches the code of its question kind. */
export const ANSWER_ROUTER_REACTION_ID = "builtin:answer-reaches-its-question";

/** Pod rule: a repeating item that is closed makes its next one. */
export const REPEAT_NEXT_REACTION_ID = "builtin:closed-repeat-makes-next";

/** Pod rule: a session ended (or stopped) on unmet criteria tells its owner. */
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
  /** `"*"`: some declaration listens to any subject's move. */
  subjectTypes: readonly (TransitionSubjectType | "*")[];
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
export function declaredSubjectTypes(): ReadonlySet<
  TransitionSubjectType | "*"
> {
  return new Set(sources.flatMap((s) => s.subjectTypes));
}

/** Does some DECLARED rule listen to this subject's moves (`"*"`: any)? */
export function someDeclaredRuleHears(subjectType: string): boolean {
  const types: ReadonlySet<string> = declaredSubjectTypes();
  return types.has(subjectType) || types.has("*");
}

/** The WHENs of the built-in rules that hear this fact, `where` included. Pure. */
export function builtInFactWhens(
  f: Parameters<typeof factReactionMatches>[1]
): ReactionFactWhen[] {
  return BUILT_IN_REACTIONS.filter((r) => factReactionMatches(r, f)).flatMap(
    (r) => (isFactWhen(r.when) ? [r.when] : [])
  );
}

/**
 * Does some rule listen to this fact (R4)? THE reactor's queue gate: a
 * built-in rule is matched whole (its WHEN is static, `where` included), a
 * source's declared rules by their fact types.
 */
export function someRuleHearsFact(
  f: Parameters<typeof factReactionMatches>[1]
): boolean {
  return (
    isReactableFactType(f.type) &&
    (builtInFactWhens(f).length > 0 || someDeclaredRuleHearsFact(f.type))
  );
}

/** Does some DECLARED rule listen to this fact type? */
export function someDeclaredRuleHearsFact(type: string): boolean {
  return sources.some((s) => s.factTypes?.includes(type));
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
  if (w.subjectType !== "*" && w.subjectType !== t.subjectType) return false;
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
  f: Pick<ReactionFact, "type" | "origin" | "podActs"> & {
    data?: ReactionFact["data"];
  }
): boolean {
  if (!isFactWhen(r.when)) return false;
  if (!r.when.type.some((t) => namesFactType(t, f.type))) return false;
  if (r.when.skipsSync && f.origin === "sync") return false;
  if (r.when.podActs && f.podActs !== true) return false;
  return Object.entries(r.when.where ?? {}).every(([key, values]) => {
    const v = f.data?.[key];
    return typeof v === "string" && values.includes(v);
  });
}

// ── The plan and the guards (pure) ────────────────────────────────────────

/**
 * What an ACT may target: anything a status door moves, and the rows an act
 * reaches through their own doors without moving a status (an access
 * request's block lifted, a document or an automation told, a link read, an import summed up). A MOVE targets only the former.
 */
export type ReactionActTargetType =
  | TransitionSubjectType
  | "access_request"
  | "document"
  | "automation"
  | "automation_run"
  | "apiKey"
  | "relation"
  /** A playbook whose starts are retired (no status door of ours moves it). */
  | "playbook"
  /** A reviewed import: it has no row of its own. */
  | "hydration"
  /** Something reported from outside: the act moves the work it is about. */
  | "observation";

/** One write a reaction's effect would make, read BEFORE anything is written. */
export type PlannedWrite = PlannedMove | PlannedAct;

/** A write that moves a status: its target owes the transition. */
export interface PlannedMove extends PlannedWriteBase {
  /** What it moves: the subject of the transition the write will owe. */
  target: { subjectType: TransitionSubjectType; subjectId: string };
  kind?: "move";
}

/** A write that sends something and moves no status (see `kind`). */
export interface PlannedAct extends PlannedWriteBase {
  /** What it acts on. */
  target: { subjectType: ReactionActTargetType; subjectId: string };
  kind: "act";
}

/** Is this write a move (its target a subject a status door moves)? Pure. */
export function isPlannedMove(w: PlannedWrite): w is PlannedMove {
  return w.kind !== "act";
}

interface PlannedWriteBase {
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
  /**
   * `propose`: a move into done or lost from a rule that did not opt out, or
   * ANY write a fact from an unverified source asks for.
   */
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
  extra: {
    others?: readonly string[];
    /** What fired the rule came from a source the pod does not trust. */
    unverified?: boolean;
  } = {}
): string {
  const it = name ? `\u201c${name}\u201d` : "it";
  const kept = `Left ${it} as it was`;
  const others = (extra.others ?? []).map((t) => `\u201c${t}\u201d`);
  switch (code) {
    case "proposed":
      if (extra.unverified) {
        return `Asked you about ${it} first: what reported it is not verified.`;
      }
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
      if (extra.unverified) {
        return `${kept}: what reported it is not verified, and this automation cannot ask you about it yet.`;
      }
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
 *               → done or lost is proposed (D3), and so is every write of a
 *               fact from an unverified source, whatever the rule or its
 *               effect says (decision bc17d17f);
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
    source: FiredBy;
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

/** What fired the rules, as the guards read it. */
type FiredBy = Pick<AnyTransitionPayload, "transitionId" | "cause"> &
  Pick<ReactionFact, "unverified">;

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
  source: FiredBy;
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
      // An opted-in rule's acts still go on, and its moves too when it
      // says `"moves"` (see `hearsUnchained`).
      heard =
        reaction.hearsUnchained === "moves"
          ? writes
          : reaction.hearsUnchained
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
    // The ONE place a write is allowed to act: an unverified source's never is.
    decided.push({
      ...first!,
      mode:
        input.source.unverified ||
        (terminal && first!.reaction.terminal !== "apply")
          ? "propose"
          : "apply",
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
