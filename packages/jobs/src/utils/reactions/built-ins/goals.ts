/** The pod's built-in rules about GOALS. */
import { OperationalEventTypes } from "@synap/events/event-types";
import { TRACK_STATUSES, trackStatusCategory } from "@synap-core/types/units";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

/** Every status that ends a goal: closed, or dropped. */
const GOAL_ENDED = TRACK_STATUSES.filter((s) => {
  const category = trackStatusCategory(s);
  return category === "done" || category === "lost";
});

export const GOALS_REACTIONS: readonly BuiltInReaction<"goals">[] = [
  {
    // The goal's half of what frees whoever waits (`sessions` holds a close,
    // a delivered thing and an answer). A closed goal frees them once nothing
    // else holds them; a dropped one does not, and its owner is told to plan
    // again.
    id: "builtin:ended-goal-tells-waiting",
    title: "A goal that ends frees or warns what waited on it",
    when: {
      on: "fact",
      type: [OperationalEventTypes.TRACK_UPDATED.type],
      where: { toStatus: GOAL_ENDED },
    },
    via: { link: "subject" },
    do: { effect: "tell_unblocked" },
    order: 48,
    // One finite link up from the goal, told once per end: it cannot loop.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it what waits on a goal is never told that the goal ended.",
    },
    source: "built_in",
    area: "goals",
    enabled: true,
  },
  {
    // The hourly sweep corrected a check that had read as met, or found it no
    // longer met (api `goal-recount.ts`, `goal-recheck.ts`): it owes the
    // goal's update with `recounted`, in the write that marks the goal. The
    // words are read from the goal's row (api
    // `notifications/goal-recount-notice.ts`).
    id: "builtin:recounted-goal-told",
    title: "A goal tells you when a check counted as met is not",
    when: {
      on: "fact",
      type: [OperationalEventTypes.TRACK_UPDATED.type],
      where: { recounted: ["open", "reached", "turned"] },
    },
    via: { link: "subject" },
    do: { effect: "notify", notification: "track.recounted" },
    order: 55,
    source: "built_in",
    area: "goals",
    enabled: true,
  },
  {
    // A new version of a closed goal is its person's, whoever reopened it. The
    // words, and whether there is anything to tell, are read from the goal's
    // rows (api `notifications/goal-recount-notice.ts`): nothing for a goal
    // that reopens none.
    id: "builtin:reopened-goal-told",
    title: "A goal somebody else reopens tells its person",
    when: { on: "fact", type: [OperationalEventTypes.TRACK_CREATED.type] },
    via: { link: "subject" },
    do: { effect: "notify", notification: "track.recounted" },
    order: 55,
    // One notice to one person: it moves nothing, so it cannot loop.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a goal could run in your name again and you would not know.",
    },
    source: "built_in",
    area: "goals",
    enabled: true,
  },
  {
    // The run that asked for the change counted before the person's yes, and
    // may have closed since; the hourly sweep would find it up to an hour
    // later. Paused, that sweep still does.
    id: "builtin:approved-change-is-counted",
    title: "What you approve is counted in its goal",
    when: { on: "fact", type: [OperationalEventTypes.PROPOSAL_APPROVED.type] },
    via: { link: "subject" },
    do: { effect: "count_goal" },
    order: 56,
    // Whatever led to the approval: an act, it moves no status.
    hearsUnchained: true,
    source: "built_in",
    area: "goals",
    enabled: true,
  },
  {
    // Any change to the goal: its status moved, its loop was switched on. The
    // loop reads the goal as it stands, so a change that asks for nothing
    // proposes nothing. A run ending in the goal is its sibling in `sessions`
    // (`builtin:ended-run-moves-its-goal`).
    id: "builtin:changed-goal-looks-for-next",
    title: "A goal that changes looks for what comes next",
    when: { on: "fact", type: [OperationalEventTypes.TRACK_UPDATED.type] },
    via: { link: "subject" },
    do: { effect: "run_goal_loop" },
    // After what the change frees and tells.
    order: 104,
    // It files at most one pending proposal, within the goal's weekly budget,
    // so it cannot loop.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a goal you start or switch on waits for its next hourly check.",
    },
    source: "built_in",
    area: "goals",
    enabled: true,
  },
];
