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
 *   - a second way in through the link doors;
 *   - a parent the caller can only view, at the door and at approval, and a
 *     parent's editor who cannot take a sub-project out of it;
 *   - a hidden parent's id read off a proposal, its history, or an event;
 *   - a loop or a second parent written past a check that went stale.
 *
 * Governance is stubbed (an agent proposes, a person is granted): its own
 * suites prove it. Cannot see: production Postgres constraints; two real
 * connections waiting on the lock (PGlite has one): the test shows the lock is
 * taken and that the tree is judged again under it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  filed: [] as Array<{ data: Record<string, unknown> }>,
  owed: [] as Array<Record<string, unknown>>,
  statements: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === "then"
          ? undefined
          : k === "getCorrelatedEventsBatch"
            ? async () => new Map()
            : async () => undefined,
    }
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
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { grantOfScope, runWithGrant } from "@synap/database";
import { eventVisibleWhere } from "../../access/event-visibility.js";
import { enrichProposalsForDisplay } from "../../routers/proposals/display.js";
import { redactUnreadableSessionTargets } from "../proposals/session-content-redaction.js";
import { mergeProposalRevision } from "../proposals/proposals-service.js";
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
  PROJECT_PARENT_DOOR_ERROR,
  writeDependencyLink,
} from "../links/dependency-links.js";
import { getLinksFor } from "../links/links-service.js";
import { readEdgeViews } from "../links/edge-view-read.js";
import {
  PARENT_PROJECT_APPROVER_ERROR,
  PARENT_PROJECT_NOT_FOUND_ERROR,
  PARENT_PROJECT_VIEW_ONLY_ERROR,
  PROJECT_CYCLE_ERROR,
  PROJECT_DEPTH_ERROR,
  PROJECT_PLACE_REFUSED_ERROR,
  PROJECT_SELF_PARENT_ERROR,
  setProjectParentIn,
} from "./project-parent.js";

/** Owns the space W and every project below unless said otherwise. */
const U = randomUUID();
/** An admin of W: sees and edits W's projects, never U's pod-personal ones. */
const V = randomUUID();
/** A viewer of W: sees its projects, edits none. */
const X = randomUUID();
const AGENT = randomUUID();
const W = randomUUID();

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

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

/** A key that reaches only this project. */
const limitedTo = <T>(id: string, read: () => Promise<T>) =>
  runWithGrant(grantOfScope({ permissions: ["*"], projectIds: [id] }), read);

/** The database itself refuses every edge to `parentId`, past every check. */
async function whileEdgeWritesFail(parentId: string, act: () => Promise<void>) {
  await client.exec(`
    create function refuse_edge() returns trigger language plpgsql as
      $$ begin raise exception 'edge write failed'; end $$;
    create trigger refuse_edge before insert on links
      for each row when (new.to_id = '${parentId}') execute function refuse_edge();`);
  try {
    await act();
  } finally {
    await client.exec(
      `drop trigger refuse_edge on links; drop function refuse_edge();`
    );
  }
}
const owedRows = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from event_outbox`))[0]!.n;

/** The link facts a door owed, as their data. */
const linkFacts = (action: string) =>
  h.owed
    .filter((f) => f.subjectType === "link" && f.action === action)
    .map((f) => f.data as Record<string, unknown>);

/** Approve what the gate filed last, through the real executor. */
async function approveFiled(
  key: "project/create" | "project/update",
  approver = U
) {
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
    userId: approver,
    input: { proposalId },
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as never);
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  await client.exec(linksUniqueEdgeDdl());
  h.db = drizzle(client, {
    schema,
    logger: { logQuery: (statement) => void h.statements.push(statement) },
  });
  for (const id of [U, V, X]) {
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
    [V, "admin"],
    [X, "viewer"],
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
  await q(`delete from events`);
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
    expect(viaTrpc).toMatchObject({ status: "created" });
    const viaRest = await rest("POST", "/projects", {
      name: "Synap: book",
      workspaceId: W,
      parentProjectId: parent,
    });
    expect(viaRest.status).toBe(201);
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
    expect(got.children!.map((c) => c.name)).toEqual(kids);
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
    const owed = await owedRows();
    expect(owed).toBeGreaterThan(0); // the table is really read
    await whileEdgeWritesFail(b, async () => {
      // A rename beside the move goes back with it.
      await expect(
        caller().update({ id: child, name: "Renamed", parentProjectId: b })
      ).rejects.toThrow();
    });
    expect(await parentsOf(child)).toEqual([a]);
    expect(await caller().get({ id: child })).toMatchObject({
      project: { name: "Child" },
      parent: { id: a },
    });
    expect(await owedRows()).toBe(owed);
    // The same change works once the database takes it.
    await caller().update({ id: child, name: "Renamed", parentProjectId: b });
    expect(await caller().get({ id: child })).toMatchObject({
      project: { name: "Renamed" },
      parent: { id: b },
    });
  });

  it("a project whose place cannot be written is not created", async () => {
    const parent = await project("A");
    const owed = await owedRows();
    await whileEdgeWritesFail(parent, async () => {
      await expect(
        caller().create({ name: "New", parentProjectId: parent })
      ).rejects.toThrow();
    });
    expect(await q(`select id from projects where name = 'New'`)).toEqual([]);
    expect(await owedRows()).toBe(owed);
  });
});

describe("two changes at the same moment", () => {
  const move = (projectId: string, parentProjectId: string) =>
    (
      h.db as { transaction: (f: (tx: any) => Promise<any>) => Promise<any> }
    ).transaction(async (tx) => {
      await setProjectParentIn(tx, { projectId, parentProjectId, userId: U });
      const locks = await tx.execute(
        `select count(*)::int as n from pg_locks where locktype = 'advisory'`
      );
      return locks.rows[0].n;
    });

  it("the second is judged again under the lock: no loop, no second parent", async () => {
    const [a, b, c] = [
      await project("A"),
      await project("B"),
      await project("C"),
    ];
    // Both passed their checks while neither had written; `move` is the write.
    expect(await move(a, b)).toBe(1);
    await expect(move(b, a)).rejects.toThrow(PROJECT_CYCLE_ERROR);
    expect(await parentsOf(b)).toEqual([]);
    await move(a, c);
    expect(await parentsOf(a)).toEqual([c]);
    // A parent deleted since the check.
    await q(`delete from projects where id = $1`, [b]);
    await expect(move(c, b)).rejects.toThrow(PARENT_PROJECT_NOT_FOUND_ERROR);
  });
});

describe("the order of the locks", () => {
  // The wait itself needs two connections: project-parent-locks.live.test.ts.
  it("create, update, delete and purge take the tree before they write a row; a plain rename never takes it", async () => {
    const parent = await project("Parent");
    const child = await project("Child");
    const gone = await project("Gone");
    const purged = await project("Purged");
    /** The door's tree locks and its writes, to any table, in order. */
    const steps = async (door: () => Promise<unknown>) => {
      h.statements.length = 0;
      await door();
      return h.statements.flatMap((s) =>
        s.includes("pg_advisory_xact_lock")
          ? ["tree"]
          : /\b(insert into|update|delete from) "/.test(s)
            ? ["write"]
            : []
      );
    };
    for (const [name, door] of [
      ["create", () => caller().create({ name: "B", parentProjectId: parent })],
      ["update", () => place(child, parent)],
      ["delete", () => caller().delete({ id: gone })],
      [
        "purge",
        () => rest("POST", `/projects/${purged}/purge`, { confirm: "Purged" }),
      ],
    ] as const) {
      const taken = await steps(door);
      expect(taken[0], name).toBe("tree");
      expect(taken, name).toContain("write");
    }
    const renamed = await steps(() =>
      caller().update({ id: child, name: "Renamed" })
    );
    expect(renamed).toContain("write");
    expect(renamed).not.toContain("tree");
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

  it("a level the caller cannot see: one neutral sentence, naming no rule", async () => {
    // U's hidden project sits on top of three levels V sees.
    const [top, l1, l2, l3] = [
      await project("Hidden", { space: null }),
      await project("L1"),
      await project("L2"),
      await project("L3"),
    ];
    await place(l1, top);
    await place(l2, l1);
    await place(l3, l2);
    const mine = await project("Mine", { owner: V });
    await expect(place(mine, l3, V)).rejects.toThrow(
      PROJECT_PLACE_REFUSED_ERROR
    );
    expect(PROJECT_PLACE_REFUSED_ERROR).not.toMatch(/level|deep|see/i);
    // What V sees is enough to break the rule: the rule is named.
    const kid = await project("Kid", { owner: V });
    await place(kid, mine, V);
    await expect(place(mine, l3, V)).rejects.toThrow(PROJECT_DEPTH_ERROR);

    // A loop through a hidden project.
    const [low, mid] = [
      await project("Low"),
      await project("Hidden mid", { space: null }),
    ];
    const base = await project("Base", { owner: V });
    await place(mid, base);
    await place(low, mid);
    await expect(place(base, low, V)).rejects.toThrow(
      PROJECT_PLACE_REFUSED_ERROR
    );
  });

  it("the link doors: a parent is set on the project only", async () => {
    const [a, b] = [await project("A"), await project("B")];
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
    ).toMatchObject({
      ok: false,
      why: expect.stringContaining(PROJECT_PARENT_DOOR_ERROR),
    });
    expect(await parentsOf(b)).toEqual([]);

    await place(b, a);
    expect(await governedRemoveDependencyLink(input)).toMatchObject(refused);
    expect(
      await writeDependencyLink({ edge: edge(a), userId: U })
    ).toMatchObject({ ok: false, error: PROJECT_PARENT_DOOR_ERROR });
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

describe("who may place a project", () => {
  it("seeing the parent is not enough: every door refuses a viewer, before the gate", async () => {
    const parent = await project("Shared");
    const own = await project("Own", { space: null, owner: X });
    expect((await caller(X).get({ id: parent })).project.id).toBe(parent);
    for (const agent of [false, true]) {
      await expect(
        caller(X, agent).update({ id: own, parentProjectId: parent })
      ).rejects.toThrow(PARENT_PROJECT_VIEW_ONLY_ERROR);
      await expect(
        caller(X, agent).create({ name: "New", parentProjectId: parent })
      ).rejects.toThrow(PARENT_PROJECT_VIEW_ONLY_ERROR);
    }
    const body = { parentProjectId: parent };
    expect((await rest("PATCH", `/projects/${own}`, body, X)).status).toBe(403);
    expect(
      (await rest("POST", "/projects", { name: "New", ...body }, X)).status
    ).toBe(403);
    expect(h.filed).toEqual([]);
    expect(await parentsOf(own)).toEqual([]);
  });

  it("an approver must edit both too, and access lost since the filing counts", async () => {
    const [secret, child] = [
      await project("Secret", { space: null }),
      await project("Child"),
    ];
    await caller(U, true).update({ id: child, parentProjectId: secret });
    await expect(approveFiled("project/update", V)).rejects.toThrow(
      PARENT_PROJECT_APPROVER_ERROR
    );
    await caller(U, true).create({ name: "New", parentProjectId: secret });
    await expect(approveFiled("project/create", V)).rejects.toThrow(
      PARENT_PROJECT_APPROVER_ERROR
    );
    expect(await parentsOf(child)).toEqual([]);

    // The project's owner may only view the parent by the time V, who edits
    // both, says yes.
    const [shared, xs] = [
      await project("Shared"),
      await project("Xs", { owner: X }),
    ];
    h.filed.push({ data: { id: xs, parentProjectId: shared } });
    await expect(approveFiled("project/update", V)).rejects.toThrow(
      PARENT_PROJECT_VIEW_ONLY_ERROR
    );
    expect(await parentsOf(xs)).toEqual([]);
  });

  it("who edits the parent takes a sub-project out of it, and changes nothing else", async () => {
    const parent = await project("Us", { space: null });
    const child = await project("Vs", { owner: V });
    const link = () =>
      q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata) values ($1,'project',$2,'project',$3,'serves','{"primary":true}'::jsonb)`,
        [randomUUID(), child, parent]
      );
    await link();
    // More than the link, or an agent, or someone who does not edit the parent.
    await expect(
      caller().update({ id: child, name: "Taken", parentProjectId: null })
    ).rejects.toThrow("not found");
    await expect(
      caller(U, true).update({ id: child, parentProjectId: null })
    ).rejects.toThrow(/take it out of the parent themselves/);
    await expect(place(child, null, X)).rejects.toThrow("not found");
    expect(await parentsOf(child)).toEqual([parent]);

    await place(child, null, U);
    expect(await parentsOf(child)).toEqual([]);
    expect((await caller(V).get({ id: child })).project.name).toBe("Vs");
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

    const limited = await limitedTo(only, reads);
    expect(limited).toContain("Only this one");
    for (const id of [parent, sibling, kid]) expect(limited).not.toContain(id);
    expect(limited).not.toContain("Secret");
  });
});

describe("a hidden parent in proposals and events", () => {
  /** What the gate filed last, stored with a past version naming the parent. */
  async function storedProposal() {
    const { data } = h.filed.at(-1)!;
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, revision_history, subject_user_id, agent_user_id, created_by, created_at, updated_at)
       values ($1,$2,'project',$3,'update','pending',$4::jsonb,$5::jsonb,$6,$7,$7,now(),now())`,
      [
        id,
        W,
        data.id,
        JSON.stringify({ targetType: "project", changeType: "update", data }),
        JSON.stringify([
          { at: "2026-12-22T00:00:00Z", by: U, before: { data }, patch: data },
        ]),
        U,
        AGENT,
      ]
    );
    const row = async () =>
      (await (h.db as any).query.proposals.findFirst({
        where: (p: any, { eq }: any) => eq(p.id, id),
      })) as never;
    return { id, row };
  }

  it("a reader without the parent gets no id and no name; one with it reads its name", async () => {
    const [secret, child] = [
      await project("Secret parent", { space: null }),
      await project("Child"),
    ];
    await caller(U, true).update({
      id: child,
      phase: "build",
      parentProjectId: secret,
    });
    const { row } = await storedProposal();
    const reads = async (userId: string) =>
      JSON.stringify([
        await redactUnreadableSessionTargets([await row()], { userId }),
        await enrichProposalsForDisplay([await row()], userId),
      ]);
    // Each reader still gets the proposal, with what else it changes.
    for (const answer of [
      await reads(V),
      await limitedTo(child, () => reads(U)),
    ]) {
      expect(answer).toContain("build");
      expect(answer).not.toContain(secret);
      expect(answer).not.toContain("Secret parent");
    }
    const whole = await reads(U);
    expect(whole).toContain(secret);
    expect(whole).toContain("Secret parent");
  });

  it("a reviewer who cannot see the parent does not drop it by saving", async () => {
    const [secret, child] = [
      await project("Secret parent", { space: null }),
      await project("Child"),
    ];
    await caller(U, true).update({
      id: child,
      phase: "build",
      parentProjectId: secret,
    });
    const { id } = await storedProposal();
    const save = (actorId: string) =>
      mergeProposalRevision({
        proposalId: id,
        actorId,
        // The author rung: the reviewer ladder reads through the pool while
        // the row is locked, which PGlite's one connection cannot do.
        actingAgentUserId: AGENT,
        patch: {
          kind: "envelope",
          fields: { data: { id: child, phase: "ship" } },
        },
      } as never);
    const inner = async () =>
      (
        await q<{ d: Record<string, unknown> }>(
          `select data->'data' as d from proposals where id = $1`,
          [id]
        )
      )[0]!.d;
    await save(V);
    expect(await inner()).toMatchObject({
      phase: "ship",
      parentProjectId: secret,
    });
    // One who sees it and leaves it out means it.
    await save(U);
    expect(await inner()).not.toHaveProperty("parentProjectId");
  });

  it("a fact names only the ends its author can see: delete, purge, change of parent", async () => {
    const hidden = await project("Secret", { space: null });
    const kids = [await project("Kid 1"), await project("Kid 2")];
    for (const id of kids) await place(id, hidden);
    h.owed.length = 0;
    await caller(V).delete({ id: kids[0]! });
    await rest("POST", `/projects/${kids[1]}/purge`, { confirm: "Kid 2" }, V);
    // V owns a project that sits in one V no longer sees, and moves it.
    const [vs, open] = [
      await project("Vs", { owner: V }),
      await project("Open"),
    ];
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'project',$2,'project',$3,'serves')`,
      [randomUUID(), vs, hidden]
    );
    await place(vs, open, V);

    const dropped = linkFacts("delete");
    expect(dropped.map((d) => d.fromId)).toEqual([...kids, vs]);
    expect(JSON.stringify(h.owed)).not.toContain(hidden);
    expect(linkFacts("create")).toMatchObject([{ fromId: vs, toId: open }]);

    // An author who sees both ends keeps the whole history.
    const seen = await project("Seen");
    await place(seen, hidden);
    h.owed.length = 0;
    await caller().delete({ id: seen });
    expect(linkFacts("delete")).toMatchObject([{ fromId: seen, toId: hidden }]);
  });

  it("a stored event is read only by who can see both projects, its author's narrow key included", async () => {
    const [parent, child] = [await project("Secret"), await project("Child")];
    await place(child, parent);
    const fact = h.owed.find((f) => f.subjectType === "link")!;
    expect(fact.data).toMatchObject({ fromId: child, toId: parent });
    for (const [subjectType, data] of [
      ["link", fact.data],
      ["project", { note: "other" }],
    ]) {
      await q(
        `insert into events (id, timestamp, type, subject_type, subject_id, user_id, data) values ($1, now(), 'x.create.completed', $2, $3, $4, $5::jsonb)`,
        [randomUUID(), subjectType, randomUUID(), U, JSON.stringify(data)]
      );
    }
    const types = async () =>
      (
        (await (h.db as any)
          .select({ t: schema.events.subjectType })
          .from(schema.events)
          .where(eventVisibleWhere({ userId: U, roster: false }))) as Array<{
          t: string;
        }>
      )
        .map((r) => r.t)
        .sort();
    expect(await types()).toEqual(["link", "project"]);
    expect(await limitedTo(child, types)).toEqual(["project"]);
    // The author no longer sees the parent.
    await q(
      `update projects set user_id = $1, workspace_id = null where id = $2`,
      [V, parent]
    );
    expect(await types()).toEqual(["project"]);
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
      PARENT_PROJECT_APPROVER_ERROR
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
