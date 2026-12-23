/**
 * The designated orchestrator (0534, founder decisions of 15 Dec 2026) on
 * PGlite with every @synap/database table:
 *   - a person names one of their own agents: stored, read back, and the
 *     roster marks that row (`orchestrator: true`, at most one);
 *   - cleared (`null`), or naming their own Synap AI: stored as none, and
 *     the roster marks Synap AI;
 *   - REFUSED, nothing written: a teammate's agent, a computer, an app's own
 *     agent, a paused agent, an id that is no agent;
 *   - a pointer whose agent is no longer the person's reads as Synap AI.
 *
 * The person-only rule (an agent credential is refused before this service
 * runs) is pinned at the doors: `agent-users.orchestrator.test.ts` (tRPC) and
 * `rest/agents.roster.test.ts` (Hub).
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  audits: [] as unknown[],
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
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: async (opts: unknown) => {
    h.audits.push(opts);
    return null;
  },
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  ORCHESTRATOR_REFUSALS,
  readOrchestratorAgentId,
  setOrchestrator,
} from "../orchestrator.js";
import { readAgentsForHandoff } from "../agents-for-handoff.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    const pk = c.primary
      ? cfg.name === "user_preferences"
        ? " primary key"
        : " primary key default gen_random_uuid()"
      : "";
    return `"${c.name}" ${type}${pk}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const TEAMMATE = randomUUID();
const SYNAP_AI = randomUUID();
const CLAUDE = randomUUID();
const CODEX = randomUUID();
const PAUSED = randomUUID();
const COMPUTER = randomUUID();
const APP_AGENT = randomUUID();
const THEIRS = randomUUID();

const pointer = async () =>
  (
    await q<{ orchestrator_agent_id: string | null }>(
      `select orchestrator_agent_id from user_preferences where user_id = $1`,
      [OWNER]
    )
  ).rows[0]?.orchestrator_agent_id;

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human'), ($2, 't@x.test', 'Teammate', 'human')`,
    [OWNER, TEAMMATE]
  );
  const agent = (
    id: string,
    owner: string,
    name: string,
    agentType: string,
    personal = false
  ) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, is_personal_agent) values ($1, $2, $3, 'agent', $4, $5, $6)`,
      [id, `${id}@x.test`, name, agentType, owner, personal]
    );
  await agent(SYNAP_AI, OWNER, "Synap AI", "orchestrator", true);
  await agent(CLAUDE, OWNER, "Claude Code", "claude-code");
  await agent(CODEX, OWNER, "Codex", "codex");
  await agent(PAUSED, OWNER, "Cursor", "cursor");
  await agent(COMPUTER, OWNER, "devbox", "machine");
  await agent(APP_AGENT, OWNER, "Raycast", "raycast");
  await agent(THEIRS, TEAMMATE, "Their Claude", "claude-code");
  await q(`update users set agent_paused_at = now() where id = $1`, [PAUSED]);
  await q(
    `insert into apps (id, owner_user_id, name, agent_user_id) values ($1, $2, 'Raycast', $3)`,
    [randomUUID(), OWNER, APP_AGENT]
  );
}, 120_000);

afterAll(async () => {
  await h.client?.close();
});

describe("the designated orchestrator — set and cleared", () => {
  it("with none named, Synap AI orchestrates, and the roster marks its row", async () => {
    expect(await readOrchestratorAgentId(OWNER)).toBeNull();
    const roster = await readAgentsForHandoff(OWNER);
    expect(roster.orchestrator).toEqual({
      agentUserId: SYNAP_AI,
      synapAi: true,
    });
    expect(
      roster.agents.filter((a) => a.orchestrator).map((a) => a.agentUserId)
    ).toEqual([SYNAP_AI]);
  });

  it("a person names one of their own agents: stored, read back, marked on that row only", async () => {
    h.audits = [];
    expect(
      await setOrchestrator({ callerId: OWNER, agentUserId: CLAUDE })
    ).toEqual({ orchestratorAgentId: CLAUDE, synapAi: false });
    expect(await pointer()).toBe(CLAUDE);
    expect(await readOrchestratorAgentId(OWNER)).toBe(CLAUDE);
    const roster = await readAgentsForHandoff(OWNER);
    expect(roster.orchestrator).toEqual({
      agentUserId: CLAUDE,
      synapAi: false,
    });
    expect(
      roster.agents.filter((a) => a.orchestrator).map((a) => a.agentUserId)
    ).toEqual([CLAUDE]);
    expect(h.audits).toHaveLength(1);
  });

  it("switching is one at a time: the new agent replaces the old", async () => {
    await setOrchestrator({ callerId: OWNER, agentUserId: CODEX });
    expect(await pointer()).toBe(CODEX);
    const roster = await readAgentsForHandoff(OWNER);
    expect(
      roster.agents.filter((a) => a.orchestrator).map((a) => a.agentUserId)
    ).toEqual([CODEX]);
  });

  it("cleared (null): back to Synap AI", async () => {
    expect(
      await setOrchestrator({ callerId: OWNER, agentUserId: null })
    ).toEqual({ orchestratorAgentId: null, synapAi: true });
    expect(await pointer()).toBeNull();
    expect(await readOrchestratorAgentId(OWNER)).toBeNull();
  });

  it("naming their own Synap AI stores none: it is the default", async () => {
    await setOrchestrator({ callerId: OWNER, agentUserId: CLAUDE });
    expect(
      await setOrchestrator({ callerId: OWNER, agentUserId: SYNAP_AI })
    ).toEqual({ orchestratorAgentId: null, synapAi: true });
    expect(await pointer()).toBeNull();
  });
});

describe("the designated orchestrator — refused, nothing written", () => {
  const refused: Array<[string, string, string]> = [
    ["a teammate's agent", THEIRS, ORCHESTRATOR_REFUSALS.notOwned],
    ["a computer", COMPUTER, ORCHESTRATOR_REFUSALS.computer],
    ["an app's own agent", APP_AGENT, ORCHESTRATOR_REFUSALS.app],
    ["a paused agent", PAUSED, ORCHESTRATOR_REFUSALS.paused],
    ["an id that is no agent", randomUUID(), ORCHESTRATOR_REFUSALS.notFound],
    ["a person, not an agent", TEAMMATE, ORCHESTRATOR_REFUSALS.notFound],
  ];
  for (const [what, id, message] of refused) {
    it(`${what}`, async () => {
      await setOrchestrator({ callerId: OWNER, agentUserId: CLAUDE });
      h.audits = [];
      await expect(
        setOrchestrator({ callerId: OWNER, agentUserId: id })
      ).rejects.toThrow(message);
      expect(await pointer()).toBe(CLAUDE);
      expect(h.audits).toEqual([]);
    });
  }

  it("a pointer whose agent is no longer the person's reads as Synap AI", async () => {
    await q(
      `update user_preferences set orchestrator_agent_id = $2 where user_id = $1`,
      [OWNER, THEIRS]
    );
    expect(await readOrchestratorAgentId(OWNER)).toBeNull();
    const roster = await readAgentsForHandoff(OWNER);
    expect(roster.orchestrator).toEqual({
      agentUserId: SYNAP_AI,
      synapAi: true,
    });
    expect(
      roster.agents.filter((a) => a.orchestrator).map((a) => a.agentUserId)
    ).toEqual([SYNAP_AI]);
  });

  it("an orchestrator paused after it was named reads as Synap AI until it is resumed", async () => {
    await setOrchestrator({ callerId: OWNER, agentUserId: CODEX });
    await q(`update users set agent_paused_at = now() where id = $1`, [CODEX]);
    try {
      // The pointer stays (the person named it); the reader skips it.
      expect(await pointer()).toBe(CODEX);
      expect(await readOrchestratorAgentId(OWNER)).toBeNull();
      const roster = await readAgentsForHandoff(OWNER);
      expect(roster.orchestrator).toEqual({
        agentUserId: SYNAP_AI,
        synapAi: true,
      });
      expect(
        roster.agents.filter((a) => a.orchestrator).map((a) => a.agentUserId)
      ).toEqual([SYNAP_AI]);
    } finally {
      await q(`update users set agent_paused_at = null where id = $1`, [CODEX]);
    }
    expect(await readOrchestratorAgentId(OWNER)).toBe(CODEX);
  });
});
