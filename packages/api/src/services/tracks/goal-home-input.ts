/**
 * What a goal's start says and carries about its home (`goal-home.ts`): the
 * caller's choice, and the home an approved request opens. Apart from the
 * rules, so a door reads its input without loading the project door.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";

/** The key of `projects.metadata` that says which template opened a home. */
export const GOAL_HOME_KEY = "goalHome" as const;

export const goalHomeRecordSchema = z.object({
  /** The goal template (a playbook) that opened it. */
  playbookId: z.string().min(1),
  /** The answers its name was made with, by param. */
  answers: z.record(z.string(), z.string()),
});
export type GoalHomeRecord = z.infer<typeof goalHomeRecordSchema>;

/** What a caller says about the home, at a start. */
export const goalHomeChoiceSchema = z
  .object({
    /** Put the goal in this home, one the start offered; an ended one opens again. */
    projectId: z.string().uuid().optional(),
    /** Open a new home although one may be there. */
    open: z.literal(true).optional(),
    /** The new home's name, when the template's is taken. */
    name: z.string().trim().min(1).max(200).optional(),
    /** Start although a space the goal needs cannot be used. */
    withoutSpaces: z.literal(true).optional(),
  })
  .strict()
  .refine((c) => !(c.projectId && (c.open || c.name)), {
    message: "Pass projectId, or open (with a name), not both.",
  });
export type GoalHomeChoice = z.infer<typeof goalHomeChoiceSchema>;

/**
 * The home an approved request opens. Ids only for its spaces: whoever reads
 * the request is told the names THEY can see (`goal-home-words.ts`).
 */
const goalHomeOpeningSchema = z.object({
  name: z.string().min(1),
  record: goalHomeRecordSchema,
  spaceIds: z.array(z.string()),
  /** The homes the asker was shown and chose to leave. */
  besides: z.array(z.string()),
});
export type GoalHomeOpening = z.infer<typeof goalHomeOpeningSchema>;

/**
 * The home an approved request opens, or `null` when it opens none.
 * Unreadable is refused, never read as "no home".
 */
export function approvedGoalHome(raw: unknown): GoalHomeOpening | null {
  const opens = (raw as { opens?: unknown } | null | undefined)?.opens;
  if (opens === undefined || opens === null) return null;
  const parsed = goalHomeOpeningSchema.safeParse(opens);
  if (parsed.success) return parsed.data;
  throw new TRPCError({
    code: "CONFLICT",
    message:
      "This request's record of the sub-project it opens cannot be read. Nothing was started. Reject it, then start the goal again.",
  });
}

/** Did the person say yes to opening an ended home again? */
export const approvedReopen = (raw: unknown): boolean =>
  (raw as { existing?: { reopen?: unknown } } | null | undefined)?.existing
    ?.reopen === true;

/** Where a request says its home, in the reader's words. */
export const GOAL_HOME_WORDS_KEY = "subProject" as const;
/** Where a request says the project it moves its goal to (`goal-move-words`). */
export const GOAL_MOVE_WORDS_KEY = "movesTo" as const;

/**
 * A reviewer reads the home and the move in words, so what they send back no
 * longer holds them. That is not a decision to drop them: put them back as
 * they were stored. The words themselves are never kept, on any goal request:
 * only the pod writes them, for one reader, and the title is trusted as the
 * pod's when they are there (`saysMoreThanTheGoal`, readings/title.ts).
 */
export function keepGoalRequest(
  before: unknown,
  after: Record<string, unknown>
): void {
  const inner = (v: unknown) =>
    (v as { data?: Record<string, unknown> } | null)?.data;
  const stored = inner(before);
  const next = inner(after);
  if (!stored || !next) return;
  for (const [key, words] of [
    ["home", GOAL_HOME_WORDS_KEY],
    ["move", GOAL_MOVE_WORDS_KEY],
  ] as const) {
    if (stored[key]) next[key] = stored[key];
    delete next[words];
  }
}
