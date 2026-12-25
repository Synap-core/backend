/**
 * The built-in rules of one area (`area: "proposals"`). Proposals: what an
 * approval delivers, what a decision settles, what a move makes moot.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";

/** Pod rule: a decided proposal leaves the bell and its room is told (W1 S2). */
export const PROPOSAL_SETTLE_REACTION_ID = "builtin:decided-proposal-settles";

/** Pod rule: a move retires the undecided proposals it made moot (W1 S2). */
export const MOOT_PROPOSALS_REACTION_ID = "builtin:moot-proposals-retire";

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
  {
    // A decided proposal (done: approved, auto-approved; lost: rejected,
    // expired, withdrawn, reverted) leaves the bell and its room hears it. A
    // receipt born `auto_approved` is no move: the effect plans nothing for it.
    id: PROPOSAL_SETTLE_REACTION_ID,
    title:
      "A decided proposal leaves your bell, and its room hears the decision",
    when: { subjectType: "proposal", category: ["done", "lost"] },
    via: { link: "subject" },
    do: { effect: "settle_proposal" },
    order: 100,
    // Its writes are acts, so a proposal another rule moved settles too.
    hearsUnchained: true,
    // Exempt from the depth cap: it moves nothing, so it cannot extend a
    // loop, and capped, a decision deep in a chain would stay in the bell.
    underChainGuard: false,
    alwaysOn: {
      why: "Without it a decided proposal would stay in your bell as if it still waited on you, and its room would never hear the decision.",
    },
    source: "built_in",
    area: "proposals",
    enabled: true,
  },
  {
    // Every move retires the undecided proposals it made moot. Which subject
    // types retire anything is `retireProposalsSatisfiedBy`'s to say, so a new
    // one needs no change here. The act is on the thing that moved; the
    // proposals move through their own door.
    id: MOOT_PROPOSALS_REACTION_ID,
    title: "A request a change made unnecessary is closed",
    when: { subjectType: "*" },
    via: { link: "subject" },
    do: { effect: "retire_moot" },
    order: 110,
    // Its writes are acts, so a move another rule made moots requests too.
    hearsUnchained: true,
    // Exempt from the depth cap: it only expires undecided proposals, and a
    // proposal's expiry satisfies no other, so it cannot loop.
    underChainGuard: false,
    // It hears every move: on a subject's panel it would have nothing to say.
    quiet: true,
    alwaysOn: {
      why: "Without it a request a change made unnecessary would stay waiting on you until its approval failed as stale.",
    },
    source: "built_in",
    area: "proposals",
    enabled: true,
  },
];
