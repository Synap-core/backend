/**
 * The built-in rules of one area (`area: "access"`). Access: where a space's
 * AI may write.
 * Joined into THE list by `BUILT_IN_REACTIONS` (`../../reactions.ts`), in
 * the fixed order (`order`, then `id`); a rule moved here keeps its id.
 */
import { OperationalEventTypes } from "@synap/events/event-types";
import type { BuiltInReaction } from "../../reactions.js";

export const ACCESS_REACTIONS: readonly BuiltInReaction<"access">[] = [
  {
    // The space's owner is told once per target. The fact is owed with the
    // claim that makes it the first (api `delivery-settings.ts`).
    id: "builtin:first-outside-post-told",
    title: "The first AI post to an outside channel tells the space's owner",
    when: {
      on: "fact",
      type: [OperationalEventTypes.WORKSPACE_FIRST_POSTED_OUTSIDE.type],
    },
    via: { link: "subject" },
    do: { effect: "notify", notification: "ai.proactive.insight" },
    order: 90,
    // An act that moves no status: told whatever caused the post.
    hearsUnchained: true,
    underChainGuard: false,
    source: "built_in",
    area: "access",
    enabled: true,
    alwaysOn: {
      why: "It is how you learn that an AI started to post somewhere outside: paused, nobody would be told.",
    },
  },
];
