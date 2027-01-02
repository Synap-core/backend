/**
 * `run.made`: a playbook's own page reads what its run made, through the REAL
 * Hub route, the REAL door and the REAL output join on PGlite
 * (`services/surfaces/frame-run-made.ts`).
 *
 * One run is seeded with a document and a task of the viewer's, a thing and a
 * cell of a space they are not in, a link, and the page's own cell. Rows, each
 * ruling out a wrong outcome:
 *  - the page reads kind, id and title of what the viewer may open (rules out
 *    "it tells what it cannot open", "it tells content");
 *  - a run of another playbook, another person's run seen from a seat in its
 *    room, a cell that is not the page or no longer is, another space's cell
 *    under the page's key, a draft, and an id of nothing: the same 404 (rules out "the run's id is enough", "a member is
 *    the owner", "the attachment is read once", "a refusal tells it exists").
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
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
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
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
import { replaceDetailCellLook } from "../../../services/surfaces/attach.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ME = randomUUID();
const COLLEAGUE = randomUUID();
const WS = randomUUID();
const SHARED = randomUUID(); // another space of the viewer's
const THEIRS = randomUUID(); // the colleague's own space
const PLAYBOOK = randomUUID();
const OTHER_PLAYBOOK = randomUUID();
const PAGE = "cell:acme-pack:page";
const OTHER = "cell:acme-pack:other";
const DOC = randomUUID();
const TASK = randomUUID();
const HIDDEN = randomUUID();
const RUN = randomUUID();
const OTHER_RUN = randomUUID();
const THEIR_RUN = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function made(
  id: string,
  surface: Record<string, unknown> = { kind: "cell", typeKey: PAGE },
  space = WS
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ME);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(app);
  const res = await app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      surface,
      op: "run.made",
      params: { id },
      workspaceId: space,
    }),
  });
  return { status: res.status, body: (await res.json()) as unknown };
}

const openOn = (playbookId: string, cellKey: string | null) =>
  replaceDetailCellLook({
    anchor: { kind: "playbook", id: playbookId },
    cellKey,
    workspaceId: WS,
    ownerUserId: ME,
  });

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  // The unique edge the attach door's ON CONFLICT lands on.
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );

  for (const id of [ME, COLLEAGUE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [ws, owner] of [
    [WS, ME],
    [SHARED, ME],
    [THEIRS, COLLEAGUE],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [ws, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
      [ws, owner]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'editor')`,
    [WS, COLLEAGUE]
  );
  for (const [id, name] of [
    [PLAYBOOK, "Make a thing"],
    [OTHER_PLAYBOOK, "Another"],
  ])
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor) values ($1,$2,$3,$4,'Do it','active','is-agent')`,
      [id, WS, ME, name]
    );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
     values ($1,$2,$3,'The page','text','','',0,'text/markdown','{"secret":"in the document"}'::jsonb)`,
    [DOC, ME, WS]
  );
  for (const [id, owner, ws, title] of [
    [TASK, ME, WS, "The task"],
    [HIDDEN, COLLEAGUE, THEIRS, "Their own thing"],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1,$2,$3,'task',$4,'{"note":"in the task"}'::jsonb,'{}'::jsonb)`,
      [id, owner, ws, title]
    );
  for (const [id, owner, playbook] of [
    [RUN, ME, PLAYBOOK],
    [OTHER_RUN, ME, OTHER_PLAYBOOK],
    [THEIR_RUN, COLLEAGUE, PLAYBOOK],
  ]) {
    const room = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
       values ($1,$2,$3,'group','focus_session',$4,now(),now())`,
      [room, owner, WS, id]
    );
    // The viewer sits in every room, their colleague's run included.
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values (gen_random_uuid(),$1,$2,'human','member')`,
      [room, ME]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, playbook_id, goal, status, expected_outputs, metadata, channel_id, created_at, updated_at, started_at)
       values ($1,$2,$3,$4,'Do it','closed','[]'::jsonb,'{}'::jsonb,$5,now(),now(),now())`,
      [id, owner, WS, playbook, room]
    );
    for (const [kind, ref, title] of [
      ["document", DOC, "The page"],
      ["entity", TASK, "The task"],
      ["entity", HIDDEN, "Their own thing"],
      ["url", "https://example.com/?key=k", "A link"],
      ["cell", PAGE, "A cell"],
      ["cell", "cell:theirs", "Their cell"],
    ])
      await q(
        `insert into artifacts (id, user_id, workspace_id, kind, ref_id, title, origin_kind, session_id, state, props, created_at, updated_at)
         values (gen_random_uuid(),$1,$2,$3,$4,$5,'agent',$6,'kept','{"said":"about it"}'::jsonb,now(),now())`,
        [owner, WS, kind, ref, title, id]
      );
  }
  for (const [key, ws] of [
    [PAGE, null],
    [PAGE, SHARED],
    [OTHER, null],
    ["cell:theirs", THEIRS],
  ])
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads, trust_level)
       values ($1,$2,'Cell','frame','export default () => null',true,'[{"op":"run.made"}]'::jsonb,'installed')`,
      [key, ws]
    );
}, 120_000);

beforeEach(async () => {
  await openOn(PLAYBOOK, PAGE);
  await openOn(OTHER_PLAYBOOK, null);
});

const NOT_FOUND = { status: 404, body: { error: "This run was not found." } };

describe("run.made: what a run made, for the playbook's own page", () => {
  it("names each thing the person may open by kind, id and title, and nothing else", async () => {
    const { status, body } = await made(RUN);
    expect(status, JSON.stringify(body)).toBe(200);
    const { things, total } = body as { things: object[]; total: number };
    expect(total).toBe(3);
    expect(things).toHaveLength(3);
    expect(things).toEqual(
      expect.arrayContaining([
        { kind: "document", id: DOC, title: "The page" },
        { kind: "entity", id: TASK, title: "The task" },
        { kind: "cell", id: PAGE, title: "A cell" },
      ])
    );
  });

  it("a run of another playbook is not found", async () => {
    expect(await made(OTHER_RUN)).toMatchObject(NOT_FOUND);
  });

  it("another person's run is not found, even from a seat in its room", async () => {
    expect(await made(THEIR_RUN)).toMatchObject(NOT_FOUND);
  });

  it("a cell that is not the page, or stopped being it, gets nothing", async () => {
    expect(await made(RUN, { kind: "cell", typeKey: OTHER })).toMatchObject(
      NOT_FOUND
    );
    await openOn(PLAYBOOK, OTHER);
    expect(await made(RUN)).toMatchObject(NOT_FOUND);
    await openOn(PLAYBOOK, null);
    expect(await made(RUN)).toMatchObject(NOT_FOUND);
  });

  it("another space's cell under the page's key is not the page", async () => {
    expect(
      await made(RUN, { kind: "cell", typeKey: PAGE }, SHARED)
    ).toMatchObject(NOT_FOUND);
  });

  it("the person's own draft is not the page either", async () => {
    expect(
      await made(RUN, { kind: "draft", draftId: randomUUID() })
    ).toMatchObject(NOT_FOUND);
  });

  it("an id that names no run reads the same", async () => {
    expect(await made(randomUUID())).toMatchObject(NOT_FOUND);
  });
});
