/**
 * The built-in rules of one area (`area: "imports"`). Imports: what a
 * decision on an import's proposals does to the import run.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`).
 */
import type { BuiltInReaction } from "../../reactions.js";

/** Pod rule: an import run whose every proposal was declined closes (W1 S2). */
export const DECLINED_IMPORT_RUN_REACTION_ID =
  "builtin:declined-import-run-closes";

export const IMPORTS_REACTIONS: readonly BuiltInReaction<"imports">[] = [
  {
    // Was the `import-run-declined-close` reactor (intake follow-ups, session
    // d9cadfed). The moves that settle a run's last open proposal without
    // applying it. An act on the proposal's session (the move carries it):
    // every rule (an import run, at review, nothing pending, one rejected,
    // none applied, nothing owed) is the run's own, read from the rows by
    // its close (`closeDeclinedImportRun`, through the close door) or its
    // commit (`commitImportRun`, through the run's stage door). The
    // ended-run sweep stays the backstop.
    id: DECLINED_IMPORT_RUN_REACTION_ID,
    title: "An import whose every proposal you declined closes",
    when: {
      subjectType: "proposal",
      to: ["rejected", "withdrawn", "expired"],
    },
    via: { link: "subject" },
    do: { effect: "close_declined_import_run" },
    order: 120,
    // A proposal another rule expired settles the run too (the reactor
    // heard every writer); its write is an act.
    hearsUnchained: true,
    // The run's close carries this rule as its cause: the rules about an
    // ended session (criteria unmet, merged asks freed) still hear it, one
    // link deeper, as they heard the reactor's causeless close.
    chains: true,
    // Not under the chain-depth cap, as the reactor it replaces never was: it
    // closes (or commits) one import run once, through doors that re-read
    // the run, so it cannot loop; capped, a declined import deep in a chain
    // would stay at review.
    underChainGuard: false,
    alwaysOn: {
      why: "Without it an import whose every proposal you declined would stay at review instead of closing.",
    },
    source: "built_in",
    area: "imports",
    enabled: true,
  },
];
