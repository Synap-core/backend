/**
 * The built-in rules of one area (`area: "imports"`). Imports: what a
 * decision on an import's proposals does to the import run, and what a
 * reviewed import tells the person.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`).
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";
import { HEARS_EVERY_FACT } from "./hears.js";

/** Pod rule: an import with no proposal left to decide closes. */
export const DECLINED_IMPORT_RUN_REACTION_ID =
  "builtin:declined-import-run-closes";

export const IMPORTS_REACTIONS: readonly BuiltInReaction<"imports">[] = [
  {
    // The moves that settle a run's last open proposal without applying it.
    // The act is on the proposal's session; the run's own rules (import run,
    // at review, nothing pending or owed) are read from its rows by its close
    // or commit doors. The ended-run sweep stays the backstop.
    id: DECLINED_IMPORT_RUN_REACTION_ID,
    title: "An import with no proposal left to decide closes",
    when: {
      subjectType: "proposal",
      to: ["rejected", "withdrawn", "expired"],
    },
    via: { link: "subject" },
    do: { effect: "close_declined_import_run" },
    order: 120,
    // Its write is an act, so a proposal another rule expired settles the run
    // too. Exempt from the depth cap: it closes or commits one run once,
    // through doors that re-read the run, so it cannot loop.
    ...HEARS_EVERY_FACT,
    // The run's close carries this rule as its cause, so the rules about an
    // ended session still hear it, one link deeper.
    chains: true,
    alwaysOn: {
      why: "Without it an import with nothing left to decide stays waiting for review.",
    },
    source: "built_in",
    area: "imports",
    enabled: true,
  },
  {
    // The approval is the consent, so nothing at the approving door needs to
    // know about syncing. Only `approved`: an import that applied by itself
    // was not a person's yes.
    id: "builtin:approved-import-keeps-syncing",
    title: "A connection you chose to keep in sync goes on without asking",
    when: { subjectType: "proposal", to: ["approved"] },
    via: { link: "subject" },
    do: { effect: "keep_connection_syncing" },
    order: 121,
    // It earns one rule per connection, so it cannot loop.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it a connection you chose to keep in sync asks again at every sync.",
    },
    source: "built_in",
    area: "imports",
    enabled: true,
  },
  {
    id: "builtin:reviewed-import-is-summed-up",
    title: "An import you reviewed is summed up in your chat",
    when: {
      on: "fact",
      type: [OperationalEventTypes.HYDRATION_IMPORTED.type],
      // The home page renders first, then the message arrives.
      afterSeconds: 6,
    },
    via: { link: "subject" },
    do: { effect: "welcome_import" },
    order: 122,
    // It posts one message and imports nothing, so it cannot loop.
    ...HEARS_EVERY_FACT,
    alwaysOn: {
      why: "Without it an import ends in silence: nobody tells you what came in.",
    },
    source: "built_in",
    area: "imports",
    enabled: true,
  },
];
