/**
 * The doors that create an output row: the ledger, the Hub's ledger and an
 * approved request. The REAL doors, on PGlite, as an editor, a viewer and the
 * editor's agent.
 *
 * Held here: recording and reporting follow who takes part in the session.
 *
 * Stubbed: storage (in memory), side effects.
 */
import { createHash, randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    blobs: new Map<string, string>(),
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: a transaction body runs on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // Filing a request reads and writes inside @synap/database, which imports
    // `db` from its client module: the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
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
  // The after-commit delivery of an owed fact is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));

import {
  createDocumentWithContent,
  db,
  eventRepository,
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
  proposals,
} from "@synap/database";
import {
  channelMembersUniqueDdl,
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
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

/** The yes to this request, as the approval runs it. */
const say = (proposal: Record<string, unknown>) =>
  proposalExecRegistry
    .resolveExact("artifact/create")!
    .execute({
      proposal,
      payload: {},
      userId: EDITOR,
      input: { proposalId: proposal.id },
      ctx: {},
      deps: {
        emitProposalReviewed: () => undefined,
        reportProposalOutcome: () => undefined,
      },
    } as never)
    .then(
      () => "recorded",
      (err: { code?: string }) => {
        // A refusal has its code; anything else is a fault, shown as it is.
        if (!err.code) throw err;
        return err.code;
      }
    );
const approve = (row: Row) =>
  say({
    id: randomUUID(),
    workspaceId: SPACE,
    subjectUserId: EDITOR,
    agentUserId: AGENT,
    createdBy: EDITOR,
    data: { title: "Row", workspaceId: SPACE, ...row },
  });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // What the doors' ON CONFLICT names.
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(channelMembersUniqueDdl());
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
  it("an editor records in the space, a viewer does not", async () => {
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

  it("a session of other people: not found", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const sessionId of [
      await session(COLLEAGUE),
      await session(COLLEAGUE, { space: null }),
      await session(THEIR_AGENT),
    ]) {
      const row: Row = { kind: "document", refId, sessionId };
      expect(await ledger(EDITOR, row)).toBe("NOT_FOUND");
      expect(await hub(row)).toBe(404);
      // Naming a colleague's agent is refused before the session is looked up.
      expect(await hub({ ...row, agentUserId: THEIR_AGENT })).toBe(403);
      expect(await hub({ ...row, agentUserId: AGENT })).toBe(404);
      expect(await approve(row)).toBe("NOT_FOUND");
    }
    expect(await rows()).toEqual([]);
  });

  it("an object that is not there for the person: not found", async () => {
    const row: Row = {
      kind: "document",
      refId: await document(COLLEAGUE, null),
    };
    expect(await ledger(EDITOR, row)).toBe("NOT_FOUND");
    expect(await hub(row)).toBe(404);
    expect(await approve(row)).toBe("NOT_FOUND");
    expect(await rows()).toEqual([]);
  });

  it("their own session, or their agent's: recorded", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const owner of [EDITOR, AGENT]) {
      await q(`delete from artifacts`);
      await q(`delete from proposals`);
      const row: Row = {
        kind: "document",
        refId,
        sessionId: await session(owner),
      };
      expect(await ledger(EDITOR, row)).toBe("recorded");
      expect(await rows()).toHaveLength(1);
      // What their agent records waits for a yes, and is there after it.
      expect(await hub(row, AGENT)).toBe(202);
      expect(await rows()).toHaveLength(1);
      const asked = await db.select().from(proposals);
      expect(asked).toMatchObject([{ status: "pending", agentUserId: AGENT }]);
      expect(await say(asked[0]!)).toBe("recorded");
      expect(await db.select().from(proposals)).toMatchObject([
        { status: "approved", reviewedBy: EDITOR },
      ]);
      expect(await rows()).toHaveLength(2);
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

  it("somebody who takes no part: not found", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const over of [{}, { seat: VIEWER }, { agent: THEIR_AGENT }]) {
      const id = await session(COLLEAGUE, over);
      expect(await attach(id, refId, EDITOR)).toBe(404);
      expect(await attach(id, refId, EDITOR, agentKey(AGENT))).toBe(404);
      expect(await outputsOf(id)).toEqual([]);
    }
  });

  it("a person seated in its room, who writes in the space", async () => {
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

  it("a seat in the room is the person's own", async () => {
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

  it("the object is visible to the owner and to who attaches it", async () => {
    const id = await session(COLLEAGUE, { seat: EDITOR });
    expect(await attach(id, await document(COLLEAGUE, null), EDITOR)).toBe(404);
    expect(await attach(id, await document(EDITOR, null), EDITOR)).toBe(404);
    expect(await outputsOf(id)).toEqual([]);
  });

  it("an agent the session was handed to, by its key", async () => {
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

describe("what a turn used, how a run ended, the room", () => {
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

  it("somebody who takes no part: not found", async () => {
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

  it("the AI service reports on the turns it runs", async () => {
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

  it("a seat in the room is the person's own", async () => {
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

  it("the room belongs to the session's person", async () => {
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

  it("a viewer records nothing in the ledger", async () => {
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
