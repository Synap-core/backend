/**
 * The decision line reaches the session's room (`proposal-reviewed-notifier.ts`),
 * through the real handler on PGlite: a proposal with no thread and no source
 * message posts into its session's channel; a thread still wins; a withdrawal
 * writes a line; a retried job writes once and emits once.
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
  return { ...actual, db: drizzle(client, { schema }) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";

const { handleProposalReviewedNotify } =
  await import("../proposal-reviewed-notifier.js");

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

const emit = vi.fn(async () => new Response());

const SESSION = randomUUID();
const ROOM = randomUUID();
const THREAD = randomUUID();

async function proposal(
  over: { threadId?: string; sessionId?: string | null } = {}
): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, session_id, thread_id)
     values ($1, 'entity', $2, 'create', '{}'::jsonb, 'pending', 'user-owner', $3, $4)`,
    [
      id,
      randomUUID(),
      over.sessionId === undefined ? SESSION : over.sessionId,
      over.threadId ?? null,
    ]
  );
  return id;
}

const notify = (proposalId: string, status: string) =>
  handleProposalReviewedNotify({ data: { proposalId, status } } as never);

const lines = async (proposalId: string) =>
  (
    await h.client!.query<{
      channel_id: string;
      content: string;
      role: string;
      metadata: unknown;
    }>(
      `select channel_id, content, role, metadata from messages
       where metadata->'proposalDecision'->>'proposalId' = $1`,
      [proposalId]
    )
  ).rows;

beforeAll(async () => {
  for (const table of [
    schema.proposals,
    schema.messages,
    schema.focusSessions,
  ]) {
    await h.client!.exec(ddlFor(table));
  }
  await h.client!.query(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, 'user-owner', 'Ship', 'active', $2)`,
    [SESSION, ROOM]
  );
});

beforeEach(() => {
  emit.mockClear();
  vi.stubGlobal("fetch", emit);
});

describe("the proposal decision line", () => {
  it("goes to the session's room when the proposal names no thread", async () => {
    const id = await proposal();
    await notify(id, "approved");
    expect(await lines(id)).toEqual([
      {
        channel_id: ROOM,
        role: "system",
        content: expect.stringMatching(/ approved\. You may continue/),
        metadata: {
          proposalDecision: { proposalId: id, outcome: "approved" },
        },
      },
    ]);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("goes to the proposal's thread when it has one", async () => {
    const id = await proposal({ threadId: THREAD });
    await notify(id, "rejected");
    expect((await lines(id)).map((l) => l.channel_id)).toEqual([THREAD]);
  });

  it("records a withdrawal, telling nobody to continue", async () => {
    const id = await proposal();
    await notify(id, "withdrawn");
    const [line] = await lines(id);
    expect(line?.content).toMatch(/ withdrawn$/);
  });

  it("writes and emits once when the job is retried", async () => {
    const id = await proposal();
    await notify(id, "approved");
    await notify(id, "approved");
    expect(await lines(id)).toHaveLength(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("writes nothing with no thread and no session", async () => {
    const id = await proposal({ sessionId: null });
    await notify(id, "approved");
    expect(await lines(id)).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });
});
