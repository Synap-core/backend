/**
 * An invite carries a TEAM ROLE (0608; founder, 29 Dec 2026: "member can
 * interact"). Driven through the REAL doors on PGlite with every
 * @synap/database table and the real 0505 + 0597 migrations (the five
 * default rows): `workspaces.createInvite` → `workspaces.acceptInvite` (the
 * one accept door) → a channel post (`channels.narrate`, which asks the gate
 * every post door asks).
 *
 *  - a pod invite with no pick gives Member: the space seat the accept makes
 *    is a viewer's that points to the Member row, and the invited member
 *    POSTS there (before 0608 the seat was a plain viewer's, refused);
 *  - CONTROL: the same invite with Viewer picked gives a plain viewer's seat,
 *    and the post is REFUSED, nothing written;
 *  - the pod seat stays a member's, never an admin's;
 *  - an invite never gives the Owner row.
 *
 * Stubbed: the CP (`fetch`), the event log and realtime emit, the audit line,
 * the person bridge, and the Synap AI reach (its own suite).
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
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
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
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
    recordInviteAcceptance: (invite: unknown, userId: string) =>
      call(actual.recordInviteAcceptance, invite, userId, h.db),
  };
});

vi.mock("./../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../trpc.js")>();
  return {
    ...actual,
    protectedProcedure: actual.t.procedure,
    workspaceProcedure: actual.t.procedure,
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../services/synap-ai-ceiling.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  grantSynapAiDefaultReach: vi.fn(async () => undefined),
  backfillManagedPodSynapAiReach: vi.fn(async () => undefined),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "@synap-core/core";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { router } from "../trpc.js";
import { workspacesRouter } from "./workspaces.js";
import { crudProcedures } from "./channels/crud.js";
import {
  assertRoleMayInteract,
  roleMayNotInteract,
} from "../utils/role-interaction.js";

const OWNER = "olga-owner";
const MIA = "mia-invited-member";
const VIC = "vic-invited-viewer";
const OSCAR = "oscar-owner-row";
const WS = randomUUID();
const POD_ADMIN = randomUUID();

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: WS,
  } as never);
const narrate = (userId: string) =>
  router({ narrate: crudProcedures.narrate }).createCaller({
    userId,
    authenticated: true,
    workspaceId: WS,
  } as never);

const rowId = async (systemKey: string) =>
  (
    await q<{ id: string }>(
      `select id from grant_roles where system_key = $1`,
      [systemKey]
    )
  ).rows[0]!.id;
const messageCount = async () =>
  Number(
    (await q<{ n: string }>(`select count(*)::text as n from messages`))
      .rows[0]!.n
  );

/** Invite `who` to the pod (the role picked, or none), and accept it. */
async function inviteAndJoin(who: string, teamRoleId?: string) {
  const created = await as(OWNER).createInvite({
    type: "pod",
    email: `${who}@x.test`,
    ...(teamRoleId ? { teamRoleId } : {}),
  });
  await as(who).acceptInvite({ token: created.token });
  const channel = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, title)
     values ($1,$2,$3,'run','active','Run')`,
    [channel, who, WS]
  );
  return channel;
}
const seatOf = async (who: string) =>
  (
    await q<{ role: string; team_role_id: string | null }>(
      `select role, team_role_id from workspace_members where workspace_id = $1 and user_id = $2`,
      [WS, who]
    )
  ).rows;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(migration("0505_grant_roles_pod_wide.sql"));
  await h.client!.exec(migration("0597_team_roles.sql"));
  for (const id of [OWNER, MIA, VIC, OSCAR])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$1,'human')`,
      [id, `${id}@x.test`]
    );
  for (const [id, name, slug] of [
    [WS, "Jobs", null],
    [POD_ADMIN, "Pod admin", "pod-admin"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings)
       values ($1,$2,$3,$4, jsonb_build_object('workspaceVisibility','pod_visible'))`,
      [id, name, OWNER, slug]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, OWNER]
    );
  }
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
}, 120_000);

beforeEach(() => {
  (config.server as { controlPlaneUrl?: string }).controlPlaneUrl =
    "https://cp.test";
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

describe("an invite gives the team role the inviter picked (default Member)", () => {
  it("an invited member (no pick) holds Member in the space and posts there", async () => {
    const channel = await inviteAndJoin(MIA);
    expect(await seatOf(MIA)).toEqual([
      { role: "viewer", team_role_id: await rowId("member") },
    ]);
    const pod = await q<{ pod_role: string }>(
      `select pod_role from pod_members where user_id = $1`,
      [MIA]
    );
    expect(pod.rows).toEqual([{ pod_role: "member" }]);
    const before = await messageCount();
    await expect(
      narrate(MIA).narrate({
        channelId: channel,
        content: "hello",
        role: "user",
      })
    ).resolves.toBeTruthy();
    expect(await messageCount()).toBe(before + 1);
  });

  it("with no role chosen, an invite to a space or to the pod gives Member", async () => {
    const made = [];
    for (const input of [
      { type: "pod" as const },
      { type: "workspace" as const, workspaceId: WS },
    ]) {
      const { token } = await as(OWNER).createInvite({
        ...input,
        email: `${randomUUID()}@x.test`,
      });
      expect(token).toBeTruthy();
      const [invite] = (
        await q<{ role: string; team_role_id: string | null }>(
          `select role, team_role_id from invites order by created_at desc, id limit 1`
        )
      ).rows;
      made.push(invite);
      await q(`delete from invites where team_role_id = $1`, [
        await rowId("member"),
      ]);
    }
    const member = { role: "viewer", team_role_id: await rowId("member") };
    expect(made).toEqual([member, member]);
  });

  it("CONTROL: an invited viewer (Viewer picked) holds a plain viewer's seat and is refused the post", async () => {
    const channel = await inviteAndJoin(VIC, await rowId("viewer"));
    expect(await seatOf(VIC)).toEqual([
      { role: "viewer", team_role_id: await rowId("viewer") },
    ]);
    const before = await messageCount();
    await expect(
      narrate(VIC).narrate({
        channelId: channel,
        content: "hello",
        role: "user",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: roleMayNotInteract("message.post"),
    });
    expect(await messageCount()).toBe(before);
    // Their seat at the pod holds it too, so a space opened to the pod later,
    // where they have no seat, is read and no more.
    const open = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings)
       values ($1,'Open later',$2, jsonb_build_object('workspaceVisibility','pod_visible'))`,
      [open, OWNER]
    );
    const says = (who: string) =>
      assertRoleMayInteract(who, "comment.create", { workspaceId: open }).then(
        () => "takes part",
        () => "only views"
      );
    expect(await says(VIC)).toBe("only views");
    expect(await says(MIA)).toBe("takes part");
    // Removed, then invited back as a Member: they come back as invited.
    await q(`update pod_members set removed_at = now() where user_id = $1`, [
      VIC,
    ]);
    await q(`delete from workspace_members where user_id = $1`, [VIC]);
    await inviteAndJoin(VIC, await rowId("member"));
    expect(await says(VIC)).toBe("takes part");
  });

  it("an invite never gives the Owner row", async () => {
    await expect(
      as(OWNER).createInvite({
        type: "pod",
        email: `${OSCAR}@x.test`,
        teamRoleId: await rowId("owner"),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
