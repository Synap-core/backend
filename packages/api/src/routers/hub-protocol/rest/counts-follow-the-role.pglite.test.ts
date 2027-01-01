/**
 * The counts and the latest titles a space shows follow what the asking
 * person's role reads, through the real Hub doors and the MCP list: a space's
 * digest, the pod's configuration, the space list (and its count of records in
 * no space) and `synap_list_workspaces`. A Field worker (a role that reads the
 * engagement kind only) is counted what they read; an owner everything; an
 * Editor with no role as the owner. Stubbed: authentication (the person is set
 * as the auth middleware would), the template catalog and the search index.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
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
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../services/template-health.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveTemplateCatalog: async () => new Map(),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import "../../../access/grant-read.js";
import { personGrantHubMiddleware } from "../../../access/person-grant.js";
import { runWithPersonGrantOf } from "../../../access/person-grant.js";
import { workspaceHandlers } from "../../mcp/handlers/workspace.js";
import { registerWorkspacesRoutes } from "./workspaces.js";
import { registerPodConfigRoutes } from "./pod-config.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const FW = randomUUID(); // Field worker: reads engagements only
const ED = randomUUID(); // an Editor with no role
const W = randomUUID();
const ROLE = randomUUID();
const ENGAGEMENT = randomUUID();
const DEAL = randomUUID();
const SECRET = "Big deal secret";
const NO_SPACE_DEAL_FW = randomUUID();
const NO_SPACE_DEAL_ED = randomUUID();
const SHARED_DEAL = randomUUID(); // the owner's, shared with the pod by a role
const SHARING_ROLE = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'),($2,$5,'member'),($3,$6,'member')`,
    [randomUUID(), randomUUID(), randomUUID(), OWNER, FW, ED]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
     values ($1,'pod','Field worker','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
    [ROLE, ["entity.engagement.read", "entity.engagement.update"]]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [randomUUID(), randomUUID(), randomUUID(), W, OWNER, FW, ED, ROLE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin) values
       ($1,'engagement','Engagement','kind','system','workspace',true,'{}'::jsonb,'user'),
       ($2,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,'user')`,
    [ENGAGEMENT, DEAL]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data) values
       ($1,$3,$4,$5,'engagement','Site visit','{}'::jsonb,'{}'::jsonb),
       ($2,$3,$4,$6,'deal',$7,'{}'::jsonb,'{}'::jsonb)`,
    [randomUUID(), randomUUID(), OWNER, W, ENGAGEMENT, DEAL, SECRET]
  );
  // A deal in no space, owned by each of them: the pod-wide count.
  for (const [id, owner] of [
    [NO_SPACE_DEAL_FW, FW],
    [NO_SPACE_DEAL_ED, ED],
  ] as const)
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,null,$3,'deal',$4,'{}'::jsonb,'{}'::jsonb)`,
      [id, owner, DEAL, SECRET]
    );
  // A colleague's deal in no space, shared pod-wide through a role the space
  // grants: every member of the space reads it on the floor.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin, workspace_id)
     values ($1,'shared-deal','Shared deal','role','system','workspace',true,'{}'::jsonb,'user',$2)`,
    [SHARING_ROLE, W]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,null,$3,'deal',$4,'{}'::jsonb,'{}'::jsonb)`,
    [SHARED_DEAL, OWNER, DEAL, SECRET]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1,$2,$3,$4,null)`,
    [randomUUID(), SHARED_DEAL, SHARING_ROLE, OWNER]
  );
}, 120_000);

/** The Hub as one person reaches it: the person set, then the role entered. */
function hubAs(userId: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read", "mcp.read"]);
    await next();
  });
  app.use("/*", personGrantHubMiddleware as never);
  registerWorkspacesRoutes(app);
  registerPodConfigRoutes(app);
  return app;
}

async function get<T>(userId: string, path: string): Promise<T> {
  const res = await hubAs(userId).request(path);
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return JSON.parse(body) as T;
}

const text = (v: unknown) => JSON.stringify(v ?? null);

describe("a space's digest counts and names what the person's role reads", () => {
  type Digest = {
    total: number;
    counts: Record<string, number>;
    keyEntities: Array<{ title: string; profileSlug: string }>;
    summary: string;
  };
  const digest = (u: string) => get<Digest>(u, `/workspaces/${W}/digest`);

  it("the Field worker: the engagement only, no deal in the counts, the titles or the summary", async () => {
    const d = await digest(FW);
    expect(d.counts).toEqual({ engagement: 1 });
    expect(d.total).toBe(1);
    expect(text(d)).not.toContain(SECRET);
  });

  it("the owner, and an Editor with no role: everything, deal included", async () => {
    const owner = await digest(OWNER);
    expect(owner.counts.deal).toBeGreaterThan(0);
    expect(text(owner)).toContain(SECRET);
    expect((await digest(ED)).counts).toEqual(owner.counts);
  });
});

describe("the pod's configuration counts a space's records as the person reads them", () => {
  type Config = { workspaces: Array<{ id: string; entityCount: number }> };
  const count = async (u: string) =>
    (await get<Config>(u, "/pod/config")).workspaces.find((w) => w.id === W)!
      .entityCount;

  it("the Field worker counts the engagement; the owner and the Editor count every record", async () => {
    expect(await count(FW)).toBe(1);
    const owner = await count(OWNER);
    expect(owner).toBeGreaterThan(1);
    expect(await count(ED)).toBe(owner);
  });
});

describe("the space list counts the records in no space as the person reads them", () => {
  type List = { podEntityCount: number };
  const podCount = async (u: string) =>
    (await get<List>(u, "/workspaces")).podEntityCount;

  // The role sits on the space seat only: in no space it follows that seat
  // (the pod seat holds no chosen role), and what a person owns stays theirs.
  it("a role chosen on a space seat only: the person's own record in no space counts, a colleague's shared one does not; an Editor reads both", async () => {
    expect(await podCount(FW)).toBe(1);
    // The Editor reads their own and the colleague's shared deal.
    expect(await podCount(ED)).toBe(2);
  });
});

describe("synap_list_workspaces counts a space's records as the person reads them", () => {
  const count = async (u: string) => {
    const out = await runWithPersonGrantOf(u, () =>
      workspaceHandlers.synap_list_workspaces!({
        toolName: "synap_list_workspaces",
        args: {},
        userId: u,
        apiKeyScopes: ["mcp.read"],
      } as never)
    );
    const parsed = JSON.parse(
      (out as { content: Array<{ text: string }> }).content[0]!.text
    ) as { workspaces: Array<{ id: string; entityCount: number }> };
    return parsed.workspaces.find((w) => w.id === W)!.entityCount;
  };

  it("the Field worker counts the engagement; the owner counts every record", async () => {
    expect(await count(FW)).toBe(1);
    expect(await count(OWNER)).toBeGreaterThan(1);
  });
});
