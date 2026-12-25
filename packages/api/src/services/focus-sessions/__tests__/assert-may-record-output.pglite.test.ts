/**
 * The doors that create an output row: the ledger, the Hub's ledger and an
 * approved request. The REAL doors, on PGlite, as an editor, a viewer and the
 * editor's agent.
 *
 * Held here: who may write in the space, on whose session, about what they can
 * see; and that what works today still does.
 *
 * Stubbed: storage (in memory), side effects.
 */
import { createHash, randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    download: async (key: string) => h.blobs.get(key) ?? "",
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));

import {
  createDocumentWithContent,
  db,
  eventRepository,
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { artifactsRouter } from "../../../routers/artifacts.js";
import { registerArtifactsRoutes } from "../../../routers/hub-protocol/rest/artifacts.js";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import type {
  HubHono,
  HubVariables,
} from "../../../routers/hub-protocol/rest/_shared.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { registerArtifactExecutors } from "../../../routers/proposals/executors/artifact.js";

const EDITOR = randomUUID();
const VIEWER = randomUUID();
const COLLEAGUE = randomUUID();
const AGENT = randomUUID(); // the editor's
const THEIR_AGENT = randomUUID(); // the colleague's
const SPACE = randomUUID();

const q = <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function session(
  userId: string,
  over: { seat?: string; agent?: string; parent?: string; space?: null } = {}
) {
  const id = randomUUID();
  const room = randomUUID();
  const space = over.space === null ? null : SPACE;
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, status, context_object_type, context_object_id)
     values ($1,$2,$3,'Room','ai_thread','active','focus_session',$4)`,
    [room, userId, space, id]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, channel_id, agent_ids) values ($1,$2,$3,'Work','Work','active',$4,$5)`,
    [id, userId, space, room, over.agent ? [over.agent] : []]
  );
  if (over.seat)
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind) values ($1,$2,$3,'human')`,
      [randomUUID(), room, over.seat]
    );
  if (over.parent)
    await q(
      `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values ($1,$2,'session',$3,'session',$4,'spawned_from')`,
      [randomUUID(), userId, id, over.parent]
    );
  return id;
}

/** A document kept by one person alone, or in the space. */
const document = async (ownerUserId: string, workspaceId: string | null) =>
  (
    await createDocumentWithContent(db, eventRepository, {
      ownerUserId,
      workspaceId,
      title: "Plan",
      type: "markdown",
      content: "Words",
      mimeType: "text/markdown",
      provenance: { createdByKind: "human", createdByUserId: ownerUserId },
    })
  ).id;

type Row = {
  kind: "document" | "url" | "cell";
  refId?: string;
  cellKey?: string;
  sessionId?: string;
};
const rows = () => q(`select id, session_id, ref_id from artifacts`);

const ledger = (userId: string, row: Row) =>
  artifactsRouter
    .createCaller({
      userId,
      workspaceId: SPACE,
      workspaceRole: userId === VIEWER ? "viewer" : "editor",
      authenticated: true,
    } as never)
    .create({ title: "Row", ...row })
    .then(
      () => "recorded",
      (err: { code?: string }) => err.code
    );

async function hub(row: Row & { agentUserId?: string }, agent?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", EDITOR);
    if (agent) c.set("agentUserId", agent);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerArtifactsRoutes(app);
  const res = await app.request("/artifacts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Row",
      userId: EDITOR,
      workspaceId: SPACE,
      ...row,
    }),
  });
  return res.status;
}

/** Attach to a session through the Hub, as `userId` with this key. */
async function attach(
  sessionId: string,
  refId: string,
  userId: string,
  key: Record<string, unknown> = {}
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    for (const [k, v] of Object.entries(key)) c.set(k as never, v as never);
    await next();
  });
  registerFocusSessionsRoutes(app);
  const res = await app.request(`/focus-sessions/${sessionId}/outputs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "document", refId }),
  });
  return res.status;
}

const approve = (row: Row) =>
  proposalExecRegistry
    .resolveExact("artifact/create")!
    .execute({
      proposal: {
        id: randomUUID(),
        workspaceId: SPACE,
        subjectUserId: EDITOR,
        agentUserId: AGENT,
        createdBy: EDITOR,
        data: { title: "Row", workspaceId: SPACE, ...row },
      },
      payload: {},
      userId: EDITOR,
      input: { proposalId: randomUUID() },
      ctx: {},
      deps: { emitProposalReviewed: () => undefined },
    } as never)
    .then(
      () => "recorded",
      (err: { code?: string }) => err.code
    );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, by] of [
    [EDITOR, "human", null],
    [VIEWER, "human", null],
    [COLLEAGUE, "human", null],
    [AGENT, "agent", EDITOR],
    [THEIR_AGENT, "agent", COLLEAGUE],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,$3,$4)`,
      [id, `${id}@example.test`, type, by]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
    [SPACE, COLLEAGUE]
  );
  for (const [id, role] of [
    [COLLEAGUE, "owner"],
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, id, role]
    );
  registerArtifactExecutors();
}, 120_000);

beforeEach(async () => {
  await q(`delete from artifacts`);
});

describe("recording an output", () => {
  it("needs the right to write in the space", async () => {
    const refId = await document(COLLEAGUE, SPACE);
    expect(await ledger(VIEWER, { kind: "document", refId })).toBe("FORBIDDEN");
    expect(
      await ledger(VIEWER, {
        kind: "document",
        refId,
        sessionId: await session(VIEWER),
      })
    ).toBe("FORBIDDEN");
    expect(await rows()).toEqual([]);
    expect(await ledger(EDITOR, { kind: "document", refId })).toBe("recorded");
  });

  it("on somebody else's session: not found, nothing recorded, at every door", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const sessionId of [
      await session(COLLEAGUE),
      await session(COLLEAGUE, { space: null }),
      await session(THEIR_AGENT),
    ]) {
      const row: Row = { kind: "document", refId, sessionId };
      expect(await ledger(EDITOR, row)).toBe("NOT_FOUND");
      expect(await hub(row)).toBe(404);
      // Naming that agent in the request does not make it theirs.
      expect(await hub({ ...row, agentUserId: THEIR_AGENT })).toBe(404);
      expect(await approve(row)).toBe("NOT_FOUND");
    }
    expect(await rows()).toEqual([]);
  });

  it("about an object the person cannot see: not found, nothing recorded, at every door", async () => {
    const row: Row = {
      kind: "document",
      refId: await document(COLLEAGUE, null),
    };
    expect(await ledger(EDITOR, row)).toBe("NOT_FOUND");
    expect(await hub(row)).toBe(404);
    expect(await approve(row)).toBe("NOT_FOUND");
    expect(await rows()).toEqual([]);
  });

  it("on their own session or their agent's: recorded, at every door", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const owner of [EDITOR, AGENT]) {
      await q(`delete from artifacts`);
      const row: Row = {
        kind: "document",
        refId,
        sessionId: await session(owner),
      };
      expect(await ledger(EDITOR, row)).toBe("recorded");
      // An agent's request may wait for a yes (202) instead of a row.
      expect([200, 202]).toContain(await hub(row, AGENT));
      expect(await approve(row)).toBe("recorded");
      expect((await rows()).length).toBeGreaterThanOrEqual(2);
      for (const r of await rows()) expect(r.session_id).toBe(row.sessionId);
    }
  });

  it("the desk as before: no session, a link, a cell without a reference", async () => {
    for (const row of [
      { kind: "url", refId: "https://example.test" },
      { kind: "cell", cellKey: "clock" },
    ] as Row[])
      expect(await ledger(EDITOR, row)).toBe("recorded");
    expect(await rows()).toHaveLength(2);
  });
});

describe("attaching an output to a session", () => {
  const agentKey = (agentUserId: string) => ({
    agentUserId,
    apiKeyId: "k",
    keyType: "hub_inbound",
  });
  const outputsOf = (sessionId: string) =>
    q(`select user_id, actor_id from artifacts where session_id = $1`, [
      sessionId,
    ]);

  it("a seat in the space alone: not found, nothing recorded", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const over of [{}, { seat: VIEWER }, { agent: THEIR_AGENT }]) {
      const id = await session(COLLEAGUE, over);
      expect(await attach(id, refId, EDITOR)).toBe(404);
      expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(404);
      expect(await outputsOf(id)).toEqual([]);
    }
  });

  it("a person seated in its room attaches when they may write in the space", async () => {
    const refId = await document(COLLEAGUE, SPACE);
    const id = await session(COLLEAGUE, { seat: EDITOR });
    expect(await attach(id, refId, EDITOR)).toBe(200);
    expect(
      await ledger(EDITOR, { kind: "document", refId, sessionId: id })
    ).toBe("recorded");
    const reads = await session(COLLEAGUE, { seat: VIEWER });
    expect(await attach(reads, refId, VIEWER)).toBe(404);
    expect(await outputsOf(reads)).toEqual([]);
  });

  it("the chair is the person's own: their agent or a limited key does not use it", async () => {
    const refId = await document(COLLEAGUE, SPACE);
    const id = await session(COLLEAGUE, { seat: EDITOR });
    const row: Row = { kind: "document", refId, sessionId: id };
    const limited = <T>(run: () => Promise<T>) =>
      runWithGrant(
        grantOfScope({ permissions: ["*"], workspaceIds: [SPACE] }),
        run
      );
    expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(404);
    expect(await limited(() => attach(id, refId, EDITOR))).toBe(404);
    expect(await hub(row, AGENT)).toBe(404);
    expect(await limited(() => ledger(EDITOR, row))).toBe("NOT_FOUND");
    expect(await runWithActingAgent(AGENT, () => ledger(EDITOR, row))).toBe(
      "NOT_FOUND"
    );
    expect(await approve(row)).toBe("NOT_FOUND");
    expect(await outputsOf(id)).toEqual([]);
    // The person themselves does.
    expect(await attach(id, refId, EDITOR)).toBe(200);
  });

  it("what they attach, they see: an object only the owner sees is not found", async () => {
    const id = await session(COLLEAGUE, { seat: EDITOR });
    expect(await attach(id, await document(COLLEAGUE, null), EDITOR)).toBe(404);
    expect(await attach(id, await document(EDITOR, null), EDITOR)).toBe(404);
    expect(await outputsOf(id)).toEqual([]);
  });

  it("an agent the session was handed to attaches, by its key and never by a name it sends", async () => {
    const refId = await document(COLLEAGUE, SPACE);
    const id = await session(COLLEAGUE, { agent: AGENT });
    expect(await attach(id, refId, EDITOR)).toBe(404);
    expect(
      await attach(id, refId, EDITOR, {
        ...agentKey(AGENT),
        externalUserId: "outside",
      })
    ).toBe(404);
    expect(
      await hub({
        kind: "document",
        refId,
        sessionId: id,
        agentUserId: AGENT,
      })
    ).toBe(404);
    expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(200);
  });

  it("the owner's agent, on their session, in a space or in none", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const over of [{}, { space: null }]) {
      const id = await session(EDITOR, over);
      expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(200);
      expect(await outputsOf(id)).toEqual([
        { user_id: EDITOR, actor_id: AGENT },
      ]);
    }
  });

  it("the pod's own run, for the owner", async () => {
    const refId = await document(EDITOR, SPACE);
    const id = await session(EDITOR);
    const run = { ...agentKey(AGENT), keyType: "is_internal" };
    expect(await attach(id, refId, EDITOR, run)).toBe(200);
    expect(await outputsOf(id)).toHaveLength(1);
  });

  it("a sub-session of the owner's work", async () => {
    const refId = await document(EDITOR, SPACE);
    const id = await session(EDITOR, { parent: await session(EDITOR) });
    expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(200);
    expect(await outputsOf(id)).toHaveLength(1);
  });

  it("an automation's session, held by the owner's agent", async () => {
    const refId = await document(EDITOR, SPACE);
    // The agent itself holds a seat, as an older pod may store it.
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), SPACE, AGENT]
    );
    const id = await session(AGENT);
    expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(200);
    expect(await attach(id, refId, EDITOR)).toBe(200);
    expect(await outputsOf(id)).not.toEqual([]);
  });
});

describe("the other doors onto somebody's session", () => {
  const send = async (
    path: string,
    body: unknown,
    userId: string,
    key: Record<string, unknown> = {}
  ) => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("userId", userId);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      for (const [k, v] of Object.entries(key)) c.set(k as never, v as never);
      await next();
    });
    registerFocusSessionsRoutes(app);
    const res = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  /** As the pod sets a signed turn of the AI service: no stored key. */
  const AI_SERVICE = { keyType: "is_internal" };
  const used = { capabilityKind: "tool", capabilityId: "clock" };
  const failed = { outcome: "failed", reason: "turn_error" };
  const usedBy = (id: string) =>
    q(`select id from links where from_id = $1 and link_type = 'used'`, [id]);
  /** A session that has no room yet. */
  const roomless = async (owner: string) => {
    const id = await session(owner);
    await q(`update focus_sessions set channel_id = null where id = $1`, [id]);
    return id;
  };
  const peopleOf = (id: string) =>
    q(
      `select m.member_id, m.role from channel_members m join focus_sessions s on s.channel_id = m.channel_id
       where s.id = $1 and m.member_kind = 'human'`,
      [id]
    );

  it("a seat in the space alone: not found, nothing recorded, no room made", async () => {
    const id = await roomless(COLLEAGUE);
    for (const who of [EDITOR, VIEWER]) {
      expect((await send(`/focus-sessions/${id}/used`, used, who)).status).toBe(
        404
      );
      expect(
        (await send(`/focus-sessions/${id}/channel`, {}, who)).status
      ).toBe(404);
      expect(
        (await send(`/focus-sessions/${id}/complete-run`, failed, who)).status
      ).toBe(404);
    }
    expect(await usedBy(id)).toEqual([]);
    expect(await peopleOf(id)).toEqual([]);
  });

  it("the owner, by themselves or by their agent, as before", async () => {
    for (const key of [
      {},
      { agentUserId: AGENT, apiKeyId: "k", keyType: "hub_inbound" },
    ]) {
      const id = await roomless(EDITOR);
      expect(
        (await send(`/focus-sessions/${id}/used`, used, EDITOR, key)).status
      ).toBe(200);
      expect(await usedBy(id)).toHaveLength(1);
      expect(
        await send(`/focus-sessions/${id}/complete-run`, failed, EDITOR, key)
      ).toEqual({ status: 200, body: { status: "no-running-run" } });
      expect(
        (await send(`/focus-sessions/${id}/channel`, {}, EDITOR, key)).status
      ).toBe(200);
      expect(await peopleOf(id)).toEqual([
        { member_id: EDITOR, role: "owner" },
      ]);
    }
  });

  it("the AI service reports on a turn it ran for somebody else, a viewer too", async () => {
    const id = await session(COLLEAGUE, { seat: VIEWER });
    expect(
      (await send(`/focus-sessions/${id}/used`, used, VIEWER, AI_SERVICE))
        .status
    ).toBe(200);
    expect(
      await send(
        `/focus-sessions/${id}/complete-run`,
        failed,
        VIEWER,
        AI_SERVICE
      )
    ).toEqual({ status: 200, body: { status: "no-running-run" } });
  });

  it("the person's chair is not their agent's nor a limited key's, at all four doors", async () => {
    const id = await session(COLLEAGUE, { seat: EDITOR });
    const refId = await document(COLLEAGUE, SPACE);
    const doors: [string, unknown][] = [
      ["used", used],
      ["channel", {}],
      ["complete-run", failed],
      ["outputs", { kind: "document", refId }],
    ];
    const agent = { agentUserId: AGENT, apiKeyId: "k", keyType: "hub_inbound" };
    for (const [door, body] of doors) {
      const path = `/focus-sessions/${id}/${door}`;
      expect((await send(path, body, EDITOR, agent)).status, door).toBe(404);
      const limited = await runWithGrant(
        grantOfScope({ permissions: ["*"], workspaceIds: [SPACE] }),
        () => send(path, body, EDITOR)
      );
      expect(limited.status, door).toBe(404);
    }
    expect(await usedBy(id)).toEqual([]);
    expect(await rows()).toEqual([]);
    for (const [door, body] of doors)
      expect(
        (await send(`/focus-sessions/${id}/${door}`, body, EDITOR)).status,
        door
      ).toBe(200);
  });

  it("a room somebody else asks for is the owner's, and does not seat the one who asked", async () => {
    const id = await roomless(COLLEAGUE);
    await q(`update focus_sessions set agent_ids = $1 where id = $2`, [
      [AGENT],
      id,
    ]);
    expect(
      (
        await send(`/focus-sessions/${id}/channel`, {}, EDITOR, {
          agentUserId: AGENT,
          apiKeyId: "k",
          keyType: "hub_inbound",
        })
      ).status
    ).toBe(200);
    expect(await peopleOf(id)).toEqual([
      { member_id: COLLEAGUE, role: "owner" },
    ]);
  });

  it("a viewer writes no output row through the Hub's ledger", async () => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("userId", VIEWER);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerArtifactsRoutes(app);
    await app.request("/artifacts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "cell",
        cellKey: "clock",
        title: "Row",
        userId: VIEWER,
        workspaceId: SPACE,
      }),
    });
    expect(await rows()).toEqual([]);
  });
});
