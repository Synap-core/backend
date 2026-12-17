/**
 * `agentUsers.setBinding` REPLACES an agent's binding as ONE transaction
 * (S7): RELEASE the old `dispatched_via` edge (links plan L7a: the row stays,
 * with who, when and why), write the new one. A create that fails must roll
 * the release back — the agent keeps its old binding instead of silently
 * ending up with none.
 *
 * Real: the router, the owner check, the transaction, `links` rows on PGlite
 * (every schema table, with the partial unique edge of 0535), the links write
 * door and the facts it owes. Stubbed: the tool read (`scopedDb` — the access
 * layer's own suite), the log writer and the owed dispatch, and, for the
 * failure case, the link insert.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  failCreate: false,
  tool: null as null | Record<string, unknown>,
  redispatchedFor: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const schema = await import("@synap/database/schema");
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: not run (its suite: events owed-events.test.ts).
  dispatchOwed: async () => 0,
}));
vi.mock("../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
// The re-dispatch door has its own suite (redispatch-on-choice.pglite); here
// only WHO it is called for, and when.
vi.mock("../services/agent-dispatch/redispatch-on-choice.js", () => ({
  redispatchAfterAgentBound: async (ownerUserId: string) => {
    h.redispatchedFor.push(ownerUserId);
    return [];
  },
}));
vi.mock("../access/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scopedDb: () => ({ findFirst: async () => h.tool }),
}));
vi.mock("../services/links/links-service.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../services/links/links-service.js")>();
  return {
    ...actual,
    insertLinks: async (...a: Parameters<typeof actual.insertLinks>) => {
      if (h.failCreate) throw new Error("insert failed");
      return actual.insertLinks(...a);
    },
  };
});

import { agentUsersRouter } from "./agent-users.js";
import type { Context } from "../types/context.js";
import { allSchemaTables, pgliteTableDdl } from "../__tests__/pglite-ddl.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const OLD_TOOL = randomUUID();
const NEW_TOOL = randomUUID();

const caller = () =>
  agentUsersRouter.createCaller({
    authenticated: true,
    userId: OWNER,
  } as unknown as Context);
const boundTo = async () =>
  (
    await q<{ to_id: string }>(
      `select to_id from links where from_id = $1 and link_type = 'dispatched_via' and state = 'active'`,
      [AGENT]
    )
  ).rows.map((r) => r.to_id);

beforeAll(async () => {
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The partial unique edge (0535): a released pair can be linked again.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, 'o@x', 'human', null), ($2, 'a@x', 'agent', $1)`,
    [OWNER, AGENT]
  );
}, 120_000);

beforeEach(async () => {
  h.failCreate = false;
  h.redispatchedFor.length = 0;
  await q(`delete from links`);
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state) values ($1, 'participant', $2, 'tool', $3, 'dispatched_via', '{}'::jsonb, 'active')`,
    [randomUUID(), AGENT, OLD_TOOL]
  );
  h.tool = {
    id: NEW_TOOL,
    workspaceId: null,
    kind: "external",
    executor: "external-agent",
    status: "active",
    config: {
      agentBinding: {
        protocol: "a2a",
        provider: "acme",
        supports: { push: false, inputRequired: true, cancel: false },
        verbs: { start: "s", send: "m" },
      },
    },
  };
});

describe("agentUsers.setBinding — replace is one transaction", () => {
  it("rebinding swaps the edge", async () => {
    await caller().setBinding({ agentUserId: AGENT, toolId: NEW_TOOL });
    expect(await boundTo()).toEqual([NEW_TOOL]);
  });

  it("the old binding is RELEASED, not deleted: its row stays with who and why (L7a)", async () => {
    await caller().setBinding({ agentUserId: AGENT, toolId: NEW_TOOL });
    const old = await q<{
      state: string;
      released_by: string | null;
      release_reason: string | null;
    }>(
      `select state, released_by, release_reason from links where from_id = $1 and to_id = $2`,
      [AGENT, OLD_TOOL]
    );
    expect(old.rows).toEqual([
      {
        state: "released",
        released_by: OWNER,
        release_reason: "Bound to another tool",
      },
    ]);
    // Unbinding releases the new one too; binding the old tool again is a
    // NEW active row beside its released history.
    await caller().setBinding({ agentUserId: AGENT, toolId: null });
    expect(await boundTo()).toEqual([]);
    await caller().setBinding({ agentUserId: AGENT, toolId: OLD_TOOL });
    expect(await boundTo()).toEqual([OLD_TOOL]);
    const all = await q<{ to_id: string; state: string }>(
      `select to_id, state from links where from_id = $1 order by created_at`,
      [AGENT]
    );
    expect(all.rows.map((r) => r.state).sort()).toEqual([
      "active",
      "released",
      "released",
    ]);
  });

  it("a create that FAILS keeps the old binding (the release rolls back)", async () => {
    h.failCreate = true;
    await expect(
      caller().setBinding({ agentUserId: AGENT, toolId: NEW_TOOL })
    ).rejects.toThrow();
    expect(await boundTo()).toEqual([OLD_TOOL]);
  });

  it("a saved binding re-dispatches the AGENT OWNER's waiting runs; an unbind or a failed save does not", async () => {
    await caller().setBinding({ agentUserId: AGENT, toolId: NEW_TOOL });
    expect(h.redispatchedFor).toEqual([OWNER]);
    h.redispatchedFor.length = 0;
    await caller().setBinding({ agentUserId: AGENT, toolId: null });
    expect(h.redispatchedFor).toEqual([]);
    h.failCreate = true;
    await expect(
      caller().setBinding({ agentUserId: AGENT, toolId: NEW_TOOL })
    ).rejects.toThrow();
    expect(h.redispatchedFor).toEqual([]);
  });
});
