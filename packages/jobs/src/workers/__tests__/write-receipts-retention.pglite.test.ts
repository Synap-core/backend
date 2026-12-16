/**
 * Write receipts retention: `write_receipts` (migration 0531) keeps 24 hours.
 * The hourly job deletes older rows oldest first, a bounded batch per
 * statement and a bounded number of statements per run; younger rows stay.
 *
 * Negative control: in `write-receipts-retention.ts`, drop the `created_at`
 * cutoff (delete any row): the recent rows go and the test is red; drop the
 * `LIMIT`: the per-run cap no longer holds.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { db } from "@synap/database";
import {
  handleWriteReceiptsRetention,
  purgeExpiredWriteReceipts,
} from "../write-receipts-retention.js";

const M0531 = readFileSync(
  new URL(
    "../../../../database/migrations/0531_write_receipts.sql",
    import.meta.url
  ),
  "utf8"
);

/** Insert `n` receipts claimed `hoursAgo` hours ago. */
async function insert(n: number, hoursAgo: number, tag: string) {
  for (let i = 0; i < n; i++) {
    await h.client!.query(
      `insert into write_receipts (principal, door, key, request_hash, status, created_at)
       values ('user-1', 'mcp:synap_capture', $1, 'h', 'written', now() - ($2::int * interval '1 hour'))`,
      [`${tag}-${i}`, hoursAgo]
    );
  }
}

async function keys(): Promise<string[]> {
  const { rows } = await h.client!.query<{ key: string }>(
    `select key from write_receipts order by key`
  );
  return rows.map((r) => r.key);
}

beforeAll(async () => {
  await h.client!.exec(M0531);
});
beforeEach(async () => {
  await h.client!.exec(`DELETE FROM "write_receipts"`);
});

describe("write receipts retention", () => {
  it("deletes rows older than 24 hours in batches and keeps the newer ones", async () => {
    await insert(5, 30, "old");
    await insert(3, 1, "recent");

    const out = await purgeExpiredWriteReceipts(db as never, {
      batch: 2,
      maxBatches: 10,
    });

    // 2 + 2 + 1: the third batch came back short and ended the run.
    expect(out).toEqual({ deleted: 5, batches: 3, capped: false });
    expect(await keys()).toEqual(["recent-0", "recent-1", "recent-2"]);
  });

  it("stops at its per-run cap and leaves the rest for the next run", async () => {
    await insert(5, 30, "old");

    const out = await purgeExpiredWriteReceipts(db as never, {
      batch: 2,
      maxBatches: 2,
    });
    expect(out).toEqual({ deleted: 4, batches: 2, capped: true });
    expect(await keys()).toHaveLength(1);
  });

  it("the scheduled handler deletes only what is past 24 hours", async () => {
    await insert(2, 25, "old");
    await insert(2, 23, "young");
    expect(await handleWriteReceiptsRetention()).toBe(2);
    expect(await keys()).toEqual(["young-0", "young-1"]);
  });
});
