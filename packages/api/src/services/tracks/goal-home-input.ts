/**
 * What a goal's start says and carries about its home (`goal-home.ts`): the
 * caller's choice, and the home an approved request opens. Apart from the
 * rules, so a door reads its input without loading the project door.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";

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
    /** Put the goal in this home, one the start offered. */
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

const spaceRef = z.object({ id: z.string(), name: z.string() });

/** The home an approved start opens, exactly as the person read it. */
const goalHomeOpeningSchema = z.object({
  name: z.string().min(1),
  record: goalHomeRecordSchema,
  spaces: z.array(spaceRef),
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
