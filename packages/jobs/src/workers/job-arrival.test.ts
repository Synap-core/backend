/**
 * A job's arrival is pushed to its worker (pollers plan b14ac588, step 6, D5),
 * against the INSTALLED pg-boss 10.4.2 (real worker loop and manager) over an
 * in-memory `executeSql` that also carries `pg_notify` to a LISTEN bus.
 *
 * 1. A sent job is worked at once although the idle poll is 30 s.
 * 2. A lost NOTIFY still waits only for the slow poll (the floor).
 * 3. A burst of sends is a bounded number of wakes (no thundering herd).
 * 4. The cron path (manager.insert, no `send`) and a retry are woken too.
 * 5. A send in the caller's transaction notifies inside it, under a savepoint.
 * 6. The listener retries a failed LISTEN and wakes every queue on each LISTEN.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import PgBoss from "pg-boss";
import {
  applyArrivalNotify,
  startJobArrivalListener,
  wakeQueueWhenNextDue,
  insertedJobs,
  JOB_ARRIVAL_CHANNEL,
} from "@synap/events";
import {
  applyWorkPolicy,
  startArrivalWakeups,
  IDLE_POLLING_SECONDS,
} from "./work-policy.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function world(opts: { dropNotify?: boolean; retryInSeconds?: number } = {}) {
  const queues: Record<string, { id: string; name: string }[]> = {};
  const listeners: Array<(payload: string) => void> = [];
  let notifies = 0;
  let reads = 0;
  let retryQueued = false;
  const inserts: { sql: string; values: unknown[] }[] = [];
  const executeSql = async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith("SELECT pg_notify")) {
      notifies++;
      if (!opts.dropNotify) {
        const payload = values[1] as string;
        queueMicrotask(() => listeners.forEach((l) => l(payload)));
      }
      return { rows: [] };
    }
    if (sql.includes("WITH next as")) {
      const job = queues[values[0] as string]?.shift();
      return {
        rows: job ? [{ ...job, data: {}, expireInSeconds: 60 }] : [],
      };
    }
    if (sql.includes("min(start_after)")) {
      reads++;
      if (!opts.retryInSeconds || retryQueued)
        return { rows: [{ seconds: null }] };
      retryQueued = true;
      const name = values[0] as string;
      setTimeout(
        () => (queues[name] ??= []).push({ id: randomUUID(), name }),
        opts.retryInSeconds * 1000
      );
      return { rows: [{ seconds: opts.retryInSeconds }] };
    }
    if (sql.includes("INSERT INTO")) {
      inserts.push({ sql, values });
      // insertJobs (the cron path): a JSON array first; insertJob: name second.
      const names = sql.includes("WITH defaults as")
        ? (JSON.parse(values[0] as string) as { name: string }[]).map(
            (j) => j.name
          )
        : [values[1] as string];
      const rows = names.map((name) => {
        const job = { id: randomUUID(), name };
        (queues[name] ??= []).push(job);
        return { id: job.id };
      });
      return { rows };
    }
    return { rows: [{ count: 1 }] };
  };
  const boss = new PgBoss({
    db: { executeSql },
  } as unknown as PgBoss.ConstructorOptions);
  applyArrivalNotify(boss);
  applyWorkPolicy(boss);
  const source = {
    listen: async (
      channel: string,
      onNotify: (p: string) => void,
      onListen?: () => void
    ) => {
      expect(channel).toBe(JOB_ARRIVAL_CHANNEL);
      listeners.push(onNotify);
      onListen?.();
      return { unlisten: async () => undefined };
    },
    notify: async () => undefined,
  };
  return {
    boss,
    source,
    queues,
    inserts,
    notifies: () => notifies,
    reads: () => reads,
  };
}

describe("job arrival push", () => {
  it("a sent job is worked at once, with the idle poll at 30 s", async () => {
    expect(IDLE_POLLING_SECONDS).toBe(30);
    const w = world();
    const worked: string[] = [];
    const listener = await startArrivalWakeups(w.boss, w.source);
    await w.boss.work("search-index", async () => {
      worked.push("search-index");
    });
    await sleep(100); // the worker's first (empty) fetch, then its 30 s sleep
    await w.boss.send("search-index", { a: 1 });
    await sleep(500);
    try {
      expect(worked).toEqual(["search-index"]);
    } finally {
      await w.boss.offWork("search-index");
      await listener.stop();
    }
  });

  it("a lost NOTIFY is still picked up by the slow poll", async () => {
    const w = world({ dropNotify: true });
    const worked: string[] = [];
    // The poll shortened for the test only; the notify is dropped.
    await w.boss.work(
      "search-index",
      { pollingIntervalSeconds: 0.5 },
      async () => {
        worked.push("x");
      }
    );
    await sleep(100);
    await w.boss.send("search-index", {});
    expect(w.notifies()).toBe(1);
    await sleep(1_200);
    try {
      expect(worked).toEqual(["x"]);
    } finally {
      await w.boss.offWork("search-index");
    }
  });

  it("a burst of sends is a bounded number of wakes", async () => {
    const w = world();
    const wakes: string[] = [];
    const listener = await startJobArrivalListener({
      source: w.source,
      wake: (q) => wakes.push(q),
      wakeAll: () => undefined,
      debounceMs: 100,
    });
    await Promise.all(
      Array.from({ length: 200 }, () => w.boss.send("search-index", {}))
    );
    await sleep(250);
    try {
      expect(w.notifies()).toBe(200);
      expect(wakes.length).toBeGreaterThan(0);
      expect(wakes.length).toBeLessThanOrEqual(3);
      expect(new Set(wakes)).toEqual(new Set(["search-index"]));
    } finally {
      await listener.stop();
    }
  });

  it("a delayed send wakes at its time, not at send time", async () => {
    const w = world();
    const wakes: string[] = [];
    const listener = await startJobArrivalListener({
      source: w.source,
      wake: (q) => wakes.push(q),
      wakeAll: () => undefined,
      debounceMs: 10,
    });
    await w.boss.send("search-index", {}, { startAfter: 1 });
    await sleep(300);
    expect(wakes).toEqual([]);
    await sleep(1_000);
    try {
      expect(wakes).toEqual(["search-index"]);
    } finally {
      await listener.stop();
    }
  });

  it("a cron-fed queue (manager.insert, never send) is worked at once", async () => {
    const w = world();
    const worked: string[] = [];
    const listener = await startArrivalWakeups(w.boss, w.source);
    await w.boss.work("waits", async () => {
      worked.push("waits");
    });
    await sleep(100);
    // pg-boss's Timekeeper inserts due cron jobs through the manager.
    await w.boss.insert([{ name: "waits", data: {} }]);
    await sleep(500);
    try {
      expect(worked).toEqual(["waits"]);
    } finally {
      await w.boss.offWork("waits");
      await listener.stop();
    }
  });

  it("a failed job's retry is woken at its due time, not at the 30 s poll", async () => {
    const w = world({ retryInSeconds: 0.8 });
    let calls = 0;
    const listener = await startArrivalWakeups(w.boss, w.source);
    await w.boss.work("search-index", async () => {
      calls++;
      if (calls === 1) throw new Error("boom");
    });
    await sleep(100);
    await w.boss.send("search-index", {});
    await sleep(2_000);
    try {
      expect(calls).toBe(2);
    } finally {
      await w.boss.offWork("search-index");
      await listener.stop();
    }
  });

  it("a send in the caller's transaction notifies inside it, under a savepoint", async () => {
    const w = world();
    const seen: string[] = [];
    const tx = {
      executeSql: async (sql: string) => {
        seen.push(sql.trim().slice(0, 24));
        return { rows: sql.includes("INSERT INTO") ? [{ id: "x" }] : [] };
      },
    };
    await w.boss.send("search-index", {}, { db: tx } as never);
    expect(seen.filter((q) => !q.startsWith("INSERT"))).toEqual([
      "SAVEPOINT job_arrival_no",
      "SELECT pg_notify($1, $2)",
      "RELEASE SAVEPOINT job_ar",
    ]);
    expect(w.notifies()).toBe(0); // nothing went out on the autocommit connection

    // A NOTIFY that fails rolls back to the savepoint; the send still stands.
    const rolled: string[] = [];
    const bad = {
      executeSql: async (sql: string) => {
        rolled.push(sql.slice(0, 12));
        if (sql.startsWith("SELECT pg_notify")) throw new Error("notify");
        return { rows: sql.includes("INSERT INTO") ? [{ id: "y" }] : [] };
      },
    };
    await expect(
      w.boss.send("search-index", {}, { db: bad } as never)
    ).resolves.not.toBeNull();
    expect(rolled).toContain("ROLLBACK TO ");
  });

  it("the listener retries a failed LISTEN and wakes every queue on each LISTEN", async () => {
    let attempts = 0;
    let wakeAlls = 0;
    const source = {
      listen: async (
        _c: string,
        _n: (p: string) => void,
        onListen?: () => void
      ) => {
        if (++attempts === 1) throw new Error("down");
        onListen?.();
        return { unlisten: async () => undefined };
      },
      notify: async () => undefined,
    };
    const listener = await startJobArrivalListener({
      source,
      wake: () => undefined,
      wakeAll: () => void wakeAlls++,
      heartbeatMs: 20,
    });
    await sleep(150);
    try {
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(wakeAlls).toBeGreaterThanOrEqual(1);
    } finally {
      await listener.stop();
    }
  });

  it("recognises pg-boss's REAL insert statements (an upgrade that changes them fails here)", async () => {
    const w = world();
    await w.boss.send("search-index", {}, { startAfter: 7 });
    await w.boss.insert([{ name: "waits", data: {} }]);
    expect(w.inserts).toHaveLength(2);
    const [one, many] = w.inserts;
    const row = { rows: [{ id: "x" }] };
    expect(insertedJobs(one.sql, one.values, row)).toEqual([
      { name: "search-index", startAfter: "7" },
    ]);
    expect(insertedJobs(many.sql, many.values, row).map((j) => j.name)).toEqual(
      ["waits"]
    );
    // No row written (a singleton conflict): nothing announced.
    expect(insertedJobs(one.sql, one.values, { rows: [] })).toEqual([]);
  });

  it("a bulk insert of delayed jobs is one timer and one notify per queue", async () => {
    const w = world();
    await w.boss.insert(
      Array.from({ length: 50 }, () => ({
        name: "search-index",
        data: {},
        startAfter: "1",
      }))
    );
    expect(w.notifies()).toBe(0);
    await sleep(1_400);
    expect(w.notifies()).toBe(1);
    expect(w.reads()).toBe(1); // the one read of the next due time
  });

  it("a burst of failures is one coalesced read per queue", async () => {
    const w = world();
    for (let i = 0; i < 25; i++) wakeQueueWhenNextDue(w.boss, "search-index");
    await sleep(500);
    expect(w.reads()).toBe(1);
  });

  it("startArrivalWakeups is exported for the jobs boot", () => {
    expect(typeof startArrivalWakeups).toBe("function");
  });
});
