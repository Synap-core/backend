/**
 * Four built-in rules hear moves other suites drive for their own rule: a
 * decided proposal settles (`settle_proposal`, any proposal decided), an
 * entity's or a slot's move retires what it made moot (`retire_moot`), an
 * import with nothing left to decide closes (`close_declined_import_run`), a
 * thing's move is noted in the rooms that name it (`tell_other_rooms`). In a
 * suite that tests another rule, their effects are not under test: these stand-ins plan
 * nothing, so the suite's counts and reaction log stay its own rule's (an
 * unregistered effect would log `effect_unavailable` on every move).
 *
 * Their own suites drive the real effects:
 * `services/reactions/__tests__/proposal-rules-delivered-twice.pglite.test.ts`,
 * `converted-notice-reactors.pglite.test.ts` (the rooms) and each former reactor's test.
 */
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";

export function registerInertProposalRules(): void {
  for (const key of [
    "settle_proposal",
    "retire_moot",
    "close_declined_import_run",
    "tell_other_rooms",
  ] as const) {
    registerReactionEffect({
      key,
      plan: async () => [],
      apply: async () => ({ status: "unchanged" }),
    });
  }
}
