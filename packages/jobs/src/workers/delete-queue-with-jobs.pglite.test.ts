/**
 * A retired queue goes away with the jobs it still holds, on the REAL pg-boss
 * over its REAL schema in PGlite. The first test is the live failure of 28 Dec
 * 2026: `deleteQueue` alone refuses while one finished job is left. The day it
 * fails, pg-boss deletes the jobs itself and `deleteQueueWithJobs` can go.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import PgBoss from "pg-boss";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client;
  return { ...actual, db: drizzle(client) };
});

import { deleteQueueWithJobs } from "./delete-queue-with-jobs.js";

const RETIRED = "retired-poll";
const KEPT = "kept-work";
let boss: PgBoss;
const client = () => h.client as PGlite;

beforeAll(async () => {
  await client().exec(PgBoss.getConstructionPlans("pgboss"));
  boss = new PgBoss({
    schema: "pgboss",
    migrate: false,
    supervise: false,
    schedule: false,
    db: {
      executeSql: async (text: string, values: unknown[]) =>
        (values?.length
          ? await client().query(text, values)
          : (await client().exec(text)).at(-1)) as { rows: unknown[] },
    } as PgBoss.Db,
  });
  await boss.start();
}, 60_000);

const jobsOf = async (name: string) =>
  (await client().query("SELECT id FROM pgboss.job WHERE name = $1", [name]))
    .rows.length;

beforeEach(async () => {
  for (const name of [RETIRED, KEPT]) await deleteQueueWithJobs(boss, name);
  for (const name of [RETIRED, KEPT]) {
    await boss.createQueue(name);
    await boss.send(name, {});
    await boss.send(name, {});
    const [job] = await boss.fetch<object>(name);
    await boss.complete(name, job!.id);
  }
});

describe("deleting a retired queue", () => {
  it("pg-boss alone refuses while a job is left", async () => {
    await expect(boss.deleteQueue(RETIRED)).rejects.toThrow(/q_fkey/);
    expect(await boss.getQueue(RETIRED)).toBeTruthy();
  });

  it("goes with its finished and waiting jobs, and no other queue's", async () => {
    await deleteQueueWithJobs(boss, RETIRED);
    expect(await boss.getQueue(RETIRED)).toBeFalsy();
    expect(await jobsOf(RETIRED)).toBe(0);
    expect(await boss.getQueue(KEPT)).toBeTruthy();
    expect(await jobsOf(KEPT)).toBe(2);
  });

  it("does nothing once the queue is gone", async () => {
    await deleteQueueWithJobs(boss, RETIRED);
    await expect(deleteQueueWithJobs(boss, RETIRED)).resolves.toBeUndefined();
  });
});
