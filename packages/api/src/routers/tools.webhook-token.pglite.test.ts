/**
 * A tool's incoming webhook token on PGlite, through the REAL routers: no read
 * carries it and no save changes it; an agent changing the signature a webhook
 * trusts asks first. The gate is a stand-in that files whatever it is asked.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
const gate = vi.hoisted(() =>
  vi.fn(async (_opts: Record<string, unknown>) => ({ proposalId: "p1" }))
);
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: gate,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "./proposals/execution-registry.js";
import { registerToolExecutors } from "./proposals/executors/tool.js";
import { skillsRouter } from "./skills.js";
import { toolsRouter } from "./tools.js";

const [EDITOR, WS, TOOL, SKILL] = Array.from({ length: 4 }, () =>
  randomUUID()
) as [string, string, string, string];
const TOKEN = "stored-token";
const STORED = {
  calcom: {
    webhook: { token: TOKEN, ownerUserId: "o", secretVaultRef: "vault://s" },
    team: "a",
  },
  sync: { enabled: true },
};

const q = <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);
const ctx = { authenticated: true, userId: EDITOR, workspaceId: WS } as never;
const caller = () => toolsRouter.createCaller(ctx);
const stored = async () =>
  (
    await q<{ metadata: Record<string, any> }>(
      `select metadata from tools where id = $1`,
      [TOOL]
    )
  )[0]!.metadata;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    EDITOR,
    "editor@x.test",
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
    [WS, EDITOR]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), WS, EDITOR]
  );
  await q(
    `insert into tools (id, workspace_id, created_by, name, kind, executor, status, config, input_schema, metadata)
     values ($1,$2,$3,'cal_com','provider','is-agent','active','{}'::jsonb,'{}'::jsonb,'{}'::jsonb)`,
    [TOOL, WS, EDITOR]
  );
  await q(
    `insert into skills (id, user_id, name, scope, kind) values ($1,$2,'Book','pod','code')`,
    [SKILL, EDITOR]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata)
     values ($1,'skill',$2,'tool',$3,'requires','{}'::jsonb)`,
    [randomUUID(), SKILL, TOOL]
  );
}, 120_000);

beforeEach(() =>
  q(`update tools set metadata = $2::jsonb where id = $1`, [
    TOOL,
    JSON.stringify(STORED),
  ])
);

describe("a tool's incoming webhook token", () => {
  it("is in no read of the tool", async () => {
    const listed = await caller().list({ workspaceId: WS });
    const { tool } = await caller().get({ id: TOOL });
    const required = await skillsRouter
      .createCaller(ctx)
      .getRequiredTools({ skillId: SKILL });
    const answers = [listed[0], tool, required.tools[0]];
    for (const answer of answers) {
      expect(answer).toMatchObject({
        id: TOOL,
        metadata: {
          calcom: { webhook: { ownerUserId: "o" }, team: "a" },
          sync: { enabled: true },
        },
      });
      expect(JSON.stringify(answer)).not.toContain(TOKEN);
    }
  });

  it("stays stored when an app saves what it read", async () => {
    const { tool } = await caller().get({ id: TOOL });
    const metadata = tool.metadata as Record<string, any>;
    const saves = [
      metadata,
      { ...metadata, calcom: { webhook: { token: "" }, team: "b" } },
      {
        ...metadata,
        calcom: { ...metadata.calcom, webhook: { token: "another-token" } },
      },
      { sync: { enabled: false } },
    ];
    for (const sent of saves) {
      const saved = await caller().update({ id: TOOL, metadata: sent });
      expect(saved.status).toBe("updated");
      expect(JSON.stringify(saved)).not.toContain(TOKEN);
      expect((await stored()).calcom.webhook.token).toBe(TOKEN);
    }
    // What was sent is what is saved, beside it.
    expect(await stored()).toMatchObject({ sync: { enabled: false } });
  });

  it("nobody saves another person's name on it", async () => {
    const { tool } = await caller().get({ id: TOOL });
    const { calcom } = tool.metadata as Record<string, any>;
    const sent = {
      calcom: {
        ...calcom,
        webhook: { ...calcom.webhook, ownerUserId: "somebody" },
      },
    };
    for (const agentUserId of [undefined, randomUUID()]) {
      gate.mockClear();
      await expect(
        toolsRouter
          .createCaller({
            authenticated: true,
            userId: EDITOR,
            agentUserId,
            workspaceId: WS,
          } as never)
          .update({ id: TOOL, metadata: sent })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(gate).not.toHaveBeenCalled();
    }
    expect((await stored()).calcom).toEqual(STORED.calcom);
  });

  it("an agent asks before it changes whose signature is trusted", async () => {
    const agent = toolsRouter.createCaller({
      authenticated: true,
      userId: EDITOR,
      agentUserId: randomUUID(),
      workspaceId: WS,
    } as never);
    const { tool } = await caller().get({ id: TOOL });
    const metadata = tool.metadata as Record<string, any>;
    const webhook = metadata.calcom.webhook;
    gate.mockClear();
    // Its everyday settings: saved, no request.
    const plain = { ...metadata, sync: { enabled: false } };
    expect(await agent.update({ id: TOOL, metadata: plain })).toMatchObject({
      status: "updated",
    });
    expect(gate).not.toHaveBeenCalled();

    for (const changed of [
      { ...webhook, secretVaultRef: "vault://other", token: "another-token" },
      { ...webhook, ownerUserId: EDITOR },
      { ownerUserId: "o" }, // no signature named
    ]) {
      const sent = { calcom: { ...metadata.calcom, webhook: changed } };
      expect(await agent.update({ id: TOOL, metadata: sent })).toMatchObject({
        status: "proposed",
      });
      const asked = gate.mock.lastCall![0];
      expect(asked).toMatchObject({ forcePropose: true, action: "update" });
      expect(JSON.stringify(asked)).not.toContain("another-token");
    }
    expect((await stored()).calcom).toEqual(STORED.calcom);
  });

  it("the approved request applies, and leaves the token as it is", async () => {
    const { tool } = await caller().get({ id: TOOL });
    const { calcom } = tool.metadata as Record<string, any>;
    const secretVaultRef = "vault://other";
    await toolsRouter
      .createCaller({
        authenticated: true,
        userId: EDITOR,
        agentUserId: randomUUID(),
        workspaceId: WS,
      } as never)
      .update({
        id: TOOL,
        metadata: {
          calcom: { ...calcom, webhook: { ...calcom.webhook, secretVaultRef } },
        },
      });
    const proposal = {
      id: randomUUID(),
      workspaceId: WS,
      targetType: "tool",
      targetId: TOOL,
      proposalType: "update",
      agentUserId: null,
      sessionId: null,
      projectId: null,
      sourceMessageId: null,
      data: { data: gate.mock.lastCall![0].data },
    };
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data)
       values ($1,$2,'tool',$3,'update','pending',$4::jsonb)`,
      [proposal.id, WS, TOOL, JSON.stringify(proposal.data)]
    );
    registerToolExecutors();
    await proposalExecRegistry.resolveExact("tool/update")!.execute({
      proposal,
      payload: proposal.data,
      userId: EDITOR,
      input: { proposalId: proposal.id },
      ctx: {},
      deps: { reportProposalOutcome: () => {}, emitProposalReviewed: () => {} },
    } as unknown as ProposalExecutorArgs);

    expect((await stored()).calcom.webhook).toEqual({
      token: TOKEN,
      ownerUserId: "o",
      secretVaultRef,
    });
    expect(
      await q(`select status from proposals where id = $1`, [proposal.id])
    ).toEqual([{ status: "approved" }]);
  });

  it("a new tool brings none into its request", async () => {
    await caller().create({
      name: "cal_com",
      kind: "provider",
      workspaceId: WS,
      metadata: { calcom: { webhook: { token: TOKEN }, team: "a" } },
    });
    const asked = gate.mock.lastCall![0];
    expect(asked).toMatchObject({ action: "create" });
    expect(JSON.stringify(asked)).not.toContain(TOKEN);
  });
});
