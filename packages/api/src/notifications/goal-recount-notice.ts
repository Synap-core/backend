/**
 * "This check was wrongly counted as met" — the words of the one notice about
 * a goal's recount, sent by the built-in rule `builtin:recounted-goal-told`
 * (`@synap/jobs` reactions) through the `notify` effect.
 *
 * READ FROM THE GOAL'S ROW, never from the fact: what was counted is what
 * `goal-recount.ts` wrote on the goal (`metadata.recounted`) in the same write
 * that owed the fact, and whether the goal is reached is its status NOW, so a
 * goal reopened in between is never told as reached, nor an ended one as open.
 *
 * TO the goal's owner seat (`goalOwnerToAsk`), who may not be who started it,
 * and in their words: the numbers only when they may read all that was counted.
 */
import { db, eq, projectTracks } from "@synap/database";
import { trackStatusCategory } from "@synap-core/types/units";
import { goalOwnerToAsk } from "../services/tracks/goal-content.js";
import {
  COUNT_WITHHELD,
  goalCountKey,
  goalsHoldingUnread,
} from "../services/tracks/goal-count-reader.js";
import {
  DOES_NOT_PASS,
  readRecounted,
  type RecountedLine,
} from "../services/tracks/goal-recount-mark.js";
import {
  registerReactionNotice,
  type ReactionNoticeBuilder,
} from "../services/reactions/notify-effect.js";

/** Lowercase name first: the producer allowlist scans for it. */
const notificationType = "track.recounted" as const;
export const GOAL_RECOUNTED_NOTIFICATION_TYPE = notificationType;

/** Where an open goal stands after the lines above it. */
function openNext(lines: readonly RecountedLine[]): string {
  const kept = lines.filter((l) => l.keptBy !== undefined).length;
  if (kept === lines.length) return "Open the goal to change it.";
  return kept > 0
    ? "The goal is still open, and so is each check nobody had decided."
    : "The goal is still open, and so is the check.";
}

/** One check, in the words of who reads it. `counted`: what they may read. */
function lineFor(l: RecountedLine, counted: string, to: string): string {
  if (l.keptBy === undefined) return `“${l.statement}”: ${counted}`;
  return l.keptBy === to
    ? `You accepted “${l.statement}”. ${counted} It stays as you decided.`
    : `“${l.statement}” was accepted. ${counted} It stays as they decided.`;
}

export const goalRecountedNotice: ReactionNoticeBuilder = async ({
  target,
}) => {
  if (target.subjectType !== "track") return null;
  const [goal] = await db
    .select({
      id: projectTracks.id,
      name: projectTracks.name,
      userId: projectTracks.userId,
      status: projectTracks.status,
      metadata: projectTracks.metadata,
    })
    .from(projectTracks)
    .where(eq(projectTracks.id, target.subjectId))
    .limit(1);
  const recounted = readRecounted(goal?.metadata);
  if (!goal || !recounted || recounted.lines.length === 0) return null;
  const category = trackStatusCategory(goal.status);
  const to = await goalOwnerToAsk(goal);
  // The numbers were counted with the rights of the runs' owners.
  const count = (l: RecountedLine) => ({
    trackId: goal.id,
    profileSlug: l.profileSlug,
    ...(l.status ? { status: l.status } : {}),
  });
  const unread = await goalsHoldingUnread(recounted.lines.map(count), to);
  return {
    to,
    sourceType: "track",
    sourceId: goal.id,
    data: {
      trackId: goal.id,
      trackName: goal.name,
      lines: recounted.lines
        .map((l) =>
          lineFor(
            l,
            unread.has(goalCountKey(count(l)))
              ? `${DOES_NOT_PASS} ${COUNT_WITHHELD}`
              : l.counted,
            to
          )
        )
        .join(" "),
      next:
        category === "done"
          ? "The goal stays reached; reopen it if it is not."
          : category === "lost"
            ? "The goal stays closed."
            : openNext(recounted.lines),
    },
  };
};

/** Let the built-in rule send it. Called once at boot by apps/api. */
export function registerGoalRecountedNotice(): void {
  registerReactionNotice(GOAL_RECOUNTED_NOTIFICATION_TYPE, goalRecountedNotice);
}
