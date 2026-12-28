/**
 * The `push_needs_you` effect: an agent's hand-over, owed as
 * `focus_session.needs_you_raised`, is pushed to the person it names. It
 * moves nothing: the push producer and THE notification door do the work
 * (`pushNeedsYouRaised`, which reads the slots as they stand now). A failed
 * write throws, so the reactions job is retried.
 *
 * ONCE PER FACT, read or not (`once-per-fact.ts`). The producer's group key
 * only holds back a repeat while the first card is unread. A fact the window
 * suppressed is spent too; a new fact has its own key, and the window applies
 * to it as before.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  pushNeedsYouRaised,
  type NeedsYouRaised,
} from "../focus-sessions/needs-you-raised.js";
import { readEffectTarget } from "./effect-targets.js";
import { oncePerFact } from "./once-per-fact.js";

export const pushNeedsYouReactionEffect: ReactionEffect = {
  key: "push_needs_you",
  async plan() {
    return [];
  },
  async planFact(fact) {
    const raised = fact.data as unknown as NeedsYouRaised;
    const target = {
      subjectType: "focus_session" as const,
      subjectId: fact.subjectId,
    };
    const facts = await readEffectTarget(target);
    if (!facts) return [];
    const name = facts.name ?? "";
    return [
      {
        kind: "act",
        target,
        to: "push_needs_you",
        toCategory: "active",
        expectedFrom: null,
        // The person it was handed to: an agent-started run's session is the
        // agent's.
        ownerUserId: raised.recipientUserId,
        detail: { raised },
        say: { name, applied: `Told you what “${name}” needs.` },
      },
    ];
  },
  async apply(write, ctx) {
    return oncePerFact(write, ctx, async () =>
      (await pushNeedsYouRaised(write.detail.raised as NeedsYouRaised))
        ? { status: "applied", transitionIds: [] }
        : { status: "unchanged" }
    );
  },
};
