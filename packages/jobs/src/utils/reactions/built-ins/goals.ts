/** The pod's built-in rules about GOALS. */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";

export const GOALS_REACTIONS: readonly BuiltInReaction<"goals">[] = [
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
];
