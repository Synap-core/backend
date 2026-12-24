/**
 * What a close, a delivered thing or an answer does to what waited on it, for
 * suites that build the event by hand: the REAL built-in rules are matched
 * (`BUILT_IN_REACTIONS`) and their effect applied; a goal's end is still the
 * hand-wired reactor. The effect's `plan` (which only reads the target's
 * owner for the log) is not run here: the rule's own job is proven by
 * `services/reactions/__tests__/converted-notice-reactors.pglite.test.ts`.
 */
import {
  BUILT_IN_REACTIONS,
  factReactionMatches,
  reactionMatches,
  type ReactionDeclaration,
} from "@synap/jobs/utils/reactions.js";
import type { SideEffectPayload } from "@synap/events";
import { sessionUnblockNotifyReactor } from "../notifications/session-unblock-reactor.js";
import {
  recheckAnswerReactionEffect,
  tellUnblockedReactionEffect,
} from "../services/reactions/unblock-effects.js";

const EFFECTS = {
  tell_unblocked: tellUnblockedReactionEffect,
  recheck_answer: recheckAnswerReactionEffect,
};

function rulesFor(ev: SideEffectPayload): ReactionDeclaration[] {
  const d = ev.data ?? {};
  return BUILT_IN_REACTIONS.filter((r) => {
    if (!(r.do.effect in EFFECTS)) return false;
    if (ev.action === "transition") {
      return reactionMatches(r, {
        subjectType: ev.subjectType as "entity",
        to: d.to as string,
        category: d.category as "done",
        role: (d.role as string | null) ?? null,
      });
    }
    // As the effect's plan does: an answer naming no target re-checks nothing.
    if (r.do.effect === "recheck_answer" && !d.unblocksTarget) return false;
    return factReactionMatches(r, {
      type: `${ev.subjectType}.${ev.action}.completed`,
      data: d,
    });
  });
}

export function unblockHears(ev: SideEffectPayload): boolean {
  return rulesFor(ev).length > 0 || !!sessionUnblockNotifyReactor.match!(ev);
}

export async function hearUnblock(ev: SideEffectPayload): Promise<void> {
  if (sessionUnblockNotifyReactor.match!(ev)) {
    await sessionUnblockNotifyReactor.handler(ev, {} as never);
    return;
  }
  for (const rule of rulesFor(ev)) {
    await EFFECTS[rule.do.effect as keyof typeof EFFECTS].apply(
      {
        kind: "act",
        target: {
          subjectType: ev.subjectType as "focus_session",
          subjectId: ev.subjectId!,
        },
        to: rule.do.effect,
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: ev.userId!,
        detail: { data: ev.data },
        say: { name: "it", applied: "" },
      },
      {} as never
    );
  }
}
