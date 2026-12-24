/**
 * A playbook start SAYS which inputs it used instead of asking, and refuses a
 * goal that still reads `{input}` (plan 54c5b2d0 section 4, option A).
 *
 * Real: `createFocusSession` on PGlite with every @synap/database table.
 * Stubbed: governance (granted), the session room (a fake channel id and a
 * capture of what is posted into it), realtime, project placement.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  posted: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    recordSessionSpawn: async () => ({
      linked: false,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("../ensure-session-channel.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ensureSessionChannel: async () => "99999999-9999-4999-8999-999999999999",
  };
});
vi.mock("../../messaging/post-message.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    postChannelMessage: async (p: Record<string, unknown>) => {
      h.posted.push(p);
      return { messageId: randomUUID() };
    },
  };
});
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { PARAM_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { createFocusSession } from "../create-session.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WITH_DEFAULTS = "44444444-4444-4444-8444-444444444444";
const REQUIRED_NO_DEFAULT = "55555555-5555-4555-8555-555555555555";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const sessions = async (goal: string) =>
  (
    await h.client!.query<{
      id: string;
      expected_outputs: Array<Record<string, unknown>>;
    }>(`select id, expected_outputs from focus_sessions where goal = $1`, [
      goal,
    ])
  ).rows;

const insertPlaybook = (id: string, name: string, params: unknown[]) =>
  h.client!.query(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, tools, version, executor, status)
     values ($1, null, $2, $3, 'Prospects', $4::jsonb, '{"kind":"none"}'::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'is-agent', 'active')`,
    [id, USER, name, JSON.stringify(params)]
  );

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  await h.client!.query(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'r@x.test', 'Builder', 'agent')`,
    [USER, AGENT]
  );
  await insertPlaybook(WITH_DEFAULTS, "Build a prospect list", [
    { name: "count", label: "Accounts", type: "number", default: 25 },
    { name: "market", label: "Market", type: "text", default: "France" },
  ]);
  await insertPlaybook(REQUIRED_NO_DEFAULT, "Brief an audience", [
    { name: "audience", label: "Audience", type: "text", required: true },
    { name: "count", label: "Accounts", type: "number", default: 25 },
  ]);
}, 120_000);

beforeEach(() => {
  h.posted.length = 0;
});

const start = (goal: string, templateId: string, extra: Record<string, unknown>) =>
  createFocusSession({
    userId: USER,
    goal,
    templateId,
    matchTemplate: false,
    forceCreate: true,
    ...extra,
  });
const paramSlots = (row: { expected_outputs: Array<Record<string, unknown>> }) =>
  row.expected_outputs.filter((o) => o.kind === PARAM_SLOT_KIND);

describe("a start with a goal still reading {input}", () => {
  it("is REFUSED to an agent, naming the input; nothing is created", async () => {
    const goal = `Prospects for {audience} ${randomUUID()}`;
    await expect(
      start(goal, REQUIRED_NO_DEFAULT, {
        agentUserId: AGENT,
        params: { audience: "founders" },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/still reads \{audience\}.*Nothing was started/),
    });
    expect(await sessions(goal)).toEqual([]);
    expect(h.posted).toEqual([]);
  });

  it("CONTROL — a person's own start keeps its one question", async () => {
    const goal = `Prospects for {audience} ${randomUUID()}`;
    const res = await start(goal, REQUIRED_NO_DEFAULT, {});
    expect(res.status).toBe("created");
    const [row] = await sessions(goal);
    expect(paramSlots(row!)).toHaveLength(1);
    expect(paramSlots(row!)[0]).toMatchObject({ label: "Answer: Audience", owner: "human" });
  });
});

describe("a declared default is used and announced, not asked", () => {
  it("starts, owes nothing, and posts ONE plain line naming the values", async () => {
    const goal = `Build a list ${randomUUID()}`;
    const res = await start(goal, WITH_DEFAULTS, { agentUserId: AGENT });
    expect(res.status).toBe("created");
    const [row] = await sessions(goal);
    expect(paramSlots(row!)).toEqual([]);
    expect(h.posted).toHaveLength(1);
    const post = h.posted[0]!;
    expect(post).toMatchObject({
      role: "system",
      kind: "update",
      idempotencyKey: `run-inputs:${row!.id}`,
    });
    expect(post.content).toBe(
      "Started with Accounts: 25 (default), Market: France (default). To change them, open this session's inputs."
    );
    // News, not a question: nothing in the post asks, and no slot backs it.
    expect(post).not.toHaveProperty("slotLabel");
    expect(post).not.toHaveProperty("ask");
  });

  it("says nothing when the caller gave every value", async () => {
    const goal = `Build a list ${randomUUID()}`;
    await start(goal, WITH_DEFAULTS, {
      agentUserId: AGENT,
      params: { count: 5, market: "Spain" },
    });
    expect(h.posted).toEqual([]);
  });

  it("a required value with no default and no source still asks ONCE, and the default is announced", async () => {
    const goal = `Brief ${randomUUID()}`;
    await start(goal, REQUIRED_NO_DEFAULT, {});
    const [row] = await sessions(goal);
    expect(paramSlots(row!)).toHaveLength(1);
    expect(paramSlots(row!)[0]).toMatchObject({ paramName: "audience" });
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]!.content).toMatch(/Accounts: 25 \(default\)/);
  });
});
