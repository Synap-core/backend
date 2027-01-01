/**
 * `system.deleteUser`: whose account a pod admin may delete, through the real
 * router on PGlite with the real role reads.
 *
 * Every refusal is checked against the rows and the connections: nothing is
 * gone. Stubbed: Kratos, the connection teardown (counted), the cache of
 * verified keys and the event store.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  disconnected: [] as string[],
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
vi.mock("../services/capabilities/capability-nango-sync.js", () => ({
  disconnectAllUserConnections: async (userId: string) => {
    h.disconnected.push(userId);
  },
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { getPodAdminRole, podRankOf } from "../utils/workspace-role.js";
import { systemRouter } from "./system.js";

const POD_ADMIN_WS = randomUUID();
const OWNER = randomUUID();
const ADMIN = randomUUID();
const SECOND_ADMIN = randomUUID();

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const as = (userId: string) =>
  systemRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

async function person(): Promise<string> {
  const id = randomUUID();
  await account(id);
  return id;
}
async function account(id: string, type = "human") {
  await q(
    `insert into users (id, email, name, user_type) values ($1, $1 || '@x', $1, $2)`,
    [id, type]
  );
}

async function space(
  name: string,
  named: string,
  seats: Array<[string, string]>
) {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
    [ws, name, named]
  );
  for (const [userId, role] of seats)
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, $3)`,
      [ws, userId, role]
    );
}

/** What is there of a person: their account and their seats. */
async function left(userId: string) {
  const [row] = await q<{ account: number; seats: number }>(
    `select (select count(*)::int from users where id = $1) as account,
            (select count(*)::int from workspace_members where user_id = $1) as seats`,
    [userId]
  );
  return row!;
}

/** The deletion is refused, in these words, and nothing is gone. */
async function refused(
  asker: string,
  target: string,
  message: string | RegExp
) {
  const before = await left(target);
  expect(before.account).toBe(1);
  await expect(as(asker).deleteUser({ userId: target })).rejects.toThrow(
    message
  );
  expect(await left(target)).toEqual(before);
  expect(h.disconnected).toEqual([]);
}

async function deleted(asker: string, target: string) {
  await as(asker).deleteUser({ userId: target });
  expect(await left(target)).toEqual({ account: 0, seats: 0 });
  expect(h.disconnected).toEqual([target]);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, ADMIN, SECOND_ADMIN]) await account(id);
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings)
     values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $1, $3, 'admin'),
       (gen_random_uuid(), $1, $4, 'admin')`,
    [POD_ADMIN_WS, OWNER, ADMIN, SECOND_ADMIN]
  );
}, 120_000);

beforeEach(() => {
  h.disconnected.length = 0;
});

describe("deleting an account", () => {
  it("is announced once it is done, so the person's open connections are asked again", async () => {
    const gone = await person();
    const theirAgent = randomUUID();
    await account(theirAgent, "agent");
    await q(`update users set created_by_user_id = $1 where id = $2`, [
      gone,
      theirAgent,
    ]);
    const posted: unknown[] = [];
    vi.stubGlobal("fetch", async (url: unknown, init?: { body?: string }) => {
      if (String(url).endsWith("/bridge/emit"))
        posted.push(JSON.parse(init?.body ?? "{}"));
      return new Response("{}");
    });
    try {
      await refused(ADMIN, OWNER, "the owner uses Change the owner.");
      expect(posted).toEqual([]);
      await deleted(ADMIN, gone);
    } finally {
      vi.unstubAllGlobals();
    }
    // Their agents too: a key an agent holds in its own name reads for it.
    for (const personId of [gone, theirAgent])
      expect(posted).toContainEqual({
        event: "access:lost",
        data: { personId },
        userId: personId,
      });
  });

  it("ends the invites still waiting for them; one to own the pod only when its owner deletes", async () => {
    const waiting = async (id: string) =>
      (
        await q<{ role: string }>(
          `select role from invites where lower(email) = lower($1)`,
          [`${id}@x`]
        )
      ).map((row) => row.role);
    const invitedPerson = async () => {
      const id = await person();
      for (const [type, role] of [
        ["pod", "viewer"],
        ["workspace", "editor"],
        ["pod", "owner"],
      ])
        await q(
          `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
           values (gen_random_uuid(), $1, $2, $3 || '@X', $4, $5, $6, now() + interval '7 days')`,
          [type, randomUUID(), id, role, randomUUID(), OWNER]
        );
      return id;
    };
    const [one, two, bystander] = [
      await invitedPerson(),
      await invitedPerson(),
      await invitedPerson(),
    ];
    await deleted(ADMIN, one);
    expect(await waiting(one)).toEqual(["owner"]);
    h.disconnected.length = 0;
    await deleted(OWNER, two);
    expect(await waiting(two)).toEqual([]);
    expect(await waiting(bystander)).toHaveLength(3);
  });

  it("the pod owner's: nobody, before the pod is handed over", async () => {
    // The rank check (`assertAccountNotAbove`) answers first: nobody is above
    // the owner.
    await refused(ADMIN, OWNER, "the owner uses Change the owner.");
  });

  it("the pod owner's when the Pod Admin space only names them: nobody either, until they are removed from the pod", async () => {
    const seat = (role: string) =>
      q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
        [POD_ADMIN_WS, OWNER, role]
      );
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [POD_ADMIN_WS, OWNER]
    );
    try {
      await refused(ADMIN, OWNER, "the owner uses Change the owner.");

      // Another person seated as owner there owns the pod: the name says
      // nothing any more, and the pod's owner is the one who is protected.
      const other = await person();
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
        [POD_ADMIN_WS, other]
      );
      await refused(ADMIN, other, "the owner uses Change the owner.");
      expect(await podRankOf(OWNER)).toBeNull();
      await q(`delete from workspace_members where user_id = $1`, [other]);

      await q(
        `insert into pod_members (id, user_id, pod_role, removed_at) values (gen_random_uuid(), $1, 'member', now())`,
        [OWNER]
      );
      expect(await podRankOf(OWNER)).toBeNull();
      // Protected, never given the role.
      await q(`delete from pod_members where user_id = $1`, [OWNER]);
      expect(await podRankOf(OWNER)).toBe("owner");
      expect(await getPodAdminRole(OWNER)).toBeNull();
    } finally {
      await seat("owner");
    }
  });

  it("a pod admin's: not another admin, but the pod's owner", async () => {
    await refused(
      ADMIN,
      SECOND_ADMIN,
      "Only the pod's owner can delete a pod admin's account."
    );
    await deleted(OWNER, SECOND_ADMIN);
  });

  it("a member's: a pod admin, also when a space is theirs alone", async () => {
    const [alone, agent] = [await person(), randomUUID()];
    await account(agent, "agent");
    await space("Mine", alone, [[alone, "owner"]]);
    await space("Mine, no seat", alone, []);
    await space("Mine and an agent", alone, [
      [alone, "owner"],
      [agent, "editor"],
    ]);
    await deleted(ADMIN, alone);
  });
});
