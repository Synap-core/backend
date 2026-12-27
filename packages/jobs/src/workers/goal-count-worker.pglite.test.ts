/**
 * The goal count's job on the REAL pg-boss over its REAL schema
 * (`getConstructionPlans`) in PGlite: approvals in a row give one count, the
 * last one's; a count that failed fails the job, so it is tried again.
 */
import { randomUUID } from "node:crypto";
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

import {
  GOAL_COUNT_QUEUE,
  handleGoalCount,
  registerGoalCounter,
} from "./goal-count-worker.js";

let boss: PgBoss;
const client = () => h.client as PGlite;
const counted: string[] = [];
let failed = 0;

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
  await boss.createQueue(GOAL_COUNT_QUEUE);
}, 60_000);

beforeEach(async () => {
  await boss.purgeQueue(GOAL_COUNT_QUEUE);
  counted.length = 0;
  failed = 0;
});

const send = (trackId: string) =>
  boss.send(GOAL_COUNT_QUEUE, { trackId }, { id: randomUUID() });
/** pg-boss hands out the next job; the worker works it. */
async function workNext(): Promise<void> {
  const [job] = await boss.fetch<object>(GOAL_COUNT_QUEUE);
  expect(job).toBeDefined();
  await handleGoalCount(job!);
  await boss.complete(GOAL_COUNT_QUEUE, job!.id);
}

describe("the count of a goal after an approval", () => {
  it("with no counter registered the job fails, never reads as done", async () => {
    await expect(
      handleGoalCount({ id: randomUUID(), data: { trackId: randomUUID() } })
    ).rejects.toThrow(/not registered/);
    registerGoalCounter(async (trackId) => {
      counted.push(trackId);
      return { checked: 1, changed: 0, failed };
    });
  });

  it("approvals in a row: only the last one's job counts; another goal's job holds nobody back", async () => {
    const [goal, other] = [randomUUID(), randomUUID()];
    await send(goal);
    await send(goal);
    await send(other);
    await workNext();
    expect(counted).toEqual([]);
    await workNext();
    expect(counted).toEqual([goal]);
    await workNext();
    expect(counted).toEqual([goal, other]);
  });

  it("a count that could not be read fails the job", async () => {
    await send(randomUUID());
    failed = 1;
    await expect(workNext()).rejects.toThrow(/could not be read/);
  });

  it("a job that names no goal is dropped", async () => {
    await handleGoalCount({ id: randomUUID(), data: {} });
    expect(counted).toEqual([]);
  });
});
