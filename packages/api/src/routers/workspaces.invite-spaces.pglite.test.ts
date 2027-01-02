/**
 * One pod invitation that NAMES its spaces (`invites.spaces`, 0615), driven
 * through the REAL router on PGlite: what the form may offer
 * (`podInviteSpaces`), what `createInvite` refuses, and the exact seats the
 * accept makes, at the moment it is accepted.
 *
 * Stubbed as in `workspaces.pod-invite-and-removal.pglite.test.ts`: Kratos, the
 * connection teardown, the audit write, the event store; `fetch` stands for the
 * Control Plane. Not covered: the Control Plane's answer to what it is sent.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  deleteIdentity: null as null | ((...args: unknown[]) => Promise<void>),
  deleteIdentitySessions: null as
    null | ((...args: unknown[]) => Promise<void>),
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
vi.mock("@synap/auth", async (importOriginal) => {
  const deleteIdentity = vi.fn(async () => undefined);
  const deleteIdentitySessions = vi.fn(async () => undefined);
  h.deleteIdentity = deleteIdentity;
  h.deleteIdentitySessions = deleteIdentitySessions;
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    kratosAdmin: { deleteIdentity, deleteIdentitySessions },
  };
});
vi.mock("../services/capabilities/capability-nango-sync.js", () => ({
  disconnectAllUserConnections: async () => undefined,
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => undefined }));

import * as schema from "@synap/database/schema";
import { config } from "@synap-core/core";
import { podVisibleWorkspaceWhere } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { workspacesRouter } from "./workspaces.js";

const OWNER = "pod-owner";
const ADMIN = "pod-admin-2"; // a pod admin; runs "Clients", not "Money"
const MEMBER = "space-owner"; // owns "Private", no pod role
const [SITES, MEETINGS, CLIENTS, MONEY, PRIVATE, OLD, SYSTEM, POD_ADMIN] =
  Array.from({ length: 8 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: SITES,
    workspaceRole: "editor",
    session: { id: "s" },
  } as never);

const seat = (space: string, userId: string, role: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, $3)`,
    [space, userId, role]
  );
const seatsOf = async (id: string) =>
  Object.fromEntries(
    (
      await q<{ name: string; role: string }>(
        `select w.name, m.role from workspace_members m join workspaces w on w.id = m.workspace_id
         where m.user_id = $1 order by w.name`,
        [id]
      )
    ).map((s) => [s.name, s.role])
  );
const settingsOf = async (id: string) =>
  (
    await q<{ settings: unknown }>(
      `select settings from workspaces where id = $1`,
      [id]
    )
  )[0]!.settings;

async function person(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1, $1 || '@example.test', $1, 'human')`,
    [id]
  );
  return id;
}

type Seat = { id: string; role: "editor" | "viewer" };
const invite = (id: string, spaces: Seat[], by = OWNER) =>
  as(by).createInvite({
    type: "pod",
    email: `${id}@example.test`,
    spaces,
  });
const accept = (id: string, token: string) => as(id).acceptInvite({ token });
const pendingFor = async (id: string) =>
  (
    await q<{ id: string }>(`select id from invites where email = $1`, [
      `${id}@example.test`,
    ])
  ).map((r) => r.id);

const cp: Array<{ path: string; body: Record<string, unknown> }> = [];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`create unique index on pod_members (user_id);`);
  for (const [id, name] of [
    [OWNER, "Olivia"],
    [ADMIN, "Adam"],
    [MEMBER, "Mia"],
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1 || '@x', $2, 'human')`,
      [id, name]
    );
  const open = '{"workspaceVisibility":"pod_visible"}';
  for (const [id, name, settings, slug, archived] of [
    [SITES, "Sites", open, null, false],
    [MEETINGS, "Meetings", open, null, false],
    [CLIENTS, "Clients", '{"workspaceVisibility":"members"}', null, false],
    [MONEY, "Money", "{}", null, false],
    [PRIVATE, "Private", '{"workspaceVisibility":"private"}', null, false],
    [OLD, "Old", open, null, true],
    [SYSTEM, "System", open, "agents", false],
    [POD_ADMIN, "Pod admin", open, "pod-admin", false],
  ] as const)
    await q(
      `insert into workspaces (id, name, description, owner_id, settings, system_slug, archived_at)
       values ($1, $2, $3, $4, $5::jsonb, $6, ${archived ? "now()" : "null"})`,
      [id, name, `About ${name}`, OWNER, settings, slug]
    );
  for (const space of [SITES, MEETINGS, CLIENTS, MONEY, OLD, SYSTEM, POD_ADMIN])
    await seat(space, OWNER, "owner");
  await seat(POD_ADMIN, ADMIN, "admin");
  await seat(CLIENTS, ADMIN, "admin");
  await seat(MONEY, ADMIN, "viewer");
  await seat(PRIVATE, MEMBER, "owner");
}, 120_000);

beforeEach(() => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
    "https://cp.test";
  cp.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      cp.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
      return new Response('{"sent":true}', { status: 200 });
    })
  );
});

describe("the spaces the form offers", () => {
  it("the pod's owner: every space they run and the open ones, never a system, archived or private one", async () => {
    expect(await as(OWNER).podInviteSpaces()).toEqual([
      {
        id: CLIENTS,
        name: "Clients",
        description: "About Clients",
        openToPod: false,
      },
      {
        id: MEETINGS,
        name: "Meetings",
        description: "About Meetings",
        openToPod: true,
      },
      {
        id: MONEY,
        name: "Money",
        description: "About Money",
        openToPod: false,
      },
      {
        id: SITES,
        name: "Sites",
        description: "About Sites",
        openToPod: true,
      },
    ]);
  });

  it("another pod admin: the open ones and the closed ones they run, not the one they only read", async () => {
    expect((await as(ADMIN).podInviteSpaces()).map((s) => s.name)).toEqual([
      "Clients",
      "Meetings",
      "Sites",
    ]);
  });

  it("a space's owner who is not a pod admin is refused", async () => {
    await expect(as(MEMBER).podInviteSpaces()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("sending it", () => {
  it.each([
    ["a space they only read", ADMIN, () => MONEY],
    ["somebody's private space", OWNER, () => PRIVATE],
    ["an archived space", OWNER, () => OLD],
    ["a system space", OWNER, () => SYSTEM],
    ["the pod admin space", OWNER, () => POD_ADMIN],
    ["a space that is not there", OWNER, () => randomUUID()],
  ])("%s among the spaces: refused, nothing kept", async (_n, by, space) => {
    const id = await person();
    await expect(
      invite(
        id,
        [
          { id: SITES, role: "editor" },
          { id: space(), role: "viewer" },
        ],
        by
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await pendingFor(id)).toEqual([]);
    expect(cp).toEqual([]);
  });

  it("a space's owner who is not a pod admin sends no pod invitation, even into that space", async () => {
    await expect(
      invite(await person(), [{ id: PRIVATE, role: "editor" }], MEMBER)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a space named twice, or a right above editor, is not an invitation", async () => {
    const id = await person();
    await expect(
      invite(id, [
        { id: SITES, role: "editor" },
        { id: SITES, role: "viewer" },
      ])
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      invite(id, [{ id: SITES, role: "admin" as never }])
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  const roleKept = async (id: string) =>
    (
      await q<{ role: string }>(`select role from invites where email = $1`, [
        `${id}@example.test`,
      ])
    )[0]!.role;

  it("its one role is editor only when every open space is listed as editor", async () => {
    const all = await person();
    await invite(all, [
      { id: SITES, role: "editor" },
      { id: MEETINGS, role: "editor" },
      { id: MONEY, role: "viewer" },
    ]);
    expect(await roleKept(all)).toBe("editor");
    const leftOut = await person();
    await invite(leftOut, [{ id: SITES, role: "editor" }]);
    expect(await roleKept(leftOut)).toBe("viewer");
    const viewing = await person();
    await invite(viewing, [
      { id: SITES, role: "editor" },
      { id: MEETINGS, role: "viewer" },
    ]);
    expect(await roleKept(viewing)).toBe("viewer");
  });

  it("the Control Plane hears one plain pod invitation, with the lower right", async () => {
    const id = await person();
    const { token } = await invite(id, [
      { id: SITES, role: "editor" },
      { id: MONEY, role: "viewer" },
    ]);
    await vi.waitFor(() =>
      expect(cp.map((c) => c.path).sort()).toEqual([
        "/internal/invite-email",
        "/internal/invites/sync",
      ])
    );
    const sync = cp.find((c) => c.path === "/internal/invites/sync")!.body;
    expect(sync).toMatchObject({
      type: "pod",
      role: "viewer",
      inviteToken: token,
      workspaceId: null,
      workspaceName: null,
    });
    expect(sync).not.toHaveProperty("spaces");
  });
});

describe("a new link for it", () => {
  const rowOf = async (inviteId: string) =>
    (await q(`select * from invites where id = $1`, [inviteId]))[0];

  it("a pod admin who may not give one of its spaces gets none; the inviter does", async () => {
    const sent = await invite(await person(), [{ id: MONEY, role: "viewer" }]);
    const before = await rowOf(sent.id);
    await expect(
      as(ADMIN).regenerateInvite({ id: sent.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await rowOf(sent.id)).toEqual(before);
    await expect(
      as(OWNER).regenerateInvite({ id: sent.id })
    ).resolves.toMatchObject({ token: expect.any(String) });
  });

  it("an invitation with no list is renewed by any pod admin", async () => {
    const id = await person();
    const sent = await as(OWNER).createInvite({
      type: "pod",
      email: `${id}@example.test`,
    });
    await expect(
      as(ADMIN).regenerateInvite({ id: sent.id })
    ).resolves.toMatchObject({ token: expect.any(String) });
  });

  it("a space archived since does not stop it", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Gone', $2, '{}'::jsonb)`,
      [space, OWNER]
    );
    await seat(space, OWNER, "owner");
    const sent = await invite(await person(), [{ id: space, role: "editor" }]);
    await q(`update workspaces set archived_at = now() where id = $1`, [space]);
    await expect(
      as(OWNER).regenerateInvite({ id: sent.id })
    ).resolves.toMatchObject({ token: expect.any(String) });
  });
});

describe("accepting it", () => {
  it("seats the person in exactly the ticked spaces, each with its right", async () => {
    const id = await person();
    const before = await settingsOf(MONEY);
    const { token } = await invite(id, [
      { id: SITES, role: "viewer" },
      { id: MONEY, role: "editor" },
    ]);
    expect(await as(id).previewInvite({ token })).toMatchObject({
      type: "pod",
      spaceNames: ["Money", "Sites"],
      spaces: [
        { name: "Money", role: "editor" },
        { name: "Sites", role: "viewer" },
      ],
    });
    expect(await accept(id, token)).toMatchObject({
      type: "pod",
      workspacesJoined: 2,
      spaces: [
        { id: MONEY, name: "Money", role: "editor" },
        { id: SITES, name: "Sites", role: "viewer" },
      ],
    });
    // Neither the open space left out, nor the closed one.
    expect(await seatsOf(id)).toEqual({ Money: "editor", Sites: "viewer" });
    expect(
      await q(`select pod_role from pod_members where user_id = $1`, [id])
    ).toEqual([{ pod_role: "member" }]);
    // The space is no more open than it was.
    expect(await settingsOf(MONEY)).toEqual(before);
  });

  it("no space ticked: in the pod, seated nowhere", async () => {
    const id = await person();
    const { token } = await invite(id, []);
    expect(await accept(id, token)).toMatchObject({
      workspacesJoined: 0,
      spaces: [],
    });
    expect(await seatsOf(id)).toEqual({});
  });

  it("an open space left out: no seat, and it is still read as every member reads it", async () => {
    const id = await person();
    await accept(id, (await invite(id, [{ id: MONEY, role: "viewer" }])).token);
    expect(await seatsOf(id)).toEqual({ Money: "viewer" });
    const readable = await (
      h.db as {
        select: (c: unknown) => {
          from: (t: unknown) => {
            where: (w: unknown) => Promise<Array<{ name: string }>>;
          };
        };
      }
    )
      .select({ name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(podVisibleWorkspaceWhere(id));
    const names = readable.map((s) => s.name);
    expect(names).toContain("Sites");
    expect(names).not.toContain("Clients");
  });

  it("a space archived, a space deleted, a right the inviter lost: each skipped, the join stands", async () => {
    const id = await person();
    const [archived, deleted] = [randomUUID(), randomUUID()];
    for (const [space, name] of [
      [archived, "Soon archived"],
      [deleted, "Soon deleted"],
    ] as const) {
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
        [space, name, ADMIN]
      );
      await seat(space, ADMIN, "owner");
    }
    const { token } = await invite(
      id,
      [
        { id: SITES, role: "editor" },
        { id: CLIENTS, role: "editor" },
        { id: archived, role: "editor" },
        { id: deleted, role: "editor" },
      ],
      ADMIN
    );
    await q(`update workspaces set archived_at = now() where id = $1`, [
      archived,
    ]);
    await q(`delete from workspace_members where workspace_id = $1`, [deleted]);
    await q(`delete from workspaces where id = $1`, [deleted]);
    await q(
      `update workspace_members set role = 'editor' where workspace_id = $1 and user_id = $2`,
      [CLIENTS, ADMIN]
    );
    try {
      expect(await as(id).previewInvite({ token })).toMatchObject({
        spaceNames: ["Sites"],
      });
      expect(await accept(id, token)).toMatchObject({
        status: "accepted",
        workspacesJoined: 1,
        spaces: [{ name: "Sites" }],
      });
      expect(await seatsOf(id)).toEqual({ Sites: "editor" });
    } finally {
      await q(
        `update workspace_members set role = 'admin' where workspace_id = $1 and user_id = $2`,
        [CLIENTS, ADMIN]
      );
    }
  });

  describe("the inviter, by the time it is accepted", () => {
    /** A pod admin who also runs a closed space of their own. */
    async function inviter() {
      const by = await person();
      const own = randomUUID();
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1, 'Their own', $2, '{}'::jsonb)`,
        [own, by]
      );
      await seat(own, by, "owner");
      await seat(POD_ADMIN, by, "admin");
      return { by, own };
    }

    it("is no longer a pod admin: the open space is not theirs to give, the one they run still is", async () => {
      const { by, own } = await inviter();
      const id = await person();
      const { token } = await invite(
        id,
        [
          { id: SITES, role: "editor" },
          { id: own, role: "viewer" },
        ],
        by
      );
      await q(
        `delete from workspace_members where workspace_id = $1 and user_id = $2`,
        [POD_ADMIN, by]
      );
      expect(await as(id).previewInvite({ token })).toMatchObject({
        spaceNames: ["Their own"],
      });
      await accept(id, token);
      expect(await seatsOf(id)).toEqual({ "Their own": "viewer" });
    });

    it("holds no seat any more: the invitation gives no space", async () => {
      const { by, own } = await inviter();
      const id = await person();
      const { token } = await invite(
        id,
        [
          { id: SITES, role: "editor" },
          { id: own, role: "editor" },
        ],
        by
      );
      await q(`delete from workspace_members where user_id = $1`, [by]);
      expect(await as(id).previewInvite({ token })).toMatchObject({
        spaceNames: [],
      });
      expect(await accept(id, token)).toMatchObject({
        workspacesJoined: 0,
        spaces: [],
      });
      expect(await seatsOf(id)).toEqual({});
    });
  });

  it("a space closed to the pod since: given only by somebody who runs it", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings)
       values ($1, 'Closing', $2, '{"workspaceVisibility":"pod_visible"}'::jsonb)`,
      [space, OWNER]
    );
    await seat(space, OWNER, "owner");
    try {
      const [fromAdmin, fromOwner] = [await person(), await person()];
      const list: Seat[] = [{ id: space, role: "editor" }];
      const byAdmin = await invite(fromAdmin, list, ADMIN);
      const byOwner = await invite(fromOwner, list, OWNER);
      await q(
        `update workspaces set settings = '{"workspaceVisibility":"members"}'::jsonb where id = $1`,
        [space]
      );
      await accept(fromAdmin, byAdmin.token);
      expect(await seatsOf(fromAdmin)).toEqual({});
      await accept(fromOwner, byOwner.token);
      expect(await seatsOf(fromOwner)).toEqual({ Closing: "editor" });
    } finally {
      // The open spaces are counted by the cases after this one.
      await q(`update workspaces set archived_at = now() where id = $1`, [
        space,
      ]);
    }
  });

  it("a seat already held is kept, never lowered nor raised", async () => {
    const id = await person();
    await seat(MONEY, id, "admin");
    await seat(CLIENTS, id, "viewer");
    const { token } = await invite(id, [
      { id: MONEY, role: "viewer" },
      { id: CLIENTS, role: "editor" },
      { id: SITES, role: "editor" },
    ]);
    expect(await accept(id, token)).toMatchObject({
      workspacesJoined: 1,
      spaces: [
        { name: "Clients", role: "viewer" },
        { name: "Money", role: "admin" },
        { name: "Sites", role: "editor" },
      ],
    });
    expect(await seatsOf(id)).toEqual({
      Clients: "viewer",
      Money: "admin",
      Sites: "editor",
    });
  });

  it("two links of the same invitation give the same spaces, once", async () => {
    const id = await person();
    const first = await invite(id, [{ id: MONEY, role: "viewer" }]);
    const second = await as(OWNER).regenerateInvite({ id: first.id });
    for (const { token } of [first, second])
      expect(await as(id).previewInvite({ token })).toMatchObject({
        spaceNames: ["Money"],
      });
    await accept(id, second.token);
    expect(await seatsOf(id)).toEqual({ Money: "viewer" });
    await expect(accept(id, first.token)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("another invitation of theirs ends only when it gives nothing more", async () => {
    const id = await person();
    const taken = await invite(id, [
      { id: SITES, role: "editor" },
      { id: CLIENTS, role: "editor" },
    ]);
    await invite(id, [{ id: CLIENTS, role: "viewer" }]);
    const more = await invite(id, [{ id: MONEY, role: "viewer" }]);
    await accept(id, taken.token);
    expect(await pendingFor(id)).toEqual([more.id]);
    await accept(id, more.token);
    expect(await seatsOf(id)).toEqual({
      Clients: "editor",
      Money: "viewer",
      Sites: "editor",
    });
  });

  describe("beside an invitation with no list", () => {
    const plain = (id: string) =>
      as(OWNER).createInvite({ type: "pod", email: `${id}@example.test` });

    it("a named list that leaves out an open space keeps it waiting; one that gives them all ends it", async () => {
      const some = await person();
      const waiting = await plain(some);
      await accept(
        some,
        (await invite(some, [{ id: SITES, role: "editor" }])).token
      );
      expect(await pendingFor(some)).toEqual([waiting.id]);

      const all = await person();
      await plain(all);
      await accept(
        all,
        (
          await invite(all, [
            { id: SITES, role: "viewer" },
            { id: MEETINGS, role: "viewer" },
          ])
        ).token
      );
      expect(await pendingFor(all)).toEqual([]);
    });

    it("accepting the plain one ends a list of open spaces, never one that gives a closed space", async () => {
      const id = await person();
      await invite(id, [{ id: SITES, role: "viewer" }]);
      const closed = await invite(id, [{ id: MONEY, role: "viewer" }]);
      await accept(id, (await plain(id)).token);
      expect(await pendingFor(id)).toEqual([closed.id]);
    });
  });

  it("an invitation with no list keeps its meaning: the open spaces, with its role", async () => {
    const id = await person();
    const token = `old-${id}`;
    await q(
      `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
       values (gen_random_uuid(), 'pod', null, $1, 'admin', $2, 'somebody-gone', now() + interval '7 days')`,
      [`${id}@example.test`, token]
    );
    expect(await as(id).previewInvite({ token })).toMatchObject({
      spaceNames: ["Meetings", "Sites"],
    });
    await accept(id, token);
    expect(await seatsOf(id)).toEqual({ Meetings: "admin", Sites: "admin" });
  });
});
