/**
 * A VIEW SHARED WITH A PERSON keeps showing its own people what it showed
 * before (`utils/view-share-pin.ts`), on PGlite, through the REAL
 * `shares.share` / `shares.unshare` doors, `views.create` / `save` / `update` /
 * `execute`, the real access floor and the real project narrow.
 *
 * Sharing a view in no project pins it to the project it is shared through.
 * That pin filters only who the SHARE admits. Rows that rule something out:
 *   - a pin a person made (no mark) still filters everyone;
 *   - a project member with no seat in the view's space is still filtered; one
 *     who has both is not;
 *   - a view in no space goes back to its maker's pod-personal rows, not to
 *     every space's;
 *   - the entity floor is asked for everyone: an exempt reader gets no row
 *     they could not already see;
 *   - no client door sets or drops the mark.
 *
 * TODAY'S TRUTH FOR A GUEST is pinned here as it is, not as it should be: a
 * guest reads only records shared one by one, and none of a view that is in a
 * space (they belong to none). Changing that changes these two rows.
 *
 * Stubbed: governance, the audit log, side effects. Not covered: production
 * Postgres, Typesense, a real key's request (the rule is asked under its grant).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** Runs once, between a door's read of a view and its write. */
  between: null as null | (() => Promise<unknown>),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
    // The REAL ladder, on this PGlite.
    verifyPermission: async (args: Record<string, unknown>) => {
      const answer = await (
        actual.verifyPermission as (a: unknown) => Promise<unknown>
      )({ ...args, db });
      const between = h.between;
      h.between = null;
      await between?.();
      return answer;
    },
  };
});
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));

import { grantOfScope, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { SHARE_PIN_KEY, viewPinFor } from "../utils/view-share-pin.js";
import { sharesRouter } from "./shares.js";
import { viewsRouter } from "./views.js";

const A = randomUUID(); // owner of W and W2, maker of the views
const MEM = randomUUID(); // a viewer of W: no project seat
const BOTH = randomUUID(); // a viewer of W AND a guest of P
const PV = randomUUID(); // a viewer of P, no seat in W
const G = randomUUID(); // a guest of P: the person a view is shared with
const W = randomUUID();
const W2 = randomUUID();
const P = randomUUID();
const KIND = randomUUID();

const IN = randomUUID(); // W, filed in P
const OUT = randomUUID(); // W, in no project
const SHARED = randomUUID(); // W, filed in P and shared with P's guests
const W2_IN = randomUUID(); // W2, filed in P
const POD_IN = randomUUID(); // A's, in no space, filed in P
const POD_OUT = randomUUID(); // A's, in no space, in no project

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const ctx = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;
const views = (userId: string) => viewsRouter.createCaller(ctx(userId));
const shares = (userId: string) => sharesRouter.createCaller(ctx(userId));

async function rows(userId: string, id: string, projectId?: string) {
  const res = (await views(userId).execute({
    id,
    ...(projectId ? { projectId } : {}),
  })) as { entities: Array<{ id: string }> };
  return new Set(res.entities.map((e) => e.id));
}
async function row(id: string) {
  const res = await q<{
    workspace_id: string | null;
    user_id: string;
    project_id: string | null;
    exposed_at: Date | null;
    metadata: Record<string, unknown>;
  }>(
    `select workspace_id, user_id, project_id, exposed_at, metadata from views where id=$1`,
    [id]
  );
  return res.rows[0]!;
}
async function insertView(
  workspaceId: string | null,
  projectId: string | null = null,
  exposed = false
) {
  const id = randomUUID();
  await q(
    `insert into views (id, workspace_id, user_id, project_id, exposed_at, name, type, category, scope_profile_ids, query, config, metadata)
     values ($1,$2,$3,$4,$5,'v','table','structured',$6::uuid[],'{}'::jsonb,'{}'::jsonb,'{"kept":true}'::jsonb)`,
    [id, workspaceId, A, projectId, exposed ? new Date() : null, `{${KIND}}`]
  );
  return id;
}
/** A view in no project, shared with P's guests through the real door. */
async function sharedView(workspaceId: string | null) {
  const id = await insertView(workspaceId);
  await shares(A).share({
    resourceType: "view",
    resourceId: id,
    anchorProjectId: P,
    audience: "guest",
  });
  expect((await row(id)).project_id).toBe(P); // non-vacuity: it is pinned
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [A, MEM, BOTH, PV, G]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'n','human')`,
      [u, `${u}@example.test`]
    );
  }
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), A]
  );
  for (const ws of [W, W2]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
      [ws, A]
    );
  }
  for (const [ws, user, role] of [
    [W, A, "owner"],
    [W2, A, "owner"],
    [W, MEM, "viewer"],
    [W, BOTH, "viewer"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,$3,'P','active')`,
    [P, A, W]
  );
  for (const [user, role] of [
    [BOTH, "guest"],
    [PV, "viewer"],
    [G, "guest"],
  ]) {
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), P, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1,'thing','Thing','kind','system')`,
    [KIND]
  );
  for (const [id, ws] of [
    [IN, W],
    [OUT, W],
    [SHARED, W],
    [W2_IN, W2],
    [POD_IN, null],
    [POD_OUT, null],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, title, properties) values ($1,$2,$3,$4,'e','{}'::jsonb)`,
      [id, A, ws, KIND]
    );
  }
  for (const [id, type] of [
    [IN, "belongs_to_project"],
    [SHARED, "belongs_to_project"],
    [W2_IN, "belongs_to_project"],
    [POD_IN, "belongs_to_project"],
    [SHARED, "visible_to"],
  ]) {
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,$5,$6)`,
      [randomUUID(), A, W, id, P, type]
    );
  }
}, 180_000);

describe("sharing a view does not change what its own people see", () => {
  let before: Set<string>;
  let v = "";
  beforeAll(async () => {
    before = await rows(A, await insertView(W));
    v = await sharedView(W);
  });

  it("its maker and a member of its space keep every record, filed in the project or not", async () => {
    expect(before.has(OUT)).toBe(true); // non-vacuity: a filter would show
    expect(await rows(A, v)).toEqual(before);
    expect(await rows(MEM, v)).toEqual(new Set([IN, OUT, SHARED]));
  });

  it("someone with a seat in both keeps the access of their own seat", async () => {
    expect((await rows(BOTH, v)).has(OUT)).toBe(true);
  });

  it("someone only the project admits stays filtered to the project", async () => {
    // A viewer of P reads what is filed in P; never OUT.
    expect((await rows(PV, v)).has(OUT)).toBe(false);
    expect(await viewPinFor(await pinned(v), PV)).toBe(P);
    expect(await viewPinFor(await pinned(v), G)).toBe(P);
    expect(await viewPinFor(await pinned(v), MEM)).toBeNull();
  });

  it("a project the caller names still narrows", async () => {
    const narrowed = await rows(A, v, P);
    expect(narrowed.has(IN)).toBe(true);
    expect(narrowed.has(OUT)).toBe(false);
  });

  it("the floor is asked all the same: a member gets no record of a space they are not in, nor their owner's own", async () => {
    const seen = await rows(MEM, v);
    for (const id of [W2_IN, POD_IN, POD_OUT]) expect(seen.has(id)).toBe(false);
  });

  it("unsharing takes the view back out of the project", async () => {
    const id = await sharedView(W);
    await shares(A).unshare({
      resourceType: "view",
      resourceId: id,
      anchorProjectId: P,
    });
    const after = await row(id);
    expect(after.project_id).toBeNull();
    expect(after.metadata).toEqual({ kept: true });
  });
});

/** The stored row, as `viewPinFor` takes it. */
async function pinned(id: string) {
  const r = await row(id);
  return {
    workspaceId: r.workspace_id,
    userId: r.user_id,
    projectId: r.project_id,
    exposedAt: r.exposed_at,
    metadata: r.metadata,
  };
}

describe("every other pin filters as before", () => {
  it("a view a person made for a project filters everyone, shared or not", async () => {
    for (const exposed of [false, true]) {
      const v = await insertView(W, P, exposed);
      for (const who of [A, MEM]) {
        const seen = await rows(who, v);
        expect(seen.has(IN)).toBe(true);
        expect(seen.has(OUT)).toBe(false);
      }
    }
  });

  it("sharing a view that was already the project's does not mark it", async () => {
    const v = await insertView(W, P);
    await shares(A).share({
      resourceType: "view",
      resourceId: v,
      anchorProjectId: P,
      audience: "guest",
    });
    expect((await row(v)).metadata).toEqual({ kept: true });
    expect((await rows(A, v)).has(OUT)).toBe(false);
  });

  it("a mark on a view that is not shared lifts nothing", async () => {
    const v = await insertView(W, P);
    await q(`update views set metadata=$2::jsonb where id=$1`, [
      v,
      JSON.stringify({ [SHARE_PIN_KEY]: true }),
    ]);
    expect((await rows(A, v)).has(OUT)).toBe(false);
  });

  it("a key limited to a project or to some records keeps the filter; one limited to a space does not", async () => {
    const v = await pinned(await sharedView(W));
    const under = (scope: Record<string, unknown>) =>
      runWithGrant(
        grantOfScope({ permissions: ["*"], ...scope } as never),
        () => viewPinFor(v, A)
      );
    expect(await under({ projectIds: [P] })).toBe(P);
    expect(await under({ entityIds: [IN] })).toBe(P);
    expect(await under({ workspaceIds: [W] })).toBeNull();
    expect(await under({})).toBeNull();
  });
});

describe("a view in no space", () => {
  it("goes back to its maker's own records, not to every space's", async () => {
    const before = await rows(A, await insertView(null));
    const after = await rows(A, await sharedView(null));
    expect(before.has(POD_OUT)).toBe(true);
    expect(after).toEqual(before);
    expect(after.has(IN)).toBe(false);
    expect(after.has(W2_IN)).toBe(false);
  });
});

describe("what somebody whose ONLY seat is guest gets today", () => {
  it("of a view in a space: nothing, even a record shared with them", async () => {
    expect(await rows(G, await sharedView(W))).toEqual(new Set());
  });

  it("of a view in no space: only the records shared one by one", async () => {
    expect(await rows(G, await sharedView(null))).toEqual(new Set([SHARED]));
  });
});

describe("no client door sets or drops the mark", () => {
  let v = "";
  beforeEach(async () => {
    v = await sharedView(W);
  });

  it("views.create ignores it", async () => {
    const made = (await views(A).create({
      name: "mine",
      type: "table",
      scopeProfileIds: [KIND],
      workspaceId: W,
      projectId: P,
      metadata: { [SHARE_PIN_KEY]: true, note: "x" },
    })) as { view: { id: string } };
    const { metadata } = await row(made.view.id);
    expect(metadata).toMatchObject({ note: "x" });
    expect(metadata).not.toHaveProperty(SHARE_PIN_KEY);
  });

  it("views.update keeps the pod's own, whatever is sent", async () => {
    await views(A).update({ id: v, metadata: { [SHARE_PIN_KEY]: false } });
    expect((await row(v)).metadata).toEqual({
      kept: true,
      [SHARE_PIN_KEY]: true,
    });
    const plain = await insertView(W, P, true);
    await views(A).update({ id: plain, metadata: { [SHARE_PIN_KEY]: true } });
    expect((await row(plain)).metadata).toEqual({ kept: true });
  });

  it("views.save, which replaces the metadata, keeps it", async () => {
    await views(A).save({
      id: v,
      content: { version: 1, category: "structured", query: {} },
      metadata: { note: "y" },
    });
    expect((await row(v)).metadata).toEqual({
      note: "y",
      [SHARE_PIN_KEY]: true,
    });
  });

  it.each([
    [
      "update",
      (id: string) => views(A).update({ id, metadata: { note: "y" } }),
    ],
    [
      "save",
      (id: string) =>
        views(A).save({
          id,
          content: { version: 1, category: "structured", query: {} },
          metadata: { note: "y" },
        }),
    ],
    [
      "reorderEntity",
      (id: string) => views(A).reorderEntity({ viewId: id, entityId: IN }),
    ],
  ])(
    "views.%s keeps the mark of a share made after it read the view",
    async (_door, write) => {
      const id = await insertView(W, null, false);
      h.between = () =>
        q(
          `update views set project_id=$2, exposed_at=now(), metadata = metadata || $3::jsonb where id=$1`,
          [id, P, JSON.stringify({ [SHARE_PIN_KEY]: true })]
        );
      await write(id);
      expect(h.between).toBeNull(); // non-vacuity: the share landed in between
      expect((await row(id)).metadata).toHaveProperty(SHARE_PIN_KEY, true);
    }
  );
});
