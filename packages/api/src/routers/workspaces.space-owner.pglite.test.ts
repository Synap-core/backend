/**
 * Who owns a space (`utils/space-owner.ts`), asked at every door that lets the
 * space's owner in, on PGlite with the real rules: its rows, the list, the live
 * stream, its rooms and who hears them, writing, its records, the archive and
 * what it shares. The seats are changed through the real router.
 *
 * Stubbed as in `workspaces.member-role-guard.pglite.test.ts`: the governance
 * gate, Kratos, the connection teardown, the audit write, `fetch` and the event
 * store. The search index's list of spaces composes the same rule
 * (`space-owner-one-rule.tripwire.test.ts`).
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

import { and, eq } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  handOverNamedSpaces,
  isNamedOwner,
  podParticipantWhere,
  userVisibleWhere,
} from "@synap/database";
import { canJoinRoom, canRead, userPrincipal } from "../access/door.js";
import { ownsWorkspace } from "../services/sharing/share-service.js";
import {
  channelVisibilityWhere,
  listChannelAudienceUserIds,
} from "../utils/channel-visibility.js";
import { canArchiveWorkspace } from "../utils/workspace-archive.js";
import { getUserWorkspaceIds } from "../utils/workspace-membership.js";
import { mayWorkOnRecord } from "../utils/record-write-rule.js";
import {
  isLastOwner,
  materializePodAdminsIntoWorkspace,
} from "../utils/workspace-role.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { workspacesRouter } from "./workspaces.js";

const POD_ADMIN_WS = randomUUID();
const POD_OWNER = randomUUID();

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

type Db = Parameters<typeof listChannelAudienceUserIds>[0];
const db = () => h.db as Db;

/** A space named after `owner`, with exactly these seats, a room and a record. */
async function space(owner: string, seats: Array<[string, string]>) {
  const [ws, room, record] = [randomUUID(), randomUUID(), randomUUID()];
  await person(owner);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [ws, owner]
  );
  for (const [userId, role] of seats) {
    await person(userId);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, $3)`,
      [ws, userId, role]
    );
  }
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, title)
     values ($1, $2, $3, 'group', 'Room')`,
    [room, POD_OWNER, ws]
  );
  return { ws, room, record };
}

type Space = Awaited<ReturnType<typeof space>>;

/** What each door that lets in "the owner of the space" answers `userId`. */
async function doors({ ws, room, record }: Space, userId: string) {
  const kept = { id: record, userId: POD_OWNER, workspaceId: ws };
  const list = await db()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(
      and(
        eq(schema.workspaces.id, ws),
        userVisibleWhere(schema.workspaces.id, userId)
      )
    );
  const rooms = await db()
    .select({ id: schema.channels.id })
    .from(schema.channels)
    .where(and(eq(schema.channels.id, room), channelVisibilityWhere(userId)));
  const me = userPrincipal(userId);
  return {
    "reads its rows": list.length === 1,
    "has it in their list": (await getUserWorkspaceIds(userId)).includes(ws),
    "reads the space": await canRead(me, { workspace: ws }),
    "hears it live": await canJoinRoom(me, `workspace:${ws}`),
    "reads its room": rooms.length === 1,
    "hears its room": (await listChannelAudienceUserIds(db(), room)).includes(
      userId
    ),
    "writes in it": await assertWorkspaceWrite(h.db, userId, {
      workspaceId: ws,
    }).then(
      () => true,
      () => false
    ),
    "works on its records": await mayWorkOnRecord(
      kept,
      userId,
      "record.write_result"
    ),
    "archives it": await canArchiveWorkspace(
      (
        await q<{ id: string; ownerId: string }>(
          `select id, owner_id as "ownerId" from workspaces where id = $1`,
          [ws]
        )
      )[0]!,
      userId
    ),
    "decides what it shares": await ownsWorkspace(
      h.db as Parameters<typeof ownsWorkspace>[0],
      userId,
      ws
    ),
  };
}

const every = (of: Record<string, boolean>, answer: boolean) =>
  Object.fromEntries(Object.keys(of).map((k) => [k, answer]));

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index on pod_members (user_id);
     create unique index on workspace_members (workspace_id, user_id);`
  );
  for (const id of [POD_OWNER]) await person(id);
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings)
     values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_WS, POD_OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'owner')`,
    [POD_ADMIN_WS, POD_OWNER]
  );
}, 120_000);

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

describe("who owns a space", () => {
  it("the person it names, with no seat, while nobody holds an owner's seat", async () => {
    const [named, admin] = [randomUUID(), randomUUID()];
    const alone = await space(named, []);
    const withAnAdmin = await space(named, [[admin, "admin"]]);
    for (const s of [alone, withAnAdmin]) {
      const answers = await doors(s, named);
      expect(answers).toEqual(every(answers, true));
    }
  });

  it("the owners seated there, when the person it names holds no seat", async () => {
    const [named, other] = [randomUUID(), randomUUID()];
    const s = await space(named, [
      [named, "owner"],
      [other, "owner"],
    ]);
    const before = await doors(s, named);
    expect(before).toEqual(every(before, true));
    // While the name counts, what is the owner's alone stays with it.
    const second = await doors(s, other);
    expect(second["writes in it"]).toBe(true);
    expect(second["archives it"]).toBe(false);
    expect(second["decides what it shares"]).toBe(false);
    expect(await isNamedOwner(h.db, s.ws, named)).toBe(true);
    expect(await isNamedOwner(h.db, s.ws, other)).toBe(false);

    await as(other).removeMember({ workspaceId: s.ws, userId: named });

    const after = await doors(s, named);
    expect(after).toEqual(every(after, false));
    const theirs = await doors(s, other);
    expect(theirs).toEqual(every(theirs, true));
    // The name followed the seat (`handOverNamedSpaces`): the owner seated
    // there is the person named now.
    expect(await isNamedOwner(h.db, s.ws, other)).toBe(true);
    expect(await isNamedOwner(h.db, s.ws, named)).toBe(false);
    // And they take part in the pod no more through it.
    const [still] = await db()
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.id, named), podParticipantWhere(named)));
    expect(still).toBeUndefined();
  });

  it("the person it names, made a viewer: they read, and own it no more", async () => {
    const [named, other] = [randomUUID(), randomUUID()];
    const s = await space(named, [
      [named, "owner"],
      [other, "owner"],
    ]);
    await as(other).updateMemberRole({
      workspaceId: s.ws,
      userId: named,
      role: "viewer",
    });
    const answers = await doors(s, named);
    expect(answers["reads its rows"]).toBe(true);
    expect(answers["writes in it"]).toBe(false);
    expect(answers["archives it"]).toBe(false);
    expect(answers["decides what it shares"]).toBe(false);
    expect((await doors(s, other))["decides what it shares"]).toBe(true);
  });

  it("still the person it names, when the pod seats its own owner there", async () => {
    const [named, editor] = [randomUUID(), randomUUID()];
    const s = await space(named, [[editor, "editor"]]);
    await materializePodAdminsIntoWorkspace(s.ws);
    const answers = await doors(s, named);
    expect(answers).toEqual(every(answers, true));
    expect((await doors(s, POD_OWNER))["decides what it shares"]).toBe(false);
  });

  it("the pod owner, in their own spaces, whatever an agent's seat says", async () => {
    const agent = randomUUID();
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id)
       values ($1, $1 || '@x', 'Agent', 'agent', $2)`,
      [agent, POD_OWNER]
    );
    const s = await space(POD_OWNER, [[agent, "owner"]]);
    const answers = await doors(s, POD_OWNER);
    expect(answers).toEqual(every(answers, true));
    expect((await doors(s, agent))["decides what it shares"]).toBe(true);
  });

  it("the name goes to the next PERSON seated as owner, never to an agent's older seat", async () => {
    const [named, agent, next] = [randomUUID(), randomUUID(), randomUUID()];
    await q(
      `insert into users (id, email, name, user_type)
       values ($1, $1 || '@x', 'Agent', 'agent')`,
      [agent]
    );
    const s = await space(named, [
      [named, "owner"],
      [agent, "owner"],
      [next, "owner"],
    ]);
    // The agent's seat is the oldest owner seat after the person named.
    await q(
      `update workspace_members set joined_at = now() - interval '1 day' where workspace_id = $1 and user_id = $2`,
      [s.ws, agent]
    );
    expect(await handOverNamedSpaces(h.db, { userId: named })).toEqual([s.ws]);
    const [after] = await q<{ owner_id: string }>(
      `select owner_id from workspaces where id = $1`,
      [s.ws]
    );
    expect(after!.owner_id).toBe(next);

    // With only an agent seated as owner besides them, the name stays.
    const [alone, bot] = [randomUUID(), randomUUID()];
    await q(
      `insert into users (id, email, name, user_type)
       values ($1, $1 || '@x', 'Agent', 'agent')`,
      [bot]
    );
    const t = await space(alone, [
      [alone, "owner"],
      [bot, "owner"],
    ]);
    expect(await handOverNamedSpaces(h.db, { userId: alone })).toEqual([]);
    const [kept] = await q<{ owner_id: string }>(
      `select owner_id from workspaces where id = $1`,
      [t.ws]
    );
    expect(kept!.owner_id).toBe(alone);
  });

  it("an agent's owner seat never keeps a person from being the last owner", async () => {
    const [named, agent, second] = [randomUUID(), randomUUID(), randomUUID()];
    await q(
      `insert into users (id, email, name, user_type)
       values ($1, $1 || '@x', 'Agent', 'agent')`,
      [agent]
    );
    const s = await space(named, [
      [named, "owner"],
      [agent, "owner"],
    ]);
    const last = () =>
      isLastOwner({ workspaceId: s.ws, userId: named, role: "owner" });
    expect(await last()).toBe(true);
    // A person seated as owner beside them: they are not the last any more.
    await person(second);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'owner')`,
      [s.ws, second]
    );
    expect(await last()).toBe(false);
  });

  it("never an agent by its own seat", async () => {
    const [named, other, agent] = [randomUUID(), randomUUID(), randomUUID()];
    await q(
      `insert into users (id, email, name, user_type)
       values ($1, $1 || '@x', 'Agent', 'agent')`,
      [agent]
    );
    const s = await space(named, [
      [other, "owner"],
      [agent, "owner"],
    ]);
    const answers = await doors(s, agent);
    expect(answers["archives it"]).toBe(false);
    expect(answers["decides what it shares"]).toBe(false);
  });

  it("nobody else: a stranger is let in by none of the doors", async () => {
    const [named, stranger] = [randomUUID(), randomUUID()];
    await person(stranger);
    const answers = await doors(await space(named, []), stranger);
    expect(answers).toEqual(every(answers, false));
  });
});
