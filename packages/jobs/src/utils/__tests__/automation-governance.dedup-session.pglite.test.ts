/**
 * A run opens its session only for a NEW pending proposal (decision d475fb8c
 * R9, finding b0c33583). Two runs of one automation proposing the same change
 * (the same webhook event twice: the run id is not in the fingerprint) file
 * one proposal and open one session: the second run gets the pending
 * proposal back before it opens anything.
 *
 * Real: `checkAutomationWriteOrPropose`, `proposeAutomationWrite`, the dedup
 * peek and `insertPendingProposal` (run on the PGlite executor: the door binds
 * its own postgres.js client otherwise). Stubbed: the ladder (it says
 * "propose"), RBAC, the realtime broadcast and side effects.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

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
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const d = drizzle(client, { schema });
  const realInsert = actual.insertPendingProposal as (
    input: unknown,
    executor: unknown
  ) => Promise<unknown>;
  return {
    ...actual,
    db: d,
    verifyPermission: async () => ({ allowed: true }),
    insertPendingProposal: (input: unknown) => realInsert(input, d),
  };
});
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveAgentGovernanceDecision: async () => ({
    decision: "propose",
    reason: "this agent asks first",
  }),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: () => undefined,
}));
vi.mock("../realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { checkAutomationWriteOrPropose } from "../automation-governance.js";

const WS = "22222222-2222-4222-8222-222222222222";
const AGENT = "55555555-5555-4555-8555-555555555555";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** One run of the automation: its own run id and its own session opener. */
function runOf(opened: string[]) {
  const runId = randomUUID();
  return {
    runId,
    write: () =>
      checkAutomationWriteOrPropose({
        ownerId: AGENT,
        workspaceId: WS,
        subjectType: "entity",
        action: "update",
        data: { entityId: "e-1", properties: { stage: "review" } },
        automationRunId: runId,
        openSession: async () => {
          const sessionId = randomUUID();
          opened.push(sessionId);
          return sessionId;
        },
      }),
  };
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec("delete from proposals;");
});

describe("a deduped proposed write opens no session (R9)", () => {
  it("two runs proposing the same change file one proposal and open one session", async () => {
    const opened: string[] = [];

    const first = await runOf(opened).write();
    const second = await runOf(opened).write();

    expect(first).toMatchObject({ proposed: true });
    expect(second).toEqual({
      proposed: true,
      proposalId: (first as { proposalId: string }).proposalId,
      deduped: true,
    });
    expect(opened).toHaveLength(1);
    const { rows } = await q<{ id: string; session_id: string | null }>(
      "select id, session_id from proposals"
    );
    expect(rows).toEqual([
      {
        id: (first as { proposalId: string }).proposalId,
        session_id: opened[0],
      },
    ]);
  });

  it("CONTROL: a run proposing another change opens its own session", async () => {
    const opened: string[] = [];

    await runOf(opened).write();
    const other = await checkAutomationWriteOrPropose({
      ownerId: AGENT,
      workspaceId: WS,
      subjectType: "entity",
      action: "update",
      data: { entityId: "e-1", properties: { stage: "done" } },
      automationRunId: randomUUID(),
      openSession: async () => {
        opened.push("second");
        return randomUUID();
      },
    });

    expect(other).not.toHaveProperty("deduped");
    expect(opened).toHaveLength(2);
    const { rows } = await q<{ n: number }>(
      "select count(*)::int as n from proposals"
    );
    expect(rows[0]!.n).toBe(2);
  });
});
