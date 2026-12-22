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
  IDLE_POLLING_SECONDS,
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

describe("an on-demand queue works its backlog without sleeping between jobs", () => {
  it("drains 5 queued jobs in far less than its 30 s idle poll; a scheduled-only queue works 1", async () => {
    const ON_DEMAND = "search-index";
    const SCHEDULED = "automation-cron-scheduler";
    expect(SCHEDULED_ONLY_QUEUES.has(ON_DEMAND)).toBe(false);
    expect(SCHEDULED_ONLY_QUEUES.has(SCHEDULED)).toBe(true);

    const boss = bossOverBacklog({ [ON_DEMAND]: 5, [SCHEDULED]: 5 });
    applyWorkPolicy(boss);
    const done: Record<string, number> = { [ON_DEMAND]: 0, [SCHEDULED]: 0 };

    await boss.work(ON_DEMAND, async () => {
      done[ON_DEMAND]++;
    });
    await boss.work(SCHEDULED, async () => {
      done[SCHEDULED]++;
    });

    // Only a worker that skips its sleep after a job gets past the first one.
    await sleep(600);
    try {
      expect(done[ON_DEMAND]).toBe(5);
      expect(done[SCHEDULED]).toBe(1);
    } finally {
      await boss.offWork(ON_DEMAND);
      await boss.offWork(SCHEDULED);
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
    await sleep(600);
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

  it("every on-demand queue polls every IDLE_POLLING_SECONDS (a 30 s safety net)", async () => {
    const { boss, work } = captured();
    expect(IDLE_POLLING_SECONDS).toBe(30);
    const names = [
      "automation-trigger-match",
      "webhook-delivery",
      "hold-resume",
      "waits",
      "automation-execute",
      "search-index",
    ];
    for (const name of names) {
      await boss.work(name, async () => undefined);
    }
    expect(work).toHaveBeenCalledTimes(names.length);
    for (const call of work.mock.calls) {
      expect(call[1]).toEqual({ pollingIntervalSeconds: IDLE_POLLING_SECONDS });
      expect(call[1]).not.toHaveProperty("batchSize"); // one job at a time
    }
  });

  it("a scheduled-only queue polls every SCHEDULED_ONLY_POLLING_SECONDS", async () => {
    const { boss, work } = captured();
    await boss.work("automation-cron-scheduler", async () => undefined);
    expect(work.mock.calls[0][1]).toEqual({
      pollingIntervalSeconds: SCHEDULED_ONLY_POLLING_SECONDS,
    });
  });

  it("a registration's own options win over the policy", async () => {
    const { boss, work } = captured();
    await boss.work(
      "a2ai-response-trigger",
      { includeMetadata: true, pollingIntervalSeconds: 2 },
      async () => undefined
    );
    expect(work.mock.calls[0][1]).toEqual({
      includeMetadata: true,
      pollingIntervalSeconds: 2,
    });
  });
});
