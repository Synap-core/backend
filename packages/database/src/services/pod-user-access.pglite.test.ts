/**
 * "Does this person still hold access here?" — `readPodUserAccess` +
 * `hasActivePodAccess`, driven through the real drizzle query on PGlite.
 *
 * The discriminating rows are the two `pod_members` rows (founder Q-B1,
 * 0357): a LIVE row is access (a pod invite on a pod with no ordinary space
 * yet), a REMOVED one (`removed_at`, stamped by `workspaces.removeFromPod`,
 * which keeps the row: it records how they joined) is not, so a rule that
 * reads the bare row says a removed person is still in. The archived-space
 * member rules out "any `workspace_members` row". A space's OWNER may hold no
 * member row: a live one is access, an archived or a system one is not.
 *
 * NOT COVERED: the doors that call it (`invite-consent.test.ts` and the
 * federation route tests in apps/api).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { apiKeys } from "../schema/api-keys.js";
import { users } from "../schema/users.js";
import { projects } from "../schema/projects.js";
import { projectMembers } from "../schema/project-members.js";
import {
  hasActivePodAccess,
  readPodOwnerAccess,
  readPodUserAccess,
} from "./pod-user-access.js";

const client = new PGlite();
const db = drizzle(client, {
  schema: {
    podMembers,
    workspaceMembers,
    apiKeys,
    users,
    workspaces,
    projects,
    projectMembers,
  },
});
const conn = db as unknown as Parameters<typeof readPodUserAccess>[1];

/** Columns only: no constraints, so each row names just what it is about. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type =
      /^(text|uuid|jsonb|boolean|integer|timestamp)/.exec(t)?.[0] ?? "text";
    const dflt = c.name === "id" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type === "timestamp" ? "timestamptz" : type}${dflt}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const LIVE = "11111111-1111-4111-8111-111111111111";
const ARCHIVED = "22222222-2222-4222-8222-222222222222";
const POD_ADMIN = "33333333-3333-4333-8333-333333333333";
const OWNED = "55555555-5555-4555-8555-555555555555";
const OWNED_ARCHIVED = "66666666-6666-4666-8666-666666666666";
const OWNED_BY_REMOVED = "77777777-7777-4777-8777-777777777777";
const PROJECT = "44444444-4444-4444-8444-444444444444";

async function access(userId: string): Promise<boolean> {
  return hasActivePodAccess(await readPodUserAccess(userId, conn));
}

beforeAll(async () => {
  for (const t of [
    podMembers,
    workspaceMembers,
    apiKeys,
    users,
    workspaces,
    projects,
    projectMembers,
  ]) {
    await client.exec(ddlFor(t as unknown as PgTable));
  }
  await client.exec(`
    insert into workspaces (id, name, system_slug, archived_at) values
      ('${LIVE}', 'Content', null, null),
      ('${ARCHIVED}', 'Old', null, now()),
      ('${POD_ADMIN}', 'Pod admin', 'pod-admin', null);
    insert into workspaces (id, name, owner_id, archived_at) values
      ('${OWNED}', 'Theirs', 'owner-no-seat', null),
      ('${OWNED_ARCHIVED}', 'Theirs, old', 'archived-owner', now());
    -- Removed from the Pod, one space still names them; the second was given
    -- a seat elsewhere since.
    insert into workspaces (id, name, owner_id) values
      ('${OWNED_BY_REMOVED}', 'Left behind', 'removed-owner'),
      (gen_random_uuid(), 'Left behind too', 'removed-owner-seated');
    insert into pod_members (user_id, pod_role, removed_at) values
      ('removed-owner', 'member', now()),
      ('removed-owner-seated', 'member', now());
    insert into workspace_members (workspace_id, user_id, role) values
      ('${LIVE}', 'removed-owner-seated', 'viewer');
    update workspaces set owner_id = 'pod-space-owner' where id = '${POD_ADMIN}';
    update workspaces set owner_id = 'member' where id = '${LIVE}';
    insert into projects (id, name, workspace_id, status) values
      ('${PROJECT}', 'Launch', '${LIVE}', 'active');
    -- Removed from the Pod: the pod_members row stays, stamped; every space
    -- is gone.
    insert into pod_members (user_id, pod_role, removed_at)
      values ('removed', 'member', now());
    -- Pod-invited on a pod with no ordinary space: the live row is all.
    insert into pod_members (user_id, pod_role) values ('pod-invited', 'member');
    insert into pod_members (user_id, pod_role) values ('member', 'member');
    insert into workspace_members (workspace_id, user_id, role) values
      ('${LIVE}', 'member', 'editor'),
      ('${ARCHIVED}', 'archived-only', 'editor'),
      ('${POD_ADMIN}', 'admin', 'admin');
    insert into project_members (project_id, user_id, role) values
      ('${PROJECT}', 'project-only', 'viewer');
  `);
});
afterAll(async () => {
  await client.close();
});

describe("readPodUserAccess + hasActivePodAccess", () => {
  it("a member of a live space holds access", async () => {
    await expect(access("member")).resolves.toBe(true);
  });

  it("a person removed from the Pod does not, although their pod_members row stays", async () => {
    await expect(access("removed")).resolves.toBe(false);
  });

  it("a live pod_members row alone holds access (pod invite, no space yet)", async () => {
    await expect(access("pod-invited")).resolves.toBe(true);
  });

  it("a membership of an archived space alone is no access", async () => {
    await expect(access("archived-only")).resolves.toBe(false);
  });

  it("the owner of a live space holds access with no member row, as its owner", async () => {
    await expect(access("owner-no-seat")).resolves.toBe(true);
    await expect(
      readPodUserAccess("owner-no-seat", conn)
    ).resolves.toMatchObject({
      podRole: "member",
      podMember: false,
      workspaceScopes: [{ workspaceId: OWNED, role: "owner" }],
    });
  });

  it("owning only an archived space, or the pod-admin space's owner_id with no seat, is none", async () => {
    await expect(access("archived-owner")).resolves.toBe(false);
    await expect(access("pod-space-owner")).resolves.toBe(false);
    await expect(
      readPodUserAccess("pod-space-owner", conn)
    ).resolves.toMatchObject({ podRole: "member" });
  });

  it("a person removed from the Pod is not let back in by a space that still names them its owner", async () => {
    await expect(access("removed-owner")).resolves.toBe(false);
    // Clearing the removal (a new pod invite) gives it back.
    await client.exec(
      `update pod_members set removed_at = null where user_id = 'removed-owner'`
    );
    await expect(access("removed-owner")).resolves.toBe(true);
    await client.exec(
      `update pod_members set removed_at = now() where user_id = 'removed-owner'`
    );
  });

  it("a seat given after the removal is access on its own; the space they own without one stays out", async () => {
    const back = await readPodUserAccess("removed-owner-seated", conn);
    expect(hasActivePodAccess(back)).toBe(true);
    expect(back.podMember).toBe(false);
    expect(back.workspaceScopes).toEqual([
      { workspaceId: LIVE, role: "viewer" },
    ]);
  });

  it("an owner who also holds a seat has one scope, with the seat's role", async () => {
    const { workspaceScopes } = await readPodUserAccess("member", conn);
    expect(workspaceScopes).toEqual([{ workspaceId: LIVE, role: "editor" }]);
  });

  it("a live project membership holds access", async () => {
    await expect(access("project-only")).resolves.toBe(true);
  });

  it("a Pod admin holds access before joining any space", async () => {
    await expect(access("admin")).resolves.toBe(true);
  });

  it("an unknown person holds none", async () => {
    await expect(access("nobody")).resolves.toBe(false);
  });
});

describe("readPodOwnerAccess", () => {
  it("none while the pod has no live person owner", async () => {
    await expect(readPodOwnerAccess(conn)).resolves.toBeNull();
  });

  it("the oldest live person owner, with the SAME projection readPodUserAccess gives; an agent or a removed owner never", async () => {
    await client.exec(`
      insert into users (id, email, user_type) values
        ('agent-owner', 'agent@example.com', 'agent'),
        ('gone-owner', 'gone@example.com', 'human'),
        ('real-owner', 'owner@example.com', 'human');
      insert into pod_members (user_id, pod_role, created_at) values
        ('agent-owner', 'owner', now() - interval '3 days');
      insert into pod_members (user_id, pod_role, created_at, removed_at) values
        ('gone-owner', 'owner', now() - interval '2 days', now());
      insert into pod_members (user_id, pod_role, created_at) values
        ('real-owner', 'owner', now() - interval '1 day');
      -- The pod role is read from the Pod Admin space seat (R3 W2), as on a
      -- real pod where the owner holds both.
      insert into workspace_members (workspace_id, user_id, role) values
        ('${POD_ADMIN}', 'real-owner', 'owner');
    `);
    const owner = await readPodOwnerAccess(conn);
    expect(owner?.email).toBe("owner@example.com");
    expect(owner?.access).toEqual(await readPodUserAccess("real-owner", conn));
    expect(owner?.access.podRole).toBe("owner");
  });
});
