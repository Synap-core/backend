/**
 * The built-in rules of one area (`area: "proposals"`). Proposals: what an
 * approval delivers, what a decision settles, what a move makes moot.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

/** Pod rule: a decided proposal leaves the bell and its room is told. */
export const PROPOSAL_SETTLE_REACTION_ID = "builtin:decided-proposal-settles";

/** Pod rule: an entity's move retires the undecided proposals it made moot. */
export const MOOT_PROPOSALS_REACTION_ID = "builtin:moot-proposals-retire";

/** Pod rule: a slot's move retires the proposals it made moot. */
export const MOOT_SLOT_PROPOSALS_REACTION_ID =
  "builtin:moot-slot-proposals-retire";

/** What the two retire rules share: only their WHEN and id differ. */
const MOOT_RETIRE = {
  via: { link: "subject" },
  do: { effect: "retire_moot" },
  // Its writes are acts, so a move another rule made moots proposals too.
  // Exempt from the depth cap: it only expires undecided proposals, and a
  // proposal's expiry satisfies no other, so it cannot loop.
  ...HEARS_EVERY_FACT,
  // On a subject's panel it would have nothing to say.
  quiet: true,
  alwaysOn: {
    why: "Without it a proposal no longer needed keeps waiting on you, and fails as stale if approved.",
  },
  source: "built_in",
  area: "proposals",
  enabled: true,
} as const;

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
    // A proposal of a space tells that space's people as it is filed; one of
    // no space has nobody of its own. It reads the proposal as it stands: one
    // already decided tells nobody.
    id: "builtin:pod-wide-proposal-told",
    title: "A proposal outside every space reaches the pod's owner and admins",
    when: { on: "fact", type: [OperationalEventTypes.PROPOSAL_CREATED.type] },
    via: { link: "subject" },
    do: { effect: "tell_pod_admins" },
    order: 98,
    // Each person is told once per proposal, so it cannot loop. Capped, a
    // proposal filed deep in a chain would wait with nobody told.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a proposal that belongs to no space waits for a decision and nobody is told.",
    },
    source: "built_in",
    area: "proposals",
    enabled: true,
  },
  {
    // A decided proposal (done: approved, auto-approved; lost: rejected,
    // expired, withdrawn, reverted) leaves the bell and its room hears it. A
    // receipt born `auto_approved` is no move: the effect plans nothing for it.
    id: PROPOSAL_SETTLE_REACTION_ID,
    title: "A decided proposal leaves your bell and tells its room",
    when: { subjectType: "proposal", category: ["done", "lost"] },
    via: { link: "subject" },
    do: { effect: "settle_proposal" },
    order: 100,
    // Its writes are acts, so a proposal another rule moved settles too.
    // Exempt from the depth cap: it moves nothing, so it cannot extend a
    // loop, and capped, a decision deep in a chain would stay in the bell.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a decided proposal stays in your bell as if undecided, and its room is never told.",
    },
    source: "built_in",
    area: "proposals",
    enabled: true,
  },
  {
    // An entity's move retires the undecided proposals it made moot. Only two
    // subject types can retire anything (`retireProposalsSatisfiedBy`): an
    // entity's status move, and a slot's move (the sibling rule below). Any
    // other subject's move retires nothing, so it must not queue a job. A
    // new retiring subject type needs a rule of its own here. The act is on
    // the thing that moved; the proposals move through their own door.
    id: MOOT_PROPOSALS_REACTION_ID,
    title: "A proposal a change made unnecessary is closed",
    when: { subjectType: "entity" },
    ...MOOT_RETIRE,
    order: 110,
  },
  {
    // The same retire, on a session's slot move (answered, handed back,
    // delivered, withdrawn): an agent's request to withdraw a step that waited
    // on the person asks nothing any more.
    id: MOOT_SLOT_PROPOSALS_REACTION_ID,
    title: "A proposal to drop your question closes once it is answered",
    when: { subjectType: "slot" },
    ...MOOT_RETIRE,
    order: 110,
  },
];
