/**
 * The command bar's reads on a PROJECT's page and with no room (wave
 * 6f5b924c, lane W1d): `search.records` and `ask.answer` answer inside the
 * project's scope, `chat.mentionables` answers with no channel.
 *
 * Driven through the REAL Hub route `POST /frame/read`, the REAL `frameRead`
 * (lens checks, the project's spaces, declaration check, the Synap-only
 * fence, log) and, for the project narrowing and `@` / `#`, the REAL
 * `withinProjectSearchHits`, the find door and `listMentionables` on PGlite. Stood in: the
 * index (`typesense.search`: Typesense is not in a test) and the recall door
 * (`knowledge.answer`: its project lens has its own tests); both record what
 * they were asked.
 *
 * Project P (A's, home WA) uses WB (B's, A is not a member) and WC (A's).
 * WD is A's and not P's. Filed in P: E_PA (WA), E_C (WC), E_D (WD); E_A (WA)
 * is not. Rows, each ruling out a wrong outcome:
 *  - `search.records` with `projectId: P`: ONE index read on the floor, no
 *    space named; kept: the records filed in P and the view of WC; dropped:
 *    WA's unfiled record, WD's view, WB's document (rules out "a project page
 *    searches its home space" and "it searches the whole pod");
 *  - the same read by a key bound to WA: WA's filed record only (rules out
 *    "a bound key searches the project's other spaces");
 *  - `search.records` with no project: the space's read, unnarrowed (rules
 *    out "every search pays the project narrowing");
 *  - `find.things` in WA (founder, 18 Dec 2026: "like when on a space we
 *    show only for the space"), the REAL find door on PGlite, with 30 newer
 *    "Acme" records in WD that would fill its 25 candidates: WA's records
 *    are found, nothing of WC, WD or of no space (rules out "a space page
 *    finds the whole pod's objects" and "the scope cuts 25 rows read from
 *    the whole floor, so the space's match is lost");
 *  - `find.things` with `projectId: P`: objects drawn from the scope
 *    `search.records` keeps (P's records, the views of its spaces A reads);
 *    by a key bound to WA, WA's part only; with no space, the door's answer
 *    unnarrowed (rules out "a project page finds outside the project" and
 *    "the pod-wide bar is narrowed");
 *  - `ask.answer` with `projectId: P`: the recall door asked with the
 *    project, on the person's floor; by a key bound to WA, in WA (rules out
 *    "a project page asks its home space" and "a bound key asks the floor");
 *  - `chat.mentionables` with no channel on P: the people of WA and WC, the
 *    records filed in P, never WA's unfiled one (rules out "no room, no
 *    `@`" and "the home space stands for the project");
 *  - the same `@` by a key bound to WA: WA's people and WA's filed record
 *    only, never E_C or E_D filed in P from A's other spaces (finding
 *    f7871b14: rules out "a bound key's `#` reads the person's floor");
 *  - `find.things` on P2 (no home space, uses WC) with no space: the find
 *    door asked in WC, never on the floor; on P3 (no home space, uses only
 *    WB, which A does not read): refused (rules out "a homeless project's
 *    runnables are the whole pod's");
 *  - `chat.mentionables` with no channel in WA: WA's people and records;
 *  - with a channel the room scopes it as before (a channel A cannot read is
 *    NOT_FOUND, never the lens's answer).
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the stood-in doors were asked: [door, ctx workspaceId, input]. */
    asked: [] as Array<{
      door: string;
      lens: string | null | undefined;
      input: Record<string, unknown>;
    }>,
    /** What the stood-in index answers. */
    results: [] as unknown[],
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
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
// The index and the recall door, stood in: what they were asked is the fact.
vi.mock("../../../routers/typesense.js", () => ({
  typesenseRouter: {
    createCaller: (ctx: { workspaceId?: string | null }) => ({
      search: async (input: Record<string, unknown>) => {
        h.asked.push({
          door: "typesense.search",
          lens: ctx.workspaceId,
          input,
        });
        return { results: h.results, found: 1000 };
      },
    }),
  },
}));
vi.mock("../../../routers/knowledge.js", () => ({
  knowledgeRouter: {
    createCaller: (ctx: { workspaceId?: string | null }) => ({
      answer: async (input: Record<string, unknown>) => {
        h.asked.push({
          door: "knowledge.answer",
          lens: ctx.workspaceId,
          input,
        });
        return { answer: "From the project.", sources: [] };
      },
    }),
  },
}));

// The find door, real; what it was asked (its space) is recorded.
vi.mock(
  "../../../services/capabilities/find-intent.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/capabilities/find-intent.js")
      >();
    return {
      ...actual,
      findForCaller: async (
        args: Parameters<typeof actual.findForCaller>[0]
      ) => {
        h.asked.push({
          door: "findForCaller",
          lens: args.workspaceId,
          input: args as unknown as Record<string, unknown>,
        });
        return actual.findForCaller(args);
      },
    };
  }
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import { clearCallerProjectSpaces } from "../../../services/surfaces/frame-read.js";
import { PROJECT_SEARCH_READ_MAX } from "../../../services/surfaces/frame-read-ops.js";
import type { HubHono, HubVariables } from "./_shared.js";

const A = randomUUID(); // the viewer
const B = randomUUID(); // another person
const ANA = randomUUID(); // a member of WA
const CARL = randomUUID(); // a member of WC
const WA = randomUUID(); // A's space, the project's home
const WB = randomUUID(); // B's space, A is not a member
const WC = randomUUID(); // A's second space of the project
const WD = randomUUID(); // A's space, not the project's
const P = randomUUID(); // A's project: WA, uses WB and WC
const E_PA = randomUUID(); // WA, filed in P
const E_A = randomUUID(); // WA, not filed
const E_C = randomUUID(); // WC, filed in P
const E_D = randomUUID(); // WD, filed in P
const V_C = randomUUID(); // a view of WC
const V_D = randomUUID(); // a view of WD
const DOC_B = randomUUID(); // a document of WB
const ROOM_B = randomUUID(); // B's room, A cannot read it
const P2 = randomUUID(); // A's project with no home space, uses WC
const P3 = randomUUID(); // A's project with no home space, uses WB only

const OPEN = { kind: "cell", typeKey: "cell:pkg:open" };
const BAR = { kind: "cell", typeKey: "cell:synap-renderers:bar" };

/** 30 newer records of WD whose titles match as well as WA's (find's 25-row cap). */
const FILLERS: string[] = Array.from({ length: 30 }, () => randomUUID());
/** A document of no space. */
const DOC_NONE = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(body: unknown, keyWorkspaceId?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", A);
    c.set("scopes", ["hub-protocol.read"]);
    if (keyWorkspaceId) c.set("keyWorkspaceId", keyWorkspaceId);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const hit = (
  id: string,
  collection: string,
  workspaceId: string,
  title: string
) => ({ id, collection, document: { id, workspaceId, title } });

const INDEX = [
  hit(E_PA, "entities", WA, "Acme plan"),
  hit(E_A, "entities", WA, "Acme notes"),
  hit(E_C, "entities", WC, "Acme contract"),
  hit(E_D, "entities", WD, "Acme deal"),
  hit(V_C, "views", WC, "Acme board"),
  hit(V_D, "views", WD, "Acme elsewhere"),
  hit(DOC_B, "documents", WB, "Acme memo"),
];

const hitIds = (answer: unknown) =>
  (answer as { hits: Array<{ id: string }> }).hits.map((x) => x.id);
const ids = (items: Array<{ id: string }>) => items.map((x) => x.id);

beforeEach(() => {
  h.asked = [];
  h.results = INDEX;
});
afterEach(() => {
  clearCallerProjectSpaces();
});

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  // One DDL per table name: the schema exports some tables under two names.
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  for (const [id, name] of [
    [A, "Avery A"],
    [B, "Blake B"],
    [ANA, "Acme Ana"],
    [CARL, "Acme Carl"],
  ] as const) {
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
      [id, `${id}@x.test`, name]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'A space',$2,'{}'::jsonb), ($3,'B space',$4,'{}'::jsonb),
       ($5,'A second space',$2,'{}'::jsonb), ($6,'A third space',$2,'{}'::jsonb)`,
    [WA, A, WB, B, WC, WD]
  );
  for (const [ws, user, role] of [
    [WA, A, "owner"],
    [WA, ANA, "editor"],
    [WB, B, "owner"],
    [WC, A, "owner"],
    [WC, CARL, "editor"],
    [WD, A, "owner"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [ws, user, role]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Acme launch')`,
    [P, A, WA]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values
       ($1,$2,null,'Acme homeless'), ($3,$2,null,'Acme elsewhere')`,
    [P2, A, P3]
  );
  for (const [project, ws] of [
    [P, WB],
    [P, WC],
    [P2, WC],
    [P3, WB],
  ] as const) {
    await q(
      `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type)
       values ($1,'project',$2,'workspace',$3,'uses')`,
      [ws, project, ws]
    );
  }
  for (const [id, ws, title] of [
    [E_PA, WA, "Acme plan"],
    [E_A, WA, "Acme notes"],
    [E_C, WC, "Acme contract"],
    [E_D, WD, "Acme deal"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1,$2,$3,'note',$4,'{}'::jsonb,'{}'::jsonb)`,
      [id, A, ws, title]
    );
  }
  for (const [entity, ws] of [
    [E_PA, WA],
    [E_C, WC],
    [E_D, WD],
  ] as const) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1,$2,$3,$4,$5,'belongs_to_project')`,
      [randomUUID(), A, ws, entity, P]
    );
  }
  for (const [i, id] of FILLERS.entries()) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, updated_at)
       values ($1,$2,$3,'note',$4,'{}'::jsonb,'{}'::jsonb, now() + interval '1 day')`,
      [id, A, WD, `Acme filler ${i}`]
    );
  }
  await q(
    `insert into views (id, workspace_id, user_id, type, category, name)
     values ($1,$2,$3,'table','structured','Acme board'), ($4,$5,$3,'table','structured','Acme elsewhere')`,
    [V_C, WC, A, V_D, WD]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,null,'Acme memo','markdown')`,
    [DOC_NONE, A]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, title)
     values ($1,$2,$3,'group','active','Acme room')`,
    [ROOM_B, B, WB]
  );
  // A third party's cell that declares the two searches; Synap's own bar,
  // which alone may read `@` and `#` (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`).
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads)
     values ('cell:pkg:open', null, 'Open', 'frame', 'export default () => null', true, $1::jsonb)`,
    [
      JSON.stringify([
        { op: "search.records" },
        { op: "ask.answer" },
        { op: "find.things" },
      ]),
    ]
  );
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','a','19','synap',$1)`,
    [A]
  );
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
     values ('cell:synap-renderers:bar', null, 'Bar', 'frame', 'export default () => null', 'command-bar', true, $1::jsonb, 'installed')`,
    [JSON.stringify([{ op: "chat.mentionables" }])]
  );
}, 120_000);

describe("search.records on a project's page: the project's scope, read once", () => {
  it("one index read on the floor; kept: P's records and the views of its spaces A reads", async () => {
    const res = await read({
      surface: OPEN,
      op: "search.records",
      params: { query: "acme", limit: 10 },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]!.door).toBe("typesense.search");
    expect(h.asked[0]!.lens).toBeNull();
    expect(h.asked[0]!.input).not.toHaveProperty("workspaceId");
    expect(h.asked[0]!.input.limit).toBe(PROJECT_SEARCH_READ_MAX);
    expect(hitIds(answer)).toEqual([E_PA, E_C, E_D, V_C]);
    // Counted over what was kept, never the floor's total.
    expect((answer as { found: number }).found).toBe(4);
  });

  it("the frame's limit holds after the narrowing", async () => {
    const res = await read({
      surface: OPEN,
      op: "search.records",
      params: { query: "acme", limit: 2 },
      workspaceId: WA,
      projectId: P,
    });
    expect(hitIds(await res.json())).toEqual([E_PA, E_C]);
  });

  it("a key bound to WA keeps WA's part of the project only", async () => {
    const res = await read(
      {
        surface: OPEN,
        op: "search.records",
        params: { query: "acme" },
        workspaceId: WA,
        projectId: P,
      },
      WA
    );
    expect(res.status).toBe(200);
    expect(hitIds(await res.json())).toEqual([E_PA]);
  });

  it("with no project: the space's own read, unnarrowed", async () => {
    const res = await read({
      surface: OPEN,
      op: "search.records",
      params: { query: "acme" },
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    expect(h.asked[0]!.input.workspaceId).toBe(WA);
    expect(hitIds(await res.json())).toEqual(INDEX.map((x) => x.id));
  });
});

describe("find.things follows the lens for its objects too", () => {
  type Found = Record<
    string,
    { matches?: Array<{ id: string }>; error?: string } | undefined
  >;
  const objectIds = (answer: Found, catalog: string) =>
    (answer[catalog]?.matches ?? []).map((x) => x.id);
  const params = {
    query: "acme",
    catalogs: "entities,views,documents",
    limit: 5,
  };

  it("in a space: the space's records, found past 30 newer matches elsewhere", async () => {
    const res = await read({
      surface: OPEN,
      op: "find.things",
      params,
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Found;
    expect(objectIds(answer, "entities").sort()).toEqual([E_PA, E_A].sort());
    expect(objectIds(answer, "views")).toEqual([]);
    // An object of no space is not the space's.
    expect(objectIds(answer, "documents")).toEqual([]);
  });

  it("on a project's page: objects drawn from the project's scope, as search.records keeps", async () => {
    const res = await read({
      surface: OPEN,
      op: "find.things",
      params,
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Found;
    expect(objectIds(answer, "entities").sort()).toEqual(
      [E_PA, E_C, E_D].sort()
    );
    expect(objectIds(answer, "views")).toEqual([V_C]);
    expect(objectIds(answer, "documents")).toEqual([]);
  });

  it("a key bound to WA keeps WA's part of the project only", async () => {
    const res = await read(
      {
        surface: OPEN,
        op: "find.things",
        params,
        workspaceId: WA,
        projectId: P,
      },
      WA
    );
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Found;
    expect(objectIds(answer, "entities")).toEqual([E_PA]);
    expect(objectIds(answer, "views")).toEqual([]);
  });

  it("on a project with no home space: the door asked in the first space A reads, never the floor", async () => {
    const res = await read({
      surface: OPEN,
      op: "find.things",
      params,
      projectId: P2,
    });
    expect(res.status).toBe(200);
    const asked = h.asked.filter((x) => x.door === "findForCaller");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.lens).toBe(WC);
  });

  it("on a project with no home space and none A reads: refused, never the floor", async () => {
    const res = await read({
      surface: OPEN,
      op: "find.things",
      params,
      projectId: P3,
    });
    expect(res.status).toBe(403);
    expect(h.asked.filter((x) => x.door === "findForCaller")).toEqual([]);
  });

  it("with no space: the door's answer on the floor, unnarrowed", async () => {
    const res = await read({ surface: OPEN, op: "find.things", params });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Found;
    // The newest matches of the floor: WD's.
    const entities = objectIds(answer, "entities");
    expect(entities).toHaveLength(5);
    expect(entities.every((id) => FILLERS.includes(id))).toBe(true);
    expect(objectIds(answer, "documents")).toEqual([DOC_NONE]);
  });
});

describe("ask.answer on a project's page: the recall door's project lens", () => {
  it("the person asks with the project, on their own floor", async () => {
    const res = await read({
      surface: OPEN,
      op: "ask.answer",
      params: { query: "what did acme say" },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    expect(h.asked).toEqual([
      {
        door: "knowledge.answer",
        lens: null,
        input: {
          query: "what did acme say",
          detail: "brief",
          workspaceId: null,
          projectId: P,
        },
      },
    ]);
    expect(await res.json()).toMatchObject({ answer: "From the project." });
  });

  it("a key bound to WA asks with the project in WA, never on the floor", async () => {
    const res = await read(
      {
        surface: OPEN,
        op: "ask.answer",
        params: { query: "what did acme say" },
        workspaceId: WA,
        projectId: P,
      },
      WA
    );
    expect(res.status).toBe(200);
    expect(h.asked[0]!.lens).toBe(WA);
    expect(h.asked[0]!.input).toMatchObject({ workspaceId: WA, projectId: P });
  });

  it("with no project: the space's answer, no project named", async () => {
    const res = await read({
      surface: OPEN,
      op: "ask.answer",
      params: { query: "what did acme say" },
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    expect(h.asked[0]!.input).toMatchObject({ workspaceId: WA });
    expect(h.asked[0]!.input).not.toHaveProperty("projectId");
  });
});

describe("chat.mentionables with no channel (the command bar has no room)", () => {
  type Answer = {
    mentionables: Array<{ id: string }>;
    hashables: Array<{ id: string }>;
  };

  it("on a project's page: the people of its spaces A reads, the records filed in it", async () => {
    const res = await read({
      surface: BAR,
      op: "chat.mentionables",
      params: { query: "acme" },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Answer;
    expect(ids(answer.mentionables)).toEqual([ANA, CARL]);
    const things = ids(answer.hashables);
    expect(things[0]).toBe(`project:${P}`);
    expect(things).toEqual(
      expect.arrayContaining([
        `entity:${E_PA}`,
        `entity:${E_C}`,
        `entity:${E_D}`,
      ])
    );
    expect(things).not.toContain(`entity:${E_A}`);
  });

  it("a key bound to WA on a project's page: WA's people and WA's records of the project only", async () => {
    const res = await read(
      {
        surface: BAR,
        op: "chat.mentionables",
        params: { query: "acme" },
        workspaceId: WA,
        projectId: P,
      },
      WA
    );
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Answer;
    expect(ids(answer.mentionables)).toEqual([ANA]);
    const things = ids(answer.hashables);
    expect(things).toContain(`entity:${E_PA}`);
    // Filed in P, but of A's other spaces: past the key's binding.
    expect(things).not.toContain(`entity:${E_C}`);
    expect(things).not.toContain(`entity:${E_D}`);
    expect(things).not.toContain(`entity:${E_A}`);
  });

  it("in a space: the space's people and records, none of another space", async () => {
    const res = await read({
      surface: BAR,
      op: "chat.mentionables",
      params: { query: "acme" },
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Answer;
    expect(ids(answer.mentionables)).toEqual([ANA]);
    const things = ids(answer.hashables);
    expect(things).toEqual(
      expect.arrayContaining([`entity:${E_PA}`, `entity:${E_A}`])
    );
    expect(things).not.toContain(`entity:${E_C}`);
  });

  it("with a channel, the room scopes it as before: one A cannot read is not found", async () => {
    const res = await read({
      surface: BAR,
      op: "chat.mentionables",
      params: { channelId: ROOM_B, query: "acme" },
      workspaceId: WA,
      projectId: P,
    });
    expect(res.status).toBe(404);
  });
});
