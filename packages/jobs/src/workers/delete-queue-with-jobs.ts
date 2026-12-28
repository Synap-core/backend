import type PgBoss from "pg-boss";
import { db, drizzleSql } from "@synap/database";

/**
 * Delete a queue and every job it still holds, finished or not.
 *
 * pg-boss 10's `deleteQueue` removes the queue row BEFORE it drops the queue's
 * job table, and the foreign key between them is `ON DELETE RESTRICT`: with one
 * job left, a completed one included, it throws and the queue stays.
 */
export async function deleteQueueWithJobs(
  boss: Pick<PgBoss, "deleteQueue">,
  name: string
): Promise<void> {
  await db.execute(drizzleSql`DELETE FROM pgboss.job WHERE name = ${name}`);
  await boss.deleteQueue(name);
}
