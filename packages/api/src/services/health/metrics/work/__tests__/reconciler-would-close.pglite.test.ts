/**
 * work.reconciler_would_close on PGlite (real SQL, both reads).
 * Rows, each ruling out a wrong outcome:
 *  - a shadow record whose request is still open, one approved after, one
 *    rejected: the three buckets, approved first in the sample;
 *  - a Wait with another outcome, or from another origin, is not a record;
 *  - a failed read is an error, never 0.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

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

import { proposals, waits } from "@synap/database";
import { pgliteTableDdl } from "../../../../../__tests__/pglite-ddl.js";
import { readReconcilerWouldClose } from "../reconciler-would-close.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const proposal = async (status: string) => {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status) values ($1, 'entity', 't', 'update', '{"actsWithAccountOf":null}'::jsonb, $2)`,
    [id, status]
  );
  return id;
};
const wait = (
  subjectId: string,
  outcome: string,
  origin: string = "reconciler"
) =>
  q(
    `insert into waits (id, user_id, subject_type, subject_id, until_ref, "then", origin, state, outcome_code) values ($1, 'u', 'proposal', $2, 'x', '{}'::jsonb, $3, 'fired', $4)`,
    [randomUUID(), subjectId, origin, outcome]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(proposals));
  await h.client!.exec(pgliteTableDdl(waits));
}, 120_000);

describe("work.reconciler_would_close", () => {
  it("is 0 with nothing recorded", async () => {
    const v = await readReconcilerWouldClose({ now: new Date() });
    expect(v.value).toBe(0);
    expect(v.sample).toBeUndefined();
  });

  it("splits the records by what became of the request, approved first", async () => {
    const open = await proposal("pending");
    const approved = await proposal("approved");
    const rejected = await proposal("rejected");
    for (const id of [open, approved, rejected])
      await wait(id, "shadow_would_close");
    await wait(await proposal("pending"), "not_moot");
    await wait(await proposal("pending"), "shadow_would_close", "hold");
    const v = await readReconcilerWouldClose({ now: new Date() });
    expect(v.value).toBe(3);
    expect(v.breakdown).toEqual({
      still_open: 1,
      approved_after: 1,
      ended_otherwise: 1,
    });
    expect(v.sample?.map((s) => s.id)).toEqual([approved, open]);
  });

  it("a failed read is an error, never 0", async () => {
    await q(`drop table waits`);
    await expect(
      readReconcilerWouldClose({ now: new Date() })
    ).rejects.toThrow();
  });
});
