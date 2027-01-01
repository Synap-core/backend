/**
 * `agentUsers.list` / `.roster` with `mine: true` (a member's own agents), on
 * PGlite with the REAL router and every @synap/database table.
 *
 * Two people share a space, each with one agent and one computer, plus an
 * agent nobody owns and one of the pod's own. `mine` answers each with their
 * own rows only (both halves of the floor: the shared space's and the
 * pod-wide one); without it the answer is the whole floor.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { agentUsersRouter } from "./agent-users.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../context.js";

const ANA = randomUUID();
const BO = randomUUID();
const ANA_AGENT = randomUUID();
const BO_AGENT = randomUUID();
const ORPHAN = randomUUID();
const BUILT_IN = randomUUID();
const ANA_MACHINE = randomUUID();
const BO_MACHINE = randomUUID();
const SPACE = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const caller = (userId: string) =>
  agentUsersRouter.createCaller({
    authenticated: true,
    userId,
  } as unknown as Context);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    [ANA, "Ana"],
    [BO, "Bo"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type, timezone) values ($1, $2, $3, 'human', 'UTC')`,
      [id, `${name}@x.test`, name]
    );
  }
  const agent = (
    id: string,
    owner: string | null,
    name: string,
    type: string,
    host: string | null = null
  ) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, timezone) values ($1, $2, $3, 'agent', $4, $5, $6, 'UTC')`,
      [id, `${id}@x.test`, name, type, owner, host]
    );
  await agent(ANA_MACHINE, ANA, "Ana's box", "machine");
  await agent(BO_MACHINE, BO, "Bo's box", "machine");
  await agent(ANA_AGENT, ANA, "Ana's agent", "claude-code", ANA_MACHINE);
  await agent(BO_AGENT, BO, "Bo's agent", "claude-code", BO_MACHINE);
  await agent(ORPHAN, null, "Nobody's agent", "codex");
  // The pod's own, in no space: in everyone's floor, so `mine` must drop it.
  await agent(BUILT_IN, null, "Pod agent", "meta");
  await q(`update users set created_via = 'system' where id = $1`, [BUILT_IN]);
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'Shared', '{}'::jsonb)`,
    [SPACE, ANA]
  );
  for (const [user, role] of [
    [ANA, "owner"],
    [BO, "editor"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  }
}, 120_000);

const listed = async (userId: string, mine?: boolean) =>
  (await caller(userId).list({ includeComputers: false, mine }))
    .map((r) => r.id)
    .sort();

describe("agentUsers with mine", () => {
  it("list: each person gets exactly their own agent", async () => {
    expect(await listed(ANA, true)).toEqual([ANA_AGENT]);
    expect(await listed(BO, true)).toEqual([BO_AGENT]);
  });

  it("list without mine is the whole floor", async () => {
    const all = [ANA_AGENT, BO_AGENT, BUILT_IN].sort();
    expect(await listed(ANA)).toEqual(all);
    expect(await listed(BO, false)).toEqual(all);
  });

  it("roster: own agents and own computers only", async () => {
    for (const [person, agent, machine] of [
      [ANA, ANA_AGENT, ANA_MACHINE],
      [BO, BO_AGENT, BO_MACHINE],
    ]) {
      const out = await caller(person!).roster({ mine: true });
      expect(out.agents.map((a) => a.agentUserId)).toEqual([agent]);
      expect(out.computers.map((c) => c.agentUserId)).toEqual([machine]);
    }
  });

  it("roster with no input is the whole floor", async () => {
    const out = await caller(ANA).roster();
    expect(out.agents.map((a) => a.agentUserId).sort()).toEqual(
      [ANA_AGENT, BO_AGENT, BUILT_IN].sort()
    );
  });
});
