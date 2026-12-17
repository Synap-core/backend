/**
 * A frame's read NARROWED to one space (frame contract 40, the Data map's
 * bubbles: a space opened in place on the pod-wide map reads its kinds and
 * its records), and the bubbles' own read `data.spaces` for a key granted
 * some spaces. Driven through the REAL Hub route `POST /frame/read` and the
 * REAL `frameRead` (surface load, the caller's lens checks, the log), on
 * PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `data.kinds` / `data.map` with `space` from a pod-wide frame read in
 *    that space; without it, pod-wide (rules out "the param is ignored" and
 *    "every read is narrowed");
 *  - in the host's own space the param changes nothing; in ANOTHER host
 *    space it is refused `FRAME_SPACE_NARROW_REFUSED`, nothing read (rules
 *    out "a frame hops from its space to another");
 *  - a space the person does not read: `FRAME_SPACE_FORBIDDEN`, nothing read
 *    (rules out "the param widens the floor"); a key granted space A asking
 *    space B: the same (rules out "the key's grant is skipped");
 *  - a value that is not a space id: refused (rules out "a slug or a
 *    wildcard reaches the read");
 *  - an op that does not narrow drops the param (rules out "any op hops");
 *  - `data.spaces` pod-wide: a person's own session reads the whole floor
 *    (nothing passed); a key granted space A reads A only (rules out "a
 *    granted key sees every space the person reads").
 *
 * Stood in: the op itself (`runFrameReadOp`; `data.spaces`' floor has its
 * own test, `frame-data-spaces.pglite.test.ts`): proven here is the lens the
 * door hands it.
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
    ran: [] as Array<{
      op: string;
      workspaceId: string | null;
      inSpaces?: readonly string[];
    }>,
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
vi.mock(
  "../../../services/surfaces/frame-read-ops.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runFrameReadOp: vi.fn(
      async (
        _ctx: unknown,
        op: string,
        _p: unknown,
        ws: string | null,
        _filter: unknown,
        surface?: { inSpaces?: readonly string[] }
      ) => {
        h.ran.push({
          op,
          workspaceId: ws,
          ...(surface?.inSpaces ? { inSpaces: [...surface.inSpaces] } : {}),
        });
        return { ran: op };
      }
    ),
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
import { runWithGrant, type KeyGrant } from "@synap/database";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ME = randomUUID();
const OTHER = randomUUID();
const WA = randomUUID();
const WB = randomUUID();
/** A space ME does not read. */
const WX = randomUUID();
const MAP = "cell:synap-renderers:data-map";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function read(
  body: Record<string, unknown>,
  opts: { keyWorkspaceId?: string; grant?: KeyGrant } = {}
): Promise<Response> {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ME);
    c.set("scopes", ["hub-protocol.read"]);
    if (opts.keyWorkspaceId) c.set("keyWorkspaceId", opts.keyWorkspaceId);
    await next();
  });
  registerFrameReadRoutes(app);
  const go = () =>
    app.request("/frame/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return opts.grant ? runWithGrant(opts.grant, go) : go();
}

const map = (
  op: string,
  params: Record<string, unknown>,
  workspaceId: string | null = null
) => ({
  surface: { kind: "cell", typeKey: MAP },
  op,
  params,
  workspaceId,
});

async function codeOf(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { code?: string }).code;
}

const GRANT_A: KeyGrant = {
  scopes: [{ permissions: ["*"], workspaceIds: [WA] }],
  clientId: null,
};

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
    [ME, `${ME}@x.test`, OTHER, `${OTHER}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'A',$4,'{}'::jsonb), ($2,'B',$4,'{}'::jsonb), ($3,'X',$5,'{}'::jsonb)`,
    [WA, WB, WX, ME, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $3, 'owner'), (gen_random_uuid(), $2, $3, 'owner'),
       (gen_random_uuid(), $4, $5, 'owner')`,
    [WA, WB, ME, WX, OTHER]
  );
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','a','19','synap',$1)`,
    [ME]
  );
  const reads = JSON.stringify([
    { op: "data.kinds" },
    { op: "data.map" },
    { op: "data.spaces" },
    { op: "entities.list" },
  ]);
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
     values ($1, null, 'Data map', 'frame', 'export default () => null', 'widget', true, $2::jsonb, 'installed')`,
    [MAP, reads]
  );
});

beforeEach(() => {
  h.ran.length = 0;
});

describe("a read narrowed to one space (frame contract 40)", () => {
  it("a pod-wide frame's data.kinds and data.map read in the space it names; without it, pod-wide", async () => {
    for (const body of [
      map("data.kinds", { space: WB }),
      map("data.map", { kind: "note", space: WB }),
      map("data.kinds", {}),
    ]) {
      const res = await read(body);
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    }
    expect(h.ran).toEqual([
      { op: "data.kinds", workspaceId: WB },
      { op: "data.map", workspaceId: WB },
      { op: "data.kinds", workspaceId: null },
    ]);
  });

  it("in the host's own space it changes nothing; in another host space it is refused, nothing read", async () => {
    const own = await read(map("data.kinds", { space: WA }, WA));
    expect(own.status).toBe(200);
    const other = await read(map("data.kinds", { space: WB }, WA));
    expect(other.status).toBe(400);
    expect(await codeOf(other)).toBe("FRAME_SPACE_NARROW_REFUSED");
    expect(h.ran).toEqual([{ op: "data.kinds", workspaceId: WA }]);
  });

  it("a space the person does not read is forbidden, nothing read", async () => {
    const res = await read(map("data.map", { space: WX }));
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_SPACE_FORBIDDEN");
    expect(h.ran).toEqual([]);
  });

  it("a key granted space A cannot narrow to space B", async () => {
    const b = await read(map("data.kinds", { space: WB }), { grant: GRANT_A });
    expect(b.status).toBe(403);
    expect(await codeOf(b)).toBe("FRAME_SPACE_FORBIDDEN");
    const a = await read(map("data.kinds", { space: WA }), { grant: GRANT_A });
    expect(a.status, JSON.stringify(await a.clone().json())).toBe(200);
    expect(h.ran).toEqual([{ op: "data.kinds", workspaceId: WA }]);
  });

  it("a key bound to space A, in its own lens, is refused another space (the host space rule)", async () => {
    const res = await read(map("data.kinds", { space: WB }, WA), {
      keyWorkspaceId: WA,
    });
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe("FRAME_SPACE_NARROW_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("a value that is not a space id is refused", async () => {
    for (const space of ["*", "builder", 42]) {
      const res = await read(map("data.kinds", { space }));
      expect(res.status).toBe(400);
      expect(await codeOf(res)).toBe("FRAME_SPACE_NARROW_REFUSED");
    }
    expect(h.ran).toEqual([]);
  });

  it("an op that does not narrow drops the param", async () => {
    const res = await read(map("entities.list", { space: WB }));
    expect(res.status).toBe(200);
    expect(h.ran).toEqual([{ op: "entities.list", workspaceId: null }]);
  });
});

describe("data.spaces for a key granted some spaces (frame contract 40)", () => {
  it("a person's own session reads the whole floor; a key granted space A reads A only", async () => {
    const own = await read(map("data.spaces", {}));
    expect(own.status).toBe(200);
    const granted = await read(map("data.spaces", {}), { grant: GRANT_A });
    expect(granted.status, JSON.stringify(await granted.clone().json())).toBe(
      200
    );
    expect(h.ran).toEqual([
      { op: "data.spaces", workspaceId: null },
      { op: "data.spaces", workspaceId: null, inSpaces: [WA] },
    ]);
  });
});
