/**
 * Two doors in `workspaces/invites.ts`, driven through the REAL router on
 * PGlite with the REAL pod-admin role read:
 *
 *   - `createInvite` type "pod": a POD owner/admin only. Owning an ordinary
 *     space is not enough, because any signed-in person can create one and a
 *     pod invite can carry role admin into every space.
 *   - `acceptInvite` type pod: seats the invitee in the spaces OPEN TO THE POD
 *     only. A members-only space, one that never said, an archived one and a
 *     system space (`pod-admin`, so an invite whose role is admin cannot make
 *     its invitee a pod admin) are never entered this way.
 *   - `removeFromPod`: removal removes memberships. The identity (users row +
 *     Kratos) is deleted only by a pod admin, and only when
 *     `readIdentityKeepers` is empty. A one-space admin's removal never
 *     deletes an account.
 *   - `removeFromPod` ends POD access when the person is left with no space
 *     (founder Q-B1/Q-B3, 0357): the `pod_members` row is stamped removed, so
 *     the SQL floors (`podParticipantWhere`) and `hasActivePodAccess` stop
 *     counting them; their keys (owned or acting for them) are revoked and
 *     their Kratos sessions ended. A new pod invite revives the row.
 *
 * Stubbed: Kratos (`kratosAdmin.deleteIdentity` / `deleteIdentitySessions`,
 * no PGlite twin), the
 * connection teardown (Nango), the audit write, `fetch` (CP notices) and the
 * event store (`eventRepository.append` writes through its own postgres
 * client, not PGlite). The stub still parses each event with the real
 * `SynapEventSchema`, so an event the store would refuse fails here too.
 * Target user ids are uuids, as Kratos mints them: a membership event's
 * `subjectId` is the user id and must be one.
 *
 * NOT COVERED: the Hub accept path (it shares the fan-out helper; tripwire
 * `pod-invite-fanout-skips-system-spaces`), and the keepers' own matrix
 * (`identity-keepers.pglite.test.ts`).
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

import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  hasActivePodAccess,
  podParticipantWhere,
  readPodUserAccess,
  WorkspaceMemberRepository,
} from "@synap/database";
import { workspacesRouter } from "./workspaces.js";

const POD_OWNER = "pod-owner";
const WS_ADMIN = "space-admin"; // admin of ONE ordinary space, no pod role
const PLAIN_OWNER = "plain-owner"; // owns an ordinary space of their own
const WS_A = randomUUID();
const WS_PLAIN = randomUUID();
const POD_ADMIN_WS = randomUUID();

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
    workspaceId: WS_A,
    workspaceRole: "editor",
    session: { id: "s" },
  } as never);

const userRow = (id: string) => q(`select id from users where id = $1`, [id]);

/** A person whose ONLY membership is WS_A, plus whatever `extra` gives them. */
async function personInWsA(id: string, extra?: () => Promise<unknown>) {
  await q(
    `insert into users (id, email, name, user_type) values ($1, $1 || '@x', $1, 'human')`,
    [id]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'editor')`,
    [WS_A, id]
  );
  await extra?.();
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // Production's `pod_members_user_unique`: one row per person, which is what
  // a re-invite revives instead of adding a second row.
  await h.client!.exec(`create unique index on pod_members (user_id);`);
  await q(
    `insert into users (id, email, name, user_type) values
       ($1, 'o@x', 'Olivia', 'human'), ($2, 'a@x', 'Adam', 'human'), ($3, 'p@x', 'Pia', 'human')`,
    [POD_OWNER, WS_ADMIN, PLAIN_OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings)
     values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_WS, POD_OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1, 'Studio', $2, '{"workspaceVisibility":"pod_visible"}'::jsonb), ($3, 'Pia space', $4, '{"workspaceVisibility":"pod_joinable"}'::jsonb)`,
    [WS_A, POD_OWNER, WS_PLAIN, PLAIN_OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $3, $2, 'owner'),
       (gen_random_uuid(), $3, $4, 'admin'),
       (gen_random_uuid(), $5, $6, 'owner')`,
    [POD_ADMIN_WS, POD_OWNER, WS_A, WS_ADMIN, WS_PLAIN, PLAIN_OWNER]
  );
}, 120_000);

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
  (h.deleteIdentity as unknown as ReturnType<typeof vi.fn>).mockClear();
  (h.deleteIdentitySessions as unknown as ReturnType<typeof vi.fn>).mockClear();
});

const GATE_MESSAGE = "Only pod owners and admins can send pod invites";

/** An agent the person made, holding a key in its own name. Returns the key. */
async function agentWithOwnKey(
  person: string
): Promise<{ agent: string; key: string }> {
  const agent = `agent-${person}`;
  const key = randomUUID();
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $1 || '@x', $1, 'agent', $2)`,
    [agent, person]
  );
  await q(
    `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1, $2, null, true)`,
    [key, agent]
  );
  return { agent, key };
}
const keyLives = async (key: string) =>
  (await q(`select 1 from api_keys where id = $1 and is_active`, [key]))
    .length > 0;

describe("createInvite type pod", () => {
  it("refuses a person who only owns an ordinary space", async () => {
    await expect(
      as(PLAIN_OWNER).createInvite({
        type: "pod",
        email: "accomplice@example.test",
        role: "admin",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: GATE_MESSAGE });
  });

  it("does not stop a pod owner at the gate", async () => {
    // What happens after the gate (the CP notice) is not under test; only that
    // the pod owner is not the one refused by it.
    const outcome = await as(POD_OWNER)
      .createInvite({
        type: "pod",
        email: "newcomer@example.test",
        role: "viewer",
      })
      .then(
        () => null,
        (error: unknown) => error as { message?: string }
      );
    expect(outcome?.message).not.toBe(GATE_MESSAGE);
  });
});

describe("removeFromPod", () => {
  // `errors: []` matters: a membership removal that throws is collected, not
  // raised, so without it a failed removal reads as a quiet partial success.
  it("a one-space admin's removal keeps the account (memberships only)", async () => {
    const id = randomUUID();
    await personInWsA(id);
    await expect(as(WS_ADMIN).removeFromPod({ userId: id })).resolves.toEqual({
      status: "removed",
      removedFromWorkspaces: 1,
      totalWorkspaces: 1,
      errors: [],
    });
    expect(
      await q(`select 1 from workspace_members where user_id = $1`, [id])
    ).toHaveLength(0);
    expect(await userRow(id)).toHaveLength(1);
    expect(h.deleteIdentity).not.toHaveBeenCalled();
  });

  it.each([
    ["seated in the Pod Admin space", true],
    ["only named there", false],
  ])(
    "the pod's owner, %s, is not removed by a space's admin",
    async (_how, seated) => {
      const id = randomUUID();
      // An editor of the space the admin manages.
      await personInWsA(id);
      const podSeats = `from workspace_members where workspace_id = $1 and role = 'owner'`;
      await q(`delete ${podSeats}`, [POD_ADMIN_WS]);
      await q(`update workspaces set owner_id = $2 where id = $1`, [
        POD_ADMIN_WS,
        id,
      ]);
      const seat = (who: string) =>
        q(
          `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
          [POD_ADMIN_WS, who]
        );
      if (seated) await seat(id);
      try {
        await expect(
          as(WS_ADMIN).removeFromPod({ userId: id })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(
          await q(
            `select 1 from workspace_members where user_id = $1 and workspace_id = $2`,
            [id, WS_A]
          )
        ).toHaveLength(1);
        expect(
          await q(`select 1 from pod_members where user_id = $1`, [id])
        ).toHaveLength(0);
        expect(h.deleteIdentitySessions).not.toHaveBeenCalled();
      } finally {
        await q(`delete ${podSeats}`, [POD_ADMIN_WS]);
        await q(`update workspaces set owner_id = $2 where id = $1`, [
          POD_ADMIN_WS,
          POD_OWNER,
        ]);
        await seat(POD_OWNER);
      }
      // CONTROL: once the pod is somebody else's, the same admin removes them.
      await expect(
        as(WS_ADMIN).removeFromPod({ userId: id })
      ).resolves.toMatchObject({ status: "removed" });
    }
  );

  it("a pod admin's removal deletes a person nothing else holds", async () => {
    const id = randomUUID();
    await personInWsA(id);
    await expect(as(POD_OWNER).removeFromPod({ userId: id })).resolves.toEqual({
      status: "removed",
      removedFromWorkspaces: 1,
      totalWorkspaces: 1,
      errors: [],
    });
    expect(await userRow(id)).toHaveLength(0);
    expect(h.deleteIdentity).toHaveBeenCalledWith({ id });
    // The removal's own record goes with the person it was about.
    expect(
      await q(`select 1 from pod_members where user_id = $1`, [id])
    ).toHaveLength(0);
  });

  it("a pod admin's removal that deletes a person removes their agents and the agents' keys", async () => {
    const id = randomUUID();
    await personInWsA(id);
    const { agent, key } = await agentWithOwnKey(id);
    await as(POD_OWNER).removeFromPod({ userId: id });
    expect(await userRow(id)).toHaveLength(0);
    expect(await userRow(agent)).toHaveLength(0);
    expect(await keyLives(key)).toBe(false);
  });

  it.each([
    [
      "joined through a pod invite",
      (id: string) =>
        q(`insert into pod_members (user_id, pod_role) values ($1, 'member')`, [
          id,
        ]),
    ],
    [
      "has a linked Synap account",
      (id: string) =>
        q(
          `insert into federated_identity_links (issuer_id, issuer_subject, user_id)
           values ('22222222-2222-4222-8222-222222222222', $1, $1)`,
          [id]
        ),
    ],
    [
      "wrote an entity",
      (id: string) =>
        q(`insert into entities (id, user_id) values (gen_random_uuid(), $1)`, [
          id,
        ]),
    ],
  ])("a pod admin's removal keeps a person who %s", async (_why, hold) => {
    const id = randomUUID();
    await personInWsA(id, () => hold(id));
    await expect(as(POD_OWNER).removeFromPod({ userId: id })).resolves.toEqual({
      status: "removed",
      removedFromWorkspaces: 1,
      totalWorkspaces: 1,
      errors: [],
    });
    expect(await userRow(id)).toHaveLength(1);
    expect(h.deleteIdentity).not.toHaveBeenCalled();
  });
});

describe("removeFromPod ends pod access (0357)", () => {
  /** Joined through a pod invite, in WS_A only, with a key of their own and an agent key acting for them. */
  async function podInvitedPerson(id: string) {
    await personInWsA(id, () =>
      q(`insert into pod_members (user_id, pod_role) values ($1, 'member')`, [
        id,
      ])
    );
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values
         (gen_random_uuid(), $1, null, true),
         (gen_random_uuid(), $2, $1, true)`,
      [id, `agent-of-${id}`]
    );
  }
  async function participant(id: string): Promise<boolean> {
    const res = (await (
      h.db as {
        execute: (s: unknown) => Promise<{ rows: Array<{ p: boolean }> }>;
      }
    ).execute(sql`select ${podParticipantWhere(id)} as "p"`)) as {
      rows: Array<{ p: boolean }>;
    };
    return res.rows[0]!.p;
  }
  const holdsAccess = async (id: string) =>
    hasActivePodAccess(await readPodUserAccess(id, h.db as never));
  const activeKeys = async (id: string) =>
    (
      await q(
        `select 1 from api_keys where (user_id = $1 or linked_user_id = $1) and is_active`,
        [id]
      )
    ).length;

  it("left with no space: not a participant, no access, keys revoked, sessions ended", async () => {
    const id = randomUUID();
    await podInvitedPerson(id);
    expect(await participant(id)).toBe(true);
    expect(await activeKeys(id)).toBe(2);
    // What the invite page reads when their old link opens nothing.
    expect(await as(id).isPodMember()).toBe(true);

    // A one-space admin: the identity is kept (the pod_members keeper).
    await as(WS_ADMIN).removeFromPod({ userId: id });

    expect(await userRow(id)).toHaveLength(1);
    expect(
      await q(
        `select 1 from pod_members where user_id = $1 and removed_at is not null`,
        [id]
      )
    ).toHaveLength(1);
    expect(await participant(id)).toBe(false);
    expect(await holdsAccess(id)).toBe(false);
    expect(await as(id).isPodMember()).toBe(false);
    expect(await activeKeys(id)).toBe(0);
    expect(h.deleteIdentitySessions).toHaveBeenCalledWith({ id });
  });

  it("left with no space: a key their agent holds in its own name ends too", async () => {
    const id = randomUUID();
    await podInvitedPerson(id);
    const { key } = await agentWithOwnKey(id);
    expect(await keyLives(key)).toBe(true);
    // A one-space admin: the identity is kept, the access ends.
    await as(WS_ADMIN).removeFromPod({ userId: id });
    expect(await userRow(id)).toHaveLength(1);
    expect(await keyLives(key)).toBe(false);
  });

  it("left with no space: they and their agents are announced once nothing lets them in", async () => {
    const id = randomUUID();
    await podInvitedPerson(id);
    const { agent } = await agentWithOwnKey(id);
    const announced: Array<{ personId?: string; sessionsEnded: boolean }> = [];
    vi.stubGlobal("fetch", async (url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}");
      if (String(url).endsWith("/bridge/emit") && body.event === "access:lost")
        announced.push({
          personId: body.data.personId,
          // The last thing the removal takes away.
          sessionsEnded:
            vi.mocked(h.deleteIdentitySessions!).mock.calls.length > 0,
        });
      return new Response("{}");
    });
    await as(WS_ADMIN).removeFromPod({ userId: id });
    expect(announced).toEqual(
      expect.arrayContaining([
        { personId: id, sessionsEnded: true },
        { personId: agent, sessionsEnded: true },
      ])
    );
  });

  /** Signed in to two apps: one live refresh token each, one already spent. */
  async function signedInToApps(id: string) {
    for (const client of ["studio", "notes"]) {
      const appId = randomUUID();
      const clientId = `https://${client}.example.com/client.json`;
      await q(
        `insert into apps (id, owner_user_id, public_id, name, mode, oauth_client_id)
         values ($1, $2, $3, $4, 'oauth', $5)`,
        [appId, id, `app_${appId}`, client, clientId]
      );
      const family = randomUUID();
      for (const spent of ["now()", "null"]) {
        await q(
          `insert into oauth_refresh_tokens (id, token_hash, family_id, client_id, user_id, app_id, expires_at, last_used_at)
           values (gen_random_uuid(), $1, $2, $3, $4, $5, now() + interval '30 days', ${spent})`,
          [randomUUID(), family, clientId, id, appId]
        );
      }
    }
  }
  const standingAppTokens = async (id: string) =>
    (
      await q(
        `select 1 from oauth_refresh_tokens where user_id = $1 and revoked_at is null`,
        [id]
      )
    ).length;

  it("the apps they signed in to can no longer renew, even once they are back", async () => {
    const [id, other] = [randomUUID(), randomUUID()];
    await podInvitedPerson(id);
    await podInvitedPerson(other);
    await signedInToApps(id);
    await signedInToApps(other);
    expect(await standingAppTokens(id)).toBe(4);

    await as(WS_ADMIN).removeFromPod({ userId: id });
    expect(await standingAppTokens(id)).toBe(0);
    // Nobody else's sign-ins end with theirs.
    expect(await standingAppTokens(other)).toBe(4);

    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [WS_A, id]
    );
    expect(await holdsAccess(id)).toBe(true);
    expect(await standingAppTokens(id)).toBe(0);
  });

  it("CONTROL — still in another space: their app sign-ins stay", async () => {
    const id = randomUUID();
    await podInvitedPerson(id);
    await signedInToApps(id);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [WS_PLAIN, id]
    );
    await as(WS_ADMIN).removeFromPod({ userId: id });
    expect(await standingAppTokens(id)).toBe(4);
  });

  it("CONTROL — still in another space: nothing stamped, revoked or ended", async () => {
    const id = randomUUID();
    await podInvitedPerson(id);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [WS_PLAIN, id]
    );
    // WS_ADMIN manages WS_A only, so WS_PLAIN stays.
    await as(WS_ADMIN).removeFromPod({ userId: id });

    expect(
      await q(
        `select 1 from pod_members where user_id = $1 and removed_at is null`,
        [id]
      )
    ).toHaveLength(1);
    expect(await participant(id)).toBe(true);
    expect(await activeKeys(id)).toBe(2);
    expect(h.deleteIdentitySessions).not.toHaveBeenCalled();
  });

  /** In WS_A by a seat, no `pod_members` row, and a private space names them. */
  async function namedOnly(id: string): Promise<string> {
    await personInWsA(id);
    const theirs = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Theirs', $2, '{}'::jsonb)`,
      [theirs, id]
    );
    await q(
      `insert into api_keys (id, user_id, is_active) values (gen_random_uuid(), $1, true)`,
      [id]
    );
    return theirs;
  }
  const podRow = async (id: string) =>
    (
      await q<{ removed_at: string | null }>(
        `select removed_at from pod_members where user_id = $1`,
        [id]
      )
    ).map((r) => r.removed_at !== null);

  it("a space nobody else owns still names them: the removal goes through, is recorded, and the name lets them back in nowhere", async () => {
    const id = randomUUID();
    const theirs = await namedOnly(id);
    expect(await podRow(id)).toEqual([]);

    await as(WS_ADMIN).removeFromPod({ userId: id });

    expect(await podRow(id)).toEqual([true]);
    expect(await holdsAccess(id)).toBe(false);
    expect(await activeKeys(id)).toBe(0);
    expect(h.deleteIdentitySessions).toHaveBeenCalledWith({ id });
    // Their private space is theirs still: handed to nobody.
    expect(
      await q(`select owner_id from workspaces where id = $1`, [theirs])
    ).toEqual([{ owner_id: id }]);
  });

  it("removed before owner_id was handed over (stamped, no seat, still named): no access; a new pod invite gives it back", async () => {
    const id = randomUUID();
    await namedOnly(id);
    await q(`delete from workspace_members where user_id = $1`, [id]);
    // Never removed: an owner with no seat is in.
    expect(await holdsAccess(id)).toBe(true);
    await q(
      `insert into pod_members (user_id, pod_role, removed_at) values ($1, 'member', now())`,
      [id]
    );
    expect(await holdsAccess(id)).toBe(false);

    await q(
      `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
       values ($1, 'pod', null, $2, 'viewer', $3, $4, now() + interval '7 days')`,
      [randomUUID(), `${id}@x`, `tok-named-${id}`, POD_OWNER]
    );
    await as(id).acceptInvite({ token: `tok-named-${id}` });
    expect(await podRow(id)).toEqual([false]);
    expect(await holdsAccess(id)).toBe(true);
  });

  it("a seat a space owner gives a removed person is access while it lasts, and does not undo the removal; removing them again is harmless", async () => {
    const id = randomUUID();
    await namedOnly(id);
    await as(WS_ADMIN).removeFromPod({ userId: id });
    // Nothing left to remove them from: refused, nothing changes.
    await expect(
      as(WS_ADMIN).removeFromPod({ userId: id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await podRow(id)).toEqual([true]);

    await new WorkspaceMemberRepository(
      h.db as never,
      {
        append: async () => undefined,
      } as never
    ).add({ workspaceId: WS_PLAIN, userId: id, role: "editor" }, PLAIN_OWNER);
    expect(await holdsAccess(id)).toBe(true);
    expect(await podRow(id)).toEqual([true]);

    await as(PLAIN_OWNER).removeFromPod({ userId: id });
    expect(await podRow(id)).toEqual([true]);
    expect(await holdsAccess(id)).toBe(false);
  });

  it("a new pod invite lets a removed person back in", async () => {
    const id = randomUUID();
    await podInvitedPerson(id);
    await as(WS_ADMIN).removeFromPod({ userId: id });
    expect(await holdsAccess(id)).toBe(false);

    await q(
      `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
       values ($1, 'pod', null, $2, 'viewer', $3, $4, now() + interval '7 days')`,
      [randomUUID(), `${id}@x`, `tok-back-${id}`, POD_OWNER]
    );
    await as(id).acceptInvite({ token: `tok-back-${id}` });

    expect(
      await q(
        `select 1 from pod_members where user_id = $1 and removed_at is null`,
        [id]
      )
    ).toHaveLength(1);
    expect(await participant(id)).toBe(true);
    expect(await holdsAccess(id)).toBe(true);
  });
});

describe("acceptInvite type pod", () => {
  it("gives the invite's role in the open spaces and NEVER in the pod-admin space", async () => {
    await q(
      `insert into users (id, email, name, user_type) values ('invitee', 'inv@example.test', 'Ivy', 'human')`
    );
    await q(
      `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
       values ($1, 'pod', null, 'Inv@Example.test', 'admin', 'tok-pod-admin', $2, now() + interval '7 days')`,
      [randomUUID(), POD_OWNER]
    );
    await expect(
      as("invitee").acceptInvite({ token: "tok-pod-admin" })
    ).resolves.toMatchObject({
      status: "accepted",
      type: "pod",
      // The two open spaces; pod-admin is not counted.
      workspacesJoined: 2,
    });

    const rows = await q<{ workspace_id: string; role: string }>(
      `select workspace_id, role from workspace_members where user_id = 'invitee'`
    );
    const roleIn = (ws: string) =>
      rows.find((r) => r.workspace_id === ws)?.role;
    expect(roleIn(WS_A)).toBe("admin");
    expect(roleIn(WS_PLAIN)).toBe("admin");
    expect(roleIn(POD_ADMIN_WS)).toBeUndefined();
  });

  describe("only the spaces open to the pod", () => {
    const OPEN_NAMES = ["Pia space", "Studio"];
    /** Every space a pod invite must leave alone, and why. */
    const LEFT_ALONE: Array<[string, string, string, boolean]> = [
      ["Members only", '{"workspaceVisibility":"members"}', "", false],
      ["Private", '{"workspaceVisibility":"private"}', "", false],
      ["By public link", '{"workspaceVisibility":"public_link"}', "", false],
      ["Never said", "{}", "", false],
      ["A word nobody knows", '{"workspaceVisibility":"open"}', "", false],
      ["Archived", '{"workspaceVisibility":"pod_visible"}', "", true],
      ["System", '{"workspaceVisibility":"pod_visible"}', "agents", false],
    ];
    const idOf = new Map<string, string>();

    beforeAll(async () => {
      for (const [name, settings, slug, archived] of LEFT_ALONE) {
        const id = randomUUID();
        idOf.set(name, id);
        await q(
          `insert into workspaces (id, name, owner_id, settings, system_slug, archived_at)
           values ($1, $2, $3, $4::jsonb, $5, ${archived ? "now()" : "null"})`,
          [id, name, POD_OWNER, settings, slug || null]
        );
      }
    });

    async function accept(id: string, role: string) {
      const token = `tok-${randomUUID()}`;
      await q(
        `insert into invites (id, type, workspace_id, email, role, token, invited_by, expires_at)
         values ($1, 'pod', null, $2, $3, $4, $5, now() + interval '7 days')`,
        [randomUUID(), `${id}@x`, role, token, POD_OWNER]
      );
      const preview = await as(id).previewInvite({ token });
      return { preview, accepted: await as(id).acceptInvite({ token }) };
    }
    const seatsOf = (id: string) =>
      q<{ name: string; role: string }>(
        `select w.name, m.role from workspace_members m join workspaces w on w.id = m.workspace_id
         where m.user_id = $1 order by w.name`,
        [id]
      );
    const addPerson = (id: string) =>
      q(
        `insert into users (id, email, name, user_type) values ($1, $1 || '@x', $1, 'human')`,
        [id]
      );

    it.each(["viewer", "editor", "admin"])(
      "invited as %s: seated in the open spaces, as the invitation said",
      async (role) => {
        const id = randomUUID();
        await addPerson(id);
        const { preview, accepted } = await accept(id, role);
        expect(await seatsOf(id)).toEqual(
          OPEN_NAMES.map((name) => ({ name, role }))
        );
        expect(preview).toMatchObject({
          type: "pod",
          spaceNames: OPEN_NAMES,
          spaces: OPEN_NAMES.map((name) => ({ name, role })),
        });
        expect(accepted).toMatchObject({
          type: "pod",
          workspacesJoined: 2,
          spaces: OPEN_NAMES.map((name) => ({ name, role })),
        });
      }
    );

    it("let back in after a removal: the open spaces again, no other", async () => {
      const id = randomUUID();
      await addPerson(id);
      await q(
        `insert into pod_members (user_id, pod_role, removed_at) values ($1, 'member', now())`,
        [id]
      );
      await accept(id, "editor");
      expect((await seatsOf(id)).map((s) => s.name)).toEqual(OPEN_NAMES);
    });

    it("a seat they already hold in a members-only space stays, and is not counted", async () => {
      const id = randomUUID();
      await addPerson(id);
      for (const ws of [idOf.get("Members only")!, WS_A])
        await q(
          `insert into workspace_members (id, workspace_id, user_id, role)
           values (gen_random_uuid(), $1, $2, 'viewer')`,
          [ws, id]
        );
      const { accepted } = await accept(id, "editor");
      expect(await seatsOf(id)).toEqual([
        { name: "Members only", role: "viewer" },
        { name: "Pia space", role: "editor" },
        { name: "Studio", role: "viewer" },
      ]);
      expect(accepted).toMatchObject({ workspacesJoined: 1 });
    });

    it("the form that sends the invite reads the same list; a member may not", async () => {
      expect(
        (await as(POD_OWNER).podInviteSpaces()).map((s) => s.name)
      ).toEqual(OPEN_NAMES);
      await expect(as(WS_ADMIN).podInviteSpaces()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
  });
});
