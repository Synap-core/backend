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
import { and, eq } from "drizzle-orm";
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

import { db, personGrantOf, teamRoleWriteRefusal } from "@synap/database";
import { entities } from "@synap/database/schema";
import {
  grantReadPredicate,
  personGrantReadClause,
} from "../../../access/grant-read.js";
import { teamRoleWriteDenial } from "../../../utils/team-role-write-check.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import "../../../access/grant-read.js";
import { personGrantHubMiddleware } from "../../../access/person-grant.js";
import {
  runForPerson,
  runWithPersonGrantOf,
} from "../../../access/person-grant.js";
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

describe("in no space, a pod seat with no chosen role follows the roles chosen on the other seats", () => {
  const W2 = randomUUID();
  const ROLE_DEALS = randomUUID();
  const person = async (podRole: string | null = null) => {
    const id = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role, team_role_id) values ($1,$2,'member',$3)`,
      [randomUUID(), id, podRole]
    );
    return id;
  };
  const seat = (space: string, user: string, teamRole: string | null) =>
    q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
      [randomUUID(), space, user, teamRole]
    );
  const ownDeal = async (owner: string) => {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,null,$3,'deal','Mine','{}'::jsonb,'{}'::jsonb)`,
      [id, owner, DEAL]
    );
    return id;
  };
  /** Does the person's role (alone) read this record? */
  const reads = async (user: string, id: string) => {
    const grant = await personGrantOf(db as never, user);
    const rows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.id, id),
          grant ? personGrantReadClause(entities, grant, user) : undefined
        )
      );
    return rows.length === 1;
  };
  const askedDeal = (action: string) => ({
    subject: "entity",
    qualifier: "deal",
    action,
    workspaceId: null,
  });
  const refused = async (user: string, action: string) =>
    (await teamRoleWriteRefusal(db as never, {
      personId: user,
      requests: [askedDeal(action)] as never,
    })) !== null;

  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Sales',$2,'{}'::jsonb)`,
      [W2, OWNER]
    );
    await q(
      `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
       values ($1,'pod','Deals only','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
      [ROLE_DEALS, ["entity.deal.read"]]
    );
  });

  it("the role on a space seat limits a record in no space: their own stays, a colleague's is not read, the write is refused", async () => {
    // FW: the Field worker of the fixture (the role on the space seat only).
    const mine = await ownDeal(FW);
    expect(await reads(FW, mine)).toBe(true);
    expect(await reads(FW, SHARED_DEAL)).toBe(false);
    expect(await refused(FW, "update")).toBe(true);
    // A kind the role names is still allowed.
    expect(
      await teamRoleWriteRefusal(db as never, {
        personId: FW,
        requests: [
          { ...askedDeal("update"), qualifier: "engagement" },
        ] as never,
      })
    ).toBeNull();
  });

  it("an Editor in one space and the Field worker in another: the narrowest decides", async () => {
    const p = await person();
    await seat(W2, p, null);
    await seat(W, p, ROLE);
    expect(await reads(p, await ownDeal(p))).toBe(true);
    expect(await reads(p, SHARED_DEAL)).toBe(false);
    expect(await refused(p, "update")).toBe(true);
  });

  it("a role chosen on the pod seat decides, as before: no own-record exception", async () => {
    const p = await person(ROLE);
    await seat(W, p, ROLE);
    expect(await reads(p, await ownDeal(p))).toBe(false);
  });

  it("roles with nothing in common read and write nothing in no space, their own records aside", async () => {
    const p = await person();
    await seat(W, p, ROLE);
    await seat(W2, p, ROLE_DEALS);
    const grant = await personGrantOf(db as never, p);
    expect(grant?.noSpacePermissions).toEqual(["entity.*.none"]);
    expect(await reads(p, await ownDeal(p))).toBe(true);
    expect(await reads(p, SHARED_DEAL)).toBe(false);
    expect(await refused(p, "create")).toBe(true);
  });

  it("through the person's key: the same records, as the person's own reads", async () => {
    const p = await person();
    await seat(W, p, ROLE);
    const mine = await ownDeal(p);
    // A key that reads the whole pod, acting for them: the person's role still holds.
    const seen = await runForPerson(
      p,
      { scopes: [{ permissions: ["*"] }], clientId: null } as never,
      async () =>
        (
          await db
            .select({ id: entities.id })
            .from(entities)
            .where(grantReadPredicate(entities, p))
        ).map((r) => r.id)
    );
    expect(seen).toContain(mine);
    expect(seen).not.toContain(SHARED_DEAL);
  });

  it("a default Member invited only to a project with a limited role: in no space they read what that role reads, plus their own", async () => {
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Site')`,
      [project, OWNER, W]
    );
    const p = await person();
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
      [randomUUID(), project, p, ROLE]
    );
    expect(await reads(p, await ownDeal(p))).toBe(true);
    expect(await reads(p, SHARED_DEAL)).toBe(false);
  });

  it("the same project role with a role chosen on the pod seat: the pod's role decides", async () => {
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Site two')`,
      [project, OWNER, W]
    );
    const p = await person(ROLE_DEALS);
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
      [randomUUID(), project, p, ROLE]
    );
    // The pod role reads deals: the colleague's shared one is read, which the
    // project's role alone would not.
    expect(await reads(p, SHARED_DEAL)).toBe(true);
  });

  it("nobody limited: no person grant at all, nothing added to any read", async () => {
    expect(await personGrantOf(db as never, ED)).toBeNull();
    expect(await personGrantOf(db as never, OWNER)).toBeNull();
  });

  it("an invite not accepted, or a seat that was removed, does not count", async () => {
    const invited = await person();
    const inviteId = randomUUID();
    await q(
      `insert into invites (id, type, email, role, token, invited_by, expires_at, team_role_id)
       values ($1,'pod','new@x.test','editor',$4,$2, now() + interval '1 day',$3)`,
      [inviteId, OWNER, ROLE, `token-${inviteId}`]
    );
    expect(await personGrantOf(db as never, invited)).toBeNull();
    const removed = await person();
    await seat(W, removed, ROLE);
    expect(await personGrantOf(db as never, removed)).not.toBeNull();
    await q(`delete from workspace_members where user_id = $1`, [removed]);
    expect(await personGrantOf(db as never, removed)).toBeNull();
  });
});

describe("a Field worker's honest work in their own space is not refused by the no-space rule", () => {
  const create = (
    subjectType: string,
    workspaceId: string | null,
    profileSlug?: string
  ) =>
    teamRoleWriteDenial(FW, {
      subjectType,
      action: "create",
      workspaceId,
      data: profileSlug ? { profileSlug } : {},
    });

  it("a record of a kind their role allows, changed in their space", async () => {
    const { rows } = await q<{ id: string }>(
      `select id from entities where type = 'engagement' and workspace_id = $1`,
      [W]
    );
    expect(
      await teamRoleWriteDenial(FW, {
        subjectType: "entity",
        action: "update",
        workspaceId: W,
        data: { id: rows[0]!.id },
      })
    ).toBeNull();
  });

  it("a document created in their space", async () => {
    expect(await create("document", W)).toBeNull();
  });

  it("the same record made in no space, of a kind the role does not allow, is refused", async () => {
    expect(await create("entity", null, "deal")).not.toBeNull();
  });
});
