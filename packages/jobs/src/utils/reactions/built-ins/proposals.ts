/**
 * The built-in rules of one area (`area: "proposals"`). Proposals: what an approval delivers.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";

export const PROPOSALS_REACTIONS: readonly BuiltInReaction<"proposals">[] = [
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
    area: "proposals",
    enabled: true,
  },
  {
    // Every pending proposal belongs to a session (decision 36d5d901). The
    // insert binds one that exists and never opens one (it runs in its
    // caller's transaction); a row it could only mark is bound here.
    id: "builtin:proposal-joins-pod-care",
    title: "A proposal with no session joins your Pod care",
    when: { on: "fact", type: [OperationalEventTypes.PROPOSAL_CREATED.type] },
    via: { link: "subject" },
    do: { effect: "bind_session" },
    order: 95,
    // Whatever filed it, a rule's write included: an act, it moves no status.
    hearsUnchained: true,
    source: "built_in",
    area: "proposals",
    enabled: true,
    alwaysOn: {
      why: "It is how what waits for you is kept in a session: paused, such a proposal would belong to none.",
    },
  },
];
