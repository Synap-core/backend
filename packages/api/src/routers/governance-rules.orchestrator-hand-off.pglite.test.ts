/**
 * "My orchestrator may hand work without asking" through the person's own
 * doors: the REAL `governanceRules.orchestratorHandOff` /
 * `setOrchestratorHandOff`, the REAL rule store (PGlite) and the REAL
 * resolver deciding the orchestrator's hand-off with the gate's proof.
 *
 * Rows where a naive reading disagrees: the row the door writes decides the
 * PROVEN hand-off and nothing else (no proof, another space); switching it
 * twice keeps ONE active row and off takes it back; an agent and an app's
 * scoped key are refused before anything is read or written, while the same
 * person's full sign-in goes through; a space the person cannot write in is
 * refused.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** The request's key grant (`getRequestGrant`); null = a signed-in session. */
  grant: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    getRequestGrant: () => h.grant,
  };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { resolveAgentGovernanceDecision } from "@synap/database/agent-governance";
import * as schema from "@synap/database/schema";
import { governanceRulesRouter } from "./governance-rules.js";
import type { Context } from "../types/context.js";

const ALICE = "alice-oh"; // the person
const SYNAP_AI = "synap-ai-oh"; // her Synap AI: her orchestrator by default
const WS = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
const OTHER_WS = "0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d";
const NOT_MINE = "0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const dflt =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${key}${dflt}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function caller(ctx: Record<string, unknown> = {}) {
  return governanceRulesRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    ...ctx,
  } as unknown as Context);
}

const proven = (workspaceId = WS) =>
  resolveAgentGovernanceDecision({
    db: h.db as never,
    agentUserId: SYNAP_AI,
    userId: ALICE,
    workspaceId,
    subjectType: "focus_session",
    action: "assign_agent",
    preferAgentMetadataAutoApproveFor: true,
    orchestratorOf: { agentUserId: SYNAP_AI, forUserId: ALICE },
  });

const activeRows = async () =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from governance_rules where principal_class = 'orchestrator' and revoked_at is null`
    )
  ).rows[0]!.n;

async function refusal(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return err as { code?: string; message?: string };
  }
  throw new Error("expected a refusal");
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id, agent_metadata, agent_type, is_personal_agent)
     values ($1, $2, 'Alice', 'human', null, null, null, false),
            ($3, $4, 'Synap AI', 'agent', $1, '{}'::jsonb, 'orchestrator', true)`,
    [ALICE, `${ALICE}@x`, SYNAP_AI, `${SYNAP_AI}@x`]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Builder', $3), ($2, 'Content', $3), ($4, 'Theirs', 'someone-else')`,
    [WS, OTHER_WS, ALICE, NOT_MINE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $3, 'owner'), ($2, $3, 'owner')`,
    [WS, OTHER_WS, ALICE]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from governance_rules`);
  h.grant = null;
});

describe("the person's switch, per space", () => {
  it("off by default: the orchestrator's proven hand-off asks", async () => {
    const state = await caller().orchestratorHandOff({ workspaceId: WS });
    expect(state).toMatchObject({
      workspaceId: WS,
      enabled: false,
      ruleId: null,
      orchestrator: { agentUserId: SYNAP_AI, name: "Synap AI" },
      line: "Synap AI asks you before it hands work to another of your agents in this space.",
    });
    expect((await proven()).decision).toBe("propose");
  });

  it("on: the proven hand-off executes on that row, in that space only", async () => {
    const state = await caller().setOrchestratorHandOff({
      workspaceId: WS,
      enabled: true,
    });
    expect(state.enabled).toBe(true);
    expect(state.line).toMatch(/^Synap AI hands work to your agents/);
    expect(await proven()).toMatchObject({
      decision: "execute",
      governanceRuleId: state.ruleId,
    });
    expect((await proven(OTHER_WS)).decision).toBe("propose");
    // CONTROL: the same hand-off with no proof still asks.
    const unproven = await resolveAgentGovernanceDecision({
      db: h.db as never,
      agentUserId: SYNAP_AI,
      userId: ALICE,
      workspaceId: WS,
      subjectType: "focus_session",
      action: "assign_agent",
      preferAgentMetadataAutoApproveFor: true,
    });
    expect(unproven.decision).toBe("propose");
  });

  it("on twice keeps ONE active row; off takes it back", async () => {
    await caller().setOrchestratorHandOff({ workspaceId: WS, enabled: true });
    await caller().setOrchestratorHandOff({ workspaceId: WS, enabled: true });
    expect(await activeRows()).toBe(1);
    const off = await caller().setOrchestratorHandOff({
      workspaceId: WS,
      enabled: false,
    });
    expect(off).toMatchObject({ enabled: false, ruleId: null });
    expect(await activeRows()).toBe(0);
    expect((await proven()).decision).toBe("propose");
  });
});

describe("only the person sets it", () => {
  it("an agent is refused, reading or writing, and nothing is written", async () => {
    const agent = caller({ agentUserId: SYNAP_AI });
    for (const p of [
      agent.orchestratorHandOff({ workspaceId: WS }),
      agent.setOrchestratorHandOff({ workspaceId: WS, enabled: true }),
    ]) {
      const err = await refusal(p);
      expect(err.code).toBe("FORBIDDEN");
      expect(err.message).toMatch(/^Only you can let your orchestrator/);
    }
    expect(await activeRows()).toBe(0);
  });

  it("an app's scoped key is refused; the person's full-access key goes through", async () => {
    h.grant = { scopes: [{ permissions: ["entity.read"] }] };
    const err = await refusal(
      caller().setOrchestratorHandOff({ workspaceId: WS, enabled: true })
    );
    expect(err.code).toBe("FORBIDDEN");
    expect(await activeRows()).toBe(0);

    h.grant = { scopes: [{ permissions: ["*"] }] };
    await caller().setOrchestratorHandOff({ workspaceId: WS, enabled: true });
    expect(await activeRows()).toBe(1);
  });

  it("a space the person cannot write in is refused", async () => {
    const err = await refusal(
      caller().setOrchestratorHandOff({ workspaceId: NOT_MINE, enabled: true })
    );
    expect(err.code).toBe("FORBIDDEN");
    expect(await activeRows()).toBe(0);
  });
});
