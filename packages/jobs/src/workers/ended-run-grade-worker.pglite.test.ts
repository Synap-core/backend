/**
 * The old-run queue on the REAL pg-boss over its REAL schema
 * (`getConstructionPlans`) in PGlite: a fresh grade goes before a backlog
 * queued earlier, and a stop cancels what waits and nothing else.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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

import {
  ENDED_RUN_GRADE_QUEUE,
  backfillQueue,
} from "./ended-run-grade-worker.js";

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
  await boss.createQueue(ENDED_RUN_GRADE_QUEUE);
}, 60_000);

const next = async () =>
  (await boss.fetch<{ sessionId: string }>(ENDED_RUN_GRADE_QUEUE))[0]?.data
    .sessionId;

describe("the queue of old-run grades", () => {
  it("a fresh grade goes first; a stop cancels only the old runs that wait", async () => {
    await backfillQueue.send(["old-1", "old-2", "old-3"], boss);
    await boss.send(ENDED_RUN_GRADE_QUEUE, { sessionId: "fresh-1" });
    expect(await next()).toBe("fresh-1");
    expect(await next()).toBe("old-1");
    // The one running still counts: the batch is not finished.
    expect(await backfillQueue.unfinished()).toBe(3);

    await boss.send(ENDED_RUN_GRADE_QUEUE, { sessionId: "fresh-2" });
    expect(await backfillQueue.stop(boss)).toBe(2);
    expect(await backfillQueue.unfinished()).toBe(1);
    expect(await next()).toBe("fresh-2");
    expect(await next()).toBeUndefined();
  });
});
