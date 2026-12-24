/**
 * The host's PROJECT FILTER on the frame read door (frame contract 18):
 * "this space, only what is filed in this project" (founder, 7 Dec 2026,
 * design dddd1207). Driven through the REAL Hub route `POST /frame/read`, the
 * REAL `frameRead` and the REAL read procedures on PGlite.
 *
 * Project P (A's, home WA) uses WC. Deals: two in WA filed in P, one in WA
 * filed nowhere, one in WC filed in P (the row a project read ACROSS spaces
 * would add: the intersection must leave it out), one in WB (B's).
 * Each row rules out a wrong outcome:
 *  - `entities.list` + `projectFilter: P` in WA: the two filed deals only
 *    (rules out "the project replaces the space" = `projectWithinWorkspace`
 *    off, and "the filter is ignored");
 *  - the same read in WC (P uses it): WC's own filed deal only;
 *  - no filter, `null`, or a filter smuggled in `params`: the whole space,
 *    identical answers (rules out "the filter leaks into plain reads");
 *  - a project with nothing filed in the space: empty, never the whole space;
 *  - a project the caller cannot see: 403 FRAME_SPACE_FORBIDDEN, byte-equal to
 *    a project that does not exist (no existence oracle);
 *  - a project neither homed in nor used by the space: 403
 *    FRAME_PROJECT_NOT_IN_SPACE;
 *  - a key bound to WA cannot filter WB (403), and reads WA with the filter;
 *  - `lifecycle.board` of a KIND: only the project's deals counted; of a
 *    ROLE: 400 (a role board reads the project across spaces);
 *  - `flow.of`, `attention.needsYou`, `views.list`: 400
 *    FRAME_PROJECT_FILTER_UNSUPPORTED, never the whole space;
 *  - `profiles.list` (unaffected): the same answer as without the filter;
 *  - a filter with a project lens, on a page, or with no space: 400;
 *  - the log line names the filtered project and reads no spaces across.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** A space whose reads fail (the one seam). */
    failSpace: null as string | null,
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
  // The board reads a kind's lifecycle through the REAL resolver; the two
  // profiles of this file declare theirs here (a kind and a role).
  const Real = actual.ProfileResolutionService as new (db: unknown) => object;
  const options = (profileId: string) =>
    profileId === "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
      ? [
          { key: "draft", category: "open" },
          { key: "won", category: "done" },
        ]
      : profileId === "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        ? [{ key: "onboarding", category: "active" }]
        : null;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    ProfileResolutionService: class extends Real {
      async getEffectiveLifecycle(profileId: string) {
        const o = options(profileId);
        return o
          ? {
              propertySlug: "stage",
              options: o,
              unclassified: [],
              initialStatus: null,
            }
          : null;
      }
    },
  };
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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import { clearCallerProjectSpaces } from "../../../services/surfaces/frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const A = randomUUID(); // the viewer
const B = randomUUID(); // another person
const WA = randomUUID(); // A's space, P's home
const WB = randomUUID(); // B's space
const WC = randomUUID(); // A's second space, used by P
const DEAL = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const D_A1 = randomUUID(); // WA, filed in P
const D_A2 = randomUUID(); // WA, filed in P
const D_A3 = randomUUID(); // WA, filed nowhere
const D_C1 = randomUUID(); // WC, filed in P
const D_B = randomUUID(); // WB (B's)
const P = randomUUID(); // A's project, home WA, uses WC
const P_EMPTY = randomUUID(); // A's project, home WA, nothing filed
const P_C = randomUUID(); // A's project, home WC, nothing used
const P_B = randomUUID(); // B's project: A cannot see it
const DOC = randomUUID();

const surface = { kind: "cell", typeKey: "cell:pkg:open" };

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(body: unknown, asUser = A, keyWorkspaceId?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", asUser);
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

const list = (workspaceId: string, extra: Record<string, unknown> = {}) =>
  read({
    surface,
    op: "entities.list",
    params: { profileSlug: "deal" },
    workspaceId,
    ...extra,
  });

function idsOf(answer: unknown): string[] {
  const a = answer as { items?: unknown[]; entities?: unknown[] };
  const rows = Array.isArray(answer) ? answer : (a.items ?? a.entities ?? []);
  return (rows as Array<{ id: string }>).map((r) => r.id).sort();
}
const sorted = (...ids: string[]) => [...ids].sort();

afterEach(() => clearCallerProjectSpaces());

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
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'A space',$2,'{}'::jsonb), ($3,'B space',$4,'{}'::jsonb), ($5,'A second space',$2,'{}'::jsonb)`,
    [WA, A, WB, B, WC]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner'),
       (gen_random_uuid(), $5, $2, 'owner')`,
    [WA, A, WB, B, WC]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null),
            ($2,'client','Client','role','system','workspace',true,'{}'::jsonb,null)`,
    [DEAL, CLIENT]
  );
  for (const [id, owner, ws] of [
    [D_A1, A, WA],
    [D_A2, A, WA],
    [D_A3, A, WA],
    [D_C1, A, WC],
    [D_B, B, WB],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, status, properties, system_data)
       values ($1,$2,$3,$4,'deal','Row','draft','{}'::jsonb,'{}'::jsonb)`,
      [id, owner, ws, DEAL]
    );
  }
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads)
     values ('cell:pkg:open', null, 'Open', 'frame', 'export default () => null', true, $1::jsonb)`,
    [
      JSON.stringify(
        [
          "entities.list",
          "events.window",
          "lifecycle.board",
          "profiles.list",
        ].map((op) => ({ op }))
      ),
    ]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values
       ($1,$2,$3,'P'), ($4,$2,$3,'Empty'), ($5,$2,$6,'Home C'), ($7,$8,$9,'B project')`,
    [P, A, WA, P_EMPTY, P_C, WC, P_B, B, WB]
  );
  // P uses WC.
  await q(
    `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type)
     values ($1,'project',$2,'workspace',$3,'uses')`,
    [WC, P, WC]
  );
  for (const [src, ws] of [
    [D_A1, WA],
    [D_A2, WA],
    [D_C1, WC],
  ] as const) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1,$2,$3,$4,$5,'belongs_to_project')`,
      [randomUUID(), A, ws, src, P]
    );
  }
}, 120_000);

describe("projectFilter: this space, only what is filed in the project", () => {
  it("entities.list in WA with P: the two deals filed in P, not WC's (the project across spaces) and not the unfiled one", async () => {
    const res = await list(WA, { projectFilter: P });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual(sorted(D_A1, D_A2));
  });

  it("the same project filtered into WC (a space P uses): WC's own filed deal only", async () => {
    const res = await list(WC, { projectFilter: P });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_C1]);
  });

  it("no filter, a null filter, or a filter smuggled in params: the whole space, the same answer", async () => {
    const plain = await (await list(WA)).json();
    expect(idsOf(plain)).toEqual(sorted(D_A1, D_A2, D_A3));
    const nulled = await (await list(WA, { projectFilter: null })).json();
    expect(JSON.stringify(nulled)).toBe(JSON.stringify(plain));
    const smuggled = await (
      await read({
        surface,
        op: "entities.list",
        params: { profileSlug: "deal", projectFilter: P, projectId: P },
        workspaceId: WA,
      })
    ).json();
    expect(JSON.stringify(smuggled)).toBe(JSON.stringify(plain));
  });

  it("a project with nothing filed in the space: empty, never the whole space", async () => {
    const res = await list(WA, { projectFilter: P_EMPTY });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([]);
  });

  it("a project homed in the space, with no `uses` edge, may filter it (homed OR used)", async () => {
    const res = await list(WC, { projectFilter: P_C });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([]);
  });
});

describe("projectFilter: who may filter what", () => {
  it("a project the caller cannot see is 403, byte-equal to a project that does not exist", async () => {
    const hidden = await list(WA, { projectFilter: P_B });
    const nothing = await list(WA, { projectFilter: randomUUID() });
    expect(hidden.status).toBe(403);
    expect(nothing.status).toBe(403);
    const [hb, nb] = [await hidden.json(), await nothing.json()] as Array<{
      error: string;
      code: string;
    }>;
    expect(hb).toEqual(nb);
    expect(hb.code).toBe("FRAME_SPACE_FORBIDDEN");
    expect(JSON.stringify(hb)).not.toContain(P_B);
  });

  it("a project neither homed in nor used by the space is refused", async () => {
    // P_C is homed in WC and used by no space: WA is neither.
    const res = await list(WA, { projectFilter: P_C });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe(
      "FRAME_PROJECT_NOT_IN_SPACE"
    );
  });

  it("a space the caller does not read: 403 before the project is looked at", async () => {
    const res = await list(WB, { projectFilter: P });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(D_B);
  });

  it("a key bound to WA cannot filter WB or WC, and reads WA with the filter", async () => {
    for (const other of [WB, WC]) {
      const res = await read(
        {
          surface,
          op: "entities.list",
          params: { profileSlug: "deal" },
          workspaceId: other,
          projectFilter: P,
        },
        A,
        WA
      );
      expect(res.status).toBe(403);
    }
    const ok = await read(
      {
        surface,
        op: "entities.list",
        params: { profileSlug: "deal" },
        workspaceId: WA,
        projectFilter: P,
      },
      A,
      WA
    );
    expect(ok.status).toBe(200);
    expect(idsOf(await ok.json())).toEqual(sorted(D_A1, D_A2));
  });
});

describe("projectFilter: each op answers narrowed, unaffected, or refused", () => {
  it("lifecycle.board of a KIND counts only the project's things in the space", async () => {
    const res = await read({
      surface,
      op: "lifecycle.board",
      params: { profileSlug: "deal" },
      workspaceId: WA,
      projectFilter: P,
    });
    expect(res.status).toBe(200);
    const board = (await res.json()) as { total: number };
    expect(board.total).toBe(2);
    const plain = (await (
      await read({
        surface,
        op: "lifecycle.board",
        params: { profileSlug: "deal" },
        workspaceId: WA,
      })
    ).json()) as { total: number };
    expect(plain.total).toBe(3);
  });

  it("lifecycle.board of a ROLE is refused (a role board reads the project across spaces)", async () => {
    const res = await read({
      surface,
      op: "lifecycle.board",
      params: { profileSlug: "client" },
      workspaceId: WA,
      projectFilter: P,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain(
      "Project filter not supported"
    );
  });

  it.each(["flow.of", "attention.needsYou", "views.list", "sessions.list"])(
    "%s is refused, never answered for the whole space",
    async (op) => {
      const res = await read({
        surface,
        op,
        params: { profileSlug: "deal" },
        workspaceId: WA,
        projectFilter: P,
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe(
        "FRAME_PROJECT_FILTER_UNSUPPORTED"
      );
    }
  );

  it("profiles.list (not a set of the space's records) answers as without the filter", async () => {
    const withFilter = await read({
      surface,
      op: "profiles.list",
      workspaceId: WA,
      projectFilter: P,
    });
    const without = await read({
      surface,
      op: "profiles.list",
      workspaceId: WA,
    });
    expect(withFilter.status).toBe(200);
    expect(await withFilter.text()).toBe(await without.text());
  });
});

describe("projectFilter: where it cannot be used", () => {
  it("with a project lens: 400", async () => {
    const res = await list(WA, { projectFilter: P, projectId: P });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(
      "FRAME_PROJECT_FILTER_UNSUPPORTED"
    );
  });

  it("on a page, or with no space: 400", async () => {
    const page = await read({
      surface: { kind: "document", id: DOC },
      op: "entities.list",
      params: { profileSlug: "deal" },
      projectFilter: P,
    });
    expect(page.status).toBe(400);
    const noSpace = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: null,
      projectFilter: P,
    });
    expect(noSpace.status).toBe(400);
  });

  it("the log line names the filtered project and reads no spaces across", async () => {
    await list(WA, { projectFilter: P });
    const { rows } = await q<{
      workspace_id: string | null;
      project_id: string | null;
      spaces_read: number | null;
    }>(`select * from frame_read_log order by at desc, ctid desc limit 1`);
    expect(rows[0]).toMatchObject({
      workspace_id: WA,
      project_id: P,
      spaces_read: null,
    });
  });
});

describe("activity is not filed by project (frame contract 33)", () => {
  it.each([
    ["a project filter", { workspaceId: WA, projectFilter: P }],
    ["a project lens", { workspaceId: WA, projectId: P }],
  ] as const)(
    "events.window on %s is refused with a reason the frame can show, never an empty list",
    async (_on, lens) => {
      const res = await read({
        surface,
        op: "events.window",
        params: {
          from: "2026-12-01T00:00:00.000Z",
          to: "2026-12-08T00:00:00.000Z",
        },
        ...lens,
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe("FRAME_READ_NOT_BY_PROJECT");
      expect(body.error).toMatch(/not filed by project/);
    }
  );
});
