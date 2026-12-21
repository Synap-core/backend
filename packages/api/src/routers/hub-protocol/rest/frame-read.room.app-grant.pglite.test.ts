/**
 * A pod app's ROOM is bounded by the room, for a key bounded by a grant
 * (finding aaacfde6, plan fb1434ee): `POST /frame/read` with
 * `{kind: "room", channelId}` from an app's key pinned to a space that holds
 * `channel.read` (and, for the ops that read them, `proposal.read` and
 * `session.read`), instead of the pod-wide read of ten kinds the door asked.
 *
 * Driven through the REAL hub auth door (`hubAuthMiddleware`: the W1 fence,
 * identity remap, `runWithGrant`) with REAL `grants` rows, the REAL route, the
 * REAL `frameRead` and the REAL room ops (chat procedures, proposals, session
 * room, ask slot), compiled and run as SQL on PGlite. Stubbed: the key lookup
 * (`apiKeyService`) and the guest check, as the precedent
 * `intent-surfaces.needs-you.app-grant.pglite.test.ts`.
 *
 * Keys: K1 = space A [channel.read, proposal.read, session.read];
 * K2 = space A [channel.read]; KF = `*` unpinned.
 *
 * Rows rule out:
 *  - the fence refusing a pinned key that holds channel.read (403
 *    GRANT_DOOR_UNSUPPORTED on main) for EVERY op of the room's set, the list
 *    DERIVED from `ROOM_SURFACE_READ_OPS` (non-vacuity floor below);
 *  - the wider admission reaching a cell, page or board: those are refused
 *    FIRST (`FRAME_ROOM_ONLY`, with `missing`), and nothing is logged;
 *  - a request or a session named by id that is not tied to this room, or that
 *    the grant does not read: 404 (`proposals.get`: another thread, another
 *    space, and a request of another space filed on this channel;
 *    `sessions.ask`: another space's, another room's);
 *  - a key without proposal.read / session.read reading those: 403 naming the
 *    permission, never an empty list;
 *  - another channel by id inside a room: undeclared; a room of another space:
 *    404;
 *  - the space's people leaking into `@` through `chat.mentionables` for a key
 *    bounded by a grant (the roster alone);
 *  - the full key (`*`) losing its cell reads (regression), and the tie being
 *    skipped for a caller with no grant (a room reads its one conversation);
 *  - the review round (21 Dec 2026): a member's email in `chat.members` /
 *    `chat.mentionables`, the session holder and runners in `sessions.room`,
 *    an out-of-grant sub-thread in `includeBranches`, a session tied by a
 *    PERSON's post of an ask card, and the room-only refusal living in the
 *    frame service (the published page calls `frameRead` directly).
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  ROOM_SURFACE_GRANT,
  ROOM_SURFACE_READ_OPS,
} from "@synap-core/types/cell-bridge";
// Registers the grant read provider the database floors call (as the API does
// at load): otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def = [
      "created_at",
      "updated_at",
      "timestamp",
      "started_at",
    ].includes(c.name)
      ? " default now()"
      : c.name === "is_active"
        ? " default true"
        : c.name === "ephemeral"
          ? " default false"
          : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  const prefix = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${prefix}"${cfg.name}" (${cols.join(", ")});`;
}

const OWNER = randomUUID(); // the person the app's key acts for
const AGENT = randomUUID(); // the key's principal, linked to OWNER
const SPACE_PERSON = randomUUID(); // a member of A, not on the room's roster
const WS_A = randomUUID();
const WS_B = randomUUID();
const C_A = randomUUID(); // the room: a group channel of A, a session's room
const C_A2 = randomUUID(); // another channel of A
const C_B = randomUUID(); // a channel of B
const S_ROOM = randomUUID(); // the session of C_A (its channel_id)
const S_EMBEDDED = randomUUID(); // a session of A asked by a card in a C_A message
const S_A_OTHER = randomUUID(); // a session of A, tied to nothing of this room
const S_B = randomUUID(); // a session of B
const S_CHILD = randomUUID(); // a session spawned from S_ROOM (a child of the room)
const S_ASKED_BY_PERSON = randomUUID(); // asked by a card a PERSON posted in C_A
const C_BRANCH_A = randomUUID(); // a sub-thread of C_A in space A
const C_BRANCH_B = randomUUID(); // a sub-thread of C_A in space B (out of grant)
const CELL = "room-fence-cell"; // a real pod-wide cell declaring entities.list
const P_BY_SESSION = randomUUID(); // a request of A filed by S_ROOM, no thread
const P_ROOM = randomUUID(); // a request of A filed from C_A
const P_A_OTHER_THREAD = randomUUID(); // a request of A filed from C_A2
const P_B = randomUUID(); // a request of B, no thread
const P_B_ON_ROOM = randomUUID(); // a request of B whose thread is C_A
const SLOT = "Sign-off";
const SPACE_PERSON_NAME = "Space Only Person";

const KEYS = {
  K1: {
    id: randomUUID(),
    permissions: ["channel.read", "proposal.read", "session.read"],
    workspaceIds: [WS_A] as string[] | null,
  },
  K2: {
    id: randomUUID(),
    permissions: ["channel.read"],
    workspaceIds: [WS_A] as string[] | null,
  },
  KF: { id: randomUUID(), permissions: ["*"], workspaceIds: null },
} as const;
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(o: {
  id: string;
  ws: string;
  channelId?: string;
  slot?: boolean;
}) {
  const slots = o.slot
    ? [
        {
          kind: "document",
          label: SLOT,
          status: "pending",
          owner: "human",
          blockedReason: "needs_human",
          owedSince: new Date().toISOString(),
        },
      ]
    : [];
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, channel_id, goal, status, origin, expected_outputs, metadata, criteria, created_at, started_at, updated_at)
     values ($1,$2,$3,$4,'Ship it','active','human',$5::jsonb,'{}'::jsonb,'[]'::jsonb,now(),now(),now())`,
    [o.id, OWNER, o.ws, o.channelId ?? null, JSON.stringify(slots)]
  );
}

async function proposal(
  id: string,
  ws: string,
  threadId: string | null,
  sessionId: string | null = null
) {
  await q(
    `insert into proposals (id, created_by, workspace_id, thread_id, session_id, proposal_type, target_type, target_id, data, status, created_at, updated_at)
     values ($1,$2,$3,$4,$6,'create','entity',null,$5::jsonb,'pending',now(),now())`,
    [
      id,
      OWNER,
      ws,
      threadId,
      JSON.stringify({ profileSlug: "note" }),
      sessionId,
    ]
  );
}

async function message(
  channelId: string,
  content: string,
  authorType: "human" | "ai_agent" = "human"
) {
  await q(
    `insert into messages (id, channel_id, role, content, user_id, author_type, "timestamp", hash)
     values (gen_random_uuid(), $1, 'user', $2, $3, $5, now(), $4)`,
    [channelId, content, OWNER, randomUUID(), authorType]
  );
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) {
    const cfg = getTableConfig(t);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t));
  }

  await q(
    `insert into users (id, name, email, user_type) values ($1,'Me','owner@example.test','human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, name, email, user_type) values ($1,$2,'space@example.test','human')`,
    [SPACE_PERSON, SPACE_PERSON_NAME]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, OWNER]
  );
  for (const [ws, name] of [
    [WS_A, "Space A"],
    [WS_B, "Space B"],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), WS_A, SPACE_PERSON]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
     values ($1,$2,$3,'group','workspace','active','Room','focus_session',$4),
            ($5,$2,$3,'group','workspace','active','Room 2',null,null),
            ($6,$2,$7,'group','workspace','active','Room B',null,null)`,
    [C_A, OWNER, WS_A, S_ROOM, C_A2, C_B, WS_B]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values (gen_random_uuid(), $1, $2, 'human', 'owner')`,
    [C_A, OWNER]
  );
  await message(C_A, "Hello room");
  // An ask card tied by who wrote it: the AGENT's ties a session, a PERSON's
  // post of the same card ties nothing.
  await message(
    C_A,
    `Please answer :::synap-ask{sessionId="${S_EMBEDDED}" slot="${SLOT}"}\n:::`,
    "ai_agent"
  );
  await message(
    C_A,
    `Look :::synap-ask{sessionId="${S_ASKED_BY_PERSON}" slot="${SLOT}"}\n:::`,
    "human"
  );
  await session({ id: S_ROOM, ws: WS_A, channelId: C_A, slot: true });
  await session({ id: S_EMBEDDED, ws: WS_A, slot: true });
  await session({ id: S_A_OTHER, ws: WS_A, channelId: C_A2, slot: true });
  await session({ id: S_B, ws: WS_B, slot: true });
  await session({ id: S_ASKED_BY_PERSON, ws: WS_A, slot: true });
  await session({ id: S_CHILD, ws: WS_A });
  await q(
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
     values (gen_random_uuid(), $3, 'session', $1, 'session', $2, 'spawned_from', '{}'::jsonb, 'active', now())`,
    [S_CHILD, S_ROOM, WS_A]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, parent_channel_id)
     values ($1,$3,$4,'group','workspace','active','Branch A',$5),
            ($2,$3,$6,'group','workspace','active','Branch B',$5)`,
    [C_BRANCH_A, C_BRANCH_B, OWNER, WS_A, C_A, WS_B]
  );
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','a','19','synap',$1)`,
    [OWNER]
  );
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
     values ($1, null, 'Room fence cell', 'frame', 'export default () => null', 'widget', true, $2::jsonb, 'installed')`,
    [CELL, JSON.stringify([{ op: "entities.list" }])]
  );
  await proposal(P_ROOM, WS_A, C_A);
  await proposal(P_A_OTHER_THREAD, WS_A, C_A2);
  await proposal(P_B, WS_B, null);
  await proposal(P_B_ON_ROOM, WS_B, C_A);
  await proposal(P_BY_SESSION, WS_A, null, S_ROOM);
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        AGENT,
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.workspaceIds ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const name = bearer.replace(/^synap_/, "") as KeyName;
    return {
      status: "valid",
      record: {
        id: KEYS[name].id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerFrameReadRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

interface Body {
  error?: string;
  code?: string;
  missing?: string[];
  [k: string]: unknown;
}

async function frame(
  key: KeyName,
  surface: Record<string, unknown>,
  op: string,
  params: Record<string, unknown> = {}
) {
  const res = await app().request("/api/hub/frame/read", {
    method: "POST",
    headers: {
      authorization: `Bearer synap_${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ surface, op, params }),
  });
  const text = await res.text();
  let body: Body = {};
  try {
    body = JSON.parse(text) as Body;
  } catch {
    /* a non-JSON answer is asserted on by status */
  }
  return { status: res.status, body, text };
}

const room = (channelId = C_A) => ({ kind: "room", channelId });

/** The params each op of the room's set is read with in C_A. */
function paramsOf(op: string): Record<string, unknown> {
  switch (op) {
    case "proposals.get":
      return { id: P_ROOM };
    case "sessions.ask":
      return { id: S_ROOM, slot: SLOT };
    case "users.me":
      return {};
    default:
      return { channelId: C_A };
  }
}

/** A person's own session: the route with no key and no grant in force. */
async function personFrame(
  surface: Record<string, unknown>,
  op: string,
  params: Record<string, unknown> = {}
) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(hub);
  const res = await hub.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surface, op, params }),
  });
  const text = await res.text();
  return { status: res.status, text };
}

const logCount = async () =>
  Number(
    (await q<{ n: string }>(`select count(*)::text as n from frame_read_log`))
      .rows[0]!.n
  );

describe("a pod app's room on channel.read, bounded by the room", () => {
  it("non-vacuity: the derived op list is the whole room set and each op has a grant row", () => {
    expect(ROOM_SURFACE_READ_OPS.length).toBeGreaterThanOrEqual(9);
    expect([...ROOM_SURFACE_READ_OPS].sort()).toEqual(
      Object.keys(ROOM_SURFACE_GRANT).sort()
    );
  });

  it("K1 (channel.read + proposal.read + session.read) reads every op of the room's set on its own room: 200", async () => {
    for (const op of ROOM_SURFACE_READ_OPS) {
      const r = await frame("K1", room(), op, paramsOf(op));
      expect(r.status, `${op}: ${r.text}`).toBe(200);
    }
  });

  it("K1 on a REAL cell declaring entities.list: refused FIRST (room only), nothing logged; the full key reads the same cell", async () => {
    const before = await logCount();
    const refused = await frame(
      "K1",
      { kind: "cell", typeKey: CELL },
      "entities.list",
      {}
    );
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.code).toBe("FRAME_ROOM_ONLY");
    expect(await logCount()).toBe(before);
    // Reachability: without the refusal this read is one the pod answers.
    const full = await frame(
      "KF",
      { kind: "cell", typeKey: CELL },
      "entities.list",
      {}
    );
    expect(full.status, full.text).toBe(200);
  });

  it("K1 on a cell, a page or a board: refused FIRST, naming only what the key lacks, nothing logged", async () => {
    const before = await logCount();
    for (const surface of [
      { kind: "cell", typeKey: "anything" },
      { kind: "document", id: randomUUID() },
      { kind: "board", documentId: randomUUID() },
      { kind: "draft", draftId: randomUUID() },
    ]) {
      const r = await frame("K1", surface, "entities.list", {});
      expect(r.status, r.text).toBe(403);
      expect(r.body.code).toBe("FRAME_ROOM_ONLY");
      // `missing` is what K1 lacks of the ten: it holds channel, proposal and
      // session, so those are never listed.
      expect(r.body.missing).toEqual(
        expect.arrayContaining(["entity.read", "document.read", "view.read"])
      );
      for (const held of ["channel.read", "proposal.read", "session.read"])
        expect(r.body.missing).not.toContain(held);
    }
    expect(await logCount()).toBe(before);
  });

  it("K1 proposals.get: only a request filed from THIS room that its grant reads", async () => {
    const ok = await frame("K1", room(), "proposals.get", { id: P_ROOM });
    expect(ok.status, ok.text).toBe(200);
    for (const id of [P_A_OTHER_THREAD, P_B, P_B_ON_ROOM, randomUUID()]) {
      const r = await frame("K1", room(), "proposals.get", { id });
      expect(r.status, `${id}: ${r.text}`).toBe(404);
      expect(r.text).not.toContain(id === P_B ? "Space B" : "\u0000");
    }
  });

  it("K1 sessions.ask: the room's session and a session its messages ask, never another room's or space's", async () => {
    for (const id of [S_ROOM, S_EMBEDDED]) {
      const r = await frame("K1", room(), "sessions.ask", { id, slot: SLOT });
      expect(r.status, `${id}: ${r.text}`).toBe(200);
    }
    for (const id of [S_A_OTHER, S_B]) {
      const r = await frame("K1", room(), "sessions.ask", { id, slot: SLOT });
      expect(r.status, `${id}: ${r.text}`).toBe(404);
    }
  });

  it("K1 in the room of C_B (another space): 404; naming C_B inside room C_A: 403 undeclared", async () => {
    const other = await frame("K1", room(C_B), "chat.messages", {
      channelId: C_B,
    });
    expect(other.status, other.text).toBe(404);
    const inside = await frame("K1", room(), "chat.messages", {
      channelId: C_B,
    });
    expect(inside.status, inside.text).toBe(403);
    expect(inside.body.code).toBe("FRAME_READ_UNDECLARED");
  });

  it("K2 (channel.read only): the room's own reads answer; those reading requests or sessions are 403 naming the permission, never an empty list", async () => {
    for (const op of ["chat.channel", "chat.messages", "chat.members"]) {
      const r = await frame("K2", room(), op, paramsOf(op));
      expect(r.status, `${op}: ${r.text}`).toBe(200);
    }
    const missingOf: Record<string, string> = {
      "chat.proposals": "proposal.read",
      "proposals.get": "proposal.read",
      "sessions.room": "session.read",
      "sessions.ask": "session.read",
    };
    for (const [op, permission] of Object.entries(missingOf)) {
      const r = await frame("K2", room(), op, paramsOf(op));
      expect(r.status, `${op}: ${r.text}`).toBe(403);
      expect(r.body.code).toBe("FRAME_ROOM_PERMISSION");
      expect(r.body.missing).toEqual([permission]);
    }
  });

  it("the `@` menu of a key bounded by a grant is the room's roster, never the space's people; a caller with no grant still gets them", async () => {
    const bounded = await frame("K1", room(), "chat.mentionables", {
      channelId: C_A,
    });
    expect(bounded.status, bounded.text).toBe(200);
    expect(bounded.text).not.toContain(SPACE_PERSON_NAME);
    expect(bounded.text).not.toContain(SPACE_PERSON);
    const whole = await frame("KF", room(), "chat.mentionables", {
      channelId: C_A,
    });
    expect(whole.status, whole.text).toBe(200);
    expect(whole.text).toContain(SPACE_PERSON_NAME);
  });

  it("KF (`*`): the whole floor as today: a cell read is not refused as a room-only key, and every room op answers", async () => {
    const cell = await frame(
      "KF",
      { kind: "cell", typeKey: "no-such-cell" },
      "entities.list",
      {}
    );
    expect(cell.body.code).not.toBe("FRAME_ROOM_ONLY");
    for (const op of ROOM_SURFACE_READ_OPS) {
      const r = await frame("KF", room(), op, paramsOf(op));
      expect(r.status, `${op}: ${r.text}`).toBe(200);
    }
  });

  it("the tie holds for a caller with no grant too: a room reads its one conversation", async () => {
    const other = await frame("KF", room(), "proposals.get", {
      id: P_A_OTHER_THREAD,
    });
    expect(other.status, other.text).toBe(404);
    const elsewhere = await frame("KF", room(), "sessions.ask", {
      id: S_A_OTHER,
      slot: SLOT,
    });
    expect(elsewhere.status, elsewhere.text).toBe(404);
  });

  it("a request filed by this room's SESSION (proposals.session_id) is tied; K1 reads it, a bare request of the same space is not", async () => {
    const ok = await frame("K1", room(), "proposals.get", { id: P_BY_SESSION });
    expect(ok.status, ok.text).toBe(200);
    const none = await frame("K1", room(), "proposals.get", {
      id: P_A_OTHER_THREAD,
    });
    expect(none.status, none.text).toBe(404);
  });

  it("an ask card tied by an AGENT's message ties its session; the same card posted by a PERSON ties nothing", async () => {
    const agent = await frame("K1", room(), "sessions.ask", {
      id: S_EMBEDDED,
      slot: SLOT,
    });
    expect(agent.status, agent.text).toBe(200);
    for (const key of ["K1", "KF"] as const) {
      const person = await frame(key, room(), "sessions.ask", {
        id: S_ASKED_BY_PERSON,
        slot: SLOT,
      });
      expect(person.status, `${key}: ${person.text}`).toBe(404);
    }
  });

  it("a caller with no grant (the person's own session) keeps the tie: a room reads its one conversation", async () => {
    const other = await personFrame(room(), "proposals.get", {
      id: P_A_OTHER_THREAD,
    });
    expect(other.status, other.text).toBe(404);
    const elsewhere = await personFrame(room(), "sessions.ask", {
      id: S_A_OTHER,
      slot: SLOT,
    });
    expect(elsewhere.status, elsewhere.text).toBe(404);
    const own = await personFrame(room(), "proposals.get", { id: P_ROOM });
    expect(own.status, own.text).toBe(200);
  });

  it("no member's email reaches a key bounded by a grant (chat.members, chat.mentionables); the whole floor still reads it", async () => {
    const keysOf = (v: unknown, out: string[] = []): string[] => {
      if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
      else if (v && typeof v === "object")
        for (const [k, x] of Object.entries(v)) {
          out.push(k);
          keysOf(x, out);
        }
      return out;
    };
    for (const op of ["chat.members", "chat.mentionables"]) {
      const r = await frame("K1", room(), op, { channelId: C_A });
      expect(r.status, `${op}: ${r.text}`).toBe(200);
      expect(keysOf(r.body), op).not.toContain("email");
      expect(r.text, op).not.toContain("example.test");
    }
    const whole = await frame("KF", room(), "chat.members", {
      channelId: C_A,
    });
    expect(whole.status, whole.text).toBe(200);
    expect(whole.text).toContain("owner@example.test");
  });

  it("sessions.room for a key without agent.read: the child is listed, its holder and runners are absent", async () => {
    const r = await frame("K1", room(), "sessions.room", { channelId: C_A });
    expect(r.status, r.text).toBe(200);
    // Non-vacuity: the spawned child is there to be stripped.
    expect(r.text).toContain(S_CHILD);
    expect(r.text).not.toContain('"holder"');
    expect(r.text).not.toContain('"runners"');
  });

  it("includeBranches: a sub-thread of another space is never listed to a key bounded by a grant; the full key lists both", async () => {
    const bounded = await frame("K1", room(), "chat.channel", {
      channelId: C_A,
      includeBranches: true,
    });
    expect(bounded.status, bounded.text).toBe(200);
    expect(bounded.text).toContain(C_BRANCH_A);
    expect(bounded.text).not.toContain(C_BRANCH_B);
    const whole = await frame("KF", room(), "chat.channel", {
      channelId: C_A,
      includeBranches: true,
    });
    expect(whole.text).toContain(C_BRANCH_A);
    expect(whole.text).toContain(C_BRANCH_B);
  });

  it("the room-only refusal is the REST door's, not frameRead's: a page read in process under an agent's ['entity.read'] grant is not refused as room-only", async () => {
    // The published page calls `frameRead` itself on a document surface with
    // an agent key's grant. A missing page is 404 (the read went on to load
    // it); a refusal placed in `frameRead` would answer FRAME_ROOM_ONLY.
    const { frameRead, FrameReadError } =
      await import("../../../services/surfaces/frame-read.js");
    const { grantOfScope, runWithGrant } = await import("@synap/database");
    const grant = grantOfScope({
      permissions: ["entity.read"],
      workspaceIds: null,
    } as never);
    let caught: unknown;
    try {
      await runWithGrant(grant, () =>
        frameRead(
          { userId: OWNER, agentUserId: AGENT, keyWorkspaceId: null } as never,
          {
            surface: { kind: "document", id: randomUUID() },
            op: "entities.list",
            params: {},
          }
        )
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FrameReadError);
    expect((caught as { code: string }).code).not.toBe("FRAME_ROOM_ONLY");
    expect((caught as { status: number }).status).toBe(404);
  });
});
