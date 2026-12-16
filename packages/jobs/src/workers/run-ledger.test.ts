/**
 * The scheduled jobs' run ledger, write side (run-ledger.ts): best-effort and
 * never in the job's way.
 *
 * Rows that rule out a wrong rule: a ledger write that rejects, throws at
 * once, or never settles (each would change or hold the job's outcome if the
 * job awaited it); a queue with no schedule (a write per hot event job); a
 * schedule list that cannot be read (kept as "unknown", never cached).
 */
import { randomUUID } from "node:crypto";
import PgBoss from "pg-boss";
import { describe, expect, it, vi } from "vitest";
import {
  noteRun,
  podRunLedger,
  runLedgerStats,
  SCHEDULE_LIST_TTL_MS,
  withRunLedger,
  type RunLedger,
} from "./run-ledger.js";
import { applyWorkPolicy } from "./work-policy.js";

const JOBS = [] as PgBoss.Job<unknown>[];

function ledger(over: Partial<RunLedger> = {}) {
  const writes: Array<{ queue: string; ok: boolean; error?: string | null }> =
    [];
  const l: RunLedger = {
    scheduled: async () => new Set(["sync-pull"]),
    write: async (run) => {
      writes.push(run);
    },
    ...over,
  };
  return { l, writes };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the job's outcome is never changed by the ledger", () => {
  it("a write that rejects: the result comes back unchanged, the failure is counted", async () => {
    const before = runLedgerStats.failed;
    const { l } = ledger({
      write: async () => {
        throw new Error("relation scheduled_job_runs does not exist");
      },
    });
    const h = withRunLedger("sync-pull", async () => ({ pulled: 3 }), l);
    await expect(h(JOBS)).resolves.toEqual({ pulled: 3 });
    await settle();
    expect(runLedgerStats.failed).toBe(before + 1);
  });

  it("a write that rejects after a failed run: the job's OWN error is rethrown", async () => {
    const own = new Error("upstream 502");
    const { l } = ledger({
      write: async () => {
        throw new Error("ledger down");
      },
    });
    const h = withRunLedger(
      "sync-pull",
      async () => {
        throw own;
      },
      l
    );
    await expect(h(JOBS)).rejects.toBe(own);
  });

  it("a ledger that throws at once, before any promise: the result is unchanged", async () => {
    const before = runLedgerStats.failed;
    const { l } = ledger({
      scheduled: (() => {
        throw new Error("sync throw");
      }) as unknown as RunLedger["scheduled"],
    });
    const h = withRunLedger("sync-pull", async () => "done", l);
    await expect(h(JOBS)).resolves.toBe("done");
    await settle();
    expect(runLedgerStats.failed).toBe(before + 1);
  });

  it("a write that never settles does not hold the job", async () => {
    const { l } = ledger({ write: () => new Promise<void>(() => {}) });
    const h = withRunLedger("sync-pull", async () => "done", l);
    const raced = await Promise.race([
      h(JOBS),
      new Promise((r) => setTimeout(() => r("held"), 50)),
    ]);
    expect(raced).toBe("done");
  });
});

describe("what is written", () => {
  it("a scheduled queue: its success, then its failure with the message", async () => {
    const { l, writes } = ledger();
    await withRunLedger("sync-pull", async () => 1, l)(JOBS);
    await expect(
      withRunLedger(
        "sync-pull",
        async () => {
          throw new Error("boom");
        },
        l
      )(JOBS)
    ).rejects.toThrow("boom");
    await settle();
    expect(writes).toEqual([
      { queue: "sync-pull", ok: true },
      { queue: "sync-pull", ok: false, error: "boom" },
    ]);
  });

  it("a queue with no schedule writes nothing; an unreadable list writes nothing", async () => {
    const { l, writes } = ledger();
    await withRunLedger("automation-trigger-match", async () => 1, l)(JOBS);
    const unread = ledger({ scheduled: async () => null });
    await noteRun(unread.l, "sync-pull", { ok: true });
    await settle();
    expect(writes).toEqual([]);
    expect(unread.writes).toEqual([]);
  });
});

describe("the pod's ledger reads the schedule list at most every 10 minutes", () => {
  it("keeps a read for its TTL; a failed read is not kept", async () => {
    let clock = 0;
    const getSchedules = vi
      .fn()
      .mockRejectedValueOnce(new Error("not started"))
      .mockResolvedValue([{ name: "sync-pull" }, { name: "waits" }]);
    const l = podRunLedger({ getSchedules } as never, () => clock);
    expect(await l.scheduled()).toBeNull();
    expect([...((await l.scheduled()) ?? [])]).toEqual(["sync-pull", "waits"]);
    clock = SCHEDULE_LIST_TTL_MS - 1;
    await l.scheduled();
    expect(getSchedules).toHaveBeenCalledTimes(2);
    clock = SCHEDULE_LIST_TTL_MS + 1;
    await l.scheduled();
    expect(getSchedules).toHaveBeenCalledTimes(3);
  });
});

describe("applyWorkPolicy puts every worker through the ledger", () => {
  it("a job on a registered worker is noted after it runs", async () => {
    const QUEUE = "sync-pull";
    let left = 1;
    const boss = new PgBoss({
      db: {
        executeSql: async (sql: string, values: unknown[] = []) => {
          if (sql.includes("WITH next as")) {
            if (left-- <= 0 || values[0] !== QUEUE) return { rows: [] };
            return {
              rows: [
                {
                  id: randomUUID(),
                  name: QUEUE,
                  data: {},
                  expireInSeconds: 60,
                },
              ],
            };
          }
          return { rows: [{ count: 1 }] };
        },
      },
    } as unknown as PgBoss.ConstructorOptions);
    const { l, writes } = ledger();
    applyWorkPolicy(boss, l);
    await boss.work(QUEUE, async () => "ok");
    try {
      await vi.waitFor(
        () => expect(writes).toEqual([{ queue: QUEUE, ok: true }]),
        {
          timeout: 3000,
        }
      );
    } finally {
      await boss.offWork(QUEUE);
    }
  });
});
