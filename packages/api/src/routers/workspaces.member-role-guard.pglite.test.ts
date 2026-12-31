/**
 * Owner protection and the pod-invite gate in `workspaces/invites.ts`, driven
 * through the REAL router on PGlite with the REAL role reads:
 *
 *   - `updateMemberRole` / `removeMember` (A2): the governance gate asks only
 *     `write` of a person (`requiredPermissionFor` maps updateRole/remove to
 *     write), so before the door's own guard an EDITOR changed roles and an
 *     ADMIN demoted an owner. The door now requires a manager of the space
 *     whom the target does not outrank (`assertMayManageMember`), and never
 *     demotes or removes the last owner.
 *   - `addMember`: only an owner of the space seats another owner
 *     (`assertMayGiveOwnerSeat`).
 *   - `removeFromPod`: the same outrank rule per space (`mayActOnMember`), so
 *     a space admin no longer removes a co-owner of their space.
 *   - the space's NAMED owner (`workspaces.owner_id`): the name follows the
 *     owner's seat at a removal or a demotion, so it never lets a removed
 *     person back in (their devices end), and a removal that could hand it to
 *     no one is refused.
 *   - pod invites (M3): listing, revoking, regenerating and `listAllInvites`
 *     ask what `createInvite` asks, a POD owner or admin (`isPodAdmin`), not
 *     "owns some space".
 *
 * Stubbed: the governance gate (`checkPermissionOrPropose`) answers GRANTED,
 * which is what it answers a person holding `write` (editor and up); what is
 * under test is the door's own guard AFTER that gate. Also stubbed, as in
 * `workspaces.pod-invite-and-removal.pglite.test.ts`: Kratos, the connection
 * teardown, the audit write, `fetch` (CP notices) and the event store (the
 * stub still parses each event with the real `SynapEventSchema`).
 *
 * Rows are read back after every refused call, so a refusal that still wrote
 * fails. NOT COVERED: the proposal replay (it calls the same door with the
 * approver as actor; `membership-capability-approval-doors.test.ts`).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
  };
});
vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kratosAdmin: {
    deleteIdentity: vi.fn(async () => undefined),
    deleteIdentitySessions: vi.fn(async () => undefined),
  },
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../services/capabilities/capability-nango-sync.js", () => ({
  disconnectAllUserConnections: async () => undefined,
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => undefined }));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { hasActivePodAccess, readPodUserAccess } from "@synap/database";
import {
  PERSON_DEVICE_TOKEN_PREFIX,
  hashPersonDeviceToken,
  resolvePersonDeviceSession,
} from "@synap/database/person-devices";
import { workspacesRouter } from "./workspaces.js";

const POD_ADMIN_WS = randomUUID();
const POD_OWNER = randomUUID();
/** Admin of the pod-admin space; owns no space at all. */
const POD_ADMIN = randomUUID();
/** Owns an ordinary space of their own; no pod role. */
const PLAIN_OWNER = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" ||
      c.name === "updated_at" ||
      c.name === "joined_at" ||
      c.name === "timestamp"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: POD_ADMIN_WS,
    workspaceRole: "editor",
    session: { id: "s" },
  } as never);

async function person(id: string) {
  await q(
    `insert into users (id, email, name, user_type)
     values ($1, $1 || '@x', $1, 'human') on conflict (id) do nothing`,
    [id]
  );
}

/** A fresh ordinary space with exactly these members. */
async function space(members: Array<[string, string]>): Promise<string> {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [ws, members[0]![0]]
  );
  for (const [userId, role] of members) {
    await person(userId);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, $3)`,
      [ws, userId, role]
    );
  }
  return ws;
}

const roleOf = async (ws: string, userId: string) =>
  (
    await q<{ role: string }>(
      `select role from workspace_members where workspace_id = $1 and user_id = $2`,
      [ws, userId]
    )
  )[0]?.role;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await h.client!.exec(`create unique index on pod_members (user_id);`);
  for (const id of [POD_OWNER, POD_ADMIN, PLAIN_OWNER]) await person(id);
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings)
     values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_WS, POD_OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $1, $3, 'admin')`,
    [POD_ADMIN_WS, POD_OWNER, POD_ADMIN]
  );
  await space([[PLAIN_OWNER, "owner"]]);
}, 120_000);

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

describe("addMember: the owner's seat", () => {
  it.each(["admin", "editor"])(
    "an %s of the space cannot add somebody as its owner",
    async (role) => {
      const [o, m, added] = [randomUUID(), randomUUID(), randomUUID()];
      const ws = await space([
        [o, "owner"],
        [m, role],
      ]);
      await person(added);
      await expect(
        as(m).addMember({ workspaceId: ws, userId: added, role: "owner" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await roleOf(ws, added)).toBeUndefined();
    }
  );

  it("CONTROL: an owner adds another owner; an admin adds an editor", async () => {
    const [o, a, o2, e] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const ws = await space([
      [o, "owner"],
      [a, "admin"],
    ]);
    await person(o2);
    await person(e);
    await as(o).addMember({ workspaceId: ws, userId: o2, role: "owner" });
    expect(await roleOf(ws, o2)).toBe("owner");
    await as(a).addMember({ workspaceId: ws, userId: e, role: "editor" });
    expect(await roleOf(ws, e)).toBe("editor");
  });
});

describe("updateMemberRole: owner protection (A2)", () => {
  it("an editor changes nobody's role", async () => {
    const [o, e, v] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await space([
      [o, "owner"],
      [e, "editor"],
      [v, "viewer"],
    ]);
    await expect(
      as(e).updateMemberRole({ workspaceId: ws, userId: v, role: "editor" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleOf(ws, v)).toBe("viewer");
  });

  it("an admin never demotes an owner, even one who is not the last", async () => {
    const [o1, o2, a] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await space([
      [o1, "owner"],
      [o2, "owner"],
      [a, "admin"],
    ]);
    await expect(
      as(a).updateMemberRole({ workspaceId: ws, userId: o1, role: "viewer" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleOf(ws, o1)).toBe("owner");
  });

  it("a pod admin never demotes the pod owner", async () => {
    await expect(
      as(POD_ADMIN).updateMemberRole({
        workspaceId: POD_ADMIN_WS,
        userId: POD_OWNER,
        role: "viewer",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleOf(POD_ADMIN_WS, POD_OWNER)).toBe("owner");
  });

  it("the last owner is never demoted, even by themselves", async () => {
    const [o, e] = [randomUUID(), randomUUID()];
    const ws = await space([
      [o, "owner"],
      [e, "editor"],
    ]);
    await expect(
      as(o).updateMemberRole({ workspaceId: ws, userId: o, role: "admin" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await roleOf(ws, o)).toBe("owner");
  });

  it("CONTROL: an admin changes an editor; an owner demotes a co-owner", async () => {
    const [o1, o2, a, e] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const ws = await space([
      [o1, "owner"],
      [o2, "owner"],
      [a, "admin"],
      [e, "editor"],
    ]);
    await expect(
      as(a).updateMemberRole({ workspaceId: ws, userId: e, role: "viewer" })
    ).resolves.toMatchObject({ status: "updated" });
    expect(await roleOf(ws, e)).toBe("viewer");
    await expect(
      as(o1).updateMemberRole({ workspaceId: ws, userId: o2, role: "admin" })
    ).resolves.toMatchObject({ status: "updated" });
    expect(await roleOf(ws, o2)).toBe("admin");
  });
});

describe("removeMember: owner protection (A2)", () => {
  it("an editor removes nobody", async () => {
    const [o, e, v] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await space([
      [o, "owner"],
      [e, "editor"],
      [v, "viewer"],
    ]);
    await expect(
      as(e).removeMember({ workspaceId: ws, userId: v })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleOf(ws, v)).toBe("viewer");
  });

  it("an admin never removes an owner, even one who is not the last", async () => {
    const [o1, o2, a] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await space([
      [o1, "owner"],
      [o2, "owner"],
      [a, "admin"],
    ]);
    await expect(
      as(a).removeMember({ workspaceId: ws, userId: o2 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleOf(ws, o2)).toBe("owner");
  });

  it("the last owner is never removed, even by themselves", async () => {
    const [o, e] = [randomUUID(), randomUUID()];
    const ws = await space([
      [o, "owner"],
      [e, "editor"],
    ]);
    await expect(
      as(o).removeMember({ workspaceId: ws, userId: o })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await roleOf(ws, o)).toBe("owner");
  });

  it("CONTROL: an admin removes an editor", async () => {
    const [o, a, e] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await space([
      [o, "owner"],
      [a, "admin"],
      [e, "editor"],
    ]);
    await expect(
      as(a).removeMember({ workspaceId: ws, userId: e })
    ).resolves.toMatchObject({ status: "removed" });
    expect(await roleOf(ws, e)).toBeUndefined();
  });
});

describe("removeFromPod: the same outrank rule per space", () => {
  it("a space admin does not remove a co-owner of their space", async () => {
    const [o1, o2, a] = [randomUUID(), randomUUID(), randomUUID()];
    const ws = await space([
      [o1, "owner"],
      [o2, "owner"],
      [a, "admin"],
    ]);
    await expect(as(a).removeFromPod({ userId: o2 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await roleOf(ws, o2)).toBe("owner");
  });
});

describe("a space's named owner (`owner_id`) who is taken out of it", () => {
  /** A space naming `named` its owner, with these seats. */
  async function spaceNaming(
    named: string,
    seats: Array<[string, string]>,
    archived = false
  ): Promise<string> {
    const ws = await space(seats);
    await q(
      `update workspaces set owner_id = $2, archived_at = ${archived ? "now()" : "null"} where id = $1`,
      [ws, named]
    );
    return ws;
  }
  async function someone(): Promise<string> {
    const id = randomUUID();
    await person(id);
    return id;
  }
  const holdsAccess = async (id: string) =>
    hasActivePodAccess(await readPodUserAccess(id, h.db as never));
  const namedOwnerOf = async (ws: string) =>
    (
      await q<{ owner_id: string }>(
        `select owner_id from workspaces where id = $1`,
        [ws]
      )
    )[0]!.owner_id;
  /** A signed-in device, its access token, and what the pod answers to it. */
  async function device(userId: string) {
    const id = randomUUID();
    const raw = `${PERSON_DEVICE_TOKEN_PREFIX}${randomUUID()}`;
    await q(
      `insert into person_devices (id, user_id, client_id, expires_at) values ($1, $2, 'synap-desktop', now() + interval '180 days')`,
      [id, userId]
    );
    await q(
      `insert into person_device_tokens (token_hash, device_id, expires_at) values ($1, $2, now() + interval '1 hour')`,
      [hashPersonDeviceToken(raw), id]
    );
    return {
      works: async () => (await resolvePersonDeviceSession(h.db, raw)) !== null,
      ended: async () =>
        (
          await q<{ revoked_at: string | null }>(
            `select revoked_at from person_devices where id = $1`,
            [id]
          )
        )[0]!.revoked_at !== null,
    };
  }

  it("two owners, the named one is removed from the pod: devices ended, no way back in, the space names the owner who stays", async () => {
    const [named, stays] = [await someone(), await someone()];
    const ws = await spaceNaming(named, [
      [named, "owner"],
      [stays, "owner"],
    ]);
    // Spaces that name them without a seat: one live, one archived.
    const unseated = await spaceNaming(named, [[stays, "owner"]]);
    const archived = await spaceNaming(named, [[stays, "owner"]], true);
    const d = await device(named);
    expect(await d.works()).toBe(true);

    await as(stays).removeFromPod({ userId: named });

    expect(await d.ended()).toBe(true);
    expect(await d.works()).toBe(false);
    for (const id of [ws, unseated, archived])
      expect(await namedOwnerOf(id)).toBe(stays);
    expect(await holdsAccess(named)).toBe(false);
    expect(await holdsAccess(stays)).toBe(true);
    // Restoring the archived space brings nobody back.
    await q(`update workspaces set archived_at = null where id = $1`, [
      archived,
    ]);
    expect(await holdsAccess(named)).toBe(false);
  });

  it("removed from that one space only: the name goes with the seat, and so does the access it gave", async () => {
    const [named, stays] = [await someone(), await someone()];
    const ws = await spaceNaming(named, [
      [named, "owner"],
      [stays, "owner"],
    ]);
    const d = await device(named);
    await as(stays).removeMember({ workspaceId: ws, userId: named });
    expect(await namedOwnerOf(ws)).toBe(stays);
    expect(await holdsAccess(named)).toBe(false);
    expect(await d.works()).toBe(false);
  });

  it("demoted by a co-owner: they keep their seat, and are no longer the named owner", async () => {
    const [named, stays] = [await someone(), await someone()];
    const ws = await spaceNaming(named, [
      [named, "owner"],
      [stays, "owner"],
    ]);
    await as(stays).updateMemberRole({
      workspaceId: ws,
      userId: named,
      role: "viewer",
    });
    expect(await namedOwnerOf(ws)).toBe(stays);
    expect(await holdsAccess(named)).toBe(true);
  });

  it("no other owner to take the space: the removal is refused and nothing changes, whatever seat they hold", async () => {
    for (const seat of ["owner", "editor"]) {
      const [named, admin] = [await someone(), await someone()];
      const ws = await spaceNaming(named, [
        [named, seat],
        // Ranks at least as high as the target, and is no owner.
        [admin, "admin"],
      ]);
      const refusal =
        seat === "owner" ? { code: "FORBIDDEN" } : { code: "BAD_REQUEST" };
      const d = await device(named);
      await expect(
        as(admin).removeFromPod({ userId: named })
      ).rejects.toMatchObject(refusal);
      await expect(
        as(admin).removeMember({ workspaceId: ws, userId: named })
      ).rejects.toMatchObject(refusal);
      expect(await namedOwnerOf(ws)).toBe(named);
      expect(await holdsAccess(named)).toBe(true);
      expect(await d.works()).toBe(true);
    }
  });
});

describe("pod invites are a pod owner's or admin's (M3)", () => {
  async function podInvite(): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
       values ($1, 'pod', null, $2, 'viewer', $3, $4, now() + interval '7 days')`,
      [id, `${id}@example.test`, `tok-${id}`, POD_OWNER]
    );
    return id;
  }
  const inviteExists = async (id: string) =>
    (await q(`select 1 from invites where id = $1`, [id])).length === 1;

  it("listInvites type pod: refused to a space owner, served to a pod admin who owns no space", async () => {
    const id = await podInvite();
    await expect(
      as(PLAIN_OWNER).listInvites({ type: "pod" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const listed = await as(POD_ADMIN).listInvites({ type: "pod" });
    expect(listed.map((i) => i.id)).toContain(id);
  });

  it("revokeInvite on a pod invite: refused to a space owner, done by a pod admin", async () => {
    const id = await podInvite();
    await expect(as(PLAIN_OWNER).revokeInvite({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await inviteExists(id)).toBe(true);
    await expect(as(POD_ADMIN).revokeInvite({ id })).resolves.toEqual({
      success: true,
    });
    expect(await inviteExists(id)).toBe(false);
  });

  it("regenerateInvite on a pod invite: refused to a space owner, done by a pod admin", async () => {
    const id = await podInvite();
    const digest = async () =>
      (
        await q<{ token_digest: string | null }>(
          `select token_digest from invites where id = $1`,
          [id]
        )
      )[0]?.token_digest;
    const before = await digest();
    await expect(
      as(PLAIN_OWNER).regenerateInvite({ id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await digest()).toBe(before);
    await as(POD_ADMIN).regenerateInvite({ id });
    expect(await digest()).not.toBe(before);
  });

  it("listAllInvites carries pod invites for a pod admin, never for a space owner", async () => {
    const id = await podInvite();
    const ids = async (userId: string) =>
      (await as(userId).listAllInvites()).map((i) => i.id);
    expect(await ids(PLAIN_OWNER)).not.toContain(id);
    expect(await ids(POD_ADMIN)).toContain(id);
  });
});
