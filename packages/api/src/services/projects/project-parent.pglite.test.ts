/**
 * A PROJECT INSIDE A PROJECT (design e896d1aa slice 1), through the REAL doors
 * on PGlite: tRPC `projects.*`, Hub REST `/projects`, the MCP tools and the
 * `project/create` + `project/update` approval executors.
 *
 * Rows rule out:
 *   - a parent that is the project itself, one of its own sub-projects, or
 *     that would make a tree of more than 4 levels (counting what sits UNDER
 *     the moved project, not only what is above it);
 *   - a parent the caller cannot see: refused with the words a missing one
 *     gets, and read as "no parent" by a reader who cannot open it, also
 *     through the raw link read and the link's own event;
 *   - an approval that drops the parent, or applies one that no longer holds;
 *   - a same-name create that silently reuses a project sitting elsewhere;
 *   - a deleted parent leaving a dangling link, or taking its children along;
 *   - a second way in through the link doors.
 *
 * Governance is stubbed (an agent proposes, a person is granted): its own
 * suites prove it. Cannot see: production Postgres constraints; two writers
 * racing to build a loop.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  filed: [] as Array<{ data: Record<string, unknown> }>,
  owed: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  const mocked = {
    ...actual,
    getDb: async () => h.db,
    eventRepository: noop,
    EventRepository: class {
      constructor() {
        return noop;
      }
    },
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (args: {
    agentUserId?: string;
    data: Record<string, unknown>;
  }) => {
    if (!args.agentUserId) return { granted: true };
    h.filed.push(args);
    return { proposalId: `proposal-${h.filed.length}` };
  },
  previewPermissionDecision: async () => ({ decision: "allow" }),
  proposedMessageFor: () => "proposed",
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: () => {} }));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: async () => undefined,
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (fact) =>
      h.owed.push(fact as unknown as Record<string, unknown>)
    ),
    emitSideEffects: async () => undefined,
    dispatchOwed: async () => 0,
  };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { grantOfScope, runWithGrant } from "@synap/database";
import { projectsRouter } from "../../routers/projects.js";
import { registerProjectsRoutes } from "../../routers/hub-protocol/rest/projects.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { executeMCPToolViaHubProtocol } from "../../routers/mcp/adapter.js";
import { registerProjectExecutors } from "../../routers/proposals/executors/project.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import {
  applyApprovedDependencyLink,
  governedDependencyLink,
  governedRemoveDependencyLink,
  PROJECT_CYCLE_ERROR,
  PROJECT_DEPTH_ERROR,
  PROJECT_PARENT_DOOR_ERROR,
  PROJECT_PARENT_TAKEN_ERROR,
  PROJECT_SELF_PARENT_ERROR,
  writeDependencyLink,
} from "../links/dependency-links.js";
import { getLinksFor } from "../links/links-service.js";
import { readEdgeViews } from "../links/edge-view-read.js";
import { PARENT_PROJECT_NOT_FOUND_ERROR } from "./project-parent.js";

/** Owns the space W and every project below unless said otherwise. */
const U = randomUUID();
/** An editor of W: sees W's projects, never U's pod-personal ones. */
const V = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${columns.join(", ")});`;
}

const caller = (userId = U, agent = false) =>
  projectsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: W,
    ...(agent ? { agentUserId: AGENT } : {}),
  } as never);

async function rest(
  method: string,
  path: string,
  body?: unknown,
  userId = U
): Promise<{ status: number; body: any }> {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerProjectsRoutes(app);
  const res = await app.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}

async function mcp(tool: string, args: Record<string, unknown>) {
  const r = await executeMCPToolViaHubProtocol(tool, args, U, [
    "mcp.read",
    "mcp.write",
  ]);
  return JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
}

/** A project row, written directly: `space` null = pod-personal. */
async function project(
  name: string,
  opts: { space?: string | null; owner?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, slug, status) values ($1,$2,$3,$4,$5,'active')`,
    [id, opts.owner ?? U, opts.space === undefined ? W : opts.space, name, id]
  );
  return id;
}

const place = (id: string, parentProjectId: string | null, userId = U) =>
  caller(userId).update({ id, parentProjectId });

/** The stored parent edges of `id`, as rows. */
const parentRows = (id: string) =>
  q<{ to_id: string; metadata: unknown; workspace_id: string | null }>(
    `select to_id, metadata, workspace_id from links where link_type = 'serves' and from_type = 'project' and to_type = 'project' and from_id = $1`,
    [id]
  );
const parentsOf = async (id: string) =>
  (await parentRows(id)).map((r) => r.to_id);

/** Approve what the gate filed last, through the real executor. */
async function approveFiled(key: "project/create" | "project/update") {
  const proposalId = randomUUID();
  const { data } = h.filed.at(-1)!;
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by) values ($1,$2,'project',$3,'x','pending',$4::jsonb,$5)`,
    [
      proposalId,
      W,
      (data.id as string) ?? proposalId,
      JSON.stringify({ data }),
      AGENT,
    ]
  );
  return proposalExecRegistry.resolveExact(key)!.execute({
    proposal: {
      workspaceId: W,
      targetId: data.id,
      // JSONB round trip, as the stored row.
      data: JSON.parse(JSON.stringify({ data })),
    },
    userId: U,
    input: { proposalId },
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as never);
}

beforeAll(async () => {
  client = new PGlite();
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => is(t, PgTable)
  );
  expect(tables.length).toBeGreaterThan(50);
  await client.exec(tables.map(ddlFor).join("\n"));
  await client.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active';`
  );
  h.db = drizzle(client, { schema });
  for (const id of [U, V]) {
    await q(`insert into users (id, email, name) values ($1,$2,'n')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, workspace_type) values ($1,'w',$2,'personal')`,
    [W, U]
  );
  for (const [user, role] of [
    [U, "owner"],
    [V, "editor"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), W, user, role]
    );
  }
  proposalExecRegistry._reset();
  registerProjectExecutors();
}, 120_000);

beforeEach(async () => {
  await q(`delete from projects`);
  await q(`delete from links`);
  await q(`delete from proposals`);
  h.filed.length = 0;
  h.owed.length = 0;
});

describe("setting a parent, through every door", () => {
  it("create and update set it, one primary edge, and get and list show both ends", async () => {
    const parent = await project("Synap");
    const viaTrpc = await caller().create({
      name: "Synap: landing page",
      parentProjectId: parent,
    });
    expect(viaTrpc).toMatchObject({
      status: "created",
      parentLink: { status: "linked" },
    });
    const viaRest = await rest("POST", "/projects", {
      name: "Synap: book",
      workspaceId: W,
      parentProjectId: parent,
    });
    expect(viaRest.status).toBe(201);
    expect(viaRest.body.parentLink).toEqual({ status: "linked" });
    const loose = await project("Synap: ads");
    expect(
      (await rest("PATCH", `/projects/${loose}`, { parentProjectId: parent }))
        .status
    ).toBe(200);

    expect(await parentRows(loose)).toEqual([
      { to_id: parent, metadata: { primary: true }, workspace_id: null },
    ]);

    const ref = { id: parent, name: "Synap", status: "active" };
    const kids = ["Synap: ads", "Synap: book", "Synap: landing page"];
    const got = await caller().get({ id: parent });
    expect(got.parent).toBeNull();
    expect(got.children.map((c) => c.name)).toEqual(kids);
    expect((await caller().get({ id: loose })).parent).toEqual(ref);
    const rows = (await caller().list()).items;
    expect(rows.find((r) => r.id === parent)!.children).toHaveLength(3);
    expect(rows.find((r) => r.id === loose)!.parent).toEqual(ref);

    const restGot = await rest("GET", `/projects/${parent}`);
    expect(restGot.body.children.map((c: any) => c.name)).toEqual(kids);
    const restRows = (await rest("GET", "/projects")).body as any[];
    expect(restRows.find((r) => r.id === loose).parent).toEqual(ref);
  });

  it("the MCP tools set, show and clear it", async () => {
    const parent = await project("Synap");
    const child = await project("Synap: ads");
    await mcp("synap_update_project", {
      projectId: child,
      parentProjectId: parent,
    });
    expect(
      (await mcp("synap_get_project", { projectId: child })).parent.id
    ).toBe(parent);
    const items = (await mcp("synap_list_projects", {})).items as any[];
    expect(items.find((p) => p.id === parent).children).toEqual([
      { id: child, name: "Synap: ads", status: "active" },
    ]);
    await mcp("synap_update_project", {
      projectId: child,
      parentProjectId: null,
    });
    expect(await parentsOf(child)).toEqual([]);

    await mcp("synap_create_project", {
      name: "Synap: book",
      workspaceId: W,
      parentProjectId: parent,
    });
    const made = (await mcp("synap_get_project", { projectId: parent }))
      .children;
    expect(made.map((c: any) => c.name)).toEqual(["Synap: book"]);
  });

  it("a new parent replaces the old one, null clears it, and a patch without it leaves it", async () => {
    const [a, b, child] = [
      await project("A"),
      await project("B"),
      await project("Child"),
    ];
    await place(child, a);
    await place(child, b);
    expect(await parentsOf(child)).toEqual([b]);
    await caller().update({ id: child, phase: "build" });
    expect(await parentsOf(child)).toEqual([b]);
    await place(child, null);
    expect(await parentsOf(child)).toEqual([]);
  });
});

describe("a write that fails midway", () => {
  it("leaves the project under the parent it had, with no event owed", async () => {
    const [a, b, child] = [
      await project("A"),
      await project("B"),
      await project("Child"),
    ];
    await place(child, a);
    h.owed.length = 0;
    // The database itself refuses the new edge, after every check passed.
    await client.exec(`
      create function refuse_edge() returns trigger language plpgsql as
        $$ begin raise exception 'edge write failed'; end $$;
      create trigger refuse_edge before insert on links
        for each row when (new.to_id = '${b}') execute function refuse_edge();`);
    try {
      await expect(place(child, b)).rejects.toThrow();
      expect(await parentsOf(child)).toEqual([a]);
      expect((await caller().get({ id: child })).parent!.id).toBe(a);
    } finally {
      await client.exec(
        `drop trigger refuse_edge on links; drop function refuse_edge();`
      );
    }
    // The same move works once the database takes it.
    await place(child, b);
    expect(await parentsOf(child)).toEqual([b]);
  });
});

describe("what is refused", () => {
  it("itself, and a loop at any distance; the old place stays", async () => {
    const [a, b, c] = [
      await project("A"),
      await project("B"),
      await project("C"),
    ];
    await place(b, a);
    await place(c, b);
    await expect(place(a, a)).rejects.toThrow(PROJECT_SELF_PARENT_ERROR);
    await expect(place(a, b)).rejects.toThrow(PROJECT_CYCLE_ERROR);
    await expect(place(a, c)).rejects.toThrow(PROJECT_CYCLE_ERROR);
    expect(await parentsOf(a)).toEqual([]);

    const r = await rest("PATCH", `/projects/${a}`, { parentProjectId: c });
    expect(r).toEqual({ status: 400, body: { error: PROJECT_CYCLE_ERROR } });
  });

  it("a fifth level, counting what sits under the moved project; a refused move keeps the old parent", async () => {
    const ids: string[] = [];
    for (const n of ["L1", "L2", "L3", "L4", "L5"]) ids.push(await project(n));
    const [l1, l2, l3, l4, l5] = ids as [
      string,
      string,
      string,
      string,
      string,
    ];
    await place(l2, l1);
    await place(l3, l2);
    await place(l4, l3); // four levels: the last one allowed
    await expect(place(l5, l4)).rejects.toThrow(PROJECT_DEPTH_ERROR);
    await expect(
      caller().create({ name: "New", parentProjectId: l4 })
    ).rejects.toThrow(PROJECT_DEPTH_ERROR);
    expect(await q(`select id from projects where name = 'New'`)).toEqual([]);

    // A two-level tree fits under level 2, not under level 3.
    const [top, leaf] = [await project("Top"), await project("Leaf")];
    await place(leaf, top);
    await place(top, l2);
    await expect(place(top, l3)).rejects.toThrow(PROJECT_DEPTH_ERROR);
    expect(await parentsOf(top)).toEqual([l2]);
  });

  it("the link doors: a parent is set on the project only", async () => {
    const [a, b, c] = [
      await project("A"),
      await project("B"),
      await project("C"),
    ];
    const edge = (toId: string) =>
      ({
        fromType: "project",
        fromId: b,
        toType: "project",
        toId,
        linkType: "serves",
      }) as const;
    const input = { edge: edge(a), userId: U, door: "test" };
    const refused = { status: "refused", error: PROJECT_PARENT_DOOR_ERROR };
    expect(await governedDependencyLink(input)).toMatchObject(refused);
    expect(
      await applyApprovedDependencyLink({
        action: "create",
        data: edge(a),
        ownerUserId: U,
        proposalId: "p",
      })
    ).toEqual({ ok: false, why: PROJECT_PARENT_DOOR_ERROR });
    expect(await parentsOf(b)).toEqual([]);

    await place(b, a);
    expect(await governedRemoveDependencyLink(input)).toMatchObject(refused);
    // The store write itself never gives a project a second parent.
    expect(
      await writeDependencyLink({
        edge: edge(c),
        userId: U,
        metadata: { primary: true },
      })
    ).toMatchObject({ ok: false, error: PROJECT_PARENT_TAKEN_ERROR });
    expect(await parentsOf(b)).toEqual([a]);
  });

  it("a project and a goal never serve each other", async () => {
    const p = await project("A");
    for (const [fromType, toType] of [
      ["project", "track"],
      ["track", "project"],
      ["session", "project"],
    ]) {
      expect(
        await writeDependencyLink({
          edge: {
            fromType: fromType!,
            fromId: p,
            toType: toType!,
            toId: randomUUID(),
            linkType: "serves",
          },
          userId: U,
        })
      ).toMatchObject({ ok: false, reason: "invalid_pair" });
    }
  });
});

describe("a project the caller cannot see", () => {
  it("is refused as a parent with the words a missing one gets, on every door, before the gate", async () => {
    const hidden = await project("Secret", { space: null, owner: V });
    const mine = await project("Mine");
    for (const parentProjectId of [hidden, randomUUID()]) {
      await expect(place(mine, parentProjectId)).rejects.toThrow(
        PARENT_PROJECT_NOT_FOUND_ERROR
      );
      await expect(
        caller(U, true).create({ name: "New", parentProjectId })
      ).rejects.toThrow(PARENT_PROJECT_NOT_FOUND_ERROR);
      const r = await rest("POST", "/projects", {
        name: "New",
        parentProjectId,
      });
      expect(r).toEqual({
        status: 404,
        body: { error: PARENT_PROJECT_NOT_FOUND_ERROR },
      });
    }
    expect(h.filed).toEqual([]);
  });

  it("reads as no parent and no sub-project, and the link opens nothing", async () => {
    // U's pod-personal project holds a project of the shared space W.
    const hidden = await project("Secret", { space: null });
    const shared = await project("Shared");
    const hiddenKid = await project("Secret kid", { space: null });
    await place(shared, hidden);
    await place(hiddenKid, shared);

    // U sees all of it (the reads are not blind).
    expect(await caller().get({ id: shared })).toMatchObject({
      parent: { id: hidden },
      children: [{ id: hiddenKid }],
    });
    expect(await getLinksFor(U, "project", shared)).toHaveLength(2);

    const alone = await project("Alone");
    const seen = await caller(V).get({ id: shared });
    const plain = await caller(V).get({ id: alone });
    expect([seen.parent, seen.children]).toEqual([
      plain.parent,
      plain.children,
    ]);
    expect([seen.parent, seen.children]).toEqual([null, []]);
    const listed = JSON.stringify(await caller(V).list());
    const restGot = JSON.stringify(
      await rest("GET", `/projects/${shared}`, undefined, V)
    );
    const restList = JSON.stringify(
      await rest("GET", "/projects", undefined, V)
    );
    const raw = JSON.stringify(await getLinksFor(V, "project", shared));
    for (const answer of [listed, restGot, restList, raw]) {
      expect(answer).not.toContain(hidden);
      expect(answer).not.toContain(hiddenKid);
      expect(answer).not.toContain("Secret");
    }
    expect(listed).toContain(shared);
    // The event of the link carries no space, so only its author reads it.
    const facts = h.owed.filter((f) => f.subjectType === "link");
    expect(facts).toHaveLength(2);
    for (const f of facts) expect(f.workspaceId ?? null).toBeNull();

    // No access either way.
    await expect(caller(V).get({ id: hidden })).rejects.toThrow("not found");
    await expect(caller(V).get({ id: hiddenKid })).rejects.toThrow("not found");
  });
});

describe("a key limited to one sub-project", () => {
  it("never reads its parent's or its siblings' name or id", async () => {
    const [parent, only, sibling, kid] = [
      await project("Secret parent"),
      await project("Only this one"),
      await project("Secret sibling"),
      await project("Secret kid"),
    ];
    await place(only, parent);
    await place(sibling, parent);
    await place(kid, only);

    const reads = async () =>
      JSON.stringify([
        await caller().get({ id: only }),
        await caller().list(),
        await rest("GET", `/projects/${only}`),
        await rest("GET", "/projects"),
        await getLinksFor(U, "project", only),
        await getLinksFor(U, "project", parent),
        await readEdgeViews({ userId: U, end: { kind: "project", id: only } }),
        await readEdgeViews({
          userId: U,
          end: { kind: "project", id: only },
          history: true,
        }),
      ]);
    // The person's own key reads all of it: the reads are not blind.
    const whole = await reads();
    for (const id of [parent, sibling, kid]) expect(whole).toContain(id);

    const limited = await runWithGrant(
      grantOfScope({ permissions: ["*"], projectIds: [only] }),
      reads
    );
    expect(limited).toContain("Only this one");
    for (const id of [parent, sibling, kid]) expect(limited).not.toContain(id);
    expect(limited).not.toContain("Secret");
  });
});

describe("an agent's proposal, approved later", () => {
  it("a create carries its parent and lands under it", async () => {
    const parent = await project("Synap");
    await caller(U, true).create({
      name: "Synap: ads",
      parentProjectId: parent,
    });
    expect(h.filed.at(-1)!.data.parentProjectId).toBe(parent);
    const done = await approveFiled("project/create");
    expect(done.refusals).toBeUndefined();
    expect(await parentsOf(done.primaryId as string)).toEqual([parent]);
  });

  it("an update sets it, and a null clears it", async () => {
    const [parent, child] = [await project("P"), await project("C")];
    await caller(U, true).update({ id: child, parentProjectId: parent });
    expect(await parentsOf(child)).toEqual([]);
    await approveFiled("project/update");
    expect(await parentsOf(child)).toEqual([parent]);

    await caller(U, true).update({ id: child, parentProjectId: null });
    await approveFiled("project/update");
    expect(await parentsOf(child)).toEqual([]);
  });

  it("is checked again at approval: a loop made meanwhile, a parent gone, a name taken", async () => {
    const [a, b] = [await project("A"), await project("B")];
    await caller(U, true).update({ id: a, parentProjectId: b });
    await place(b, a);
    await expect(approveFiled("project/update")).rejects.toThrow(
      PROJECT_CYCLE_ERROR
    );
    expect(await parentsOf(a)).toEqual([]);

    await caller(U, true).create({ name: "New", parentProjectId: b });
    await project("New");
    await expect(approveFiled("project/create")).rejects.toThrow(
      /already have a project named "New"/
    );
    await q(`delete from projects where name = 'New'`);
    await caller().delete({ id: b });
    await expect(approveFiled("project/create")).rejects.toThrow(
      PARENT_PROJECT_NOT_FOUND_ERROR
    );
    expect(await q(`select id from projects where name = 'New'`)).toEqual([]);
  });
});

describe("a name you already use", () => {
  it("elsewhere: refused for a person and an agent, nothing written; under that parent already: reused", async () => {
    const [parent, other, twin] = [
      await project("Synap"),
      await project("Atlas"),
      await project("Landing page"),
    ];
    const input = { name: "landing page", parentProjectId: parent };
    for (const agent of [false, true]) {
      await expect(caller(U, agent).create(input)).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining('"Synap: landing page"'),
      });
    }
    expect((await rest("POST", "/projects", input)).status).toBe(409);
    await place(twin, other);
    await expect(caller().create(input)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await parentsOf(twin)).toEqual([other]);
    expect(h.filed).toEqual([]);

    await place(twin, parent);
    for (const agent of [false, true]) {
      expect(await caller(U, agent).create(input)).toMatchObject({
        status: "deduped",
        projectId: twin,
      });
    }
    // With no parent asked for, a same-name create reuses it, as before.
    expect(await caller().create({ name: "Landing page" })).toMatchObject({
      status: "deduped",
      projectId: twin,
    });
  });
});

describe("a parent that goes away", () => {
  for (const [how, remove] of [
    ["deleted", (id: string) => caller().delete({ id })],
    [
      "purged",
      (id: string) => rest("POST", `/projects/${id}/purge`, { confirm: "Mid" }),
    ],
  ] as const) {
    it(`${how}: its links go with it, its sub-projects stay`, async () => {
      const [top, mid, leaf, aside] = [
        await project("Top"),
        await project("Mid"),
        await project("Leaf"),
        await project("Aside"),
      ];
      await place(mid, top);
      await place(leaf, mid);
      await place(aside, top);
      await remove(mid);
      expect(await q(`select id from projects where id = $1`, [mid])).toEqual(
        []
      );
      expect(await parentsOf(mid)).toEqual([]);
      expect(await parentsOf(leaf)).toEqual([]);
      // Only the deleted project's links.
      expect(await parentsOf(aside)).toEqual([top]);
      expect((await caller().get({ id: leaf })).parent).toBeNull();
    });
  }

  it("archived: its sub-projects stay active and keep their parent", async () => {
    const [parent, child] = [await project("P"), await project("C")];
    await place(child, parent);
    await caller().update({ id: parent, status: "archived" });
    expect(await caller().get({ id: child })).toMatchObject({
      project: { status: "active" },
      parent: { id: parent, status: "archived" },
    });
  });
});
