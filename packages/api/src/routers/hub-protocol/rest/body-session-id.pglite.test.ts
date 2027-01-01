/**
 * A write names the session it belongs to in its body. That session must be the
 * person's own, as for the `X-Session-Id` header; any other is REFUSED, and in
 * the same words whether it is somebody else's or does not exist (a session that
 * asks first can only hold a write if the session it names is never dropped). One table: every Hub door that files a write into a session.
 * An artifact and an approval, below it, answer "not found" instead.
 *
 * REAL, on PGlite: the routes, the sessions, the ownership read. OBSERVED, not
 * run: what each door hands on (the caller, the gate, the capture core, the
 * dispatcher, the proposal writer).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
  /** The session each door handed on, one entry per write. */
  seen: [] as Array<string | null>,
  /** Records the session, then stops the door: nothing is written. */
  stop: (input: { sessionId?: string | null } | undefined): never => {
    h.seen.push(input?.sessionId ?? null);
    throw new Error("observed");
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
vi.mock("./_shared.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCaller: async (_c: unknown, options?: { sessionId?: string | null }) =>
    h.stop(options),
}));
vi.mock("../../../utils/event-backed-proposal.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createEventBackedProposal: async (input: { sessionId?: string | null }) =>
    h.stop(input),
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (input: {
    data: { sessionId?: string | null };
  }) => h.stop(input.data),
}));
vi.mock(
  "../../../services/capabilities/execute-capability.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    executeCapability: async (input: { sessionId?: string | null }) =>
      h.stop(input),
  })
);
vi.mock("../../../connectors/external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerProviderAction: async (input: { sessionId?: string | null }) =>
    h.stop(input),
}));
vi.mock(
  "../../../services/capture-agent/submit-capture-graph.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    submitCaptureGraph: async (input: { sessionId?: string | null }) =>
      h.stop(input),
  })
);
vi.mock("../../../services/import-orchestrator.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ImportOrchestrator: class {
    constructor(private readonly context: { sessionId?: string | null }) {}
    apply() {
      return h.stop(this.context);
    }
    analyze() {
      return h.stop(this.context);
    }
  },
}));

vi.mock(
  "../../../services/installations/request-installation.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestInstallation: async (input: { sessionId?: string | null }) =>
      h.stop(input),
  })
);
vi.mock(
  "../../../services/installations/installations.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadPersonsComputer: async () => ({ id: "mac", name: "Mac" }),
  })
);

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerArtifactsRoutes } from "./artifacts.js";
import { registerCapabilitiesExecuteRoutes } from "./capabilities-execute.js";
import { registerCaptureRoutes } from "./capture.js";
import { registerConnectorsRoutes } from "./connectors.js";
import { registerDocumentsRoutes } from "./documents.js";
import { registerEntitiesRoutes } from "./entities.js";
import { registerInstallationsRoutes } from "./installations.js";
import { registerProposalsRoutes } from "./proposals.js";

const ME = randomUUID();
const OTHER = randomUUID();
const SPACE = randomUUID();
const RECORD = randomUUID();
const DOCUMENT = randomUUID();
/**
 * Two of mine (one named in the body, one on the header), two of another's: in
 * the second one's room I have a seat.
 */
const [MINE, HEADER, THEIRS, SEATED] = [1, 2, 3, 4].map(() => randomUUID()) as [
  string,
  string,
  string,
  string,
];

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','Me','human'), ($2,'b@x.test','Other','human')`,
    [ME, OTHER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Work',$2,'{}'::jsonb)`,
    [SPACE, ME]
  );
  for (const [user, role] of [
    [ME, "owner"],
    [OTHER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, user, role]
    );
  await q(
    `insert into channels (id, user_id, channel_type, status, external_source, external_id) values ($1,$2,'external','active','linkedin','thread-1')`,
    [randomUUID(), ME]
  );
  for (const [id, user] of [
    [MINE, ME],
    [HEADER, ME],
    [THEIRS, OTHER],
    [SEATED, OTHER],
  ])
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1,$2,$3,'Ship it','active')`,
      [id, user, SPACE]
    );
  const room = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, status, context_object_type, context_object_id) values ($1,$2,$3,'Room','ai_thread','active','focus_session',$4)`,
    [room, OTHER, SPACE, SEATED]
  );
  await q(`update focus_sessions set channel_id = $1 where id = $2`, [
    room,
    SEATED,
  ]);
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind) values ($1,$2,$3,'human')`,
    [randomUUID(), room, ME]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'task','Call back','{}'::jsonb)`,
    [RECORD, ME, SPACE]
  );
}, 180_000);

beforeEach(() => {
  h.seen.length = 0;
});

function app(header?: string) {
  const hub = new OpenAPIHono();
  hub.use("*", async (c, next) => {
    c.set(
      "scopes" as never,
      ["hub-protocol.read", "hub-protocol.write"] as never
    );
    c.set("userId" as never, ME as never);
    // What `sessionMiddleware` leaves of a header it has checked.
    if (header) c.set("sessionId" as never, header as never);
    await next();
  });
  for (const register of [
    registerArtifactsRoutes,
    registerCapabilitiesExecuteRoutes,
    registerCaptureRoutes,
    registerConnectorsRoutes,
    registerDocumentsRoutes,
    registerEntitiesRoutes,
    registerInstallationsRoutes,
    registerProposalsRoutes,
  ])
    register(hub as never);
  return hub;
}

type Door = {
  method: "POST" | "PATCH";
  path: string;
  body: Record<string, unknown>;
  /** Without a session of its own in the body, it takes the header's. */
  header: boolean;
};
const DOORS: Record<string, Door> = {
  "a document": {
    method: "POST",
    path: "/documents",
    body: { userId: ME, title: "Notes", content: "x" },
    header: true,
  },
  "a document's text": {
    method: "PATCH",
    path: `/documents/${DOCUMENT}`,
    body: { userId: ME, content: "x" },
    header: true,
  },
  "a document proposal": {
    method: "POST",
    path: "/documents/proposals",
    body: { userId: ME, documentId: DOCUMENT, proposedContent: "x" },
    header: true,
  },
  "a document patch": {
    method: "POST",
    path: `/documents/${DOCUMENT}/patch`,
    body: { ops: [{ op: "set_title", title: "Notes" }] },
    header: true,
  },
  "a record": {
    method: "POST",
    path: "/entities",
    body: { userId: ME, profileSlug: "person", title: "Ada" },
    header: true,
  },
  "several records": {
    method: "POST",
    path: "/entities/batch-update",
    body: { userId: ME, items: [{ id: RECORD, patch: { title: "Call" } }] },
    header: true,
  },
  "a record's change": {
    method: "PATCH",
    path: `/entities/${RECORD}`,
    body: { userId: ME, title: "Call" },
    header: true,
  },
  "a proposal": {
    method: "POST",
    path: "/proposals",
    body: {
      workspaceId: SPACE,
      targetType: "messaging_conversation",
      targetId: "thread-1",
      proposalType: "messaging.external.send",
      data: { threadId: "thread-1", body: "Hello" },
    },
    header: true,
  },
  "a call to a connected service": {
    method: "POST",
    path: "/connectors/tool-execute",
    body: {
      provider: "nango://gmail",
      method: "POST",
      path: "/gmail/v1/messages/send",
      workspaceId: SPACE,
    },
    header: true,
  },
  "a capability run": {
    method: "POST",
    path: "/capabilities/execute",
    body: { verbId: "web.read", parameters: {}, workspaceId: SPACE },
    header: false,
  },
  "a capture graph": {
    method: "POST",
    path: "/capture/graph",
    body: {
      userId: ME,
      entities: [{ ref: "ada", profileSlug: "person", title: "Ada" }],
    },
    header: false,
  },
  "an installation on a computer": {
    method: "POST",
    path: "/installations/request",
    body: { computer: "Mac", capabilityKey: "notes", action: "install" },
    header: false,
  },
  "an import's apply": {
    method: "POST",
    path: "/import/apply",
    body: {
      userId: ME,
      source: "markdown",
      operations: [{ op: "create_entity", ref: "a" }],
    },
    header: false,
  },
};

/** The session the door handed on. */
async function filedIn(door: Door, sessionId: string, header?: string) {
  h.seen.length = 0;
  const res = await app(header).request(door.path, {
    method: door.method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...door.body, sessionId }),
  });
  expect(h.seen, `${res.status} ${await res.clone().text()}`).toHaveLength(1);
  return h.seen[0];
}

/** What a door answers for a session it refuses, the id left out of the words. */
async function refusedFor(door: Door, sessionId: string, header?: string) {
  h.seen.length = 0;
  const res = await app(header).request(door.path, {
    method: door.method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...door.body, sessionId }),
  });
  return {
    status: res.status,
    said: (await res.text()).replaceAll(sessionId, "<id>"),
  };
}

describe.each(Object.entries(DOORS))("%s", (_name, door) => {
  it("is filed in the person's own session", async () => {
    expect(await filedIn(door, MINE)).toBe(MINE);
    // The body is the more exact of the two.
    expect(await filedIn(door, MINE, HEADER)).toBe(MINE);
  });

  it("is refused for somebody else's, and nothing is filed", async () => {
    expect((await refusedFor(door, THEIRS)).status).toBe(403);
    expect((await refusedFor(door, THEIRS, HEADER)).status).toBe(403);
    expect(h.seen).toEqual([]);
  });

  it("is refused for one that does not exist in exactly the same words", async () => {
    const missing = randomUUID();
    expect(await refusedFor(door, missing)).toEqual(
      await refusedFor(door, THEIRS)
    );
    expect(h.seen).toEqual([]);
  });
});

describe("an artifact, which the people of the work may record too", () => {
  const record = async (sessionId: string) => {
    const res = await app().request("/artifacts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId: ME,
        workspaceId: SPACE,
        kind: "document",
        title: "Notes",
        sessionId,
      }),
    });
    return {
      status: res.status,
      said: (await res.text()).replaceAll(sessionId, "<id>"),
    };
  };

  it("is recorded in the person's own session, and in one they have a seat in", async () => {
    await record(MINE);
    await record(SEATED);
    expect(h.seen).toEqual([MINE, SEATED]);
  });

  it("is refused for somebody else's exactly as for none", async () => {
    const theirs = await record(THEIRS);
    expect(theirs.status).toBe(404);
    expect(theirs).toEqual(await record(randomUUID()));
    expect(h.seen).toEqual([]);
  });
});

describe("a plan or deploy approval, whose approval changes the session itself", () => {
  const ask = (sessionId: string) =>
    app().request("/proposals/dev-approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "dev.plan_approval",
        payload: {
          sessionId,
          repo: "app",
          branch: "lane/x",
          planMarkdown: "1. Fix it.",
          gateCommand: "pnpm test",
        },
      }),
    });

  it("is asked for the person's own session", async () => {
    await ask(MINE);
    expect(h.seen).toEqual([MINE]);
  });

  it("is refused for somebody else's exactly as for none", async () => {
    const none = randomUUID();
    const [theirs, missing] = [await ask(THEIRS), await ask(none)];
    expect([theirs.status, missing.status]).toEqual([404, 404]);
    const said = async (res: Response, id: string) =>
      ((await res.json()) as { error: string }).error.replace(id, "<id>");
    expect(await said(theirs, THEIRS)).toBe(await said(missing, none));
    expect(h.seen).toEqual([]);
  });
});
