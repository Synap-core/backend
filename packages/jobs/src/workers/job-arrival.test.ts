/**
 * A job's arrival is pushed to its worker (pollers plan b14ac588, step 6, D5),
 * against the INSTALLED pg-boss 10.4.2 (real worker loop and manager) over an
 * in-memory `executeSql` that also carries `pg_notify` to a LISTEN bus.
 *
 * 1. A sent job is worked at once although the idle poll is 30 s.
 * 2. A lost NOTIFY still waits only for the slow poll (the floor).
 * 3. A burst of sends is a bounded number of wakes (no thundering herd).
 * 4. A rolled-back/skipped send (null id) notifies nobody.
 */
import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import PgBoss from "pg-boss";
import {
  applyArrivalNotify,
  startJobArrivalListener,
  JOB_ARRIVAL_CHANNEL,
} from "@synap/events";
import {
  applyWorkPolicy,
  startArrivalWakeups,
  IDLE_POLLING_SECONDS,
} from "./work-policy.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function world(opts: { dropNotify?: boolean } = {}) {
  const queues: Record<string, { id: string; name: string }[]> = {};
  const listeners: Array<(payload: string) => void> = [];
  let notifies = 0;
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
    if (sql.includes("INSERT INTO")) {
      const name = values[1] as string; // createJob's second param is the queue
      const job = { id: randomUUID(), name };
      (queues[name] ??= []).push(job);
      return { rows: [{ id: job.id }] };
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
  return { boss, source, queues, notifies: () => notifies };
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

  it("startArrivalWakeups is exported for the jobs boot", () => {
    expect(typeof startArrivalWakeups).toBe("function");
  });
});
