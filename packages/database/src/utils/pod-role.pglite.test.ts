/**
 * R3 W1, the dual-write: every writer of the `pod-admin` space's membership
 * also writes the pod role's record, `pod_members` (founder, 17 Dec 2026:
 * "the role record is pod_members"). Driven on PGlite through the real
 * writers:
 *   - `mirrorPodRoleFromSpace`: a no-op for any other space; a seat there
 *     sets the role (and revives a removed row); losing it leaves `member`;
 *   - `WorkspaceMemberRepository` add / updateRole / remove: the one member
 *     door under `setPodAdmin`, `addMember`, `updateMemberRole`,
 *     `removeMember`, invite accept and `removeFromPod`;
 *   - `seedAdminUser`: a fresh pod's owner, and an initial admin, hold a row
 *     (before W1 they held none: `podOwner()` found no owner);
 *   - `handOverPodOwnership`: both people move, even when the old owner had
 *     no row.
 *
 * NOT COVERED: `create-admin-user.ts` (it needs Kratos; it calls the same
 * `mirrorPodRoleFromSpace`); migration 0546 (`migrations-0546.pglite.test.ts`).
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";

const h = vi.hoisted(() => ({ db: null as unknown }));
// `seedAdminUser` writes through the package's own client.
vi.mock("../client-pg.js", () => ({
  get db() {
    return h.db;
  },
}));

const { mirrorPodRoleFromSpace, setPodRole } = await import("./pod-role.js");
const { WorkspaceMemberRepository } =
  await import("../repositories/workspace-member-repository.js");
const { seedAdminUser } = await import("../services/user-provisioning.js");
const { handOverPodOwnership } =
  await import("../services/pod-ownership-handover.js");

const client = new PGlite();
const db = drizzle(client, { schema });
h.db = db;
const conn = db as unknown as Parameters<typeof mirrorPodRoleFromSpace>[0];

/** Columns only, with the defaults the writers rely on. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type =
      /^(text|uuid|jsonb|boolean|integer|timestamp)/.exec(t)?.[0] ?? "text";
    const sqlType = type === "timestamp" ? "timestamptz" : type;
    const dflt =
      c.name === "id" && type === "uuid"
        ? " default gen_random_uuid()"
        : type === "timestamp" && c.hasDefault
          ? " default now()"
          : "";
    return `"${c.name}" ${sqlType}${dflt}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const POD_ADMIN = "33333333-3333-4333-8333-333333333333";
const STUDIO = "44444444-4444-4444-8444-444444444444";

const events = { append: async () => undefined };
const repo = () => new WorkspaceMemberRepository(db, events as never);

const q = async (sql: string, params: unknown[] = []) =>
  (await client.query<Record<string, unknown>>(sql, params)).rows;
const roleRow = async (userId: string) =>
  (
    await q(`select pod_role, removed_at from pod_members where user_id = $1`, [
      userId,
    ])
  )[0] ?? null;

beforeAll(async () => {
  for (const t of [
    schema.workspaces,
    schema.workspaceMembers,
    schema.podMembers,
    schema.podSettings,
    schema.users,
    schema.apiKeys,
    schema.automations,
    schema.federatedIdentityLinks,
    // The pod-reader gate of the hand-over's pod-visible read.
    schema.projectMembers,
  ])
    await client.exec(ddlFor(t as unknown as PgTable));
  await client.exec(`
    create unique index on pod_members (user_id);
    create unique index on workspace_members (workspace_id, user_id);
    create unique index on users (id);
  `);
}, 60_000);
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  await client.exec(`
    delete from workspace_members; delete from pod_members;
    delete from pod_settings; delete from workspaces; delete from users;
    delete from federated_identity_links;
  `);
});

async function seedSpaces() {
  await client.exec(`
    insert into workspaces (id, name, system_slug, owner_id, settings) values
      ('${POD_ADMIN}', 'Pod Admin', 'pod-admin', 'owner', '{}'),
      ('${STUDIO}', 'Studio', null, 'owner',
        '{"workspaceVisibility":"pod_visible"}');
  `);
}

describe("mirrorPodRoleFromSpace", () => {
  it("does nothing for a seat in any other space", async () => {
    await seedSpaces();
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, 'eve', 'owner')`,
      [STUDIO]
    );
    await expect(
      mirrorPodRoleFromSpace(conn, { workspaceId: STUDIO, userId: "eve" })
    ).resolves.toBeNull();
    expect(await roleRow("eve")).toBeNull();
  });

  it("sets the space's role, reviving a removed row, and leaves member when the seat goes", async () => {
    await seedSpaces();
    await q(
      `insert into pod_members (user_id, pod_role, removed_at) values ('ann', 'member', now())`
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, 'ann', 'admin')`,
      [POD_ADMIN]
    );
    await expect(
      mirrorPodRoleFromSpace(conn, { workspaceId: POD_ADMIN, userId: "ann" })
    ).resolves.toBe("admin");
    expect(await roleRow("ann")).toEqual({
      pod_role: "admin",
      removed_at: null,
    });

    await q(`delete from workspace_members where user_id = 'ann'`);
    await expect(
      mirrorPodRoleFromSpace(conn, { workspaceId: POD_ADMIN, userId: "ann" })
    ).resolves.toBeNull();
    expect(await roleRow("ann")).toEqual({
      pod_role: "member",
      removed_at: null,
    });
  });

  it("a non-admin role in the space is no pod role", async () => {
    await seedSpaces();
    await setPodRole(conn, { userId: "bo", role: "admin" });
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, 'bo', 'viewer')`,
      [POD_ADMIN]
    );
    await mirrorPodRoleFromSpace(conn, {
      workspaceId: POD_ADMIN,
      userId: "bo",
    });
    expect((await roleRow("bo"))?.pod_role).toBe("member");
  });
});

describe("the member door writes both stores (setPodAdmin, addMember, updateMemberRole, removeMember)", () => {
  it("add, promote and remove in the pod-admin space move the record", async () => {
    await seedSpaces();
    await repo().add(
      { workspaceId: POD_ADMIN, userId: "cy", role: "viewer" },
      "owner"
    );
    expect(await roleRow("cy")).toBeNull();

    await repo().updateRole(
      { workspaceId: POD_ADMIN, userId: "cy", newRole: "admin" as never },
      "owner"
    );
    expect((await roleRow("cy"))?.pod_role).toBe("admin");

    await repo().remove({ workspaceId: POD_ADMIN, userId: "cy" }, "owner");
    expect((await roleRow("cy"))?.pod_role).toBe("member");

    // `setPodAdmin` grants with `add` when the person held no seat.
    await repo().add(
      { workspaceId: POD_ADMIN, userId: "di", role: "admin" as never },
      "owner"
    );
    expect(await roleRow("di")).toEqual({
      pod_role: "admin",
      removed_at: null,
    });
  });

  it("a seat in an ordinary space writes no pod role", async () => {
    await seedSpaces();
    await repo().add(
      { workspaceId: STUDIO, userId: "ed", role: "owner" },
      "owner"
    );
    expect(await roleRow("ed")).toBeNull();
  });
});

describe("seedAdminUser", () => {
  it("a fresh pod's owner holds a live owner row, an initial admin an admin row", async () => {
    await seedAdminUser({ kratosIdentityId: "founder", email: "f@pod.test" });
    expect(await roleRow("founder")).toEqual({
      pod_role: "owner",
      removed_at: null,
    });

    await seedAdminUser({
      kratosIdentityId: "lab-admin",
      email: "lab@cp.test",
      initialPodAdmin: true,
      federatedIdentity: { issuerId: "cp", issuerSubject: "sub-lab" },
    });
    expect(await roleRow("lab-admin")).toEqual({
      pod_role: "admin",
      removed_at: null,
    });
    // Idempotent: a re-run changes nothing.
    await seedAdminUser({ kratosIdentityId: "founder", email: "f@pod.test" });
    expect(
      await q(`select user_id, pod_role from pod_members order by user_id`)
    ).toEqual([
      { user_id: "founder", pod_role: "owner" },
      { user_id: "lab-admin", pod_role: "admin" },
    ]);
  });
});

describe("handOverPodOwnership", () => {
  it("moves both rows, when the old owner held none", async () => {
    await seedSpaces();
    await client.exec(`
      insert into workspace_members (workspace_id, user_id, role) values
        ('${POD_ADMIN}', 'owner', 'owner');
    `);
    await handOverPodOwnership({ fromUserId: "owner", toUserId: "client" }, db);
    expect(
      await q(
        `select user_id, pod_role, removed_at from pod_members order by user_id`
      )
    ).toEqual([
      { user_id: "client", pod_role: "owner", removed_at: null },
      { user_id: "owner", pod_role: "admin", removed_at: null },
    ]);
  });
});
