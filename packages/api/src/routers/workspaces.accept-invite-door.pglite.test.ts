/**
 * ONE accept door (`acceptInviteFor`): the console's "Create account and join"
 * (`POST /api/hub/setup/accept-invite`) gives the same access, with the same
 * side effects, as a signed-in `workspaces.acceptInvite`.
 *
 * Before the door, the REST path wrote bare `workspace_members` rows: no
 * audit line, no `pod_members` row, and the CP's invite row was never told the
 * invite was accepted (it stayed pending for the inviter, forever).
 *
 * Driven through the REAL route / procedure → REAL `acceptInviteFor` → REAL SQL
 * on PGlite. Stubbed: Kratos admin (account creation), the CP (`fetch`, to
 * OBSERVE the lifecycle call), the event log, and `auditLog` (to OBSERVE the
 * audit line: its writer is a raw postgres client this file cannot reach).
 *
 * Also pinned (console-security #72, kept by the door): a pod invite seats the
 * person in the spaces open to the pod, never in a members-only one, nor in a
 * system space (pod-admin).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  audits: [] as Array<Record<string, unknown>>,
  nextIdentity: "",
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
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
    // The REAL helpers, on this PGlite: their default connection is the
    // package's own client, which the export swap above does not reach.
    recordInviteAcceptance: (invite: unknown, userId: string) =>
      call(actual.recordInviteAcceptance, invite, userId, h.db),
  };
});

vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kratosAdmin: {
    createIdentity: vi.fn(async () => ({ data: { id: h.nextIdentity } })),
    deleteIdentity: vi.fn(async () => ({})),
  },
}));

vi.mock("../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (opts: Record<string, unknown>) => {
    h.audits.push(opts);
    return null;
  }),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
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
  projectMembers,
  projects,
  resourceShares,
  syncGeneration,
  userPreferences,
} from "@synap/database/schema";
import { kratosAdmin } from "@synap/auth";
import { registerSetupRoutes } from "./hub-protocol/rest/setup.js";
import { workspacesRouter } from "./workspaces.js";
import { holdsNoSeat } from "../access/pod-access.js";

const OWNER = "owner-1";
const STUDIO = randomUUID();
const PLAZA = randomUUID();
const CLOSED = randomUUID();
const POD_ADMIN = randomUUID();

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

const owner = () =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: OWNER,
    workspaceId: STUDIO,
    workspaceRole: "owner",
  } as never);

const lifecycleCalls = () =>
  (vi.mocked(fetch).mock.calls as Array<[string, RequestInit]>)
    .filter(([url]) => String(url).endsWith("/internal/invites/lifecycle"))
    .map(([, init]) => JSON.parse(String(init.body)));

async function createAccountAndJoin(token: string, email: string) {
  const app = new OpenAPIHono();
  registerSetupRoutes(app as never);
  return app.request("/setup/accept-invite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: "a-long-password",
      inviteToken: token,
    }),
  });
}

const rowsOf = async (sql: string, params: unknown[]) =>
  (await h.client!.query<Record<string, unknown>>(sql, params)).rows;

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
    projects,
    projectMembers,
    // Who a person is on the pod asks whether a page was sent to them.
    resourceShares,
    syncGeneration,
    userPreferences,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  await h.client!.exec(
    `create unique index on invite_acceptances (invite_id);`
  );
  await h.client!.exec(`create unique index on pod_members (user_id);`);
  await h.client!.exec(`create unique index on user_preferences (user_id);`);
  for (const [id, name, slug, visibility] of [
    [STUDIO, "Studio", null, "pod_visible"],
    [PLAZA, "Plaza", null, "pod_visible"],
    [CLOSED, "Closed", null, "members"],
    [POD_ADMIN, "Pod admin", "pod-admin", "pod_visible"],
  ])
    await h.client!.query(
      `insert into workspaces (id, name, owner_id, settings, system_slug, created_at, updated_at)
       values ($1, $2, $3, jsonb_build_object('workspaceVisibility', $5::text), $4, now(), now())`,
      [id, name, OWNER, slug, visibility]
    );
  for (const ws of [STUDIO, PLAZA, CLOSED, POD_ADMIN])
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, OWNER]
    );
  await h.client!.query(
    `insert into users (id, email, name) values ($1, 'alice@example.com', 'Alice')`,
    [OWNER]
  );
  await h.client!.query(
    `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'owner')`,
    [randomUUID(), OWNER]
  );
});

beforeEach(() => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
    "https://cp.test";
  h.audits = [];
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
});

describe("Create account and join goes through the one accept door", () => {
  it("a workspace invite: member, audit line, CP told accepted, invite spent", async () => {
    const created = await owner().createInvite({
      type: "workspace",
      workspaceId: STUDIO,
      email: "bob@example.com",
      role: "editor",
    });
    h.nextIdentity = "bob-1";

    const res = await createAccountAndJoin(created.token, "bob@example.com");
    expect(res.status).toBe(200);

    expect(
      await rowsOf(
        `select role from workspace_members where workspace_id = $1 and user_id = $2`,
        [STUDIO, "bob-1"]
      )
    ).toEqual([{ role: "editor" }]);
    expect(h.audits).toEqual([
      expect.objectContaining({
        subjectType: "workspaceMember",
        action: "add",
        userId: "bob-1",
        workspaceId: STUDIO,
      }),
    ]);
    await vi.waitFor(() =>
      expect(lifecycleCalls()).toEqual([
        expect.objectContaining({
          inviteToken: created.token,
          event: "accepted",
          actorUserId: "bob-1",
        }),
      ])
    );
    expect(
      await rowsOf(`select id from invites where id = $1`, [created.id])
    ).toEqual([]);
  });

  it("a pod invite: pod member, every OPEN space, never a closed one or pod-admin, CP told", async () => {
    const created = await owner().createInvite({
      type: "pod",
      email: "carol@example.com",
      role: "admin",
    });
    h.nextIdentity = "carol-1";

    const res = await createAccountAndJoin(created.token, "carol@example.com");
    expect(res.status).toBe(200);

    const spaces = (
      await rowsOf(
        `select workspace_id from workspace_members where user_id = $1 order by workspace_id`,
        ["carol-1"]
      )
    ).map((r) => r.workspace_id);
    expect(spaces.sort()).toEqual([STUDIO, PLAZA].sort());
    expect(
      await rowsOf(`select pod_role from pod_members where user_id = $1`, [
        "carol-1",
      ])
    ).toEqual([{ pod_role: "member" }]);
    expect(h.audits).toHaveLength(2);
    await vi.waitFor(() =>
      expect(lifecycleCalls()).toEqual([
        expect.objectContaining({
          inviteToken: created.token,
          event: "accepted",
        }),
      ])
    );
  });

  it("parity: a signed-in acceptInvite makes the same audit line and CP call", async () => {
    await h.client!.query(
      `insert into users (id, email, name) values ('dan-1', 'dan@example.com', 'Dan')`
    );
    const created = await owner().createInvite({
      type: "workspace",
      workspaceId: PLAZA,
      email: "dan@example.com",
      role: "viewer",
    });
    const dan = workspacesRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: "dan-1",
      workspaceId: PLAZA,
    } as never);
    await expect(dan.acceptInvite({ token: created.token })).resolves.toEqual({
      status: "accepted",
      type: "workspace",
      workspaceId: PLAZA,
    });
    expect(h.audits).toEqual([
      expect.objectContaining({ userId: "dan-1", workspaceId: PLAZA }),
    ]);
    await vi.waitFor(() =>
      expect(lifecycleCalls()).toEqual([
        expect.objectContaining({
          inviteToken: created.token,
          event: "accepted",
        }),
      ])
    );
  });

  it("an account holds no seat until it accepts, and holds one the moment it has (the pod's kinds are for its people)", async () => {
    for (const [id, email, invite] of [
      [
        "seat-1",
        "seat1@example.com",
        { type: "workspace", workspaceId: PLAZA },
      ],
      ["seat-2", "seat2@example.com", { type: "pod" }],
    ] as const) {
      await h.client!.query(
        `insert into users (id, email, name, user_type) values ($1, $2, 'New', 'human')`,
        [id, email]
      );
      const created = await owner().createInvite({
        ...invite,
        email,
        role: invite.type === "pod" ? "admin" : "editor",
      } as never);
      const ctx = { userId: id };
      expect(await holdsNoSeat(ctx), `${id} before`).toBe(true);
      await workspacesRouter
        .createCaller({
          db: h.db,
          authenticated: true,
          userId: id,
          workspaceId: PLAZA,
        } as never)
        .acceptInvite({ token: created.token });
      expect(await holdsNoSeat(ctx), `${id} after`).toBe(false);
    }
  });

  it("a pod invite sends the member's access and reports when the CP linked Synap Cloud", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, cloudLinked: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      )
    );
    await h.client!.query(
      `insert into users (id, email, name) values ('gil-1', 'gil@example.com', 'Gil')`
    );
    const created = await owner().createInvite({
      type: "pod",
      email: "gil@example.com",
      role: "editor",
    });
    const gil = workspacesRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: "gil-1",
      workspaceId: STUDIO,
    } as never);
    await expect(
      gil.acceptInvite({ token: created.token })
    ).resolves.toMatchObject({
      status: "accepted",
      type: "pod",
      cloudLinked: true,
    });
    expect(lifecycleCalls()).toEqual([
      expect.objectContaining({
        inviteToken: created.token,
        access: expect.objectContaining({ podRole: "member" }),
      }),
    ]);
    // Kept for the page the person comes back to after Synap Cloud.
    expect(
      await rowsOf(
        `select ui_preferences ? 'cloudLinkRecordedAt' as kept from user_preferences where user_id = $1`,
        ["gil-1"]
      )
    ).toEqual([{ kept: true }]);
  });

  it("a CP that fails or does not link leaves the join whole and no cloudLinked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 500 }))
    );
    await h.client!.query(
      `insert into users (id, email, name) values ('fay-1', 'fay@example.com', 'Fay')`
    );
    const created = await owner().createInvite({
      type: "pod",
      email: "fay@example.com",
      role: "editor",
    });
    const fay = workspacesRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: "fay-1",
      workspaceId: STUDIO,
    } as never);
    const result = await fay.acceptInvite({ token: created.token });
    expect(result).toMatchObject({ status: "accepted", type: "pod" });
    expect(result).not.toHaveProperty("cloudLinked");
    expect(
      await rowsOf(`select pod_role from pod_members where user_id = $1`, [
        "fay-1",
      ])
    ).toEqual([{ pod_role: "member" }]);
  });
});

describe("an invite of a type this version does not know gives nothing", () => {
  /** A row a newer version wrote: made as a pod invite, then retyped. */
  async function unknownInvite(email: string) {
    const created = await owner().createInvite({
      type: "pod",
      email,
      role: "viewer",
    });
    await h.client!.query(
      `update invites set type = 'from_a_newer_pod' where id = $1`,
      [created.id]
    );
    h.audits = [];
    return created;
  }
  const accessOf = async (userId: string) => ({
    spaces: await rowsOf(
      `select workspace_id from workspace_members where user_id = $1`,
      [userId]
    ),
    pod: await rowsOf(`select pod_role from pod_members where user_id = $1`, [
      userId,
    ]),
  });
  const typeOf = (id: string) =>
    rowsOf(`select type from invites where id = $1`, [id]);

  it("a signed-in accept is refused: no seat, no trace, the invite unspent", async () => {
    await h.client!.query(
      `insert into users (id, email, name) values ('eve-1', 'eve@example.com', 'Eve')`
    );
    const invite = await unknownInvite("eve@example.com");
    const eve = workspacesRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: "eve-1",
      workspaceId: null,
    } as never);

    await expect(
      eve.acceptInvite({ token: invite.token })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    expect(await accessOf("eve-1")).toEqual({ spaces: [], pod: [] });
    expect(await typeOf(invite.id)).toEqual([{ type: "from_a_newer_pod" }]);
    expect(h.audits).toEqual([]);
    expect(lifecycleCalls()).toEqual([]);
  });

  it("Create account and join is refused before any account is made", async () => {
    const invite = await unknownInvite("frank@example.com");
    h.nextIdentity = "frank-1";
    vi.mocked(kratosAdmin.createIdentity).mockClear();

    const res = await createAccountAndJoin(invite.token, "frank@example.com");

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "INVITE_TYPE_UNKNOWN" });
    expect(kratosAdmin.createIdentity).not.toHaveBeenCalled();
    expect(await accessOf("frank-1")).toEqual({ spaces: [], pod: [] });
    expect(await typeOf(invite.id)).toEqual([{ type: "from_a_newer_pod" }]);
  });

  it("its preview is never drawn as a pod invite", async () => {
    const invite = await unknownInvite("grace@example.com");
    await expect(
      owner().previewInvite({ token: invite.token })
    ).resolves.toBeNull();
  });
});
