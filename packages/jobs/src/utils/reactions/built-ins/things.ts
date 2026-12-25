/**
 * The built-in rules of one area (`area: "things"`). Things: what a thing's own move makes (a repeating item's next one).
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { REPEAT_PROPERTY } from "@synap-core/types/repeat";
import type { BuiltInReaction } from "../../reactions.js";

export const THINGS_REACTIONS: readonly BuiltInReaction<"things">[] = [
  {
    // Recurring items, the close half: was the `repeat-next` reactor on the
    // status door's event. The effect reads the thing again (it must still
    // carry a `repeat` and stand closed) and the door makes at most one next
    // item, so a redelivered move answers `exists`. The past-due half stays
    // the hourly sweep (`workers/repeat-next.ts`).
    id: "builtin:closed-repeat-makes-next",
    title: "A repeating item that is closed makes its next one",
    when: {
      subjectType: "entity",
      category: ["done", "lost"],
      ownLifecycle: true,
      notFromCategory: ["done", "lost"],
      // The effect re-reads it (`create-next-occurrence-effect.ts`).
      carries: REPEAT_PROPERTY,
    },
    via: { link: "subject" },
    do: { effect: "create_next_occurrence" },
    order: 60,
    // The reactor it replaces heard every close, whoever made it: a stage's
    // approved work or a roll-up closing a repeating thing must still make
    // its next one. Safe: the effect is an act and moves no status.
    hearsUnchained: true,
    source: "built_in",
    area: "things",
    enabled: true,
  },
];
