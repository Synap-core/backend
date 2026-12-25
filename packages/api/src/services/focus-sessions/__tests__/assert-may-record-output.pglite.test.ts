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
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { artifactsRouter } from "../../../routers/artifacts.js";
import { registerArtifactsRoutes } from "../../../routers/hub-protocol/rest/artifacts.js";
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

async function session(userId: string) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status) values ($1,$2,$3,'Work','Work','active')`,
    [id, userId, SPACE]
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
    expect(await rows()).toEqual([]);
    expect(await ledger(EDITOR, { kind: "document", refId })).toBe("recorded");
  });

  it("on somebody else's session: not found, nothing recorded, at every door", async () => {
    const refId = await document(EDITOR, SPACE);
    for (const owner of [COLLEAGUE, THEIR_AGENT]) {
      const row: Row = {
        kind: "document",
        refId,
        sessionId: await session(owner),
      };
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
      expect(await hub(row, AGENT)).toBe(200);
      expect(await approve(row)).toBe("recorded");
      // An agent's request may wait for a yes instead of a row.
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
