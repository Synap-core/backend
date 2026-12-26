/**
 * What a COMMAND BAR drawn by a renderer cell reads (frame contract 22):
 * `entities.recent`, `playbooks.list` with `params`, `commands.list`,
 * `find.things` and `search.records`, driven through the REAL Hub route
 * `POST /frame/read`, the REAL `frameRead` (surface load, lens check, log)
 * and the REAL procedures each op maps to, on PGlite.
 *
 *   W   a shared space: A owns it, B is a member.  WA  A's alone.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `entities.recent`: B (a member) gets W's things, newest change first,
 *    never A's thing in WA, which A gets (rules out "recents read past the
 *    viewer's floor"); in W only W's; each row lean (no properties); B
 *    naming WA as the lens: 403, nothing read;
 *  - `playbooks.list` with `params: true`: B gets W's playbook with its
 *    declared params (name, label, type, required, options; an unknown type
 *    reads as text, a nameless param is dropped), never A's playbook in WA;
 *    without `params` no row carries them (rules out "params on every list");
 *  - `commands.list`: the registry is read AS the viewer in the host's lens
 *    (its `userId` is B's, its space W's; pod-wide: none and `podOnly`), and
 *    the answer is the runnable projection, lean (no connection, no execution
 *    mode; a disabled skill is not an action);
 *  - `find.things`: the find door is asked AS the viewer in the host's lens,
 *    its catalogs narrowed to the door's own (an unknown name dropped); a
 *    space the door refuses is a 403; no query is a 400;
 *  - `search.records`: the index is searched AS the viewer in the host's
 *    lens, its collections narrowed (`agents` is not one), and the answer
 *    is lean (no indexed body, a plain snippet).
 *
 * Stood in: the registry's read (`listCapabilities`), the find service
 * (`findForCaller`) and the search index (`searchService.search`); each has
 * its own floor tests. What is proven here is that the door hands them the
 * VIEWER and the HOST's lens, and what it answers of them. Not seen: the
 * pod admin host that sends these reads (its own tests).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    registryCalls: [] as Array<{ workspaceId: string | null; userId: string }>,
    findCalls: [] as Array<Record<string, unknown>>,
    findForbidden: null as string | null,
    searchCalls: [] as Array<Record<string, unknown>>,
    /** The row the engine answers: B's own document (the door reads it back). */
    docId: "0d0c0000-0000-4000-8000-000000000001",
    askCalls: [] as Array<Record<string, unknown>>,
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/search", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  searchService: {
    search: vi.fn(async (options: Record<string, unknown>) => {
      h.searchCalls.push(options);
      return {
        results: [
          {
            id: h.docId,
            collection: "documents",
            document: {
              title: "Launch plan",
              type: "markdown",
              workspaceId: "w",
              content: "the whole indexed body",
            },
            highlights: [
              { field: "content", snippet: "the <mark>launch</mark> date" },
            ],
            textMatch: 9,
          },
        ],
        found: 1,
        searchTimeMs: 2,
      };
    }),
  },
}));
vi.mock(
  "../../../services/capabilities/capability-registry.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listCapabilities: vi.fn(
      async (ctx: { workspaceId: string | null; userId: string }) => {
        h.registryCalls.push({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
        });
        return [
          {
            id: "s-1",
            kind: "skill",
            name: "summarize",
            description: "Summarize a thing",
            enabled: true,
            verbs: [],
            skillKind: "code",
            connection: undefined,
          },
          {
            id: "s-2",
            kind: "skill",
            name: "draft-only",
            description: "Not approved",
            enabled: false,
            verbs: [],
            skillKind: "code",
          },
        ];
      }
    ),
  })
);
vi.mock(
  "../../../services/capabilities/find-intent.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    findForCaller: vi.fn(async (input: Record<string, unknown>) => {
      h.findCalls.push(input);
      if (h.findForbidden) return { ok: false, forbidden: h.findForbidden };
      return {
        ok: true,
        result: {
          intent: input.intent,
          lens: { workspaceId: input.workspaceId },
          documents: { matches: [] },
          coverage: {
            capabilityRows: 0,
            runnableActions: 0,
            verbs: 0,
            verbsDeclaringIntent: 0,
            abstractVerbs: 0,
            queryTerms: [],
          },
        },
      };
    }),
  })
);
vi.mock("../../../services/knowledge/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ask: vi.fn(async (input: Record<string, unknown>) => {
    h.askCalls.push(input);
    return {
      answers: [],
      routedTo: ["semantic"],
      degraded: [],
      verdict: "correct",
      lens: { filter: { workspaceId: input.workspaceId ?? null } },
    };
  }),
}));
vi.mock(
  "../../../services/knowledge/synthesize.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    synthesizeAnswer: vi.fn(async () => ({
      answer: "The launch is on Friday.",
      detail: "brief",
      sources: [
        { substrate: "semantic", id: "e-1", title: "Launch", score: 0.9 },
      ],
      routedTo: ["semantic"],
    })),
  })
);
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const A = randomUUID(); // owns W and WA
const B = randomUUID(); // a member of W
const W = randomUUID();
const WA = randomUUID();
const PERSON = randomUUID();
const E_OLD = randomUUID(); // W, changed 3 min ago
const E_NEW = randomUUID(); // W, changed 1 min ago
const E_SECRET = randomUUID(); // WA, changed now
const PB_W = randomUUID();
const PB_WA = randomUUID();

const SURFACE = { kind: "cell", typeKey: "cell:pkg:bar" };

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(
  op: string,
  params: Record<string, unknown>,
  asUser: string,
  workspaceId?: string
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", asUser);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      surface: SURFACE,
      op,
      params,
      ...(workspaceId ? { workspaceId } : {}),
    }),
  });
}

async function answer(
  op: string,
  params: Record<string, unknown>,
  asUser: string,
  workspaceId?: string
): Promise<Record<string, unknown>> {
  const res = await read(op, params, asUser, workspaceId);
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return (body.data ?? body) as Record<string, unknown>;
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, user_type) values ($1, $2, 'human'), ($3, $4, 'human')`,
    [A, `${A}@x.test`, B, `${B}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Shared',$3,'{}'::jsonb), ($2,'A alone',$3,'{}'::jsonb)`,
    [W, WA, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $3, 'owner'), (gen_random_uuid(), $1, $4, 'member'),
       (gen_random_uuid(), $2, $3, 'owner')`,
    [W, WA, A, B]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1, $2, $3, 'Launch plan', 'markdown')`,
    [h.docId, B, W]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'person','Person','kind','system','workspace',true,'{}'::jsonb,null)`,
    [PERSON]
  );
  for (const [id, owner, ws, ago] of [
    [E_OLD, A, W, "3 minutes"],
    [E_NEW, B, W, "1 minutes"],
    [E_SECRET, A, WA, "0 minutes"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, updated_at)
       values ($1,$2,$3,$4,'person','Row','{"secret":"x"}'::jsonb,'{}'::jsonb, now() - $5::interval)`,
      [id, owner, ws, PERSON, ago]
    );
  }
  const params = JSON.stringify([
    {
      name: "topic",
      label: "Topic",
      type: "choice",
      required: true,
      options: ["launch", "pricing"],
    },
    { name: "depth", type: "mystery", description: "How far to go" },
    { label: "no name" },
  ]);
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params)
     values ($1,$2,$3,'Write a brief','Brief on {{topic}}',$4::jsonb),
            ($5,$6,$3,'A alone','Secret',$4::jsonb)`,
    [PB_W, W, A, params, PB_WA, WA]
  );
  // A pod-wide bar cell that declares the ops this file reads.
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads)
     values ('cell:pkg:bar', null, 'Bar', 'frame', 'export default () => null', 'command-bar', true, $1::jsonb)`,
    [
      JSON.stringify(
        [
          "ask.answer",
          "commands.list",
          "entities.recent",
          "find.things",
          "playbooks.list",
          "search.records",
        ].map((op) => ({ op }))
      ),
    ]
  );
});

const ids = (a: Record<string, unknown>, key: string) =>
  (a[key] as Array<{ id: string }>).map((r) => r.id);

describe("entities.recent: the things last changed, on the viewer's floor", () => {
  it("a member gets the shared space's things, newest first, never the owner's alone", async () => {
    const a = await answer("entities.recent", {}, B);
    expect(ids(a, "items")).toEqual([E_NEW, E_OLD]);
    expect(ids(await answer("entities.recent", {}, A), "items")).toEqual([
      E_SECRET,
      E_NEW,
      E_OLD,
    ]);
  });

  it("in a space, only that space's; each row lean", async () => {
    const a = await answer("entities.recent", { limit: 5 }, A, W);
    expect(ids(a, "items")).toEqual([E_NEW, E_OLD]);
    const row = (a.items as Array<Record<string, unknown>>)[0]!;
    expect(Object.keys(row).sort()).toEqual(
      ["id", "profileSlug", "title", "updatedAt", "workspaceId"].sort()
    );
    expect(JSON.stringify(a)).not.toContain("secret");
  });

  it("a member naming the owner's space as the lens: 403, nothing read", async () => {
    const res = await read("entities.recent", {}, B, WA);
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain(E_SECRET);
  });
});

describe("playbooks.list with params: what a run asks, on request", () => {
  it("a member gets the shared playbook with its declared params, never the owner's alone", async () => {
    const a = await answer("playbooks.list", { params: true }, B);
    const rows = a.playbooks as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.id)).toEqual([PB_W]);
    expect(rows[0]!.params).toEqual([
      {
        name: "topic",
        label: "Topic",
        type: "choice",
        required: true,
        options: ["launch", "pricing"],
        description: null,
      },
      {
        name: "depth",
        label: null,
        type: "text",
        required: false,
        options: [],
        description: "How far to go",
      },
    ]);
  });

  it("without params, no row carries them", async () => {
    const a = await answer("playbooks.list", {}, A);
    const rows = a.playbooks as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.id).sort()).toEqual([PB_W, PB_WA].sort());
    for (const r of rows) expect(r).not.toHaveProperty("params");
  });
});

describe("commands.list: the actions runnable here, read as the viewer", () => {
  it("in a space: the registry read as the member, in that space, lean", async () => {
    h.registryCalls.length = 0;
    const a = await answer("commands.list", {}, B, W);
    expect(h.registryCalls).toEqual([{ workspaceId: W, userId: B }]);
    expect(a.lens).toEqual({ workspaceId: W, podOnly: false });
    const actions = a.actions as Array<Record<string, unknown>>;
    expect(actions.map((x) => x.label)).toEqual(["summarize"]);
    expect(actions[0]).toMatchObject({
      skillId: "s-1",
      verbId: "summarize",
      tool: null,
      parameters: {},
    });
    expect(actions[0]).not.toHaveProperty("enabled");
    // Frame contract 24: the page it opens on (its skill).
    expect(actions[0]!.opens).toEqual({ kind: "skill", id: "s-1" });
    expect(actions[0]).not.toHaveProperty("connection");
  });

  it("pod-wide: no space, said as podOnly", async () => {
    h.registryCalls.length = 0;
    const a = await answer("commands.list", { limit: 1 }, B);
    expect(h.registryCalls).toEqual([{ workspaceId: null, userId: B }]);
    expect(a.lens).toEqual({ workspaceId: null, podOnly: true });
  });
});

describe("find.things: THE find door, as the viewer", () => {
  it("asks the door as the member, in the host's space, with only the door's own catalogs", async () => {
    h.findCalls.length = 0;
    h.findForbidden = null;
    const a = await answer(
      "find.things",
      { query: "  brief  ", catalogs: ["documents", "nonsense"], limit: 3 },
      B,
      W
    );
    expect(h.findCalls).toHaveLength(1);
    expect(h.findCalls[0]).toMatchObject({
      intent: "brief",
      workspaceId: W,
      userId: B,
      catalogs: ["documents"],
      limit: 3,
    });
    expect(a).toMatchObject({ intent: "brief", documents: { matches: [] } });
  });

  it("a space the door refuses is a 403; no query is a 400", async () => {
    h.findForbidden = W;
    const res = await read("find.things", { query: "brief" }, B, W);
    expect(res.status).toBe(403);
    h.findForbidden = null;
    const empty = await read("find.things", {}, B);
    expect(empty.status).toBe(400);
  });
});

describe("search.records: the index, as the viewer, lean", () => {
  it("searches as the member in the host's space, its collections narrowed, and answers rows only", async () => {
    h.searchCalls.length = 0;
    const a = await answer(
      "search.records",
      { query: "launch", collections: ["documents", "agents"], prefix: true },
      B,
      W
    );
    expect(h.searchCalls[0]).toMatchObject({
      query: "launch",
      userId: B,
      workspaceId: W,
      collections: ["documents"],
      prefix: true,
    });
    expect(a).toEqual({
      hits: [
        {
          id: h.docId,
          collection: "documents",
          title: "Launch plan",
          kind: "markdown",
          workspaceId: "w",
          snippet: "the launch date",
        },
      ],
      found: 1,
    });
    expect(JSON.stringify(a)).not.toContain("whole indexed body");
  });

  it("no collection named: the bar's four, never agents", async () => {
    h.searchCalls.length = 0;
    await answer("search.records", { query: "launch" }, B);
    expect(h.searchCalls[0]!.collections).toEqual([
      "entities",
      "documents",
      "views",
      "channels",
    ]);
  });
});

describe("ask.answer: one answer from the recall door, as the viewer (frame contract 24)", () => {
  it("asks as the member, in the host's space, brief, and answers lean", async () => {
    h.askCalls.length = 0;
    const a = await answer(
      "ask.answer",
      { query: " when is the launch? ", limit: 4 },
      B,
      W
    );
    expect(h.askCalls).toHaveLength(1);
    expect(h.askCalls[0]).toMatchObject({
      query: "when is the launch?",
      userId: B,
      workspaceId: W,
      limit: 4,
      detail: "brief",
    });
    expect(a).toEqual({
      answer: "The launch is on Friday.",
      sources: [
        { substrate: "semantic", id: "e-1", title: "Launch", documentId: null },
      ],
      synthesisFailed: false,
      failureClass: null,
      degraded: [],
      verdict: "correct",
    });
  });

  it("a degraded search is said once: in degraded[], not again in the prose", async () => {
    const { ask } = await import("../../../services/knowledge/index.js");
    const { synthesizeAnswer, degradedSentence } =
      await import("../../../services/knowledge/synthesize.js");
    const degraded = ["semantic:vector-down"];
    const said = degradedSentence(degraded);
    vi.mocked(ask).mockResolvedValueOnce({
      answers: [],
      routedTo: ["semantic"],
      degraded,
      verdict: "correct",
      lens: { filter: { workspaceId: W } },
    } as unknown as Awaited<ReturnType<typeof ask>>);
    vi.mocked(synthesizeAnswer).mockResolvedValueOnce({
      answer: `${said}\n\nThe launch is on Friday.`,
      detail: "brief",
      sources: [],
      routedTo: ["semantic"],
    } as unknown as Awaited<ReturnType<typeof synthesizeAnswer>>);
    const a = await answer("ask.answer", { query: "when?" }, B, W);
    expect(a).toMatchObject({ answer: "The launch is on Friday.", degraded });
  });

  it("a member naming the owner's space: 403, nothing asked; no question: 400", async () => {
    h.askCalls.length = 0;
    expect((await read("ask.answer", { query: "x" }, B, WA)).status).toBe(403);
    expect((await read("ask.answer", {}, B)).status).toBe(400);
    expect(h.askCalls).toEqual([]);
  });
});
