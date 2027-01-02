/**
 * Hub write doors that checked only the key's scope, or only that the caller
 * can see the space, now need write access, as the matching writes elsewhere
 * do. Through the REAL routes on PGlite with every @synap/database table: for
 * each door, a reader (a viewer of the space, or a person who is not a pod
 * admin) is refused and nothing is written; the rightful writer succeeds.
 *
 *  - PUT / DELETE /knowledge/{key}, and the MCP capture global lane that
 *    rewrites the same row (one write, `write-knowledge-key.ts`): a writer in
 *    its space (a pod-wide key: its author or a pod admin), governed: an
 *    agent's change is a proposal, approved through its executor;
 *  - POST /agent-runs with a workspaceId: write access in that space;
 *  - POST /channels/{id}/pins/{m}, /rename: write access in the channel's space;
 *  - POST /agents/sync: the pod's AI service key (or a pod admin);
 *  - PATCH /threads/{id}/context, PATCH /sessions/{id}, POST
 *    /sessions/{id}/close: the conversation's owner or a writer in its space.
 *
 * Stubbed: the auth middleware (each request sets the principal directly), the
 * governance gate (an agent's write is proposed, a person's granted: what it
 * files is asserted), the
 * owed-event delivery (recorded: the agent run is "written" when it is owed),
 * the failure notifier, the egress queue (recorded), the guest check.
 *
 * Cannot see: production Postgres, the real bridge delivering an egress.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  owed: [] as Array<Record<string, unknown>>,
  egress: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const KnowledgeKeysRepository = actual.KnowledgeKeysRepository as new (
    d: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The repository holds its own pool: the real one, on this PGlite.
    knowledgeKeysRepository: new KnowledgeKeysRepository(db),
    enqueueChannelEgress: async (p: Record<string, unknown>) => {
      h.egress.push(p);
      return { id: randomUUID() };
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async (_tx: unknown, f: Record<string, unknown>) => {
    h.owed.push(f);
    return { id: f.id, duplicate: false };
  },
  dispatchOwed: async () => 1,
}));
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: vi.fn(async () => "n"),
    createForWorkspace: vi.fn(async () => ["n"]),
  },
}));
// The governance gate: an agent's create is proposed, a person's is granted.
// What the gate decides is its own tests'; here, that a new key goes through it.
const gate = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(
    async (o: { agentUserId?: string; action?: string }) => {
      gate.calls.push(o as Record<string, unknown>);
      return o.agentUserId
        ? {
            granted: false,
            proposalId: "proposal-1",
            proposalType: o.action ?? "create",
            reviewUrl: "https://pod.test/proposal/proposal-1",
          }
        : { granted: true };
    }
  ),
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerKnowledgeRoutes } from "./knowledge.js";
import { registerEventsRoutes } from "./events.js";
import { registerChannelsRoutes } from "./channels.js";
import { registerAgentsRoutes } from "./agents.js";
import { registerThreadsRoutes } from "./threads.js";
import { registerSessionsRoutes } from "./sessions.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { contextRouter } from "../context.js";
import { captureHandlers } from "../../mcp/handlers/capture.js";
import { registerKnowledgeKeyExecutors } from "../../proposals/executors/knowledge-key.js";
import { proposalExecRegistry } from "../../proposals/execution-registry.js";
import { db as pgliteDb } from "@synap/database";

const hubDb = () => pgliteDb as unknown;

const OWNER = randomUUID(); // owns the space and the conversation
const VIEWER = randomUUID();
const EDITOR = randomUUID();
const WS = randomUUID();
const THREAD = randomUUID(); // a group conversation in WS, owned by OWNER
const SESSION = randomUUID(); // its session
const DISCORD = "discord-123"; // a Discord channel bound to WS
const SERVICE = randomUUID(); // the pod's AI service row

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`create unique index on knowledge_keys (key)`);
  await q(
    `create unique index on agents (intelligence_service_id, agent_slug)`
  );

  for (const u of [OWNER, VIEWER, EDITOR]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  for (const [u, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
    [EDITOR, "editor"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), WS, u, role]
    );
  }
  // A group conversation every member of WS can see.
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, context_summary, metadata)
     values ($1,$2,$3,'group','active','owner summary','{}'::jsonb)`,
    [THREAD, OWNER, WS]
  );
  await q(
    `insert into sessions (id, channel_id, status, message_count) values ($1,$2,'active',0)`,
    [SESSION, THREAD]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, external_source, external_id, metadata)
     values ($1,$2,$3,'external','active','discord',$4,'{}'::jsonb)`,
    [randomUUID(), OWNER, WS, DISCORD]
  );
  await q(
    `insert into intelligence_services (id, service_id, name, webhook_url, api_key, capabilities, status, enabled)
     values ($1,'synap-hub','Hub','https://is.test/hook','k','[]'::jsonb,'active',true)`,
    [SERVICE]
  );
}, 120_000);

beforeEach(async () => {
  h.owed = [];
  h.egress = [];
  // Every knowledge case starts from the same two keys, both by OWNER.
  await q(`delete from knowledge_keys`);
  await q(
    `insert into knowledge_keys (key, namespace, slug, value, workspace_id, status, author)
     values ('ops:space','ops','space','space v1',$1,'active',$2),
            ('ops:pod','ops','pod','pod v1',null,'active',$2)`,
    [WS, OWNER]
  );
});

type Principal = { userId: string; keyType?: string; agentUserId?: string };
const person = (userId: string): Principal => ({ userId, keyType: "user_pat" });

function call(
  who: Principal,
  method: string,
  path: string,
  body?: Record<string, unknown>
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", who.userId);
    c.set("apiKeyId", "key-test");
    if (who.keyType) c.set("keyType", who.keyType as never);
    if (who.agentUserId) c.set("agentUserId", who.agentUserId);
    await next();
  });
  registerKnowledgeRoutes(app);
  registerEventsRoutes(app);
  registerChannelsRoutes(app);
  registerAgentsRoutes(app);
  registerThreadsRoutes(app);
  registerSessionsRoutes(app);
  return app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function knowledgeRow(key: string) {
  const { rows } = await q<{
    value: string;
    status: string;
    workspace_id: string | null;
    author: string | null;
  }>(
    `select value, status, workspace_id, author from knowledge_keys where key = $1`,
    [key]
  );
  return rows[0];
}

describe("PUT /knowledge/{key}", () => {
  it("a viewer of its space is refused and the key is unchanged; an editor updates it in place", async () => {
    const denied = await call(
      person(VIEWER),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:space")}`,
      { value: "viewer text" }
    );
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await knowledgeRow("ops:space"))?.value).toBe("space v1");

    const ok = await call(
      person(EDITOR),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:space")}`,
      { value: "editor text" }
    );
    expect(ok.status, await ok.clone().text()).toBe(200);
    // Updated in place: its space and its author are kept.
    expect(await knowledgeRow("ops:space")).toMatchObject({
      value: "editor text",
      workspace_id: WS,
      author: OWNER,
    });
  });

  it("a pod-wide key: someone who is not its author is refused; its author updates it", async () => {
    const denied = await call(
      person(EDITOR),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:pod")}`,
      { value: "not mine" }
    );
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await knowledgeRow("ops:pod"))?.value).toBe("pod v1");

    const ok = await call(
      person(OWNER),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:pod")}`,
      { value: "pod v2" }
    );
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await knowledgeRow("ops:pod"))?.value).toBe("pod v2");
  });
});

describe("MCP synap_capture global: true (the same knowledge key row)", () => {
  const capture = (userId: string, text: string) =>
    captureHandlers.synap_capture({
      toolName: "synap_capture",
      args: { text, global: true, key: "ops:space" },
      userId,
      apiKeyScopes: ["mcp.write"],
      agentUserId: undefined,
      sessionId: undefined,
      requestedWorkspaceId: undefined,
      confinedWorkspaceId: undefined,
      workspaceAccessible: false,
      caller: {},
      lensCaller: {},
    } as never);

  it("a viewer of its space is refused and the key is unchanged; an editor rewrites it", async () => {
    const denied = await capture(
      VIEWER,
      "Runbook: rotate the deploy key every month (viewer)"
    );
    expect(denied.isError, JSON.stringify(denied.content)).toBe(true);
    expect(await knowledgeRow("ops:space")).toMatchObject({
      value: "space v1",
      workspace_id: WS,
    });

    const ok = await capture(
      EDITOR,
      "Runbook: rotate the deploy key every week (editor)"
    );
    expect(ok.isError, JSON.stringify(ok.content)).toBeFalsy();
    expect(await knowledgeRow("ops:space")).toMatchObject({
      value: "Runbook: rotate the deploy key every week (editor)",
      workspace_id: WS,
      author: OWNER,
    });
  });
});

describe("an agent's knowledge-key writes (one write for every door)", () => {
  const agentOf = (userId: string): Principal => ({
    userId,
    keyType: "hub_inbound",
    agentUserId: randomUUID(),
  });

  it("PUT of a NEW key is a governed create: proposed, nothing written", async () => {
    const res = await call(
      agentOf(EDITOR),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:new")}`,
      { value: "agent text" }
    );
    expect(res.status, await res.clone().text()).toBe(202);
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "proposal-1",
      key: "ops:new",
    });
    expect(await knowledgeRow("ops:new")).toBeUndefined();
  });

  it("PUT and DELETE of an EXISTING key are governed: proposed, with what the reviewer reads, nothing written", async () => {
    gate.calls.length = 0;
    const path = `/knowledge/${encodeURIComponent("ops:space")}`;
    const put = await call(agentOf(EDITOR), "PUT", path, {
      value: "agent text",
    });
    expect(put.status, await put.clone().text()).toBe(202);
    const del = await call(agentOf(EDITOR), "DELETE", path);
    expect(del.status, await del.clone().text()).toBe(202);
    expect(await knowledgeRow("ops:space")).toMatchObject({
      value: "space v1",
      status: "active",
    });
    // Filed on the STORED space, with the key, its space, the old and new value.
    expect(gate.calls).toEqual([
      expect.objectContaining({
        subjectType: "knowledgeKey",
        action: "update",
        workspaceId: WS,
        data: expect.objectContaining({
          key: "ops:space",
          value: "agent text",
          before: "space v1",
          spaceName: "W",
        }),
      }),
      expect.objectContaining({
        subjectType: "knowledgeKey",
        action: "archive",
        workspaceId: WS,
        data: expect.objectContaining({ key: "ops:space", before: "space v1" }),
      }),
    ]);
  });

  it("an agent whose person may not change the key is refused, not proposed", async () => {
    const res = await call(
      agentOf(VIEWER),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:space")}`,
      { value: "agent text" }
    );
    expect(res.status, await res.clone().text()).toBe(403);
    expect((await knowledgeRow("ops:space"))?.value).toBe("space v1");
  });

  it("approving an update applies it, keeping the stored space and author", async () => {
    registerKnowledgeKeyExecutors();
    const exec = proposalExecRegistry.resolveExact("knowledgeKey/update");
    expect(exec).toBeDefined();
    await exec!.execute({
      proposal: {
        id: randomUUID(),
        workspaceId: WS,
        agentUserId: randomUUID(),
        data: {
          data: {
            key: "ops:space",
            value: "approved text",
            status: "active",
            before: "space v1",
          },
        },
      },
      userId: EDITOR,
      input: { proposalId: randomUUID() },
      deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
    } as never);
    expect(await knowledgeRow("ops:space")).toMatchObject({
      value: "approved text",
      workspace_id: WS,
      author: OWNER,
    });
  });

  it("approving a change filed against an older value is refused, nothing written", async () => {
    registerKnowledgeKeyExecutors();
    const exec = proposalExecRegistry.resolveExact("knowledgeKey/archive");
    await expect(
      exec!.execute({
        proposal: {
          id: randomUUID(),
          workspaceId: WS,
          agentUserId: randomUUID(),
          data: { data: { key: "ops:space", before: "an older value" } },
        },
        userId: EDITOR,
        input: { proposalId: randomUUID() },
        deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
      } as never)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await knowledgeRow("ops:space"))?.status).toBe("active");
  });

  it("a sent author that names someone else is refused", async () => {
    const res = await call(
      person(EDITOR),
      "PUT",
      `/knowledge/${encodeURIComponent("ops:space")}`,
      { value: "editor text", author: OWNER }
    );
    expect(res.status, await res.clone().text()).toBe(403);
    expect((await knowledgeRow("ops:space"))?.value).toBe("space v1");
  });
});

describe("DELETE /knowledge/{key}", () => {
  it("a viewer of its space is refused and the key stays active; an editor archives it", async () => {
    const path = `/knowledge/${encodeURIComponent("ops:space")}`;
    const denied = await call(person(VIEWER), "DELETE", path);
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await knowledgeRow("ops:space"))?.status).toBe("active");

    const ok = await call(person(EDITOR), "DELETE", path);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await knowledgeRow("ops:space"))?.status).toBe("archived");
  });
});

describe("POST /agent-runs", () => {
  const run = {
    workspaceId: WS,
    agentUserId: randomUUID(),
    agentType: "test",
    latencyMs: 10,
    toolCount: 0,
    runStatus: "succeeded",
  };

  it("a viewer of the space is refused and no run is owed; an editor records it", async () => {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [run.agentUserId, `${run.agentUserId}@example.test`, EDITOR]
    );
    const denied = await call(person(VIEWER), "POST", "/agent-runs", run);
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect(h.owed).toHaveLength(0);

    const ok = await call(person(EDITOR), "POST", "/agent-runs", run);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(h.owed).toHaveLength(1);
    expect(h.owed[0]).toMatchObject({ userId: EDITOR, workspaceId: WS });
  });

  it("a run of somebody else's agent is refused", async () => {
    const theirs = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [theirs, `${theirs}@example.test`, OWNER]
    );
    const named = { ...run, agentUserId: theirs, runStatus: "failed" };
    const res = await call(person(EDITOR), "POST", "/agent-runs", named);
    expect(res.status, await res.clone().text()).toBe(403);
    expect(h.owed).toHaveLength(0);
  });
});

describe("Discord channel pin / rename", () => {
  it("POST /channels/{id}/pins/{m}: a viewer is refused and nothing is queued; an editor queues it", async () => {
    const path = `/channels/${DISCORD}/pins/m1`;
    const denied = await call(person(VIEWER), "POST", path);
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect(h.egress).toHaveLength(0);

    const ok = await call(person(EDITOR), "POST", path);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(h.egress).toEqual([
      expect.objectContaining({ kind: "pin_message", workspaceId: WS }),
    ]);
  });

  it("POST /channels/{id}/rename: a viewer is refused and nothing is queued; an editor queues it", async () => {
    const path = `/channels/${DISCORD}/rename`;
    const denied = await call(person(VIEWER), "POST", path, { name: "x" });
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect(h.egress).toHaveLength(0);

    const ok = await call(person(EDITOR), "POST", path, { name: "renamed" });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(h.egress).toEqual([
      expect.objectContaining({ kind: "rename_channel", workspaceId: WS }),
    ]);
  });
});

describe("POST /agents/sync", () => {
  const payload = (slug: string) => ({
    serviceId: "synap-hub",
    agents: [{ id: randomUUID(), slug, name: slug, capabilities: [] }],
  });
  const count = async (slug: string) =>
    (
      await q<{ n: number }>(
        `select count(*)::int n from agents where agent_slug = $1`,
        [slug]
      )
    ).rows[0]!.n;

  it("a person who is not a pod admin is refused and no agent is written; the AI service key syncs", async () => {
    const denied = await call(
      person(EDITOR),
      "POST",
      "/agents/sync",
      payload("from-editor")
    );
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect(await count("from-editor")).toBe(0);

    const ok = await call(
      { userId: OWNER, keyType: "is_internal" },
      "POST",
      "/agents/sync",
      payload("from-service")
    );
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(await count("from-service")).toBe(1);
  });
});

describe("a conversation's own state: its context and its session", () => {
  const thread = async () =>
    (
      await q<{
        context_summary: string | null;
        metadata: Record<string, unknown> | null;
      }>(`select context_summary, metadata from channels where id = $1`, [
        THREAD,
      ])
    ).rows[0]!;
  const session = async () =>
    (
      await q<{ status: string; message_count: number | null }>(
        `select status, message_count from sessions where id = $1`,
        [SESSION]
      )
    ).rows[0]!;

  it("PATCH /threads/{id}/context: a viewer who can see it is refused and it is unchanged; an editor updates it", async () => {
    const path = `/threads/${THREAD}/context`;
    const denied = await call(person(VIEWER), "PATCH", path, {
      contextSummary: "viewer summary",
    });
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await thread()).context_summary).toBe("owner summary");

    const ok = await call(person(EDITOR), "PATCH", path, {
      contextSummary: "editor summary",
    });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await thread()).context_summary).toBe("editor summary");
  });

  it("PATCH /threads/{id}/context: the personality fingerprint (a direct write) is refused to a viewer too", async () => {
    const path = `/threads/${THREAD}/context`;
    const denied = await call(person(VIEWER), "PATCH", path, {
      personalityFingerprint: "viewer-fp",
    });
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await thread()).metadata ?? {}).not.toHaveProperty(
      "personalityFingerprint"
    );

    const ok = await call(person(EDITOR), "PATCH", path, {
      personalityFingerprint: "editor-fp",
    });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await thread()).metadata).toMatchObject({
      personalityFingerprint: "editor-fp",
    });
  });

  it("tRPC context.updateThreadContext (the summary's own door) refuses a viewer; an editor writes", async () => {
    const key = (userId: string) =>
      contextRouter.createCaller({
        db: hubDb(),
        authenticated: true,
        userId,
        apiKeyId: randomUUID(),
        scopes: ["hub-protocol.read", "hub-protocol.write"],
      } as never);
    await expect(
      key(VIEWER).updateThreadContext({
        threadId: THREAD,
        contextSummary: "viewer via trpc",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await thread()).context_summary).not.toBe("viewer via trpc");

    await key(EDITOR).updateThreadContext({
      threadId: THREAD,
      contextSummary: "editor via trpc",
    });
    expect((await thread()).context_summary).toBe("editor via trpc");
  });

  it("PATCH /sessions/{id}: a viewer who can see it is refused and it is unchanged; an editor updates it", async () => {
    const path = `/sessions/${SESSION}`;
    const denied = await call(person(VIEWER), "PATCH", path, {
      messageCount: 7,
    });
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await session()).message_count).toBe(0);

    const ok = await call(person(EDITOR), "PATCH", path, { messageCount: 7 });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await session()).message_count).toBe(7);
  });

  it("POST /sessions/{id}/close: a viewer who can see it is refused and it stays open; its owner closes it", async () => {
    const path = `/sessions/${SESSION}/close`;
    const denied = await call(person(VIEWER), "POST", path, {});
    expect(denied.status, await denied.clone().text()).toBe(403);
    expect((await session()).status).toBe("active");

    const ok = await call(person(OWNER), "POST", path, {});
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await session()).status).toBe("closed");
  });
});
