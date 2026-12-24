/**
 * The proposals area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop). Unfilled, a rule's writes are skipped
 * and logged `effect_unavailable`.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { settleProposalEffect } from "../../../notifications/proposal-settle-reactor.js";
import { retireMootEffect } from "../../proposals/retire-satisfied-reactor.js";
import { meetOutcomesReactionEffect } from "../meet-outcomes-effect.js";

export const PROPOSALS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // An outcome met wherever it was filed (pod default 3) goes through THE
  // done door.
  meetOutcomesReactionEffect,
  // W1 S2: a decided proposal leaves the bell and its room is told
  // (`builtin:decided-proposal-settles`), and a move retires the proposals
  // it made moot (`builtin:moot-proposals-retire`). Were hand-wired reactors.
  settleProposalEffect,
  retireMootEffect,
];
