/**
 * The built-in rules of one area (`area: "proposals"`). Proposals: what an
 * approval delivers, what a decision settles, what a move makes moot.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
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
  // ── W1 S2: the hand-wired proposal reactors, declared ──────────────────
  {
    // Was the `proposal-settle` reactor (plan c6c94b76, B3). A decided
    // proposal is one whose status is no longer undecided: `done` (approved,
    // auto-approved) or `lost` (rejected, expired, withdrawn, reverted),
    // `PROPOSAL_STATUS_DECLARATION`. A receipt born `auto_approved` is no
    // move: the effect plans nothing for it, as the reactor never heard it.
    id: PROPOSAL_SETTLE_REACTION_ID,
    title:
      "A decided proposal leaves your bell, and its room hears the decision",
    when: { subjectType: "proposal", category: ["done", "lost"] },
    via: { link: "subject" },
    do: { effect: "settle_proposal" },
    order: 100,
    // Its writes are acts (a bell row, a room message): a proposal another
    // rule moved settles too.
    hearsUnchained: true,
    // Not under the chain-depth cap, as the reactor it replaces never was:
    // it marks bell rows and sends one room job keyed on the move, and moves
    // nothing, so it cannot extend a loop; capped, a decision deep in a
    // chain would stay in the bell.
    underChainGuard: false,
    alwaysOn: {
      why: "Without it a decided proposal would stay in your bell as if it still waited on you, and its room would never hear the decision.",
    },
    source: "built_in",
    area: "proposals",
    enabled: true,
  },
  {
    // Was the `retire-satisfied-proposals` reactor (wave 73ecd5cb D1). It
    // hears every move: which subject types retire anything is the retire
    // rule's to say (`retireProposalsSatisfiedBy`: an entity's and a slot's
    // today), so a new one needs no change here. An act on the thing that
    // moved: the proposals it retires move through their own door, in ONE
    // statement that re-checks the move still holds (no read-then-write gap),
    // each expiry recording the move as its cause.
    id: MOOT_PROPOSALS_REACTION_ID,
    title: "A request a change made unnecessary is closed",
    when: { subjectType: "*" },
    via: { link: "subject" },
    do: { effect: "retire_moot" },
    order: 110,
    // A move an automation, a hold resume or another rule made moots
    // requests too (the reactor heard every writer); its write is an act.
    hearsUnchained: true,
    // Not under the chain-depth cap, as the reactor it replaces never was: it
    // only expires undecided proposals, and a proposal's expiry satisfies no
    // other proposal (the retire rule has none for a proposal's move), so it
    // cannot loop; capped, a moot request deep in a chain would stay pending.
    underChainGuard: false,
    alwaysOn: {
      why: "Without it a request a change made unnecessary would stay waiting on you until its approval failed as stale.",
    },
    source: "built_in",
    area: "proposals",
    enabled: true,
  },
];
