/**
 * "Does this person still hold access here?" — `readPodUserAccess` +
 * `hasActivePodAccess`, driven through the real drizzle query on PGlite.
 *
 * The discriminating rows are the two `pod_members` rows (founder Q-B1,
 * 0357): a LIVE row is access (a pod invite on a pod with no ordinary space
 * yet), a REMOVED one (`removed_at`, stamped by `workspaces.removeFromPod`,
 * which keeps the row: it records how they joined) is not, so a rule that
 * reads the bare row says a removed person is still in. A space's OWNER may
 * hold no member row and is in.
 *
 * And "do they, and whoever acts for them, go on?" (`holdsPlaceOnPod`): a place in an
 * archived space or a project that is not active is enough, and so is being the
 * owner the Pod Admin space names. None of them lets something new in.
 *
 * NOT COVERED: the doors that call it (`invite-consent.test.ts` and the
 * federation route tests in apps/api).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { apiKeyExternalUsers } from "../schema/api-key-external-users.js";
import { apiKeys } from "../schema/api-keys.js";
import { events } from "../schema/events.js";
import { users } from "../schema/users.js";
import { projects } from "../schema/projects.js";
import { projectMembers } from "../schema/project-members.js";
import {
  hasActivePodAccess,
  holdsPlaceOnPod,
  keyHoldsPodAccess,
  principalHoldsPodAccess,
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
const DONE = "88888888-8888-4888-8888-888888888888";

async function access(userId: string): Promise<boolean> {
  return hasActivePodAccess(await readPodUserAccess(userId, conn));
}
/** What keeps them, and whoever acts for them, going. */
async function place(userId: string): Promise<boolean> {
  return holdsPlaceOnPod(await readPodUserAccess(userId, conn));
}

beforeAll(async () => {
  for (const t of [
    events,
    podMembers,
    workspaceMembers,
    apiKeys,
    apiKeyExternalUsers,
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
      ('${PROJECT}', 'Launch', '${LIVE}', 'active'),
      ('${DONE}', 'Launched', null, 'completed');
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
      ('${PROJECT}', 'project-only', 'viewer'),
      ('${DONE}', 'done-project-only', 'viewer'),
      ('${DONE}', 'done-project-guest', 'guest');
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

  it.each([
    ["a member of an archived space", "archived-only"],
    ["a member of a project that is not active", "done-project-only"],
    ["whoever the Pod Admin space names its owner", "pod-space-owner"],
    ["whoever an archived space names its owner", "archived-owner"],
  ])(
    "%s alone holds a place, which is no active access: no scope, no role",
    async (_who, id) => {
      await expect(place(id)).resolves.toBe(true);
      await expect(access(id)).resolves.toBe(false);
      await expect(readPodUserAccess(id, conn)).resolves.toEqual({
        podRole: "member",
        podMember: false,
        workspaceScopes: [],
        projectScopes: [],
        otherPlace: true,
      });
    }
  );

  /** What a removal left: today, the stamped row; an old one, only its fact. */
  const REMOVALS: Array<[string, string, string]> = [
    [
      "removed today",
      `insert into pod_members (user_id, pod_role, removed_at) values ($1, 'member', now())`,
      `delete from pod_members where user_id = any($1)`,
    ],
    [
      "removed before removals were stamped",
      `insert into events (subject_type, subject_id, type, "timestamp", user_id, data)
         values ('workspaceMember', $1, 'workspaceMember.removeFromPod.completed', now(), 'an-admin', '{}')`,
      `delete from events where subject_id = any($1)`,
    ],
  ];
  it.each(REMOVALS)(
    "none of them, %s, unless the seat is younger than the removal",
    async (_when, remove, undo) => {
      const people = [
        "archived-only",
        "done-project-only",
        "pod-space-owner",
        "archived-owner",
      ];
      const seats = (when: string) =>
        client.exec(`
        update workspace_members set joined_at = ${when} where user_id = 'archived-only';
        update project_members set created_at = ${when} where user_id = 'done-project-only';
      `);
      const who = async () => {
        const inside: string[] = [];
        for (const id of people) if (await place(id)) inside.push(id);
        return inside;
      };
      await seats("now() - interval '1 day'");
      for (const id of people) await client.query(remove, [id]);
      try {
        expect(await who()).toEqual([]);
        await seats("now() + interval '1 day'");
        expect(await who()).toEqual(["archived-only", "done-project-only"]);
      } finally {
        await client.query(undo, [people]);
      }
    }
  );

  it("losing one space is not a removal from the Pod, and neither is somebody else's", async () => {
    await client.exec(`
      insert into events (subject_type, subject_id, type, "timestamp", user_id, data) values
        ('workspaceMember', 'pod-space-owner', 'workspaceMembers.remove.completed', now(), 'an-admin', '{}'),
        ('workspaceMember', 'somebody', 'workspaceMember.removeFromPod.completed', now(), 'pod-space-owner', '{}');
    `);
    await expect(place("pod-space-owner")).resolves.toBe(true);
    await client.exec(`delete from events`);
  });

  it.each([
    ["their sessions were not ended", { sessionsEnded: null }],
    [
      "their account was kept for no reason of its own",
      { identity: "kept", identityKeptBy: [] },
    ],
    ["a space could not be left", { errors: [{ workspaceId: "w" }] }],
  ])("a removal that left them a place is none: %s", async (_why, data) => {
    const logged = async (facts: Record<string, unknown>) => {
      await client.query(
        `insert into events (subject_type, subject_id, type, "timestamp", user_id, data)
           values ('workspaceMember', 'pod-space-owner', 'workspaceMember.removeFromPod.completed', now(), 'an-admin', $1)`,
        [JSON.stringify(facts)]
      );
      const answer = await place("pod-space-owner");
      await client.exec(`delete from events`);
      return answer;
    };
    expect(await logged(data)).toBe(true);
    // CONTROL: the same door, everything left.
    expect(
      await logged({
        errors: [],
        identity: "kept",
        identityKeptBy: ["authored_data"],
        sessionsEnded: true,
      })
    ).toBe(false);
  });

  it("an archived Pod Admin space gives its named owner nothing", async () => {
    const archived = (at: string) =>
      client.exec(
        `update workspaces set archived_at = ${at} where id = '${POD_ADMIN}'`
      );
    await archived("now()");
    await expect(place("pod-space-owner")).resolves.toBe(false);
    await archived("null");
  });

  it("a guest of a project that is not active holds none", async () => {
    await expect(place("done-project-guest")).resolves.toBe(false);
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

  it("a person removed from the Pod is not let back in by a space that still names them its owner", async () => {
    await expect(place("removed-owner")).resolves.toBe(false);
    // Clearing the removal (a new pod invite) gives it back.
    await client.exec(
      `update pod_members set removed_at = null where user_id = 'removed-owner'`
    );
    await expect(place("removed-owner")).resolves.toBe(true);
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
    await expect(place("nobody")).resolves.toBe(false);
  });
});

describe("whoever acts for somebody", () => {
  const asked = conn as unknown as Parameters<typeof keyHoldsPodAccess>[1];
  const key = (userId: string, linkedUserId: string | null = null) => ({
    userId,
    linkedUserId,
    parentKeyId: null,
  });

  it("an outside user is in through the integration, until its person is out or they are removed", async () => {
    const parent = randomUUID();
    await client.exec(`
      insert into users (id, email, user_type) values
        ('host', 'host@x', 'human'), ('outside', 'outside@x', 'human'),
        ('linked', 'linked@x', 'human');
      insert into pod_members (user_id, pod_role) values ('host', 'member');
      insert into api_keys (id, user_id, key_type, is_active) values ('${parent}', 'host', 'user_pat', true);
      insert into api_key_external_users (parent_api_key_id, external_user_id, synap_user_id, metadata) values
        ('${parent}', 'x-1', 'outside', '{"source":"chat"}'),
        ('${parent}', 'x-2', 'linked', '{"linkMode":"existing"}');
    `);
    const holds = (id: string) => principalHoldsPodAccess(id, asked);
    // No access of their own, either of them.
    expect([await access("outside"), await access("linked")]).toEqual([
      false,
      false,
    ]);
    expect(await holds("outside")).toBe(true);
    // Somebody who linked their own account answers for themselves.
    expect(await holds("linked")).toBe(false);

    await client.exec(
      `update pod_members set removed_at = now() where user_id = 'host'`
    );
    expect(await holds("outside")).toBe(false);
    await client.exec(
      `update pod_members set removed_at = null where user_id = 'host'`
    );
    expect(await holds("outside")).toBe(true);

    await client.exec(
      `insert into pod_members (user_id, pod_role, removed_at) values ('outside', 'member', now())`
    );
    expect(await holds("outside")).toBe(false);
  });

  describe("an integration lasts as long as it has a live key", () => {
    const KEY = randomUUID();
    const child = { userId: "visitor", linkedUserId: null, parentKeyId: KEY };
    /** Its outside user, and that user's child key. */
    const inNow = async () => [
      await principalHoldsPodAccess("visitor", asked),
      await keyHoldsPodAccess(child, asked),
    ];
    const IN = [true, true];
    const OUT = [false, false];
    const keyRow = (columns: string, values: string) =>
      client.exec(
        `insert into api_keys (user_id, key_type, is_active, ${columns}) values (${values})`
      );

    beforeEach(async () => {
      await client.exec(`
        delete from api_keys where user_id in ('wide', 'maker');
        delete from api_key_external_users where synap_user_id = 'visitor';
        delete from users where id in ('wide', 'maker', 'visitor');
        delete from pod_members where user_id = 'maker';
        insert into users (id, email, user_type, is_personal_agent) values
          ('wide', 'w@x', 'agent', false), ('maker', 'm@x', 'human', false),
          ('visitor', 'v@x', 'human', false);
        insert into pod_members (user_id, pod_role) values ('maker', 'member');
        insert into api_keys (id, user_id, key_type, is_active, instance_id) values ('${KEY}', 'wide', 'hub_inbound', true, 'box');
        insert into api_key_external_users (parent_api_key_id, external_user_id, synap_user_id, metadata)
          values ('${KEY}', 'x-9', 'visitor', '{}');
      `);
    });
    const end = (how: string) =>
      client.exec(`update api_keys set ${how} where id = '${KEY}'`);

    it("live: in", async () => {
      expect(await inNow()).toEqual(IN);
      await end(`expires_at = now() + interval '1 day'`);
      expect(await inNow()).toEqual(IN);
    });

    it.each([
      ["revoked", "is_active = false, revoked_at = now()"],
      ["inactive", "is_active = false"],
      ["expired", "expires_at = now() - interval '1 minute'"],
    ])("%s, a pod-wide one too: out", async (_how, how) => {
      await end(how);
      expect(await inNow()).toEqual(OUT);
    });

    it("rotated, twice: in through the last key, until that one ends", async () => {
      const second = randomUUID();
      await client.exec(
        `update api_keys set user_id = 'maker', key_type = 'user_pat' where id = '${KEY}'`
      );
      await end("is_active = false, revoked_at = now()");
      await keyRow(
        "id, rotated_from_id, revoked_at",
        `'maker', 'user_pat', false, '${second}', '${KEY}', now()`
      );
      expect(await inNow()).toEqual(OUT);
      await keyRow("rotated_from_id", `'maker', 'user_pat', true, '${second}'`);
      expect(await inNow()).toEqual(IN);
      await client.exec(
        `update api_keys set is_active = false where rotated_from_id = '${second}'`
      );
      expect(await inNow()).toEqual(OUT);
    });

    it("an agent given a new key for the same installation: in; for another one, or a person's other key: out", async () => {
      await end("is_active = false, revoked_at = now()");
      await keyRow("instance_id", `'wide', 'hub_inbound', true, 'other-box'`);
      expect(await inNow()).toEqual(OUT);
      await keyRow("instance_id", `'wide', 'hub_inbound', true, 'box'`);
      expect(await inNow()).toEqual(IN);

      await client.exec(
        `delete from api_keys where user_id = 'wide' and id <> '${KEY}';
         update api_keys set user_id = 'maker' where id = '${KEY}'`
      );
      await keyRow("instance_id", `'maker', 'hub_inbound', true, 'box'`);
      expect(await inNow()).toEqual(OUT);
    });
  });

  it("a pod-wide agent does not end with who installed it; one person's agent does", async () => {
    await client.exec(`
      insert into users (id, email, user_type, created_by_user_id, is_personal_agent) values
        ('installer', 'i@x', 'human', null, false),
        ('bridge', 'b@x', 'agent', 'installer', false),
        ('their-ai', 't@x', 'agent', 'installer', true),
        ('their-tool', 'u@x', 'agent', 'installer', false);
      insert into api_keys (user_id, linked_user_id) values
        ('bridge', null), ('their-tool', 'installer');
    `);
    const works = (k: ReturnType<typeof key>) => keyHoldsPodAccess(k, asked);
    expect(await works(key("bridge"))).toBe(true);
    expect(await works(key("bridge", "installer"))).toBe(false);
    expect(await works(key("their-ai"))).toBe(false);
    expect(await works(key("their-tool"))).toBe(false);
    expect(await works(key("installer"))).toBe(false);

    await client.exec(
      `insert into pod_members (user_id, pod_role) values ('installer', 'member')`
    );
    expect(await works(key("their-tool"))).toBe(true);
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
