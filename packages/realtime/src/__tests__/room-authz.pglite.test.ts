/**
 * `join-room` gate — on a real Postgres (PGlite), through the real gate
 * (`canPrincipalJoinRoom`), the access door it asks (`canJoinRoom`, vendored
 * from `@synap/api/access-door`) and the read floors that door applies
 * (`channelVisibilityWhere` for a channel, the space read for a workspace).
 *
 * What it holds: a session room of a workspace admits its owner and the people
 * on its roster who belong to that workspace, and no other member of it; a
 * private thread admits its owner alone.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHash, randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init() };
});

// A sweep first asks that the credential still holds; here it always does.
vi.mock("../session-auth.js", () => ({
  verifyHandshakeUser: async (auth: { userId: string }) => ({
    ok: true,
    userId: auth.userId,
  }),
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sweepPresenceSocket } from "../presence-sweep.js";
import { canPrincipalJoinRoom } from "../room-authz.js";
import { createAccessRecheck } from "../access-recheck.js";
import { admitPresenceHandshake } from "../presence-auth.js";
import type { SweptSocket } from "../presence-sweep.js";

const asUser = (userId: string) => ({ kind: "user" as const, userId });

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def = !c.hasDefault
      ? ""
      : type.endsWith("[]")
        ? " default '{}'"
        : type === "uuid"
          ? " default gen_random_uuid()"
          : type.startsWith("timestamp")
            ? " default now()"
            : typeof c.default === "string"
              ? ` default '${c.default.replace(/'/g, "''")}'`
              : typeof c.default === "number" || typeof c.default === "boolean"
                ? ` default ${c.default}`
                : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one this gate reads.
      }
    }
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from channel_members; delete from channels; delete from grants;
     delete from workspace_members; delete from workspaces; delete from users;`
  );
});

const OWNER = randomUUID();
const ROSTER_OUTSIDER = randomUUID(); // on the roster, NOT in the workspace
const ROSTER_MEMBER = randomUUID(); // on the roster and in the workspace
const WS_MEMBER = randomUUID(); // in the workspace, NOT on the roster

async function world() {
  for (const u of [OWNER, ROSTER_OUTSIDER, ROSTER_MEMBER, WS_MEMBER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@t', 'human')`,
      [u]
    );
  }
  const ws = randomUUID();
  await q(`insert into workspaces (id, owner_id, name) values ($1, $2, 'W')`, [
    ws,
    OWNER,
  ]);
  for (const u of [OWNER, ROSTER_MEMBER, WS_MEMBER]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [ws, u]
    );
  }
  return ws;
}

async function channel(args: {
  ws: string;
  type: "group" | "thread";
  session?: boolean;
  roster?: string[];
}) {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
     values ($1, $2, $3, $4, 'workspace', 'active', 'room', $5, $6)`,
    [
      id,
      OWNER,
      args.ws,
      args.type,
      args.session ? "focus_session" : null,
      args.session ? randomUUID() : null,
    ]
  );
  for (const m of args.roster ?? []) {
    await q(
      `insert into channel_members (channel_id, member_id, member_kind, role)
       values ($1, $2, 'human', 'member')`,
      [id, m]
    );
  }
  return id;
}

describe("a person joining 'channel:…' = the channel read predicate", () => {
  it("session room: a seat of a space member joins; a seat from outside the space and a space member off the roster do not", async () => {
    const ws = await world();
    const room = await channel({
      ws,
      type: "group",
      session: true,
      roster: [OWNER, ROSTER_MEMBER, ROSTER_OUTSIDER],
    });
    expect(await canPrincipalJoinRoom(`channel:${room}`, asUser(OWNER))).toBe(
      true
    );
    expect(
      await canPrincipalJoinRoom(`channel:${room}`, asUser(ROSTER_MEMBER))
    ).toBe(true);
    expect(
      await canPrincipalJoinRoom(`channel:${room}`, asUser(ROSTER_OUTSIDER))
    ).toBe(false);
    expect(
      await canPrincipalJoinRoom(`channel:${room}`, asUser(WS_MEMBER))
    ).toBe(false);
  });

  it("session room: a joined member stays while they are in the workspace, and leaves at the next sweep after", async () => {
    const ws = await world();
    const id = await channel({
      ws,
      type: "group",
      session: true,
      roster: [OWNER, ROSTER_MEMBER],
    });
    const joined = `channel:${id}`;
    const socket = {
      id: "socket",
      handshake: { auth: { userId: ROSTER_MEMBER } },
      data: { principal: asUser(ROSTER_MEMBER) },
      rooms: new Set(["socket", `user:${ROSTER_MEMBER}`, joined]),
      leave: (room: string) => socket.rooms.delete(room),
      disconnect: vi.fn(),
    };
    expect((await sweepPresenceSocket(socket)).left).toEqual([]);
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [ws, ROSTER_MEMBER]
    );
    expect((await sweepPresenceSocket(socket)).left).toEqual([joined]);
    expect(socket.rooms.has(joined)).toBe(false);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it("private thread: only its owner", async () => {
    const ws = await world();
    const thread = await channel({ ws, type: "thread" });
    expect(await canPrincipalJoinRoom(`channel:${thread}`, asUser(OWNER))).toBe(
      true
    );
    expect(
      await canPrincipalJoinRoom(`channel:${thread}`, asUser(WS_MEMBER))
    ).toBe(false);
  });

  it("control — a plain shared GROUP channel admits workspace members, not outsiders", async () => {
    const ws = await world();
    const group = await channel({ ws, type: "group" });
    expect(
      await canPrincipalJoinRoom(`channel:${group}`, asUser(WS_MEMBER))
    ).toBe(true);
    expect(
      await canPrincipalJoinRoom(`channel:${group}`, asUser(ROSTER_OUTSIDER))
    ).toBe(false);
  });

  it("a non-uuid channel id is denied, not thrown", async () => {
    expect(
      await canPrincipalJoinRoom("channel:not-a-uuid", asUser(OWNER))
    ).toBe(false);
  });
});

/**
 * 73a20ec2 — an API-key socket (realtime:observe) used to skip the gate and
 * join ANY room. It now joins what its OWNER may join, narrowed by the key's
 * bound workspace and its grant. OWNER is an editor of A and of B; every key
 * below acts for OWNER, so the owner's check alone would admit B everywhere.
 */
describe("canPrincipalJoinRoom(service) — the key's owner, narrowed to its workspace and grant", () => {
  const AGENT = randomUUID(); // the key's own (agent) user

  async function twoSpaces() {
    const a = await world();
    const b = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'B')`,
      [b, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [b, OWNER]
    );
    return { a, b };
  }

  async function key(args: {
    grants: Array<{ permissions: string[]; workspaceIds?: string[] }>;
    bound?: string;
  }) {
    const apiKeyId = randomUUID();
    for (const g of args.grants) {
      await q(
        `insert into grants (api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
         values ($1, $2, $3, $4::text[], $5::uuid[], $3)`,
        [
          apiKeyId,
          AGENT,
          OWNER,
          `{${g.permissions.join(",")}}`,
          g.workspaceIds ? `{${g.workspaceIds.join(",")}}` : null,
        ]
      );
    }
    return {
      kind: "service" as const,
      apiKeyId,
      userId: AGENT,
      ownerUserId: OWNER,
      workspaceId: args.bound ?? null,
    };
  }

  async function objectRoom(ws: string) {
    const id = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
       values ($1, $2, $3, 'group', 'workspace', 'active', 'doc', 'document', $4)`,
      [id, OWNER, ws, randomUUID()]
    );
    return id;
  }

  it("a grant pinned to A joins A's workspace and channels — not B's workspace, channel or document room", async () => {
    const { a, b } = await twoSpaces();
    const k = await key({
      grants: [{ permissions: ["*"], workspaceIds: [a] }],
    });
    const chanA = await channel({ ws: a, type: "group" });
    const chanB = await channel({ ws: b, type: "group" });
    const docB = await objectRoom(b);
    // Control: the owner alone may join every one of B's rooms.
    expect(await canPrincipalJoinRoom(`workspace:${b}`, asUser(OWNER))).toBe(
      true
    );
    expect(await canPrincipalJoinRoom(`channel:${chanB}`, asUser(OWNER))).toBe(
      true
    );
    expect(await canPrincipalJoinRoom(`channel:${docB}`, asUser(OWNER))).toBe(
      true
    );

    expect(await canPrincipalJoinRoom(`workspace:${a}`, k)).toBe(true);
    expect(await canPrincipalJoinRoom(`channel:${chanA}`, k)).toBe(true);
    expect(await canPrincipalJoinRoom(`workspace:${b}`, k)).toBe(false);
    expect(await canPrincipalJoinRoom(`channel:${chanB}`, k)).toBe(false);
    expect(await canPrincipalJoinRoom(`channel:${docB}`, k)).toBe(false);
  });

  it("a key BOUND to A (api_keys.workspace_id) with a pod-wide grant joins A only", async () => {
    const { a, b } = await twoSpaces();
    const k = await key({ grants: [{ permissions: ["*"] }], bound: a });
    const chanB = await channel({ ws: b, type: "group" });
    expect(await canPrincipalJoinRoom(`workspace:${a}`, k)).toBe(true);
    expect(await canPrincipalJoinRoom(`workspace:${b}`, k)).toBe(false);
    expect(await canPrincipalJoinRoom(`channel:${chanB}`, k)).toBe(false);
  });

  it("a pod-wide key joins what its owner joins, and no space its owner is not in", async () => {
    const { b } = await twoSpaces();
    const k = await key({ grants: [{ permissions: ["*"] }] });
    const elsewhere = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'C')`,
      [elsewhere, WS_MEMBER]
    );
    expect(await canPrincipalJoinRoom(`workspace:${b}`, k)).toBe(true);
    expect(await canPrincipalJoinRoom(`workspace:${elsewhere}`, k)).toBe(false);
  });

  it("a key with no live grant joins only its own user room — never its owner's", async () => {
    const { a } = await twoSpaces();
    const k = await key({ grants: [] });
    expect(await canPrincipalJoinRoom(`workspace:${a}`, k)).toBe(false);
    expect(await canPrincipalJoinRoom(`user:${AGENT}`, k)).toBe(true);
    expect(await canPrincipalJoinRoom(`user:${OWNER}`, k)).toBe(false);
  });

  it("a channel-only grant reads channels, not the space's whole event feed", async () => {
    const { a } = await twoSpaces();
    const k = await key({ grants: [{ permissions: ["channel.read"] }] });
    const chanA = await channel({ ws: a, type: "group" });
    expect(await canPrincipalJoinRoom(`channel:${chanA}`, k)).toBe(true);
    expect(await canPrincipalJoinRoom(`workspace:${a}`, k)).toBe(false);
  });
});

/**
 * Q-A2 (founder 10-26): a `workspace:` room admits exactly the space's READERS
 * — the door's space read — not "any member row". Its owner joins with no
 * member row; a stranger to a private space does not.
 */
describe("a person joining 'workspace:…' = the space read floor", () => {
  it("its owner joins with no member row; an outsider does not", async () => {
    await world();
    const owned = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'Mine')`,
      [owned, ROSTER_OUTSIDER]
    );
    expect(
      await canPrincipalJoinRoom(`workspace:${owned}`, asUser(ROSTER_OUTSIDER))
    ).toBe(true);
    expect(
      await canPrincipalJoinRoom(`workspace:${owned}`, asUser(WS_MEMBER))
    ).toBe(false);
  });
});

/**
 * 0552 (the room package, plan 958051ce) — a pod app's presence ticket
 * (`appTicket`): its socket is judged as the connection KEY that asked
 * (its live grant, its binding), and may be in its ONE channel's room only.
 * OWNER is an editor of A and of B; the key acts for OWNER, so the owner's
 * check alone would admit every room below.
 */
describe("canPrincipalJoinRoom(app presence ticket) — one channel, as its key", () => {
  const APP_KEY_USER = randomUUID();

  async function appTicket(args: {
    channelId: string;
    grants: Array<{ permissions: string[]; workspaceIds?: string[] }>;
    bound?: string;
  }) {
    const apiKeyId = randomUUID();
    for (const g of args.grants) {
      await q(
        `insert into grants (api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
         values ($1, $2, $3, $4::text[], $5::uuid[], $3)`,
        [
          apiKeyId,
          APP_KEY_USER,
          OWNER,
          `{${g.permissions.join(",")}}`,
          g.workspaceIds ? `{${g.workspaceIds.join(",")}}` : null,
        ]
      );
    }
    return {
      kind: "user" as const,
      userId: OWNER,
      selfRoomOnly: true as const,
      appTicket: {
        apiKeyId,
        channelId: args.channelId,
        keyUserId: APP_KEY_USER,
        keyWorkspaceId: args.bound ?? null,
      },
    };
  }

  async function spaces() {
    const a = await world();
    const b = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, $2, 'B')`,
      [b, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [b, OWNER]
    );
    return { a, b };
  }

  it("joins its own channel's room; never its person's own room, another channel or a space", async () => {
    const { a } = await spaces();
    const mine = await channel({ ws: a, type: "group" });
    const other = await channel({ ws: a, type: "group" });
    const t = await appTicket({
      channelId: mine,
      grants: [{ permissions: ["channel.read"], workspaceIds: [a] }],
    });
    expect(await canPrincipalJoinRoom(`channel:${mine}`, t)).toBe(true);
    // Control: the person may join each of these.
    expect(await canPrincipalJoinRoom(`user:${OWNER}`, asUser(OWNER))).toBe(
      true
    );
    expect(await canPrincipalJoinRoom(`channel:${other}`, asUser(OWNER))).toBe(
      true
    );
    expect(await canPrincipalJoinRoom(`user:${OWNER}`, t)).toBe(false);
    expect(await canPrincipalJoinRoom(`user:${APP_KEY_USER}`, t)).toBe(false);
    expect(await canPrincipalJoinRoom(`channel:${other}`, t)).toBe(false);
    expect(await canPrincipalJoinRoom(`workspace:${a}`, t)).toBe(false);
  });

  it("its own channel is judged as the key: a grant that does not read its space, or a binding to another space, is denied", async () => {
    const { a, b } = await spaces();
    const chanA = await channel({ ws: a, type: "group" });
    const grantedB = await appTicket({
      channelId: chanA,
      grants: [{ permissions: ["channel.read"], workspaceIds: [b] }],
    });
    expect(await canPrincipalJoinRoom(`channel:${chanA}`, grantedB)).toBe(
      false
    );
    const boundB = await appTicket({
      channelId: chanA,
      grants: [{ permissions: ["*"] }],
      bound: b,
    });
    expect(await canPrincipalJoinRoom(`channel:${chanA}`, boundB)).toBe(false);
    const noGrant = await appTicket({ channelId: chanA, grants: [] });
    expect(await canPrincipalJoinRoom(`channel:${chanA}`, noGrant)).toBe(false);
  });

  it("a channel its person may not read is denied, whatever the grant", async () => {
    const { a } = await spaces();
    const thread = await channel({ ws: a, type: "thread" }); // OWNER's private thread
    const t = await appTicket({
      channelId: thread,
      grants: [{ permissions: ["*"] }],
    });
    // The ticket is OWNER's: OWNER reads its own thread through it.
    expect(await canPrincipalJoinRoom(`channel:${thread}`, t)).toBe(true);
    const stranger = {
      ...t,
      userId: WS_MEMBER,
    };
    expect(await canPrincipalJoinRoom(`channel:${thread}`, stranger)).toBe(
      false
    );
  });
});

describe("a person removed from a space: their agent's open connection follows", () => {
  // Nothing stood in: a real agent key, the real admission that says whose it
  // is, the real gate. An agent holds no seat: it reads as the person its key
  // names (`linked_user_id`), and that is who the removal names.
  async function agentOf(personId: string, room: string) {
    const [agent, keyId] = [randomUUID(), randomUUID()];
    const apiKey = `synap_hub_live_${randomUUID()}`;
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@t', 'agent')`,
      [agent]
    );
    await q(
      `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix, key_hash,
         key_lookup_hash, key_type, scope, is_active)
       values ($1, $2, $3, 'agent', 'synap_hub_live_', 'x', $4, 'hub', $5, true)`,
      [
        keyId,
        agent,
        personId,
        createHash("sha256").update(apiKey).digest("hex"),
        ["realtime:observe"],
      ]
    );
    await q(
      `insert into grants (api_key_id, principal_user_id, on_behalf_of, permissions, created_by)
       values ($1, $2, $3, '{*}'::text[], $3)`,
      [keyId, agent, personId]
    );
    const admitted = await admitPresenceHandshake({ apiKey });
    if (!admitted.ok) throw new Error(admitted.error);
    expect(admitted.principal.userId).toBe(agent);
    expect(await canPrincipalJoinRoom(room, admitted.principal)).toBe(true);
    const rooms = new Set([agent, `user:${agent}`, room]);
    const socket: SweptSocket = {
      id: agent,
      handshake: { auth: { apiKey } },
      data: { principal: admitted.principal },
      rooms,
      leave: (r) => rooms.delete(r),
      disconnect: () => rooms.clear(),
    };
    return { socket, rooms };
  }

  it("leaves the space's room; another person's agent stays", async () => {
    const ws = await world();
    const room = `workspace:${ws}`;
    const theirs = await agentOf(WS_MEMBER, room);
    const other = await agentOf(OWNER, room);
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [ws, WS_MEMBER]
    );
    createAccessRecheck({
      presence: () => [theirs.socket, other.socket],
      yjs: () => [],
      stored: () => [],
      setTimer: () => undefined,
    })({ personId: WS_MEMBER });
    await vi.waitFor(() => expect(theirs.rooms.has(room)).toBe(false));
    expect(other.rooms.has(room)).toBe(true);
  });
});
