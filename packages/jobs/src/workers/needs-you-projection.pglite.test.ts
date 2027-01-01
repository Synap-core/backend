/**
 * A burst of events about one person is at most two recomputes, on the REAL
 * pg-boss over its REAL schema in PGlite: the first event's, and one that
 * starts after the last of them, so none is lost.
 */
import { beforeAll, expect, it } from "vitest";
import PgBoss from "pg-boss";
import { PGlite } from "@electric-sql/pglite";
import {
  NEEDS_YOU_PROJECTION_QUEUE,
  sendNeedsYouProjection,
} from "./needs-you-projection.js";

const client = new PGlite();
let boss: PgBoss;

beforeAll(async () => {
  await client.exec(PgBoss.getConstructionPlans("pgboss"));
  boss = new PgBoss({
    schema: "pgboss",
    migrate: false,
    supervise: false,
    schedule: false,
    db: {
      executeSql: async (text: string, values: unknown[]) =>
        (values?.length
          ? await client.query(text, values)
          : (await client.exec(text)).at(-1)) as { rows: unknown[] },
    } as PgBoss.Db,
  });
  await boss.start();
  await boss.createQueue(NEEDS_YOU_PROJECTION_QUEUE);
}, 60_000);

const jobsOf = async (userId: string) =>
  (
    await client.query<{ ahead: boolean }>(
      `select start_after > now() as ahead from pgboss.job
       where name = $1 and data->>'userId' = $2 order by start_after`,
      [NEEDS_YOU_PROJECTION_QUEUE, userId]
    )
  ).rows;

it("100 events for one person are two reads, the second after the last", async () => {
  // Start early in a 10-second slot, so the burst sits inside one.
  const into = Date.now() % 10_000;
  if (into > 3_000)
    await new Promise((done) => setTimeout(done, 10_050 - into));
  const send = (userId: string) =>
    sendNeedsYouProjection(boss, { userId, family: "proposal", factId: null });
  for (let i = 0; i < 100; i++) await send("ann");
  // Read right after the last event: one could run at once, one is ahead.
  expect(await jobsOf("ann")).toEqual([{ ahead: false }, { ahead: true }]);
  // Another person's is their own.
  await send("bob");
  expect(await jobsOf("bob")).toHaveLength(1);
}, 60_000);
