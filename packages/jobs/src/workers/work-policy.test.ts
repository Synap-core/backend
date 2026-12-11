/**
 * The work policy, against the INSTALLED pg-boss (10.4.2): its real worker loop
 * and manager, with only the database replaced by an in-memory `executeSql`
 * (pg-boss accepts a `db` adapter in its constructor), so no connection opens.
 *
 * 1. A drained queue works a backlog back to back. The control, a queue with
 *    pg-boss's defaults, works ONE job in the same window: pg-boss sleeps its
 *    polling interval after every job (src/worker.js), which is finding
 *    95a2b0fb's 1,800 jobs an hour cap.
 * 2. The options each queue's `work()` actually receives.
 */
import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import PgBoss from "pg-boss";
import {
  applyWorkPolicy,
  DRAINED_QUEUES,
  DRAINED_POLLING_SECONDS,
  SCHEDULED_ONLY_QUEUES,
  SCHEDULED_ONLY_POLLING_SECONDS,
} from "./work-policy.js";

/** A pg-boss whose job table is a per-queue backlog count. */
function bossOverBacklog(backlog: Record<string, number>): PgBoss {
  const executeSql = async (sql: string, values: unknown[] = []) => {
    if (sql.includes("WITH next as")) {
      const name = values[0] as string;
      if ((backlog[name] ?? 0) <= 0) return { rows: [] };
      backlog[name]--;
      return {
        rows: [{ id: randomUUID(), name, data: {}, expireInSeconds: 60 }],
      };
    }
    // complete / fail: "1 row affected".
    return { rows: [{ count: 1 }] };
  };
  return new PgBoss({
    db: { executeSql },
  } as unknown as PgBoss.ConstructorOptions);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a drained queue works its backlog without sleeping between jobs", () => {
  it("drains 5 queued jobs in under its polling interval; a default queue works 1", async () => {
    const DRAINED = "automation-trigger-match";
    const DEFAULT = "search-index"; // in neither set: pg-boss defaults (2 s)
    expect(DRAINED_QUEUES.has(DRAINED)).toBe(true);
    expect(DRAINED_QUEUES.has(DEFAULT)).toBe(false);
    expect(SCHEDULED_ONLY_QUEUES.has(DEFAULT)).toBe(false);

    const boss = bossOverBacklog({ [DRAINED]: 5, [DEFAULT]: 5 });
    applyWorkPolicy(boss);
    const done: Record<string, number> = { [DRAINED]: 0, [DEFAULT]: 0 };

    await boss.work(DRAINED, async () => {
      done[DRAINED]++;
    });
    await boss.work(DEFAULT, async () => {
      done[DEFAULT]++;
    });

    // Well under both intervals (1 s drained, 2 s default): only a worker
    // that skips its sleep after a job can get past the first job.
    await sleep(DRAINED_POLLING_SECONDS * 1000 * 0.6);
    try {
      expect(done[DRAINED]).toBe(5);
      expect(done[DEFAULT]).toBe(1);
    } finally {
      await boss.offWork(DRAINED);
      await boss.offWork(DEFAULT);
    }
  });

  it("a failing job still wakes the worker (the next job is not held)", async () => {
    const DRAINED = "webhook-delivery";
    const boss = bossOverBacklog({ [DRAINED]: 3 });
    applyWorkPolicy(boss);
    let calls = 0;
    await boss.work(DRAINED, async () => {
      calls++;
      throw new Error("boom");
    });
    await sleep(DRAINED_POLLING_SECONDS * 1000 * 0.6);
    try {
      expect(calls).toBe(3);
    } finally {
      await boss.offWork(DRAINED);
    }
  });
});

describe("the options each queue's work() receives", () => {
  function captured() {
    const boss = bossOverBacklog({});
    const work = vi.fn(async (..._args: unknown[]) => "worker-id");
    (boss as unknown as { work: unknown }).work = work;
    applyWorkPolicy(boss);
    applyWorkPolicy(boss); // idempotent: not wrapped twice
    return { boss, work };
  }

  it("every drained queue polls every DRAINED_POLLING_SECONDS", async () => {
    const { boss, work } = captured();
    expect(DRAINED_QUEUES.size).toBe(5);
    for (const name of DRAINED_QUEUES) {
      await boss.work(name, async () => undefined);
    }
    expect(work).toHaveBeenCalledTimes(DRAINED_QUEUES.size);
    for (const call of work.mock.calls) {
      expect(call[1]).toEqual({
        pollingIntervalSeconds: DRAINED_POLLING_SECONDS,
      });
      expect(call[1]).not.toHaveProperty("batchSize"); // one job at a time
    }
    expect(work.mock.calls.map((c) => c[0]).sort()).toEqual(
      [
        "automation-execute",
        "automation-trigger-match",
        "hold-resume",
        // A fact's Waits, one job each (Waits plan W2).
        "waits",
        "webhook-delivery",
      ].sort()
    );
  });

  it("a scheduled-only queue polls every SCHEDULED_ONLY_POLLING_SECONDS", async () => {
    const { boss, work } = captured();
    await boss.work("automation-cron-scheduler", async () => undefined);
    expect(work.mock.calls[0][1]).toEqual({
      pollingIntervalSeconds: SCHEDULED_ONLY_POLLING_SECONDS,
    });
  });

  it("any other queue keeps pg-boss's defaults, and a registration's own options are kept", async () => {
    const { boss, work } = captured();
    await boss.work("search-index", async () => undefined);
    await boss.work(
      "a2ai-response-trigger",
      { includeMetadata: true },
      async () => undefined
    );
    expect(work.mock.calls[0][1]).toEqual({});
    expect(work.mock.calls[1][1]).toEqual({ includeMetadata: true });
  });
});
