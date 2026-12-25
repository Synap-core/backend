/**
 * The built-in rules of one area (`area: "access"`). Joined into THE list by
 * `BUILT_IN_REACTIONS` (`../../reactions.ts`).
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";

export const ACCESS_REACTIONS: readonly BuiltInReaction<"access">[] = [
  {
    // W1 S4: was the `access-block-lift` reactor on the same owed fact. "Not
    // now" lifts too: the door the card offered is gone.
    id: "builtin:decided-access-lifts-block",
    title: "Your decision on an access request unblocks the session",
    when: {
      on: "fact",
      type: [OperationalEventTypes.ACCESS_REQUEST_DECIDED.type],
    },
    via: { link: "subject" },
    do: { effect: "lift_access_block" },
    order: 43,
    hearsUnchained: true,
    // Not under the chain cap: it lifts the open blocks once, through
    // `session-blocks.ts`. Capped, a decided request left its session blocked.
    underChainGuard: false,
    alwaysOn: {
      why: "Without it a session stays blocked on a request you already decided.",
    },
    source: "built_in",
    area: "access",
    enabled: true,
  },
];
