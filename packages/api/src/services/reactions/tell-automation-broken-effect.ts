/**
 * The `tell_automation_broken` effect (`builtin:turned-off-automation-told`):
 * the pod turned an automation off, and the people it works for are told
 * (`notifyAutomationBroken`, which reads the row and tells each breakage once).
 *
 * Not `notify`: that one tells one owner, and a space's automation is the whole
 * space's. A failed read throws, so the job is retried.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { notifyAutomationBroken } from "../automations/notify-automation-broken.js";

export const tellAutomationBrokenReactionEffect: ReactionEffect = {
  key: "tell_automation_broken",
  // A fact rule only: a move asks for nothing.
  async plan() {
    return [];
  },
  async planFact(fact) {
    return [
      {
        kind: "act",
        target: { subjectType: "automation", subjectId: fact.subjectId },
        to: "tell_automation_broken",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: fact.userId,
        detail: { brokeAt: fact.occurredAt },
        say: {
          name: "an automation",
          applied:
            "Told the people it works for that an automation was turned off.",
        },
      },
    ];
  },
  async apply(write) {
    return (await notifyAutomationBroken(
      write.target.subjectId,
      new Date(String(write.detail.brokeAt))
    ))
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
