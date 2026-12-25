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
    // The moves that settle a run's last open proposal without applying it.
    // The act is on the proposal's session; the run's own rules (import run,
    // at review, nothing pending or owed) are read from its rows by its close
    // or commit doors. The ended-run sweep stays the backstop.
    id: DECLINED_IMPORT_RUN_REACTION_ID,
    title: "An import whose every proposal you declined closes",
    when: {
      subjectType: "proposal",
      to: ["rejected", "withdrawn", "expired"],
    },
    via: { link: "subject" },
    do: { effect: "close_declined_import_run" },
    order: 120,
    // Its write is an act, so a proposal another rule expired settles the run too.
    hearsUnchained: true,
    // The run's close carries this rule as its cause, so the rules about an
    // ended session still hear it, one link deeper.
    chains: true,
    // Exempt from the depth cap: it closes or commits one run once, through
    // doors that re-read the run, so it cannot loop.
    underChainGuard: false,
    alwaysOn: {
      why: "Without it an import whose every proposal you declined would stay at review instead of closing.",
    },
    source: "built_in",
    area: "imports",
    enabled: true,
  },
];
