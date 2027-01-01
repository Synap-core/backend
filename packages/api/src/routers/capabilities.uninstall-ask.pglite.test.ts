/**
 * An AI's uninstall of a capability is a request the person approves.
 * Through the real `capabilities.uninstall` and `capabilities.containers.delete`
 * (the door behind `DELETE /capabilities/containers/:id`), the real gate, the
 * real `capability/delete` executor and the real uninstaller, on PGlite.
 *
 * THE DEFECT (fence sweep, 2026): both doors checked the owner / pod-admin floor
 * and then uninstalled, with its tools and skills, without reaching the gate.
 * An AI holding a write key and acting for an owner deleted with no request.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an AI acting for the owner: a request is filed and NOTHING is deleted, on
 *    both doors; the request names the capability and what goes with it;
 *  - approving that request uninstalls: the capability and its own tool and
 *    skill go, a tool shared with another capability stays;
 *  - the person's own call uninstalls at once and files nothing;
 *  - an editor is refused by the floor with NO request filed, with or without
 *    an AI acting for them.
 *
 * Stubbed: the audit event append, the request logging / read-only middleware,
 * the receipt session mint and the agent's declared focus (PGlite has one
 * connection: a read outside the gate's open transaction would wait on it).
 * NOT covered: the Hub route's own response wiring, and a pod-wide capability
 * (the pod-admin floor).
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
import { capabilitiesRouter } from "./capabilities.js";
import { proposalExecRegistry } from "./proposals/execution-registry.js";
import type { ProposalExecutorArgs } from "./proposals/execution-registry.js";
import { registerCapabilityExecutors } from "./proposals/executors/capability.js";
import { buildProposalSummary } from "../utils/permission-check.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const EDITOR = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();

const ctxOf = (userId: string) =>
  ({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
  }) as unknown as Context;

/** A door call as an agent key makes it: the acting agent is ambient. */
const asAgent = <T>(fn: () => Promise<T>) => runWithActingAgent(AGENT, fn);

const viaContainers = (userId: string, id: string) =>
  capabilitiesRouter.createCaller(ctxOf(userId)).containers.delete({ id });
const viaUninstall = (userId: string, id: string) =>
  capabilitiesRouter
    .createCaller(ctxOf(userId))
    .uninstall({ capabilityId: id });

/** A capability with one tool and one skill of its own and one tool it shares. */
async function install() {
  const [cap, other, own, skill, shared] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  for (const [id, name] of [
    [cap, "Zed Bookings"],
    [other, "Other pack"],
  ] as const) {
    await q(
      `insert into capabilities (id, created_by, workspace_id, name) values ($1, $2, $3, $4)`,
      [id, OWNER, WS, name]
    );
  }
  for (const [id, name] of [
    [own, "zed_book"],
    [shared, "zed_shared"],
  ] as const) {
    await q(
      `insert into tools (id, name, created_by, workspace_id, approved) values ($1, $2, $3, $4, true)`,
      [id, name, OWNER, WS]
    );
  }
  await q(
    `insert into skills (id, name, user_id, workspace_id) values ($1, 'zed_skill', $2, $3)`,
    [skill, OWNER, WS]
  );
  for (const [type, from, to] of [
    ["tool", own, cap],
    ["skill", skill, cap],
    ["tool", shared, cap],
    ["tool", shared, other],
  ] as const) {
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type)
       values (gen_random_uuid(), $1, $2, 'capability', $3, 'member_of')`,
      [type, from, to]
    );
  }
  return { cap, own, skill, shared };
}

const count = async (table: string, id: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from ${table} where id = $1`,
      [id]
    )
  ).rows[0]!.n;

const proposalRows = async () =>
  (
    await q<{
      id: string;
      target_type: string;
      proposal_type: string;
      data: { data?: Record<string, unknown> } & Record<string, unknown>;
    }>(`select id, target_type, proposal_type, data from proposals`)
  ).rows;

/** The stored row, read back, handed to the REAL registered executor as the owner. */
async function approve(proposalId: string): Promise<void> {
  const { rows } = await q<Record<string, unknown>>(
    `select * from proposals where id = $1`,
    [proposalId]
  );
  const row = rows[0]!;
  const exec = proposalExecRegistry.resolveExact(
    `${row.target_type}/${row.proposal_type}`
  );
  if (!exec) throw new Error("no capability/delete executor");
  await exec.execute({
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
  for (const id of [OWNER, EDITOR]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@x.test', 'human')`,
      [id]
    );
  }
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
     values (gen_random_uuid(), $1, $2, 'owner'),
            (gen_random_uuid(), $1, $3, 'editor'),
            (gen_random_uuid(), $1, $4, 'editor')`,
    [WS, OWNER, EDITOR, AGENT]
  );
  registerCapabilityExecutors();
}, 120_000);

beforeEach(async () => {
  for (const t of [
    "capabilities",
    "tools",
    "skills",
    "links",
    "secrets",
    "proposals",
  ])
    await q(`delete from ${t}`);
});

describe("an AI's uninstall of a capability is a request", () => {
  for (const [door, call] of [
    ["capabilities.containers.delete", viaContainers],
    ["capabilities.uninstall", viaUninstall],
  ] as const) {
    it(`${door}: files one request naming what goes with it, and deletes nothing`, async () => {
      const { cap, own, skill, shared } = await install();

      const res = await asAgent<unknown>(() => call(OWNER, cap));

      expect(res).toMatchObject({ status: "proposed" });
      expect(await count("capabilities", cap)).toBe(1);
      expect(await count("tools", own)).toBe(1);
      expect(await count("skills", skill)).toBe(1);
      expect(await count("tools", shared)).toBe(1);

      const rows = await proposalRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        target_type: "capability",
        proposal_type: "delete",
      });
      expect(rows[0]!.data.data).toMatchObject({
        id: cap,
        name: "Zed Bookings",
        toolsRemoved: 1,
        skillsRemoved: 1,
      });
      expect(
        buildProposalSummary("capability", "delete", rows[0]!.data.data!)
      ).toBe(
        'Delete Tool "Zed Bookings" (also deletes 1 integration and 1 skill)'
      );
    });
  }

  it("approving the request uninstalls it; a tool another capability holds stays", async () => {
    const { cap, own, skill, shared } = await install();
    const res = (await asAgent(() => viaContainers(OWNER, cap))) as {
      proposalId: string;
    };

    await approve(res.proposalId);

    expect(await count("capabilities", cap)).toBe(0);
    expect(await count("tools", own)).toBe(0);
    expect(await count("skills", skill)).toBe(0);
    expect(await count("tools", shared)).toBe(1);
    const { rows } = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [res.proposalId]
    );
    expect(rows[0]!.status).toBe("approved");
  });
});

describe("a person's own call is unchanged", () => {
  it("uninstalls at once and files nothing", async () => {
    const { cap, own, skill, shared } = await install();

    const res = await viaContainers(OWNER, cap);

    expect(res).toMatchObject({ ok: true, deleted: { tools: 1, skills: 1 } });
    expect(await count("capabilities", cap)).toBe(0);
    expect(await count("tools", own)).toBe(0);
    expect(await count("skills", skill)).toBe(0);
    expect(await count("tools", shared)).toBe(1);
    expect(await proposalRows()).toHaveLength(0);
  });
});

describe("the owner floor runs before anything is filed", () => {
  for (const [who, run] of [
    ["an editor", <T>(fn: () => Promise<T>) => fn()],
    ["an AI acting for an editor", asAgent],
  ] as const) {
    it(`${who} is refused and no request is filed, on both doors`, async () => {
      const { cap } = await install();

      await expect(run(() => viaContainers(EDITOR, cap))).rejects.toMatchObject(
        {
          code: "FORBIDDEN",
        }
      );
      await expect(run(() => viaUninstall(EDITOR, cap))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });

      expect(await proposalRows()).toHaveLength(0);
      expect(await count("capabilities", cap)).toBe(1);
    });
  }
});
