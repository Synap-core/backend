/**
 * A surface FOR a kind, named by the kind's slug, through every write door
 * (tRPC, Hub REST, MCP) on PGlite. Found on the first real "Make a surface"
 * run (31 Dec 2026): the find door took the slug, the write doors wanted an id
 * no tool gives, and the agent made ids up.
 *
 *  - each door hands the gate the kind's ID;
 *  - what is attached to a kind is found again by its slug;
 *  - a kind the person cannot see is not found, by slug, by id, nor through a
 *    space they cannot see;
 *  - an unknown slug and a made-up id are refused saying what to pass;
 *  - a slug two kinds share is refused naming both.
 *
 * Governance is stubbed: it records what it was asked and denies, so no body
 * is made. The rest is real. Not covered: production Postgres constraints.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  asked: [] as Array<{ action: string; data: Record<string, unknown> }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async (args: (typeof h.asked)[number]) => {
    h.asked.push(args);
    return { denied: true, reason: "asked" };
  }),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { buildHandlers } from "../../routers/mcp/handlers/build.js";
import { entityHandlers } from "../../routers/mcp/handlers/entity.js";
import { surfacesRouter } from "../../routers/surfaces.js";
import { registerSurfacesRoutes } from "../../routers/hub-protocol/rest/surfaces.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";

const ALICE = randomUUID();
const BOB = randomUUID();
const W = randomUUID(); // Alice's
const W2 = randomUUID(); // Alice's too
const WB = randomUUID(); // Bob's alone
const TASK = randomUUID(); // a kind of every space
const DEAL = randomUUID(); // W's own
const DEAL_2 = randomUUID(); // W2's own, the same slug
const SECRET = randomUUID(); // WB's own: Alice cannot see it
const V_ON = randomUUID(); // a view attached to TASK
const V_FREE = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const trpc = () =>
  surfacesRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    workspaceId: null,
  } as never);

async function hub(path: string, method: string, body: unknown) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ALICE);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerSurfacesRoutes(app);
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

type Tool = (ctx: never) => Promise<{ content: Array<{ text?: string }> }>;
/** What the tool answered, or the words it threw. */
const mcp = async (tool: string, args: Record<string, unknown>) => {
  const handlers = { ...buildHandlers, ...entityHandlers } as unknown as Record<
    string,
    Tool
  >;
  try {
    const out = await handlers[tool]!({
      toolName: tool,
      args,
      userId: ALICE,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    } as never);
    return out.content[0]!.text ?? "";
  } catch (err) {
    return (err as Error).message;
  }
};

const VIEW_BODY = { body: "view" as const, title: "Board" };
const on = { type: "view" as const, id: V_ON };
const free = { type: "view" as const, id: V_FREE };

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb), ($3,'W2',$2,'{}'::jsonb), ($4,'WB',$5,'{}'::jsonb)`,
    [W, ALICE, W2, WB, BOB]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner'), ($3,$2,'owner'), ($4,$5,'owner')`,
    [W, ALICE, W2, WB, BOB]
  );
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id) values
       ($1,'task','Task','system',null), ($2,'deal','Deal','workspace',$5),
       ($3,'deal','Deal two','workspace',$6), ($4,'secret','Secret','workspace',$7)`,
    [TASK, DEAL, DEAL_2, SECRET, W, W2, WB]
  );
  for (const [id, name] of [
    [V_ON, "On tasks"],
    [V_FREE, "Free"],
  ] as const) {
    await q(
      `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,$4,'table','structured')`,
      [id, W, ALICE, name]
    );
  }
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, workspace_id, created_by, metadata)
     values (gen_random_uuid(),'profile',$1,'view',$2,'attaches',null,$3,'{"position":0}'::jsonb)`,
    [TASK, V_ON, ALICE]
  );
}, 60_000);

beforeEach(() => {
  h.asked.length = 0;
});

const kind = (id: string) => ({ kind: "profile" as const, id });

describe("a kind by its slug, at every write door", () => {
  const doors: Array<
    [string, string, (anchor: ReturnType<typeof kind>) => Promise<unknown>]
  > = [
    [
      "surfaces.create",
      "create",
      (anchor) => trpc().create({ anchor, ...VIEW_BODY }),
    ],
    [
      "surfaces.attach",
      "attach",
      (anchor) => trpc().attach({ anchor, surface: free }),
    ],
    [
      "surfaces.detach",
      "detach",
      (anchor) => trpc().detach({ anchor, surface: on }),
    ],
    [
      "POST /surfaces",
      "create",
      (anchor) => hub("/surfaces", "POST", { anchor, ...VIEW_BODY }),
    ],
    [
      "POST /surfaces/attach",
      "attach",
      (anchor) => hub("/surfaces/attach", "POST", { anchor, surface: free }),
    ],
    [
      "DELETE /surfaces/attach",
      "detach",
      (anchor) => hub("/surfaces/attach", "DELETE", { anchor, surface: on }),
    ],
    [
      "synap_create_surface",
      "create",
      (anchor) => mcp("synap_create_surface", { anchor, ...VIEW_BODY }),
    ],
    [
      "synap_attach_surface",
      "attach",
      (anchor) => mcp("synap_attach_surface", { anchor, surface: free }),
    ],
    [
      "synap_attach_surface, detach",
      "detach",
      (anchor) =>
        mcp("synap_attach_surface", { anchor, surface: on, detach: true }),
    ],
    [
      "synap_create_view, attachTo",
      "create",
      (attachTo) =>
        mcp("synap_create_view", { attachTo, name: "Board", type: "table" }),
    ],
    [
      "synap_create_document, attachTo",
      "create",
      (attachTo) =>
        mcp("synap_create_document", {
          attachTo,
          title: "Page",
          type: "html",
          content: "<p>Hello</p>",
        }),
    ],
  ];

  it.each(doors)("%s", async (_door, action, call) => {
    // The stub denies after it recorded the ask: tRPC throws then.
    await call(kind("task")).catch(() => undefined);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]).toMatchObject({
      action,
      data: { anchor: { kind: "profile", id: TASK } },
    });
  });
});

describe("the find door", () => {
  it("finds by slug what is attached to the kind, and says the kind's id", async () => {
    const { rows } = await trpc().forObject(kind("task"));
    expect(rows).toContainEqual(
      expect.objectContaining({
        id: V_ON,
        source: "attaches",
        anchor: { kind: "profile", id: TASK },
      })
    );
  });

  it("a space the person cannot see shows none of its kinds", async () => {
    await expect(
      trpc().forObject({ ...kind("secret"), workspaceId: WB })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("a kind that cannot be the anchor", () => {
  const attach = (id: string) =>
    trpc().attach({ anchor: kind(id), surface: free });

  it("one the person cannot see is not found, by slug or by id", async () => {
    for (const id of ["secret", SECRET]) {
      await expect(attach(id), id).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(h.asked).toEqual([]);
  });

  it("an unknown slug and a made-up id say what to pass", async () => {
    await expect(attach("tsak")).rejects.toThrow(
      'No kind "tsak" that you can see. Pass the kind\'s slug, for example task.'
    );
    await expect(attach(randomUUID())).rejects.toThrow(
      "No kind with this id. Pass the kind's slug, for example task."
    );
    expect(
      await mcp("synap_create_surface", {
        anchor: kind(randomUUID()),
        ...VIEW_BODY,
      })
    ).toContain("Pass the kind's slug, for example task.");
    expect(h.asked).toEqual([]);
  });

  it("a slug two kinds share is refused naming both; the id of one works", async () => {
    const said = await attach("deal").catch((e: Error) => e.message);
    expect(said).toContain(DEAL);
    expect(said).toContain(DEAL_2);
    expect(h.asked).toEqual([]);
    await attach(DEAL).catch(() => undefined);
    expect(h.asked).toHaveLength(1);
  });

  it("any other object still goes by its id alone", async () => {
    await expect(
      trpc().attach({
        anchor: { kind: "project", id: "launch" },
        surface: free,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
