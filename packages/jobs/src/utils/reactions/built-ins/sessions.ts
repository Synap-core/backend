/**
 * The built-in rules of one area (`area: "sessions"`). Sessions and their runs: a step's work, a run that stops, a lane, a session's end.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { sessionStatusesIn } from "@synap-core/types/focus-sessions";
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

/**
 * A session that ENDED while its work stood: every done or lost status but
 * `cancelled` (cancelling ends the obligation, so it is never news).
 */
const ENDED_NOT_CANCELLED = sessionStatusesIn(["done", "lost"]).filter(
  (s) => s !== "cancelled"
);

const CLOSED = OperationalEventTypes.FOCUS_SESSION_CLOSED.type;

export const SESSIONS_REACTIONS: readonly BuiltInReaction<"sessions">[] = [
  {
    // The push reads the slots as they stand now, so an answered ask is silent.
    id: "builtin:handed-to-you-is-pushed",
    title: "What an agent hands you notifies you",
    when: {
      on: "fact",
      type: [OperationalEventTypes.FOCUS_SESSION_NEEDS_YOU_RAISED.type],
    },
    via: { link: "subject" },
    do: { effect: "push_needs_you" },
    order: 44,
    // One keyed notification per raised fact, which cannot loop. Capped, a
    // hand-over deep in a chain was never pushed.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it an agent's hand-over is recorded and you are never told.",
    },
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  // The three below free a waiting session (a goal's end is their sibling in
  // `goals`, `builtin:ended-goal-tells-waiting`). The first two are not under
  // the chain cap: each finishes a DECLARED wait, one finite link up, and a
  // close deep in a causal chain must still free what waited on it.
  {
    id: "builtin:closed-session-unblocks-waiting",
    title: "A session that closes frees what waited only on it",
    when: {
      on: "fact",
      type: [OperationalEventTypes.FOCUS_SESSION_CLOSED.type],
    },
    via: { link: "subject" },
    do: { effect: "tell_unblocked" },
    order: 45,
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a planned step stays planned after what it waited on is done.",
    },
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  {
    id: "builtin:delivered-thing-unblocks-waiting",
    title: "A thing that is done frees the sessions waiting on it",
    when: { subjectType: "entity", category: ["done"], ownLifecycle: true },
    via: { link: "subject" },
    do: { effect: "tell_unblocked" },
    order: 46,
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a session keeps waiting on something already done.",
    },
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  {
    id: "builtin:answer-rechecks-what-it-named",
    title: "Your answer re-checks the work it unblocks",
    when: {
      on: "fact",
      type: [
        OperationalEventTypes.FOCUS_SESSION_SLOT_ANSWERED.type,
        OperationalEventTypes.FOCUS_SESSION_SLOT_ATTESTED.type,
      ],
    },
    via: { link: "subject" },
    do: { effect: "recheck_answer" },
    order: 47,
    // It grades one answer once. Capped, an answer deep in a chain never
    // re-checked what it named.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it your answer is recorded and the check it unblocks never runs.",
    },
    source: "built_in",
    area: "sessions",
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
    area: "sessions",
    enabled: true,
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
    area: "sessions",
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
    area: "sessions",
    enabled: true,
  },
  {
    // R5d: was the `session-criteria-unmet-notify` reactor on the close
    // door's event. The notice re-derives the verdict from the session's
    // rows (api `session-criteria-unmet-notice.ts`) and says nothing when
    // every required criterion is met; `cancelled` is not in WHEN on
    // purpose (cancelling ends the obligation). `stale` too (decision
    // 472bad3b): a failed check has no card, so a session that goes quiet on
    // one would wait, then be cancelled, with nobody told. The notice speaks
    // on `stale` only for a check whose tries are spent.
    id: "builtin:ended-with-criteria-unmet-told",
    title: "A session that ends or stops on unmet criteria tells you",
    when: {
      subjectType: "focus_session",
      to: [...ENDED_NOT_CANCELLED, "stale"],
    },
    via: { link: "subject" },
    do: { effect: "notify", notification: "session.closed.criteria_unmet" },
    order: 50,
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  {
    // An automation's run that starts nothing because the thing it fired for
    // cannot be used in the playbook's space. The notice re-reads the run
    // (api `run-subject-refused-notice.ts`).
    id: "builtin:run-without-its-subject-told",
    title: "A playbook that cannot start for its record tells you",
    when: {
      on: "fact",
      type: [OperationalEventTypes.AUTOMATION_RUN_SUBJECT_REFUSED.type],
    },
    via: { link: "subject" },
    do: { effect: "notify", notification: "automation.notification" },
    // It tells and moves nothing, so it cannot extend a chain; and a run
    // refused at the cap is one its owner must hear of.
    underChainGuard: false,
    order: 55,
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  {
    // Owed with the move to `error` (`turnAutomationOff`): a rule that failed
    // too often, or whose schedule cannot be read.
    id: "builtin:turned-off-automation-told",
    title: "An automation the pod turns off is announced",
    when: {
      on: "fact",
      type: [OperationalEventTypes.AUTOMATION_TURNED_OFF.type],
    },
    via: { link: "subject" },
    do: { effect: "tell_automation_broken" },
    order: 56,
    // One notice per breakage, which cannot loop. Capped, an automation that
    // broke deep in a chain would stop in silence.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it an automation that keeps failing is turned off and nobody is told.",
    },
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  {
    // `post` is the step a session bound to an event moves to once the event
    // is over (api `event-end/run-event-end.ts`), whoever moves it there.
    id: "builtin:ended-event-gets-its-recap",
    title: "A session whose event is over gets its recap",
    when: {
      on: "fact",
      type: [OperationalEventTypes.FOCUS_SESSION_STAGE_CHANGED.type],
      where: { toStage: ["post"] },
    },
    via: { link: "subject" },
    do: { effect: "recap_session" },
    order: 57,
    // It queues one recap per move, so it cannot loop. Capped, a session
    // moved deep in a chain would get none.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it an event ends with no recap and no follow-ups proposed.",
    },
    source: "built_in",
    area: "sessions",
    enabled: true,
  },
  {
    // The families, not each type: which outside facts the pod acts on is its
    // writer's to say (`podActs`), so no domain is named here. One from a source
    // the pod does not trust only asks (`decideDispatch`).
    id: "builtin:outside-fact-moves-its-work",
    title: "What is reported from outside moves the work it is about",
    when: {
      on: "fact",
      type: [
        OperationalEventTypes.OBSERVATION_DEV.type,
        OperationalEventTypes.OBSERVATION_CI.type,
      ],
      podActs: true,
    },
    via: { link: "subject" },
    do: { effect: "follow_outside_fact" },
    order: 58,
    // Only the world makes such a fact, never a rule, so it cannot loop.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it work that was finished elsewhere stays open here, and nothing says it is done.",
    },
    source: "built_in",
    area: "sessions",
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
    area: "sessions",
    enabled: true,
  },
  // What a session's end owes, in this order, each hearing every close
  // whoever caused it and however deep its chain. The report comes before the
  // wake, so a woken lead reads it; the goal loop last. The grade is only
  // QUEUED here: the goal loop does not see its verdicts (the hourly sweep
  // does).
  {
    id: "builtin:ended-run-is-graded",
    title: "A run that ends is graded against its criteria",
    when: { on: "fact", type: [CLOSED] },
    via: { link: "subject" },
    do: { effect: "grade_ended_run" },
    order: 100,
    ...HEARS_EVERY_FACT,
    source: "built_in",
    area: "sessions",
    enabled: true,
    alwaysOn: {
      why: "Without it ended runs stay ungraded, and their goal never learns if the criteria were met.",
    },
  },
  {
    id: "builtin:ended-session-gets-its-report",
    title: "A session that ends gets its closing report",
    when: { on: "fact", type: [CLOSED] },
    via: { link: "subject" },
    do: { effect: "write_closing_report" },
    order: 101,
    ...HEARS_EVERY_FACT,
    source: "built_in",
    area: "sessions",
    enabled: true,
    alwaysOn: {
      why: "Without it sessions end with no record of what was done.",
    },
  },
  {
    id: "builtin:session-news-wakes-who-waits",
    title: "A run that ends wakes the agent waiting on it",
    when: {
      on: "fact",
      type: [OperationalEventTypes.FOCUS_SESSION_RUN_ENDED.type, CLOSED],
    },
    via: { link: "subject" },
    do: { effect: "wake_session_news" },
    order: 102,
    ...HEARS_EVERY_FACT,
    source: "built_in",
    area: "sessions",
    enabled: true,
    alwaysOn: {
      why: "Without it an agent waiting on a run never learns it ended.",
    },
  },
  {
    id: "builtin:ended-run-moves-its-goal",
    title: "A run that ends moves its goal on",
    when: { on: "fact", type: [CLOSED] },
    via: { link: "subject" },
    do: { effect: "run_goal_loop" },
    order: 103,
    ...HEARS_EVERY_FACT,
    source: "built_in",
    area: "sessions",
    enabled: true,
    alwaysOn: {
      why: "Without it a goal only moves on at its next hourly check.",
    },
  },
];
