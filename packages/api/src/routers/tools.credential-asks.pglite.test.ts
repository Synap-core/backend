/**
 * An AI's attach or detach of a credential on a tool is a request the person
 * approves (founder, 1 Jan 2027: "only credentials on tools"). Through the real
 * `tools.bindCredential` / `unbindCredential` (also the doors behind
 * `POST` / `DELETE /tools/{id}/credentials`), the real gate and the real
 * `tool/bindCredential` / `tool/unbindCredential` executors, on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an AI acting for the owner, with a `*` "always approve" rule: a request is
 *    filed and NOTHING is written; it names the tool and the credential;
 *  - approving applies it, and a second approval does not apply it again;
 *  - approving after the secret is gone fails and leaves the request pending;
 *  - the person's own call applies at once and files nothing.
 *
 * Stubbed: as `capabilities.uninstall-ask.pglite.test.ts`. NOT covered: the Hub
 * route's own response wiring, and a pod-wide tool.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    resolveOrCreateAgentProposalSession: async () => null,
  };
});
vi.mock("../services/agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { runWithActingAgent } from "@synap/database";
import { toolsRouter } from "./tools.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";
import type { ProposalExecutorArgs } from "./proposals/execution-registry.js";
import { registerToolExecutors } from "./proposals/executors/tool.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();

const caller = () =>
  toolsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: OWNER,
    workspaceId: null,
  } as unknown as Context);

/** A door call as an agent key makes it: the acting agent is ambient. */
const asAgent = <T>(fn: () => Promise<T>) => runWithActingAgent(AGENT, fn);

/** A "Stripe" tool in a capability, and the owner's "Live key" secret. */
async function fixture() {
  const [toolId, capabilityId, secretId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await q(
    `insert into tools (id, name, created_by, workspace_id, approved) values ($1, 'Stripe', $2, $3, true)`,
    [toolId, OWNER, WS]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values (gen_random_uuid(), 'tool', $1, 'capability', $2, 'member_of')`,
    [toolId, capabilityId]
  );
  await q(
    `insert into secrets (id, user_id, name) values ($1, $2, 'Live key')`,
    [secretId, OWNER]
  );
  return {
    toolId,
    secretId,
    attach: {
      toolId,
      principalType: "participant" as const,
      principalId: OWNER,
      secretId,
    },
  };
}

const boundTo = async (secretId: string) =>
  (
    await q<{ context_id: string | null }>(
      `select context_id from secrets where id = $1`,
      [secretId]
    )
  ).rows[0]!.context_id;

const proposalRows = async () =>
  (
    await q<{
      id: string;
      status: string;
      target_id: string;
      proposal_type: string;
      data: { summary: string; data: Record<string, unknown> };
    }>(`select id, status, target_id, proposal_type, data from proposals`)
  ).rows;

/** The stored row, read back, handed to the REAL registered executor. */
async function approve(proposalId: string) {
  const { rows } = await q<Record<string, unknown>>(
    `select * from proposals where id = $1`,
    [proposalId]
  );
  const row = rows[0]!;
  const exec = proposalExecRegistry.resolveExact(
    `${row.target_type}/${row.proposal_type}`
  );
  if (!exec) throw new Error(`no executor for ${row.proposal_type}`);
  return exec.execute({
    proposal: {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      proposalType: row.proposal_type,
      workspaceId: row.workspace_id,
      sessionId: row.session_id,
      projectId: row.project_id,
      agentUserId: row.agent_user_id,
      sourceMessageId: row.source_message_id,
      data: row.data,
    },
    payload: row.data,
    userId: OWNER,
    input: { proposalId },
    ctx: { authenticated: true, userId: OWNER },
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The DDL helper emits no index; the "used by" upsert needs this one.
  await h.client!.exec(
    `create unique index on secret_usages (secret_id, consumer_type, consumer_id, context_id)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'owner@x.test', 'Dana', 'human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'owner')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Alpha', $2, '{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $1, $3, 'editor')`,
    [WS, OWNER, AGENT]
  );
  // A global "always approve" for the agent: the floor must outrank it.
  await q(
    `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by, created_at)
     values (gen_random_uuid(), 'agent', $1, 'pod', 'action', '*', 'auto', $2, now())`,
    [AGENT, OWNER]
  );
  registerToolExecutors();
}, 120_000);

beforeEach(async () => {
  for (const t of ["tools", "links", "secrets", "secret_usages", "proposals"])
    await q(`delete from ${t}`);
});

describe("an AI's attach of a credential to a tool", () => {
  it("files one request in plain words and writes nothing", async () => {
    const { toolId, secretId, attach } = await fixture();

    const res = await asAgent(() => caller().bindCredential(attach));

    expect(res).toMatchObject({ status: "proposed", linkId: null });
    expect(await boundTo(secretId)).toBeNull();
    const rows = await proposalRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      proposal_type: "bindCredential",
      target_id: toolId,
    });
    expect(rows[0]!.data.data).toEqual({
      id: toolId,
      principalType: "participant",
      principalId: OWNER,
      secretId,
    });
    expect(rows[0]!.data.summary).toBe(
      'Attach secret "Live key" to tool "Stripe" for "Dana"'
    );
  });

  it("for a record names it, and never one the person may not see", async () => {
    const { attach } = await fixture();
    const [mine, hidden] = [randomUUID(), randomUUID()];
    await q(
      `insert into entities (id, user_id, workspace_id, title)
       values ($1, $2, $3, 'Acme'), ($4, $5, $6, 'Secret client')`,
      [mine, OWNER, WS, hidden, randomUUID(), randomUUID()]
    );
    const summaryFor = async (principalId: string) => {
      await q(`delete from proposals`);
      await asAgent(() =>
        caller().bindCredential({
          ...attach,
          principalType: "entity",
          principalId,
        })
      );
      return (await proposalRows())[0]!.data.summary;
    };

    expect(await summaryFor(mine)).toBe(
      'Attach secret "Live key" to tool "Stripe" for "Acme"'
    );
    expect(await summaryFor(hidden)).toBe(
      'Attach secret "Live key" to tool "Stripe"'
    );
  });

  it("approving applies it, once", async () => {
    const { secretId, attach } = await fixture();
    const res = await asAgent(() => caller().bindCredential(attach));

    await approve(res.proposalId!);
    expect(await boundTo(secretId)).toBe(OWNER);
    expect(await proposalRows()).toHaveLength(1);

    await q(`update secrets set context_id = null where id = $1`, [secretId]);
    expect(await approve(res.proposalId!)).toMatchObject({
      alreadyApproved: true,
    });
    expect(await boundTo(secretId)).toBeNull();
  });

  it("approving after the secret is gone fails, and the request stays", async () => {
    const { secretId, attach } = await fixture();
    const res = await asAgent(() => caller().bindCredential(attach));
    await q(`update secrets set deleted_at = now() where id = $1`, [secretId]);

    await expect(approve(res.proposalId!)).rejects.toThrow(
      "The credential no longer exists"
    );
    expect(await boundTo(secretId)).toBeNull();
    expect((await proposalRows())[0]!.status).toBe("pending");
  });

  it("the person's own attach applies at once and files nothing", async () => {
    const { secretId, attach } = await fixture();

    const res = await caller().bindCredential(attach);

    expect(res).toMatchObject({ status: "updated", linkId: secretId });
    expect(await boundTo(secretId)).toBe(OWNER);
    expect(await proposalRows()).toEqual([]);
  });
});

describe("an AI's detach of a credential", () => {
  it("waits for the person, then applies on approval", async () => {
    const { toolId, secretId, attach } = await fixture();
    await caller().bindCredential(attach);

    const res = await asAgent(() =>
      caller().unbindCredential({ linkId: secretId })
    );

    expect(res).toMatchObject({ status: "proposed", ok: false });
    expect(await boundTo(secretId)).toBe(OWNER);
    const [row] = await proposalRows();
    expect(row).toMatchObject({
      proposal_type: "unbindCredential",
      target_id: toolId,
    });
    expect(row!.data.summary).toBe(
      'Detach secret "Live key" from tool "Stripe"'
    );

    await approve(res.proposalId!);
    expect(await boundTo(secretId)).toBeNull();
    expect(await proposalRows()).toHaveLength(1);
  });

  it("of another person's credential is approved by the pod admin it asked for", async () => {
    const { secretId, attach } = await fixture();
    await caller().bindCredential(attach);
    await q(`update secrets set user_id = $2 where id = $1`, [
      secretId,
      randomUUID(),
    ]);
    // A pod admin is an owner or admin of the "Pod admin" space.
    const podAdmin = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings)
       values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
      [podAdmin, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'owner')`,
      [podAdmin, OWNER]
    );

    const res = await asAgent(() =>
      caller().unbindCredential({ linkId: secretId })
    );
    expect(res).toMatchObject({ status: "proposed" });
    // Somebody else's secret is never named.
    expect((await proposalRows())[0]!.data.summary).toBe(
      'Detach a secret from tool "Stripe"'
    );

    await approve(res.proposalId!);
    expect(await boundTo(secretId)).toBeNull();
  });

  it("the person's own detach applies at once", async () => {
    const { secretId, attach } = await fixture();
    await caller().bindCredential(attach);

    const res = await caller().unbindCredential({ linkId: secretId });

    expect(res).toMatchObject({ status: "updated", ok: true });
    expect(await boundTo(secretId)).toBeNull();
    expect(await proposalRows()).toEqual([]);
  });
});
