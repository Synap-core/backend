/**
 * The `push_needs_you` effect (W1 S4): an agent's hand-over, owed as
 * `focus_session.needs_you_raised`, is pushed to the person it names. It
 * moves nothing: the push producer and THE notification door do the work
 * (`pushNeedsYouRaised`, which reads the slots as they stand now). A failed
 * write throws, so the reactions job is retried.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  pushNeedsYouRaised,
  type NeedsYouRaised,
} from "../focus-sessions/needs-you-raised.js";
import { readEffectTarget } from "./effect-targets.js";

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
  async apply(write) {
    const told = await pushNeedsYouRaised(
      write.detail.raised as NeedsYouRaised
    );
    return told
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
