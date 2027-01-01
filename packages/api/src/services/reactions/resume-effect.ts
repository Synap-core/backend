/**
 * The `resume` effect (R3, an explicit-target effect): the target's pause
 * ends, through the held thing's OWN door (`resumeHeldThing`, the one resume
 * a hold's Wait and hold-resume already use: an entity's `applyStatusMove`, a
 * goal's `transitionStatus`, a session's `setSessionStatus`, a run's
 * `setRunStatus`), as the `system`, with the reaction's `cause`.
 *
 * Planned on the hold that stands (`listHolds`): no pause, or a pause that
 * recorded nowhere to go back to (`resumeTo`), is nothing to do. Applied as a
 * compare-and-set on THAT pause: under the held thing's row lock
 * (`lockHeldSubject`) the hold is read again, and a thing resumed and paused
 * again since the plan read it (another pause, maybe a person's) is left as
 * it is (`moved_meanwhile`), like a Wait's resume (`workers/waits.ts`). The hold's own Waits then find the
 * pause gone and end `superseded` (`left_pause`) on their next read.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import {
  db,
  eq,
  lifecycleTransitionOutbox,
  listHolds,
  lockHeldSubject,
  type CurrentHold,
} from "@synap/database";
import { resumeHeldThing } from "@synap/jobs/workers/hold-resume.js";
import {
  targetedReactionEffect,
  type MovableTarget,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import type { LifecycleCategory } from "@synap-core/types/lifecycle";
import { isPlannedMove } from "@synap/jobs/utils/reactions.js";
import { readEffectTarget } from "./effect-targets.js";

type Executor = Parameters<typeof listHolds>[0];

/** The pause standing on the target (its kind's own lifecycle), or null. */
export async function holdOfTarget(
  executor: Executor,
  target: MovableTarget
): Promise<CurrentHold | null> {
  const [h] = await listHolds(executor, {
    subjects: [
      {
        subjectType: target.subjectType,
        subjectId: target.subjectId,
        facetId: null,
      },
    ],
  });
  return h ?? null;
}

/**
 * The category of the status a pause goes back to: the category the pausing
 * move left (`fromCategory` of the hold's own transition, which recorded
 * `resumeTo` as the status it left). Null when that move is not on file or
 * left another status: the resume is then not planned (it cannot say
 * whether it closes the thing, D3).
 */
async function resumeCategory(
  hold: CurrentHold
): Promise<LifecycleCategory | null> {
  const [row] = await db
    .select({ transition: lifecycleTransitionOutbox.transition })
    .from(lifecycleTransitionOutbox)
    .where(eq(lifecycleTransitionOutbox.transitionId, hold.transitionId))
    .limit(1);
  const t = (
    typeof row?.transition === "string"
      ? JSON.parse(row.transition)
      : row?.transition
  ) as { from?: string | null; fromCategory?: LifecycleCategory | null } | null;
  return t && t.from === hold.hold.resumeTo ? (t.fromCategory ?? null) : null;
}

export const resumeEffect: TargetedEffect<"resume"> = {
  key: "resume",
  async planFor(target) {
    if (
      target.subjectType === "automation" ||
      target.subjectType === "automation_run" ||
      target.subjectType === "apiKey"
    )
      return null;
    const hold = await holdOfTarget(db, target);
    const to = hold?.hold.resumeTo;
    if (!hold || !to) return null;
    const toCategory = await resumeCategory(hold);
    if (!toCategory) return null;
    const facts = await readEffectTarget(target);
    const name = facts?.name ?? null;
    const it = name ? `“${name}”` : "it";
    return {
      target,
      to,
      toCategory,
      expectedFrom: hold.status,
      ownerUserId: hold.userId,
      detail: { holdTransitionId: hold.transitionId },
      say: {
        name: name ?? "",
        applied: `Resumed ${it}: an automation ended its pause.`,
      },
    };
  },
  async apply(write, ctx) {
    // A resume is a move (its plan writes no `kind`): its target is a thing
    // a status door moves, never an act's wider target.
    if (!isPlannedMove(write)) {
      return {
        status: "refused" as const,
        detail: "a resume is a move, not an act",
      };
    }
    const target = write.target;
    let afterCommit: (() => Promise<void>) | null = null;
    const outcome = await db.transaction(async (tx) => {
      // The held thing's own row first (the lock order every pause door
      // takes, as a Wait's resume does, `workers/waits.ts`): under it, the
      // pause read again is the one that stands, and nobody re-pauses the
      // thing between this read and the move.
      await lockHeldSubject(tx, target);
      const hold = await holdOfTarget(tx, target);
      if (
        !hold ||
        hold.transitionId !== write.detail.holdTransitionId ||
        hold.status !== write.expectedFrom
      ) {
        return {
          status: "moved_meanwhile" as const,
          detail: `the pause the plan read (${String(write.detail.holdTransitionId)}) no longer stands`,
        };
      }
      const done = await resumeHeldThing(
        tx,
        hold,
        `An automation resumed it: ${ctx.reaction.title}.`,
        { cause: ctx.cause }
      );
      if (!done.moved) {
        return {
          status: "moved_meanwhile" as const,
          detail: `${target.subjectType} no longer ${write.expectedFrom}`,
        };
      }
      afterCommit = done.afterCommit;
      return { status: "applied" as const, transitionIds: [] };
    });
    await (afterCommit as (() => Promise<void>) | null)?.();
    return outcome;
  },
};

export const resumeReactionEffect = targetedReactionEffect(resumeEffect);
