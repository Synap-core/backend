/**
 * The `converge_asks` effect: the session's room is converged on its asks by
 * THE room projector (`focus-sessions/room-projector.ts`, decision 36d5d901),
 * the one writer of an ask's card. What moved names the session: the session,
 * or one of its slots (`<session id>/<slot key>`). An act: it moves no status.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { projectRoomAsks } from "../focus-sessions/room-projector.js";
import { readEffectTarget } from "./effect-targets.js";

export const convergeAsksEffect: TargetedEffect<"converge_asks"> = {
  key: "converge_asks",
  async planFor(target) {
    const sessionId = target.subjectId.split("/")[0]!;
    const session = {
      subjectType: "focus_session" as const,
      subjectId: sessionId,
    };
    const facts = await readEffectTarget(session);
    if (!facts) return null;
    const name = facts.name ?? "";
    return {
      kind: "act",
      target: session,
      to: "converge_asks",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: {},
      say: {
        name,
        applied: `Updated the questions in the room of “${name}”.`,
      },
    };
  },
  async apply(write) {
    return (await projectRoomAsks(write.target.subjectId))
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const convergeAsksReactionEffect =
  targetedReactionEffect(convergeAsksEffect);
