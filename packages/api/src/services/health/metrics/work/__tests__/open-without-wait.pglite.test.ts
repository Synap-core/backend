/**
 * work.open_without_wait on PGlite (real SQL, both reads).
 * Rows, each ruling out a wrong outcome:
 *  - a pending proposal with a WAITING Wait and one without: counts 1 (rules
 *    out "any pending proposal counts" and "any Wait row covers");
 *  - an ENDED Wait does not cover (rules out "any Wait row");
 *  - a kind declared waits:false (a merge) is never counted;
 *  - a decided proposal is not open;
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { proposals, waits } from "@synap/database";
import { readOpenWithoutWait } from "../open-without-wait.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const proposal = (
  id: string,
  o: { type?: string; status?: string; target?: string }
) =>
  q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status) values ($1, $2, 't', $3, '{}'::jsonb, $4)`,
    [id, o.target ?? "entity", o.type ?? "update", o.status ?? "pending"]
  );
const wait = (subjectId: string, state: string) =>
  q(
    `insert into waits (id, user_id, subject_type, subject_id, until_ref, "then", origin, state) values ($1, 'u', 'proposal', $2, 'x', '{}'::jsonb, 'test', $3)`,
    [randomUUID(), subjectId, state]
  );

beforeAll(async () => {
  await h.client!.exec(ddlFor(proposals as unknown as PgTable));
  await h.client!.exec(ddlFor(waits as unknown as PgTable));
}, 120_000);

describe("work.open_without_wait", () => {
  it("counts the open proposal with no waiting Wait, not the covered, ended-covered-by, merge or decided ones", async () => {
    const covered = randomUUID();
    const bare = randomUUID();
    const endedOnly = randomUUID();
    await proposal(covered, {});
    await proposal(bare, {});
    await proposal(endedOnly, {});
    await proposal(randomUUID(), { type: "merge" });
    await proposal(randomUUID(), { status: "approved" });
    await wait(covered, "waiting");
    await wait(endedOnly, "fired");
    const v = await readOpenWithoutWait({ now: new Date() });
    // bare + endedOnly have no WAITING Wait.
    expect(v.value).toBe(2);
    expect(v.breakdown).toEqual({ "proposal.objectWork": 2 });
    expect(v.sample?.map((s) => s.id).sort()).toEqual([bare, endedOnly].sort());
  });

  it("one with a waiting Wait and one without counts 1", async () => {
    await q(`delete from proposals`);
    await q(`delete from waits`);
    const covered = randomUUID();
    await proposal(covered, {});
    await proposal(randomUUID(), {});
    await wait(covered, "waiting");
    expect((await readOpenWithoutWait({ now: new Date() })).value).toBe(1);
  });

  it("a failed read is an error, never 0", async () => {
    await q(`drop table waits`);
    await expect(readOpenWithoutWait({ now: new Date() })).rejects.toThrow();
  });
});
