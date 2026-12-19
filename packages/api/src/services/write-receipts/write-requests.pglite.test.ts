/**
 * Guarded write requests (`write-requests.ts`): "no answer delivered means not
 * done yet" over the REAL `write_receipts` table (migrations 0531 + 0543) on
 * PGlite. Reports 8bbb8f15, 4b96ded2, a6bce662; plan 7684aee5 section A.
 *
 * Negative controls (each turns a test red; run on
 * `negctl/feat/idempotent-write-requests`):
 *  - drop `runningByKey.set(…)` (no running marker): the twin runs the write;
 *  - skip the pending record (`recordWriteOperation` … `writing`) and the
 *    late settle: the retry after `pending` runs the write a second time;
 *  - in `probeWriteReceipt`, never mark delivered: an identical call after
 *    the replay is collapsed again (two deliberate writes become one);
 *  - in `settleDelivered`, ignore the abort signal: a caller that hung up
 *    loses its answer and its retry writes again;
 *  - drop `explicitKeyHeldByAnotherRequest`: a reused key runs a second write;
 *  - degrade instead of refusing an external send on a failed lookup.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { readFileSync } = await import("node:fs");
  const client = new PGlite();
  for (const m of [
    "0531_write_receipts.sql",
    "0543_write_receipts_operations.sql",
  ])
    await client.exec(
      readFileSync(
        new URL(`../../../../database/migrations/${m}`, import.meta.url),
        "utf8"
      )
    );
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import {
  getWriteOperation,
  resetWriteRequestsForTests,
  runWriteRequest,
  writeRequestDegradedCount,
  type WriteAnswerCodec,
  type WriteRequest,
} from "./write-requests.js";
import {
  resetHubInFlightForTests,
  runGuarded,
} from "../../middleware/hub-request-guard.js";

type Answer =
  | { kind: "done"; id: string }
  | { kind: "error"; message: string }
  | { kind: "replay"; body: string | null; operationId: string | null }
  | { kind: "pending"; operationId: string }
  | { kind: "in_progress"; operationId: string | null }
  | { kind: "refused"; reason: string };

const codec: WriteAnswerCodec<Answer> = {
  async store(a) {
    return {
      ok: a.kind === "done",
      status: a.kind === "done" ? 200 : 500,
      body: JSON.stringify(a),
      contentType: "application/json",
    };
  },
  replay: (stored, operationId) => ({
    kind: "replay",
    body: stored.body,
    operationId,
  }),
  pending: (operationId) => ({ kind: "pending", operationId }),
  inProgress: (operationId) => ({ kind: "in_progress", operationId }),
  refused: (reason) => ({ kind: "refused", reason }),
};

const REQ: WriteRequest = {
  principal: "user-1#agent:agent-1",
  door: "mcp:synap_capture",
  requestHash: "hash-of-the-arguments",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

/** A write that counts its runs, held until `held` opens (when given). */
function writer(held?: { opened: Promise<void> }) {
  const w = {
    runs: 0,
    run: async (): Promise<Answer> => {
      w.runs += 1;
      const id = `entity-${w.runs}`;
      if (held) await held.opened;
      return { kind: "done", id };
    },
  };
  return w;
}

const rows = () =>
  h.client!.query<{
    status: string;
    operation_id: string | null;
    delivered_at: string | null;
  }>(`select status, operation_id, delivered_at from write_receipts`);

/** Wait until the background settle of a pending write has stored its answer. */
async function settled(operationId: string) {
  for (let i = 0; i < 100; i++) {
    const { rows: r } = await h.client!.query<{ status: string }>(
      `select status from write_receipts where operation_id = $1`,
      [operationId]
    );
    if (r[0] && r[0].status !== "writing") {
      // Its running marker is dropped right after the record is written.
      await sleep(20);
      return r[0].status;
    }
    await sleep(10);
  }
  throw new Error("the pending write never settled");
}

beforeEach(async () => {
  await import("@synap/database");
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  resetWriteRequestsForTests();
  resetHubInFlightForTests();
});
afterEach(() => {
  delete process.env.SYNAP_HUB_REQUEST_TIMEOUT_MS;
});

describe("guarded write requests: no answer delivered means not done yet", () => {
  it("two simultaneous calls with the same arguments yield ONE write", async () => {
    const held = gate();
    const w = writer(held);
    const first = runWriteRequest(REQ, w.run, codec, { pendingAt: null });
    const twin = await runWriteRequest(REQ, w.run, codec, { pendingAt: null });
    expect(twin.kind).toBe("in_progress");
    held.open();
    expect(await first).toEqual({ kind: "done", id: "entity-1" });
    expect(w.runs).toBe(1);
    // The normal path wrote no row.
    expect((await rows()).rows).toEqual([]);
  });

  it("past its budget: pending + operationId; a retry during the run is in progress; after it, the retry gets the stored answer, never a second write", async () => {
    const held = gate();
    const w = writer(held);
    const first = await runWriteRequest(REQ, w.run, codec, {
      pendingAt: Date.now() + 30,
    });
    expect(first.kind).toBe("pending");
    const operationId = (first as { operationId: string }).operationId;
    expect(await getWriteOperation(REQ.principal, operationId)).toEqual({
      status: "running",
    });

    const during = await runWriteRequest(REQ, w.run, codec, {
      pendingAt: null,
    });
    expect(during).toEqual({ kind: "in_progress", operationId });

    held.open();
    expect(await settled(operationId)).toBe("written");

    const retry = await runWriteRequest(REQ, w.run, codec, { pendingAt: null });
    expect(retry).toEqual({
      kind: "replay",
      operationId,
      body: JSON.stringify({ kind: "done", id: "entity-1" }),
    });
    expect(w.runs).toBe(1);

    // The operation reads the same answer.
    const op = await getWriteOperation(REQ.principal, operationId);
    expect(op.status).toBe("done");
    // Another caller never reads it.
    expect(await getWriteOperation("user-2", operationId)).toEqual({
      status: "not_found",
    });

    // Delivered now: an identical call is a NEW write.
    expect(
      await runWriteRequest(REQ, w.run, codec, { pendingAt: null })
    ).toEqual({ kind: "done", id: "entity-2" });
    expect(w.runs).toBe(2);
  });

  it("a delivered write is never collapsed: two deliberate identical writes stay two", async () => {
    const w = writer();
    await runWriteRequest(REQ, w.run, codec, { pendingAt: null });
    await runWriteRequest(REQ, w.run, codec, { pendingAt: null });
    expect(w.runs).toBe(2);
    expect((await rows()).rows).toEqual([]);
  });

  it("a write that fails after pending is read as failed, and its retry runs again", async () => {
    const held = gate();
    let runs = 0;
    const failing = async (): Promise<Answer> => {
      runs += 1;
      await held.opened;
      throw new Error("provider down");
    };
    const first = await runWriteRequest(REQ, failing, codec, {
      pendingAt: Date.now() + 20,
    });
    const operationId = (first as { operationId: string }).operationId;
    held.open();
    expect(await settled(operationId)).toBe("failed");
    expect((await getWriteOperation(REQ.principal, operationId)).status).toBe(
      "failed"
    );
    await expect(
      runWriteRequest(REQ, failing, codec, { pendingAt: null })
    ).rejects.toThrow("provider down");
    expect(runs).toBe(2);
  });

  it("a caller that hung up before the answer: its retry gets the answer, nothing written twice", async () => {
    const w = writer();
    const hungUp = new AbortController();
    hungUp.abort("Client connection prematurely closed.");
    await runWriteRequest(REQ, w.run, codec, {
      pendingAt: null,
      signal: hungUp.signal,
    });
    const retry = await runWriteRequest(REQ, w.run, codec, { pendingAt: null });
    expect(retry.kind).toBe("replay");
    expect(w.runs).toBe(1);
  });

  it("an explicit key replays its first answer, and the same key with another request is refused", async () => {
    const w = writer();
    const keyed = { ...REQ, explicitKey: "client-key-0001" };
    expect(
      await runWriteRequest(keyed, w.run, codec, { pendingAt: null })
    ).toEqual({ kind: "done", id: "entity-1" });
    const again = await runWriteRequest(keyed, w.run, codec, {
      pendingAt: null,
    });
    expect(again.kind).toBe("replay");
    const other = await runWriteRequest(
      { ...keyed, requestHash: "other-arguments" },
      w.run,
      codec,
      { pendingAt: null }
    );
    expect(other).toEqual({ kind: "refused", reason: "key_reused" });
    expect(w.runs).toBe(1);
  });

  it("a failed lookup refuses an external send (nothing sent) and runs any other write, counted", async () => {
    await h.client!.exec(
      `ALTER TABLE write_receipts RENAME TO write_receipts_away`
    );
    try {
      const w = writer();
      expect(
        await runWriteRequest({ ...REQ, external: true }, w.run, codec, {
          pendingAt: null,
        })
      ).toEqual({ kind: "refused", reason: "lookup_failed" });
      expect(w.runs).toBe(0);
      const before = writeRequestDegradedCount();
      expect(
        await runWriteRequest(REQ, w.run, codec, { pendingAt: null })
      ).toEqual({ kind: "done", id: "entity-1" });
      expect(writeRequestDegradedCount()).toBe(before + 1);
    } finally {
      await h.client!.exec(
        `ALTER TABLE write_receipts_away RENAME TO write_receipts`
      );
    }
  });

  it("through the guard: the caller's deadline makes a write answer pending before the guard's 503, even on an untimed route", async () => {
    process.env.SYNAP_HUB_REQUEST_TIMEOUT_MS = "5000";
    for (const exemption of [null, "model"] as const) {
      await h.client!.exec(`DELETE FROM "write_receipts"`);
      resetWriteRequestsForTests();
      const held = gate();
      const w = writer(held);
      const started = Date.now();
      const answer = await runGuarded<Answer>(
        {
          key: null,
          route: "test",
          exemption,
          // 1 600 ms less the 1 000 ms reply margin: a 600 ms budget, and
          // pending 500 ms before it.
          clientDeadlineMs: 1_600,
        },
        () => runWriteRequest(REQ, w.run, codec),
        {
          timedOut: () => ({ kind: "error", message: "503" }),
          busy: () => ({ kind: "error", message: "429" }),
        }
      );
      expect(answer.kind, String(exemption)).toBe("pending");
      expect(Date.now() - started).toBeLessThan(500);
      held.open();
      await settled((answer as { operationId: string }).operationId);
    }
  });
});

describe("the lookups read one row through an index (rules/read-performance)", () => {
  // PGlite plans a near-empty table with a seq scan whatever the indexes;
  // with seq scans off the plan shows the index the query CAN use. The
  // shapes are the ones `write-receipts.ts` sends.
  async function plan(sql: string): Promise<string> {
    await h.client!.exec(`SET enable_seqscan = off`);
    try {
      const { rows: r } = await h.client!.query<{ "QUERY PLAN": string }>(
        `EXPLAIN ${sql}`
      );
      return r.map((x) => x["QUERY PLAN"]).join("\n");
    } finally {
      await h.client!.exec(`SET enable_seqscan = on`);
    }
  }

  it("the content probe is an index scan of write_receipts_claim_uq", async () => {
    expect(
      await plan(
        `select status from write_receipts where principal = 'p' and door = 'd' and key = 'k' and request_hash = 'h' limit 1`
      )
    ).toContain("write_receipts_claim_uq");
  });

  it("the explicit-key reuse check uses the claim index's leading columns", async () => {
    expect(
      await plan(
        `select id from write_receipts where principal = 'p' and door = 'd' and key = 'k' and request_hash <> 'h' limit 1`
      )
    ).toContain("write_receipts_claim_uq");
  });

  it("the operation read is an index scan of write_receipts_operation_uq", async () => {
    expect(
      await plan(
        `select status from write_receipts where operation_id = '3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8' and principal = 'p' limit 1`
      )
    ).toContain("write_receipts_operation_uq");
  });
});
