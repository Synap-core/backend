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
  type ReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import type {
  PlannedWrite,
  ReactionDeclaration,
  ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";
import { getNotificationDef } from "../../notifications/registry.js";
import {
  NotificationService,
  type CreateNotificationInput,
} from "../../notifications/NotificationService.js";
import {
  readEffectTarget,
  type EffectTargetFacts,
  type NoticeTarget,
} from "./effect-targets.js";

/** What a builder returns: the notice, minus who and the type. */
export type ReactionNotice = Omit<
  CreateNotificationInput,
  "type" | "userId" | "workspaceId"
>;

/**
 * Build the notice a rule sends about `target`, read from its rows (never
 * from the move's payload). Null: nothing to say this time. `transition` is
 * what fired the rule, a move or a durable fact (R4): read only what both
 * carry (`transitionId`, the subject, `workspaceId`, `occurredAt`). What no
 * row keeps (how an outside post started) is read off the durable fact.
 */
export type ReactionNoticeBuilder = (input: {
  target: NoticeTarget;
  facts: EffectTargetFacts;
  transition: ReactionTrigger;
}) => Promise<ReactionNotice | null>;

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
  target: NoticeTarget
): string {
  return `reaction:${reactionId}:${transitionId}:${target.subjectType}:${target.subjectId}`;
}

async function planNotice(
  target: NoticeTarget,
  notification: string,
  {
    reaction,
    transition,
  }: { reaction: ReactionDeclaration; transition: ReactionTrigger }
): Promise<PlannedWrite | null> {
  const build = builders.get(notification);
  const def = getNotificationDef(notification);
  // Exactly once needs the type's dedupe window: the reactions job retries
  // the WHOLE move when any of its writes throws, and a notice with no
  // window would be sent again. Such a type is not planned.
  if (!build || !def?.dedupeWindowMs) return null;
  const facts = await readEffectTarget(target);
  if (!facts) return null;
  const notice = await build({ target, facts, transition });
  if (!notice) return null;
  const it = facts.name ? `“${facts.name}”` : "it";
  return {
    kind: "act",
    target,
    to: `notify:${notification}`,
    toCategory: "active",
    expectedFrom: null,
    ownerUserId: facts.ownerUserId,
    detail: {
      notification,
      workspaceId: facts.workspaceId,
      notice: {
        ...notice,
        groupKey:
          notice.groupKey ??
          reactionNoticeGroupKey(reaction.id, transition.transitionId, target),
      },
    },
    say: {
      name: facts.name ?? "",
      applied: `Told you about ${it}.`,
    },
  };
}

export const notifyEffect: TargetedEffect<"notify"> = {
  key: "notify",
  planFor: (target, { notification }, source) =>
    planNotice(target, notification, source),
  async apply(write) {
    const id = await NotificationService.create({
      ...(write.detail.notice as ReactionNotice),
      type: String(write.detail.notification),
      userId: write.ownerUserId,
      workspaceId: (write.detail.workspaceId as string | null) ?? null,
    });
    // The door never throws: no id is its refusal (an unknown type, a mute,
    // a duplicate inside the type's window), said by its own log.
    return id
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

const aboutThings = targetedReactionEffect(notifyEffect);

/** A fact about a SPACE is told to its owner: no door moves one, so only here. */
export const notifyReactionEffect = {
  ...aboutThings,
  async planFact(fact, reaction) {
    if (fact.subjectType !== "workspace" || reaction.via.link !== "subject") {
      return aboutThings.planFact!(fact, reaction);
    }
    if (reaction.do.effect !== "notify") return [];
    const write = await planNotice(
      { subjectType: "workspace", subjectId: fact.subjectId },
      reaction.do.notification,
      { reaction, transition: fact }
    );
    return write ? [write] : [];
  },
} satisfies ReactionEffect;
