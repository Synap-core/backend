/**
 * A skill that ran is counted on its row: the two counters are merged into the
 * metadata as it is NOW, in one statement. A run can last minutes, so writing
 * back the bag read before it would undo every edit made meanwhile.
 */
import { db, drizzleSql, eq, skills } from "@synap/database";

/** The metadata keys a run writes; an edit's judge leaves them out. */
export const RUN_COUNTER_KEYS = ["executionCount", "lastTestedAt"] as const;

export async function countARun(skillId: string): Promise<void> {
  await db
    .update(skills)
    .set({
      metadata: drizzleSql`coalesce(${skills.metadata}, '{}'::jsonb) || jsonb_build_object(
        'executionCount', (CASE WHEN jsonb_typeof(${skills.metadata}->'executionCount') = 'number'
            AND (${skills.metadata}->>'executionCount') ~ '^[0-9]{1,9}$'
          THEN (${skills.metadata}->>'executionCount')::int ELSE 0 END) + 1,
        'lastTestedAt', ${new Date().toISOString()}::text
      )`,
      updatedAt: new Date(),
    })
    .where(eq(skills.id, skillId));
}
