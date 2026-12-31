/**
 * The `notify` effect (R3, an explicit-target effect): the target's owner is
 * told, through THE notification door (`NotificationService.create`: the
 * person's routing, mutes, quiet hours and the type's dedupe all apply).
 * It moves nothing: an ACT (`kind: "act"`), so two rules telling the same
 * owner the same thing about one target send one notice, and D3 never
 * applies.
 *
 * WHAT IT SAYS is the notification type's own: a type a rule may send
 * registers a NOTICE BUILDER ({@link registerReactionNotice}) that reads the
 * target's rows and returns the notice, or null when there is nothing to say
 * (the criteria-unmet reactor's "re-derived, never trusted" rule: a replayed
 * or hand-made move never makes a phone ring by itself). A type with no
 * builder, or one the registry does not declare, is not planned: a rule
 * cannot send words nobody wrote.
 *
 * Exactly once per rule, move and target: the builder's `groupKey` (default:
 * the rule, the move and the target) is the type's dedupe key, which the door
 * honours only for a type that declares a dedupe window (`dedupeWindowMs`).
 * The reactions job retries the whole move when any write throws, so a type
 * with no window is NOT planned: a rule cannot send it at all.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import {
  targetedReactionEffect,
  type EffectTarget,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import type { ReactionTrigger } from "@synap/jobs/utils/reactions.js";
import { getNotificationDef } from "../../notifications/registry.js";
import {
  NotificationService,
  type CreateNotificationInput,
} from "../../notifications/NotificationService.js";
import { readEffectTarget, type EffectTargetFacts } from "./effect-targets.js";

/** What a builder returns: the notice, minus who and the type. */
export type ReactionNotice = Omit<
  CreateNotificationInput,
  "type" | "userId" | "workspaceId"
> & {
  /** Who is told, when it is not the target's owner (a goal's owner seat). */
  to?: string;
};

/**
 * Build the notice a rule sends about `target`, read from its rows (never
 * from the move's payload). Null: nothing to say this time. `transition` is
 * what fired the rule, a move or a durable fact (R4): read only what both
 * carry (`transitionId`, the subject, `workspaceId`, `occurredAt`).
 */
export type ReactionNoticeBuilder = (input: {
  target: EffectTarget;
  facts: EffectTargetFacts;
  transition: ReactionTrigger;
}) => Promise<ReactionNotice | null>;

/** A notice an area declares; apps/api registers every one in one loop. */
export interface ReactionNoticeDeclaration {
  type: string;
  build: ReactionNoticeBuilder;
}

const builders = new Map<string, ReactionNoticeBuilder>();

/** Let rules send this notification type, with these words. */
export function registerReactionNotice(
  type: string,
  build: ReactionNoticeBuilder
): void {
  builders.set(type, build);
}

/** Tests only. */
export function resetReactionNoticesForTests(): void {
  builders.clear();
}

/** The default dedupe group: one notice per rule, move and target. */
export function reactionNoticeGroupKey(
  reactionId: string,
  transitionId: string,
  target: EffectTarget
): string {
  return `reaction:${reactionId}:${transitionId}:${target.subjectType}:${target.subjectId}`;
}

export const notifyEffect: TargetedEffect<"notify"> = {
  key: "notify",
  async planFor(target, { notification }, { reaction, transition }) {
    const build = builders.get(notification);
    const def = getNotificationDef(notification);
    // Exactly once needs the type's dedupe window: the reactions job retries
    // the WHOLE move when any of its writes throws, and a notice with no
    // window would be sent again. Such a type is not planned.
    if (!build || !def?.dedupeWindowMs) return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    const built = await build({ target, facts, transition });
    if (!built) return null;
    const { to, ...notice } = built;
    const it = facts.name ? `“${facts.name}”` : "it";
    return {
      kind: "act",
      target,
      to: `notify:${notification}`,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: to ?? facts.ownerUserId,
      detail: {
        notification,
        workspaceId: facts.workspaceId,
        notice: {
          ...notice,
          groupKey:
            notice.groupKey ??
            reactionNoticeGroupKey(
              reaction.id,
              transition.transitionId,
              target
            ),
        },
      },
      say: {
        name: facts.name ?? "",
        applied: `Told you about ${it}.`,
      },
    };
  },
  async apply(write) {
    const id = await NotificationService.create({
      ...(write.detail.notice as ReactionNotice),
      type: String(write.detail.notification),
      userId: write.ownerUserId,
      workspaceId: (write.detail.workspaceId as string | null) ?? null,
      rethrowFailure: true,
    });
    // No id is the door's refusal (an unknown type, a mute, a duplicate
    // inside the type's window), said by its own log. A row it could not
    // write throws, and the job is retried.
    return id
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const notifyReactionEffect = targetedReactionEffect(notifyEffect);
