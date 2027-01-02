/**
 * A removal ends the invites still waiting for the person, through the real
 * doors (`removeFromPod`, `removeMember`, `setPodAdmin`, then `acceptInvite`
 * and `previewInvite`) on PGlite: out of the pod, every one; out of one space,
 * the ones to that space. One sent afterwards works, and nobody else's goes.
 *
 * Stubbed: Kratos, the connection teardown, the governance gate (granted: what
 * is under test is behind it), the audit write, the event store, and the
 * Control Plane (`fetch`, with its credential). An account's deletion is in
 * `system.delete-user.pglite.test.ts`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const { SynapEventSchema } = await import("@synap-core/core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: {
      append: async (event: unknown) => SynapEventSchema.parse(event),
    },
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
  };
});
vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kratosAdmin: {
    deleteIdentity: vi.fn(async () => undefined),
    deleteIdentitySessions: vi.fn(async () => undefined),
  },
}));
vi.mock("../services/capabilities/capability-nango-sync.js", () => ({
  disconnectAllUserConnections: async () => undefined,
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => undefined }));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));

import { config } from "@synap-core/core";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { workspacesRouter } from "./workspaces.js";

const CP = "https://cp.example.test";
const OWNER = randomUUID();
/** Admin of spaces A and B, with no role on the pod. */
const SPACE_ADMIN = randomUUID();
const A = randomUUID();
const B = randomUUID();
const POD_ADMIN_WS = randomUUID();
const PROJECT = randomUUID();

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: A,
    workspaceRole: "editor",
    session: { id: "s" },
  } as never);

const seat = (ws: string, userId: string, role = "editor") =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
    [ws, userId, role]
  );

/** Somebody on the pod, seated in `spaces`, who joined by a pod invite. */
async function person(
  ...spaces: string[]
): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `${id}@example.test`;
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
    [id, email]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [id]
  );
  for (const ws of spaces) await seat(ws, id);
  return { id, email };
}

/** An invite waiting for `email`; answers its link's token. */
async function invited(
  email: string,
  to: { space: string } | "pod" | "project",
  role = "viewer"
): Promise<string> {
  const token = `tok-${randomUUID()}`;
  await q(
    `insert into invites (id, type, workspace_id, project_id, email, role, token, invited_by, expires_at)
     values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, now() + interval '7 days')`,
    [
      typeof to === "string" ? to : "workspace",
      typeof to === "string" ? null : to.space,
      to === "project" ? PROJECT : null,
      email,
      role,
      token,
      OWNER,
    ]
  );
  return token;
}

/** A pod invite that names its spaces, each to edit. */
async function invitedInto(email: string, ...spaces: string[]) {
  const token = await invited(email, "pod", "editor");
  await q(`update invites set spaces = $2::jsonb where token = $1`, [
    token,
    JSON.stringify(spaces.map((id) => ({ id, role: "editor" }))),
  ]);
  return token;
}

const waits = async (token: string) =>
  (await q(`select 1 from invites where token = $1`, [token])).length === 1;
const seatsOf = async (id: string) =>
  (
    await q<{ workspace_id: string }>(
      `select workspace_id from workspace_members where user_id = $1`,
      [id]
    )
  ).map((row) => row.workspace_id);
const removedFromPod = async (id: string) =>
  (
    await q<{ out: boolean }>(
      `select removed_at is not null as out from pod_members where user_id = $1`,
      [id]
    )
  ).map((row) => row.out);

/** The link opens nothing: no preview, no accept. */
async function linkIsDead(token: string, userId: string) {
  expect(await as(userId).previewInvite({ token })).toBeNull();
  await expect(as(userId).acceptInvite({ token })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
}

const cp = vi.fn();
/** The tokens the Control Plane was told are withdrawn. */
const toldCp = () =>
  cp.mock.calls
    .filter(([url]) => String(url).endsWith("/internal/invites/lifecycle"))
    .map(([, init]) => JSON.parse((init as { body: string }).body))
    .filter((body) => body.event === "revoked")
    .map((body) => body.inviteToken as string);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // Production's `pod_members_user_unique`: one row per person.
  await h.client!.exec(`create unique index on pod_members (user_id);`);
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl = CP;
  for (const id of [OWNER, SPACE_ADMIN])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1 || '@example.test', 'X', 'human')`,
      [id]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_WS, OWNER]
  );
  for (const [ws, name] of [
    [A, "A"],
    [B, "B"],
  ] as const)
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{"workspaceVisibility":"members_only"}'::jsonb)`,
      [ws, name, OWNER]
    );
  for (const ws of [POD_ADMIN_WS, A, B]) await seat(ws, OWNER, "owner");
  for (const ws of [A, B]) await seat(ws, SPACE_ADMIN, "admin");
}, 120_000);

beforeEach(() => {
  cp.mockReset();
  cp.mockImplementation(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", cp);
});

describe("removed from the pod", () => {
  it("every invite sent before is over: nobody is seated, and the removal stays", async () => {
    const { id, email } = await person(A);
    const tokens = [
      await invited(email, { space: B }),
      await invited(email.toUpperCase(), "pod"),
      await invited(email, "project"),
    ];
    await as(SPACE_ADMIN).removeFromPod({ userId: id });
    for (const token of tokens) await linkIsDead(token, id);
    expect(await seatsOf(id)).toEqual([]);
    expect(await removedFromPod(id)).toEqual([true]);
  });

  it("one sent afterwards lets them back in", async () => {
    const { id, email } = await person(A);
    await as(SPACE_ADMIN).removeFromPod({ userId: id });
    const token = await invited(email, "pod");
    await expect(as(id).acceptInvite({ token })).resolves.toMatchObject({
      status: "accepted",
      type: "pod",
    });
    expect(await removedFromPod(id)).toEqual([false]);
  });

  it("an address they were invited at before counts, unless it is somebody else's now", async () => {
    const { id } = await person(A);
    const other = await person(B);
    const before = `before-${id}@example.test`;
    for (const email of [before, other.email])
      await q(
        `insert into invite_acceptances (invite_id, user_id, invite_type, invited_email, invited_by, invite_expires_at)
         values (gen_random_uuid(), $1, 'pod', $2, $3, now())`,
        [id, email, OWNER]
      );
    const theirs = await invited(before, "pod");
    const others = await invited(other.email, "pod");
    await as(SPACE_ADMIN).removeFromPod({ userId: id });
    expect(await waits(theirs)).toBe(false);
    expect(await waits(others)).toBe(true);
  });

  it("an invite to own the pod is the owner's alone to end", async () => {
    const one = await person(A);
    const kept = await invited(one.email, "pod", "owner");
    await as(SPACE_ADMIN).removeFromPod({ userId: one.id });
    expect(await waits(kept)).toBe(true);

    const two = await person(A);
    const ended = await invited(two.email, "pod", "owner");
    await as(OWNER).removeFromPod({ userId: two.id });
    expect(await waits(ended)).toBe(false);
  });

  it("still in another space: only the invites to the spaces they left are over", async () => {
    const elsewhere = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Elsewhere', $2, '{}'::jsonb)`,
      [elsewhere, OWNER]
    );
    await seat(elsewhere, OWNER, "owner");
    const { id, email } = await person(A, elsewhere);
    const [toA, toB, toPod] = [
      await invited(email, { space: A }),
      await invited(email, { space: B }),
      await invited(email, "pod"),
    ];
    await as(SPACE_ADMIN).removeFromPod({ userId: id });
    expect(await seatsOf(id)).toEqual([elsewhere]);
    expect(await waits(toA)).toBe(false);
    expect(await waits(toB)).toBe(true);
    expect(await waits(toPod)).toBe(true);
  });
});

describe("a pod invite that names its spaces", () => {
  it("removed from the pod after accepting one: the other no longer opens", async () => {
    const { id, email } = await person();
    const [first, second] = [
      await invitedInto(email, A),
      await invitedInto(email, A, B),
    ];
    await as(id).acceptInvite({ token: first });
    expect(await seatsOf(id)).toEqual([A]);
    expect(await waits(second)).toBe(true);
    await as(SPACE_ADMIN).removeFromPod({ userId: id });
    await linkIsDead(second, id);
    expect(await seatsOf(id)).toEqual([]);
  });

  it("removed from one of its spaces: it gives the others, never that one again", async () => {
    const { id, email } = await person(A);
    const other = await person(A);
    const [theirs, onlyA, others] = [
      await invitedInto(email, A, B),
      await invitedInto(email, A),
      await invitedInto(other.email, A),
    ];
    await as(SPACE_ADMIN).removeMember({ workspaceId: A, userId: id });
    await as(id).acceptInvite({ token: theirs });
    expect(await seatsOf(id)).toEqual([B]);
    // Nothing left to give: accepting it seats them nowhere more.
    if (await waits(onlyA)) await as(id).acceptInvite({ token: onlyA });
    expect(await seatsOf(id)).toEqual([B]);
    const [kept] = await q<{ spaces: unknown; role: string }>(
      `select spaces, role from invites where token = $1`,
      [others]
    );
    expect(kept).toEqual({
      spaces: [{ id: A, role: "editor" }],
      role: "editor",
    });
  });

  it("whatever it held, it gives no more than before: one seat less, the others with their own right", async () => {
    const C = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'C', $2, '{}'::jsonb)`,
      [C, OWNER]
    );
    await seat(C, OWNER, "owner");
    type Listed = { id: string; role: string };
    const lists: Listed[][] = [
      [{ id: A, role: "editor" }],
      [
        { id: A, role: "viewer" },
        { id: B, role: "editor" },
        { id: C, role: "viewer" },
      ],
      [
        { id: B, role: "editor" },
        { id: C, role: "editor" },
      ],
    ];
    for (const role of ["viewer", "editor"])
      for (const list of lists) {
        const { id, email } = await person(A);
        const token = await invited(email, "pod", role);
        await q(`update invites set spaces = $2::jsonb where token = $1`, [
          token,
          JSON.stringify(list),
        ]);
        await as(SPACE_ADMIN).removeMember({ workspaceId: A, userId: id });
        const left = list.filter((listed) => listed.id !== A);
        const [now] = await q<{ spaces: Listed[]; role: string }>(
          `select spaces, role from invites where token = $1`,
          [token]
        );
        // A list that never named it is left alone, its role included.
        expect(now).toEqual({
          spaces: left,
          role: left.length === list.length ? role : "viewer",
        });
        await as(id).acceptInvite({ token });
        const seats = await q<{ id: string; role: string }>(
          `select workspace_id as id, role from workspace_members where user_id = $1`,
          [id]
        );
        expect(seats).toHaveLength(left.length);
        expect(seats).toEqual(expect.arrayContaining(left));
      }
  });
});

describe("removed from one space", () => {
  it("the invite to that space is over; the one to another works, and other people's stay", async () => {
    const { id, email } = await person(A);
    const other = await person(B);
    const [toA, toB, others] = [
      await invited(email, { space: A }, "editor"),
      await invited(email, { space: B }),
      await invited(other.email, { space: A }),
    ];
    await as(SPACE_ADMIN).removeMember({ workspaceId: A, userId: id });
    await linkIsDead(toA, id);
    expect(await waits(others)).toBe(true);
    await expect(as(id).acceptInvite({ token: toB })).resolves.toMatchObject({
      status: "accepted",
      workspaceId: B,
    });
    expect(await seatsOf(id)).toEqual([B]);
  });

  it("no longer a pod admin: an invite to the pod's admin space is over", async () => {
    const { id, email } = await person(A);
    await seat(POD_ADMIN_WS, id, "admin");
    const token = await invited(email, { space: POD_ADMIN_WS }, "admin");
    await as(OWNER).setPodAdmin({ userId: id, admin: false });
    await linkIsDead(token, id);
  });
});

describe("the Control Plane", () => {
  it("is told of the pod and space invites that ended, never of a project's", async () => {
    const { id, email } = await person(A);
    const told = [
      await invited(email, { space: A }),
      await invited(email, { space: B }),
      await invited(email, "pod"),
    ];
    await invited(email, "project");
    await as(SPACE_ADMIN).removeFromPod({ userId: id });
    await vi.waitFor(() => expect(toldCp()).toHaveLength(told.length));
    expect(toldCp().sort()).toEqual([...told].sort());
  });

  it("does not answer: the removal stands and the link is dead", async () => {
    cp.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    const { id, email } = await person(A);
    const token = await invited(email, "pod");
    await expect(
      as(SPACE_ADMIN).removeFromPod({ userId: id })
    ).resolves.toMatchObject({ status: "removed", errors: [] });
    await vi.waitFor(() => expect(toldCp()).toEqual([token]));
    await linkIsDead(token, id);
    expect(await removedFromPod(id)).toEqual([true]);
  });
});
