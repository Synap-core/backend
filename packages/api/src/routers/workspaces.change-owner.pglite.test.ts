/**
 * "Change the owner" (founder, 15 Dec 2026): the owner invites an email to own
 * the pod; the invitee accepts; at once the invitee is the owner and the old
 * owner an admin. And only the owner grants or removes pod admin.
 *
 * Driven through the REAL router (`workspaces.changeOwner`, `acceptInvite`,
 * `setPodAdmin`, `updateMemberRole`, `removeFromPod`, `addMember`,
 * `createInvite`) → the REAL
 * accept door → the REAL `handOverPodOwnership` transaction → REAL SQL on
 * PGlite, with the REAL one-owner trigger (migration 0528). Stubbed: the
 * governance gate (granted; what is tested is the owner rule BEHIND it), the
 * event log, the CP (`fetch`), `auditLog` and the old owner's notice (both
 * OBSERVED).
 *
 * Each case pins a rule a revert would break:
 *   - a pod admin who is not the owner cannot start a change of owner;
 *   - the wrong email, or a session with no email, cannot accept it;
 *   - after acceptance the pod has exactly one owner, the old owner is an
 *     admin, the pod-visible space follows, a private one does not, and the
 *     managed mark names the old owner;
 *   - a second owner row is refused by the trigger;
 *   - an admin cannot grant, change or remove pod admin; the owner can.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  audits: [] as Array<Record<string, unknown>>,
  notices: [] as Array<Record<string, unknown>>,
  /** `setPodGovernanceMode` calls (the mode writer, OBSERVED). */
  modes: [] as Array<Record<string, unknown>>,
  /** pg-boss sends (OBSERVED). */
  queued: [] as Array<{ queue: string; data: unknown; options: unknown }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  const call = (fn: unknown, ...args: unknown[]) =>
    (fn as (...a: unknown[]) => Promise<unknown>)(...args);
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    ensureTeamPersonForMember: async () => undefined,
    detachTeamMemberFacet: async () => undefined,
    setPodGovernanceMode: async (
      _db: unknown,
      input: Record<string, unknown>
    ) => {
      h.modes.push(input);
      return { mode: input.mode, switches: {} };
    },
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
    // The REAL helpers, on this PGlite (their default connection is the
    // package's own client, which the export swap above does not reach).
    // The connection it is handed wins: the accept door passes the
    // hand-over's transaction.
    recordInviteAcceptance: (invite: unknown, userId: string, conn?: unknown) =>
      call(actual.recordInviteAcceptance, invite, userId, conn ?? h.db),
  };
});

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, data: unknown, options: unknown) => {
      h.queued.push({ queue, data, options });
      return "job-id";
    },
  }),
}));

vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

vi.mock("../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  }),
}));

vi.mock("../notifications/pod-ownership-notice.js", () => ({
  notifyPodOwnershipHandedOver: vi.fn(async (args: Record<string, unknown>) => {
    h.notices.push(args);
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { config } from "@synap-core/core";
import {
  workspaces,
  workspaceMembers,
  apiKeys,
  users,
  invites,
  grantRoles,
  inviteAcceptances,
  podMembers,
  podSettings,
  projects,
  projectMembers,
  syncGeneration,
  automations,
} from "@synap/database/schema";
import { workspacesRouter } from "./workspaces.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0528 = readFileSync(
  resolve(HERE, "../../../database/migrations/0528_pod_admin_one_owner.sql"),
  "utf8"
);

const OPERATOR = "operator-1";
const STAFF = "staff-1"; // a pod admin, not the owner
const CLIENT = "client-1"; // already on the pod (editor in Studio)
const STRANGER = "stranger-1";
const NO_EMAIL = "no-email-1";
const UNVERIFIED = "unverified-1"; // the invited email, never confirmed
const AGENT = "agent-1"; // an agent account with a confirmed email
const POD_ADMIN = randomUUID();
const STUDIO = randomUUID(); // pod-visible
const PRIVATE = randomUUID(); // the operator's private space

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const dflt =
      c.name === "id" && type === "uuid" ? " default gen_random_uuid()" : "";
    const now =
      type.startsWith("timestamp") && c.hasDefault ? " default now()" : "";
    return `"${c.name}" ${type}${dflt}${now}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: STUDIO,
  } as never);

const rowsOf = async (sql: string, params: unknown[] = []) =>
  (await h.client!.query<Record<string, unknown>>(sql, params)).rows;
const roleIn = async (ws: string, user: string) =>
  (
    await rowsOf(
      `select role from workspace_members where workspace_id = $1 and user_id = $2`,
      [ws, user]
    )
  )[0]?.role ?? null;
const ownersOf = async (ws: string) =>
  (
    await rowsOf(
      `select user_id from workspace_members where workspace_id = $1 and role = 'owner' order by user_id`,
      [ws]
    )
  ).map((r) => r.user_id);

beforeAll(async () => {
  for (const t of [
    workspaces,
    workspaceMembers,
    apiKeys,
    users,
    invites,
    // An invite reads the team role it gives (0608).
    grantRoles,
    inviteAcceptances,
    podMembers,
    podSettings,
    projects,
    projectMembers,
    syncGeneration,
    // Removing a member pauses what ran for them in the space.
    automations,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  await h.client!.exec(`
    create unique index on invite_acceptances (invite_id);
    create unique index on pod_members (user_id);
    create unique index on workspace_members (workspace_id, user_id);
  `);
  await h.client!.exec(M0528);
});

beforeEach(async () => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
    "https://cp.test";
  h.audits = [];
  h.notices = [];
  h.modes = [];
  h.queued = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ sent: true, ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
    )
  );
  await h.client!.exec(`
    delete from invite_acceptances; delete from invites;
    delete from workspace_members; delete from pod_members;
    delete from pod_settings; delete from workspaces; delete from users;
  `);
  for (const [id, name, slug, settings] of [
    [POD_ADMIN, "Pod admin", "pod-admin", "{}"],
    [STUDIO, "Studio", null, `{"workspaceVisibility":"pod_visible"}`],
    [PRIVATE, "Private", null, "{}"],
  ])
    await h.client!.query(
      `insert into workspaces (id, name, owner_id, settings, system_slug, created_at, updated_at)
       values ($1, $2, $3, $4::jsonb, $5, now(), now())`,
      [id, name, OPERATOR, settings, slug]
    );
  for (const [ws, user, role] of [
    [POD_ADMIN, OPERATOR, "owner"],
    [POD_ADMIN, STAFF, "admin"],
    [STUDIO, OPERATOR, "owner"],
    [STUDIO, STAFF, "admin"],
    [STUDIO, CLIENT, "editor"],
    [PRIVATE, OPERATOR, "owner"],
  ])
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  for (const [id, email, verified] of [
    [OPERATOR, "operator@agency.test", true],
    [STAFF, "staff@agency.test", true],
    [CLIENT, "client@acme.test", true],
    [STRANGER, "stranger@else.test", true],
    [NO_EMAIL, null, false],
    [UNVERIFIED, "pending@acme.test", false],
  ])
    await h.client!.query(
      `insert into users (id, email, name, user_type, email_verified) values ($1, $2, $1, 'human', $3)`,
      [id, email, verified]
    );
  await h.client!.query(
    `insert into users (id, email, name, user_type, email_verified) values ($1, 'bot@acme.test', 'Bot', 'agent', true)`,
    [AGENT]
  );
  for (const [user, role] of [
    [OPERATOR, "owner"],
    [CLIENT, "member"],
  ])
    await h.client!.query(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, $3)`,
      [randomUUID(), user, role]
    );
});

const emailCalls = () =>
  (vi.mocked(fetch).mock.calls as Array<[string, RequestInit]>)
    .filter(([url]) => String(url).endsWith("/internal/invite-email"))
    .map(([, init]) => JSON.parse(String(init.body)));
const lifecycleCalls = () =>
  (vi.mocked(fetch).mock.calls as Array<[string, RequestInit]>)
    .filter(([url]) => String(url).endsWith("/internal/invites/lifecycle"))
    .map(([, init]) => JSON.parse(String(init.body)));

describe("changeOwner: only the owner starts it", () => {
  it("a pod admin who is not the owner is refused, and no invite is made", async () => {
    await expect(
      as(STAFF).changeOwner({ email: "client@acme.test" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await rowsOf(`select id from invites`)).toEqual([]);
  });

  it("the owner makes ONE ownership invite, emailed with role owner", async () => {
    const res = await as(OPERATOR).changeOwner({ email: "Client@Acme.test" });
    expect(res.emailSent).toBe(true);
    expect(
      await rowsOf(`select type, role, email, invited_by from invites`)
    ).toEqual([
      {
        type: "pod",
        role: "owner",
        email: "client@acme.test",
        invited_by: OPERATOR,
      },
    ]);
    expect(emailCalls()).toEqual([
      expect.objectContaining({ type: "pod", role: "owner" }),
    ]);
    // One at a time.
    await expect(
      as(OPERATOR).changeOwner({ email: "other@acme.test" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // The owner sees it waiting; an admin may not cancel it.
    const seen = await as(OPERATOR).ownerChange();
    expect(seen).toMatchObject({
      isOwner: true,
      pending: { id: res.id, email: "client@acme.test" },
      managedBy: null,
    });
    await expect(as(STAFF).revokeInvite({ id: res.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("accepting it: the invited email only", () => {
  it("another account is refused and nothing moves", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await expect(as(STRANGER).acceptInvite({ token })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await ownersOf(POD_ADMIN)).toEqual([OPERATOR]);
  });

  it("a session with no email is refused and nothing moves", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await expect(as(NO_EMAIL).acceptInvite({ token })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await ownersOf(POD_ADMIN)).toEqual([OPERATOR]);
    expect(await roleIn(POD_ADMIN, NO_EMAIL)).toBeNull();
  });
});

describe("accepting it: a confirmed email only", () => {
  it("the invited email, never confirmed, is refused and nothing moves", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "pending@acme.test",
    });
    await expect(as(UNVERIFIED).acceptInvite({ token })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await ownersOf(POD_ADMIN)).toEqual([OPERATOR]);
    expect(await roleIn(POD_ADMIN, UNVERIFIED)).toBeNull();
    // The invite is still there to accept once the email is confirmed.
    expect(await rowsOf(`select email from invites`)).toEqual([
      { email: "pending@acme.test" },
    ]);
  });

  it("an agent account never accepts it, even with the invited email", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "bot@acme.test",
    });
    await expect(as(AGENT).acceptInvite({ token })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await ownersOf(POD_ADMIN)).toEqual([OPERATOR]);
    expect(await roleIn(POD_ADMIN, AGENT)).toBeNull();
  });
});

describe("accepting it: the pod changes hands at once", () => {
  it("one owner (the invitee), the old owner admin, spaces follow, managed mark set", async () => {
    const { token, id } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await expect(as(CLIENT).acceptInvite({ token })).resolves.toMatchObject({
      status: "accepted",
      type: "pod",
      becameOwner: true,
    });

    // The pod: exactly one owner, the old one an admin, the space's owner_id.
    expect(await ownersOf(POD_ADMIN)).toEqual([CLIENT]);
    expect(await roleIn(POD_ADMIN, OPERATOR)).toBe("admin");
    expect(await roleIn(POD_ADMIN, STAFF)).toBe("admin");
    // The pod-visible space follows (the editor is promoted); the private
    // space stays the old owner's and the new owner does not enter it.
    expect(await ownersOf(STUDIO)).toEqual([CLIENT]);
    expect(await roleIn(STUDIO, OPERATOR)).toBe("admin");
    expect(await ownersOf(PRIVATE)).toEqual([OPERATOR]);
    expect(await roleIn(PRIVATE, CLIENT)).toBeNull();
    expect(await rowsOf(`select id, owner_id from workspaces`)).toEqual(
      expect.arrayContaining([
        { id: POD_ADMIN, owner_id: CLIENT },
        { id: STUDIO, owner_id: CLIENT },
        { id: PRIVATE, owner_id: OPERATOR },
      ])
    );
    // pod_members follows; the mark names the old owner.
    expect(
      await rowsOf(
        `select user_id, pod_role, removed_at from pod_members order by user_id`
      )
    ).toEqual([
      { user_id: CLIENT, pod_role: "owner", removed_at: null },
      { user_id: OPERATOR, pod_role: "admin", removed_at: null },
    ]);
    const [settings] = await rowsOf(`select settings from pod_settings`);
    expect(
      (settings!.settings as { managedBy: Record<string, unknown> }).managedBy
    ).toMatchObject({ userId: OPERATOR, ownerUserId: CLIENT, inviteId: id });
    // The invite is spent, the acceptance recorded, the audit line and the
    // old owner's notice written.
    expect(await rowsOf(`select id from invites`)).toEqual([]);
    expect(
      await rowsOf(
        `select user_id from invite_acceptances where invite_id = $1`,
        [id]
      )
    ).toEqual([{ user_id: CLIENT }]);
    expect(h.audits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: CLIENT,
          data: expect.objectContaining({
            change: "ownership_transferred",
            fromUserId: OPERATOR,
          }),
        }),
      ])
    );
    expect(h.notices).toEqual([
      expect.objectContaining({ oldOwnerUserId: OPERATOR }),
    ]);

    // The CP is told who owns the pod now (access model I1): the "accepted"
    // event carries the pod's own projection of the new owner and of the old
    // one, read after the hand-over committed. The CP finds the new owner by
    // the invite's email on its side; the old owner by this email.
    await vi.waitFor(() => expect(lifecycleCalls()).toHaveLength(1));
    const [told] = lifecycleCalls();
    expect(told).toMatchObject({ inviteToken: token, event: "accepted" });
    expect(told.ownership.ownerAccess).toMatchObject({
      podRole: "owner",
      workspaceScopes: [{ workspaceId: STUDIO, role: "owner" }],
    });
    expect(told.ownership.previousOwner).toEqual({
      email: "operator@agency.test",
      access: expect.objectContaining({ podRole: "admin" }),
    });
    expect(told.ownership.previousOwner.access.workspaceScopes).toEqual(
      expect.arrayContaining([
        { workspaceId: STUDIO, role: "admin" },
        { workspaceId: PRIVATE, role: "owner" },
      ])
    );

    // The old owner now reads it as an admin, managed by them.
    await expect(as(OPERATOR).ownerChange()).resolves.toMatchObject({
      isOwner: false,
      managedBy: { userId: OPERATOR },
    });
    // And may no longer start one.
    await expect(
      as(OPERATOR).changeOwner({ email: "operator2@agency.test" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("somebody else's own space open to the pod stays theirs, with no seat of theirs before", async () => {
    await rowsOf(`update workspaces set owner_id = $2 where id = $1`, [
      STUDIO,
      STAFF,
    ]);
    await rowsOf(`delete from workspace_members where workspace_id = $1`, [
      STUDIO,
    ]);
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await as(CLIENT).acceptInvite({ token });
    expect(new Set(await ownersOf(STUDIO))).toEqual(new Set([STAFF, CLIENT]));
    expect(await roleIn(STUDIO, OPERATOR)).toBe("admin");
    expect(
      await rowsOf(`select owner_id from workspaces where id = $1`, [STUDIO])
    ).toEqual([{ owner_id: STAFF }]);
  });

  it("a person new to the pod joins as its owner", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "stranger@else.test",
    });
    await expect(as(STRANGER).acceptInvite({ token })).resolves.toMatchObject({
      becameOwner: true,
    });
    expect(await ownersOf(POD_ADMIN)).toEqual([STRANGER]);
    expect(await roleIn(POD_ADMIN, OPERATOR)).toBe("admin");
    expect(await roleIn(STUDIO, STRANGER)).toBe("owner");
    expect(await roleIn(PRIVATE, STRANGER)).toBeNull();
    expect(
      await rowsOf(`select pod_role from pod_members where user_id = $1`, [
        STRANGER,
      ])
    ).toEqual([{ pod_role: "owner" }]);
  });

  it("an invite whose sender no longer owns the pod is refused", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    // Ownership moved meanwhile (by hand here): the invite is stale.
    await h.client!.exec(`
      update workspace_members set role = 'admin' where workspace_id = '${POD_ADMIN}' and user_id = '${OPERATOR}';
      update workspace_members set role = 'owner' where workspace_id = '${POD_ADMIN}' and user_id = '${STAFF}';
    `);
    await expect(as(CLIENT).acceptInvite({ token })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await ownersOf(POD_ADMIN)).toEqual([STAFF]);
    // Nothing changed hands, so the CP is told nothing.
    await new Promise((r) => setTimeout(r, 50));
    expect(lifecycleCalls()).toEqual([]);
  });
});

describe("passing the pod on again keeps who manages it", () => {
  it("a second change of owner keeps the manager, the date and the mode", async () => {
    const first = await as(OPERATOR).changeOwner({ email: "client@acme.test" });
    await as(CLIENT).acceptInvite({ token: first.token });
    const [afterFirst] = await rowsOf(`select settings from pod_settings`);
    const mark1 = (
      afterFirst!.settings as { managedBy: Record<string, unknown> }
    ).managedBy;
    expect(mark1).toMatchObject({ userId: OPERATOR, ownerUserId: CLIENT });
    // The mode was set once, in the manager's name.
    expect(h.modes).toEqual([{ mode: "optimistic", userId: OPERATOR }]);

    // The client passes the pod on.
    const second = await as(CLIENT).changeOwner({
      email: "stranger@else.test",
    });
    await expect(
      as(STRANGER).acceptInvite({ token: second.token })
    ).resolves.toMatchObject({ becameOwner: true });

    expect(await ownersOf(POD_ADMIN)).toEqual([STRANGER]);
    const [afterSecond] = await rowsOf(`select settings from pod_settings`);
    expect(
      (afterSecond!.settings as { managedBy: Record<string, unknown> })
        .managedBy
    ).toEqual({
      ...mark1,
      ownerUserId: STRANGER,
      inviteId: second.id,
    });
    // The mode was not reset, nor written in the client's name.
    expect(h.modes).toHaveLength(1);
  });
});

describe("two taps on Change the owner file one invite", () => {
  it("two at once: one invite, the other is told one is waiting", async () => {
    const results = await Promise.allSettled([
      as(OPERATOR).changeOwner({ email: "client@acme.test" }),
      as(OPERATOR).changeOwner({ email: "stranger@else.test" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find(
      (r) => r.status === "rejected"
    ) as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "CONFLICT" });
    expect(await rowsOf(`select id from invites`)).toHaveLength(1);
  });
});

describe("the control plane hears the new owner, even after a failed try", () => {
  it("a lost notice is queued to be retried with backoff, with the same body", async () => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).endsWith("/internal/invites/lifecycle")
        ? new Response("down", { status: 503 })
        : new Response(JSON.stringify({ sent: true, ok: true }), {
            status: 200,
          })
    );
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await as(CLIENT).acceptInvite({ token });
    await vi.waitFor(() => expect(h.queued).toHaveLength(1));
    expect(h.queued[0]).toMatchObject({
      queue: "cp-invite-lifecycle-retry",
      data: {
        body: {
          inviteToken: token,
          event: "accepted",
          ownership: { ownerAccess: { podRole: "owner" } },
        },
      },
      options: { retryLimit: 8, retryBackoff: true },
    });
  });

  it("a permanent refusal (409) is not queued: it would fail again", async () => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).endsWith("/internal/invites/lifecycle")
        ? new Response(JSON.stringify({ code: "not_ownership_invite" }), {
            status: 409,
          })
        : new Response(JSON.stringify({ sent: true, ok: true }), {
            status: 200,
          })
    );
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await as(CLIENT).acceptInvite({ token });
    await vi.waitFor(() => expect(lifecycleCalls()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(h.queued).toEqual([]);
  });

  it("a notice the CP took is not queued again", async () => {
    const { token } = await as(OPERATOR).changeOwner({
      email: "client@acme.test",
    });
    await as(CLIENT).acceptInvite({ token });
    await vi.waitFor(() => expect(lifecycleCalls()).toHaveLength(1));
    expect(h.queued).toEqual([]);
  });
});

describe("one owner per pod", () => {
  it("a second owner row in pod-admin is refused by the trigger", async () => {
    await expect(
      h.client!.query(
        `update workspace_members set role = 'owner' where workspace_id = $1 and user_id = $2`,
        [POD_ADMIN, STAFF]
      )
    ).rejects.toThrow(/exactly one owner/);
    expect(await ownersOf(POD_ADMIN)).toEqual([OPERATOR]);
  });

  it("addMember never seats a second owner in pod-admin", async () => {
    await expect(
      as(OPERATOR).addMember({
        workspaceId: POD_ADMIN,
        userId: CLIENT,
        role: "owner",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await ownersOf(POD_ADMIN)).toEqual([OPERATOR]);
  });
});

describe("only the owner grants or removes pod admin", () => {
  it("an admin cannot make someone a pod admin, by either door", async () => {
    await expect(
      as(STAFF).setPodAdmin({ userId: CLIENT, admin: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
      [randomUUID(), POD_ADMIN, CLIENT]
    );
    await expect(
      as(STAFF).updateMemberRole({
        workspaceId: POD_ADMIN,
        userId: CLIENT,
        role: "admin",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleIn(POD_ADMIN, CLIENT)).toBe("viewer");
    // Nor by inviting an email into the pod-admin space.
    await expect(
      as(STAFF).createInvite({
        type: "workspace",
        workspaceId: POD_ADMIN,
        email: "friend@agency.test",
        role: "admin",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await rowsOf(`select id from invites`)).toEqual([]);
  });

  it("an admin cannot remove a pod admin, by any door", async () => {
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'admin')`,
      [randomUUID(), POD_ADMIN, CLIENT]
    );
    await expect(
      as(STAFF).setPodAdmin({ userId: CLIENT, admin: false })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(STAFF).removeMember({ workspaceId: POD_ADMIN, userId: CLIENT })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      as(STAFF).removeFromPod({ userId: CLIENT })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roleIn(POD_ADMIN, CLIENT)).toBe("admin");
  });

  it("the owner makes and removes a pod admin", async () => {
    await expect(
      as(OPERATOR).setPodAdmin({ userId: CLIENT, admin: true })
    ).resolves.toEqual({ status: "updated" });
    expect(await roleIn(POD_ADMIN, CLIENT)).toBe("admin");
    await expect(
      as(OPERATOR).setPodAdmin({ userId: CLIENT, admin: false })
    ).resolves.toEqual({ status: "updated" });
    expect(await roleIn(POD_ADMIN, CLIENT)).toBeNull();
  });

  it("an admin keeps their rights in an ordinary space", async () => {
    await expect(
      as(STAFF).updateMemberRole({
        workspaceId: STUDIO,
        userId: CLIENT,
        role: "viewer",
      })
    ).resolves.toMatchObject({ status: "updated" });
    expect(await roleIn(STUDIO, CLIENT)).toBe("viewer");
  });
});
