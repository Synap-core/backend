/**
 * A session's room cards (`session-room-read.ts`, tRPC `focusSessions.room`,
 * frame read `sessions.room`, frame contract 49), through the real door on
 * PGlite: the session the channel names is read on the viewer's floor (the
 * channel's rule, then the session's), every section reads on the real
 * schema (none `unavailable`), and the cards say what the session holds: a
 * child with its last line and the role it was handed, a pending proposal.
 * A channel the viewer may not read is NOT_FOUND; so is a channel they own
 * that names a session they may not read (a stamp grants nothing); a
 * channel that is no session's room answers no cards.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    getParentSessionId: async () => null,
    getParentSessionIds: async () => new Map(),
  };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { TRPCError } from "@trpc/server";
import * as schema from "@synap/database/schema";

const { focusSessionsRouter } =
  await import("../../../routers/focus-sessions.js");

const OWNER = "user-owner";
const STRANGER = "user-stranger";
const AGENT = "agent-builder";
const SESSION = randomUUID();
const ROOM = randomUUID();
const CHILD = randomUUID();
const CHILD_ROOM = randomUUID();
const RELEASED_CHILD = randomUUID();
const PLAIN = randomUUID();
const FORGED = randomUUID();
const PROPOSAL = randomUUID();
// The floors inside the room (lane S of the room wave): a second session
// whose child borrows a room the viewer cannot read, and which carries a
// request filed in a space the viewer is not in.
const SESSION_2 = randomUUID();
const ROOM_2 = randomUUID();
const CHILD_2 = randomUUID();
const BORROWED = randomUUID();
const HIDDEN_WS = randomUUID();
const HIDDEN_PROPOSAL = randomUUID();
const SEEN_PROPOSAL = randomUUID();
// A third session: what became of the requests filed on it, past both caps.
const SESSION_3 = randomUUID();
const ROOM_3 = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const trpc = (userId: string) =>
  focusSessionsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
  } as never);

async function trpcCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return err instanceof TRPCError ? err.code : `THREW ${String(err)}`;
  }
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  const q = (sql: string, params: unknown[] = []) =>
    h.client!.query(sql, params);
  await q(
    `insert into users (id, user_type, name, created_by_user_id) values ($1, 'human', 'Owner', null), ($2, 'human', 'Stranger', null), ($3, 'agent', 'Claude Code', $1)`,
    [OWNER, STRANGER, AGENT]
  );
  // The session, its room (stamped with it, and its FK), a child spawned from
  // it with its own room and a line in it, and a pending proposal filed on it.
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'Ship the pricing page', 'active', '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now())`,
    [SESSION, OWNER, ROOM]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs, metadata, channel_id, agent_ids, created_at, updated_at, started_at)
     values ($1, $2, 'Build the page', 'Build it', 'active', '[]'::jsonb, $3::jsonb, $4, $5, now(), now(), now())`,
    [
      CHILD,
      OWNER,
      JSON.stringify({ handedRole: { [AGENT]: "builder" } }),
      CHILD_ROOM,
      `{${AGENT}}`,
    ]
  );
  await q(
    `insert into channels (id, user_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
     values ($1, $2, 'group', 'focus_session', $3, now(), now()),
            ($4, $2, 'group', 'focus_session', $5, now(), now()),
            ($6, $2, 'group', null, null, now(), now()),
            ($7, $8, 'thread', 'focus_session', $3, now(), now())`,
    [ROOM, OWNER, SESSION, CHILD_ROOM, CHILD, PLAIN, FORGED, STRANGER]
  );
  // A second child whose link was released (`releaseLinks`): no longer a
  // child of the session, so the room shows no card for it.
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'Old attempt', 'Try it', 'active', '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
    [RELEASED_CHILD, OWNER]
  );
  // `state` as the database writes it: the column is NOT NULL DEFAULT
  // 'active' (migration 0495), and the tables here are built from the drizzle
  // schema without defaults, so the row states it.
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
     values ($1, 'session', $2, 'session', $3, 'spawned_from', '{}'::jsonb, 'active', now()),
            ($4, 'session', $5, 'session', $3, 'spawned_from', '{}'::jsonb, 'released', now())`,
    [randomUUID(), CHILD, SESSION, randomUUID(), RELEASED_CHILD]
  );
  await q(
    `insert into messages (id, channel_id, user_id, role, author_type, content, timestamp, ephemeral)
     values ($1, $2, $3, 'assistant', 'ai_agent', 'Tests pass', now(), false)`,
    [randomUUID(), CHILD_ROOM, AGENT]
  );
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, agent_user_id, subject_user_id, session_id, created_at)
     values ($1, 'entity', $2, 'create', '{"actsWithAccountOf":null,"name":"Pricing note"}'::jsonb, 'pending', $3, $3, $5, $4, now())`,
    [PROPOSAL, randomUUID(), AGENT, SESSION, OWNER]
  );

  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'Review the launch', 'active', '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now()),
            ($4, $2, 'Draft the post', 'active', '[]'::jsonb, '{}'::jsonb, $5, now(), now(), now())`,
    [SESSION_2, OWNER, ROOM_2, CHILD_2, BORROWED]
  );
  // The child borrows a private thread of the stranger's: the owner reads
  // the child, never that room.
  await q(
    `insert into channels (id, user_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
     values ($1, $2, 'group', 'focus_session', $3, now(), now()),
            ($4, $5, 'thread', null, null, now(), now())`,
    [ROOM_2, OWNER, SESSION_2, BORROWED, STRANGER]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
     values ($1, 'session', $2, 'session', $3, 'spawned_from', '{}'::jsonb, 'active', now())`,
    [randomUUID(), CHILD_2, SESSION_2]
  );
  await q(
    `insert into messages (id, channel_id, user_id, role, author_type, content, timestamp, ephemeral)
     values ($1, $2, $3, 'user', 'human', 'Secret line', now(), false)`,
    [randomUUID(), BORROWED, STRANGER]
  );
  // Two pending requests filed on it: one pod-wide (the owner reads it), one
  // in a space the owner is not in, filed by the stranger.
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, session_id, workspace_id, created_at)
     values ($1, 'entity', $2, 'create', '{"actsWithAccountOf":null,"name":"Launch note"}'::jsonb, 'pending', $3, $4, null, now()),
            ($5, 'entity', $6, 'create', '{"name":"Hidden plan"}'::jsonb, 'pending', $7, $4, $8, now())`,
    [
      SEEN_PROPOSAL,
      randomUUID(),
      OWNER,
      SESSION_2,
      HIDDEN_PROPOSAL,
      randomUUID(),
      STRANGER,
      HIDDEN_WS,
    ]
  );
});

describe("focusSessions.room: the cards of the session a room belongs to", () => {
  it("the owner reads every section, and the cards say what the session holds", async () => {
    const answer = await trpc(OWNER).room({ channelId: ROOM });
    expect(answer.sessionId).toBe(SESSION);
    // Every section read on the real schema: none failed.
    expect(answer.cards.unavailable).toEqual([]);
    const kinds = answer.cards.items.map((i) => i.kind).sort();
    // One child: the released link's session is not one (`liveLinkWhere`).
    expect(kinds).toEqual(["child", "proposal"]);
    const child = answer.cards.items.find((i) => i.kind === "child");
    expect(child).toMatchObject({
      kind: "child",
      child: {
        sessionId: CHILD,
        title: "Build the page",
        status: "active",
        lastLine: { text: "Tests pass", author: "Claude Code" },
      },
    });
    const proposal = answer.cards.items.find((i) => i.kind === "proposal");
    expect(proposal).toMatchObject({
      kind: "proposal",
      proposal: {
        proposalId: PROPOSAL,
        proposalType: "create",
        // Named from the projected name keys, never the whole `data`.
        title: expect.stringContaining("Pricing note"),
      },
    });
  });

  it("a channel the viewer may not read is not found, with nothing of the session", async () => {
    expect(await trpcCode(trpc(STRANGER).room({ channelId: ROOM }))).toBe(
      "NOT_FOUND"
    );
  });

  it("a channel of the viewer's own stamped with someone else's session: not found (the stamp grants nothing)", async () => {
    expect(await trpcCode(trpc(STRANGER).room({ channelId: FORGED }))).toBe(
      "NOT_FOUND"
    );
  });

  it("a channel that is no session's room: no session, no cards, not a failure", async () => {
    expect(await trpc(OWNER).room({ channelId: PLAIN })).toEqual({
      sessionId: null,
      cards: { items: [], unavailable: [] },
    });
  });

  it("an id that is not a channel's is a bad request", async () => {
    expect(await trpcCode(trpc(OWNER).room({ channelId: "not-a-uuid" }))).toBe(
      "BAD_REQUEST"
    );
  });
});

describe("focusSessions.room: each section keeps its own floor", () => {
  it("a request filed on the session in a space the viewer cannot read is not listed", async () => {
    const answer = await trpc(OWNER).room({ channelId: ROOM_2 });
    expect(answer.cards.unavailable).toEqual([]);
    const ids = answer.cards.items
      .filter((i) => i.kind === "proposal")
      .map(
        (i) => (i as { proposal: { proposalId: string } }).proposal.proposalId
      );
    expect(ids).toEqual([SEEN_PROPOSAL]);
    expect(JSON.stringify(answer)).not.toContain("Hidden plan");
  });

  it("a child's last line from a room the viewer cannot read is not shown", async () => {
    const answer = await trpc(OWNER).room({ channelId: ROOM_2 });
    const child = answer.cards.items.find((i) => i.kind === "child") as
      { child: { sessionId: string; lastLine?: unknown } } | undefined;
    expect(child?.child.sessionId).toBe(CHILD_2);
    expect(child?.child.lastLine ?? null).toBeNull();
    expect(JSON.stringify(answer)).not.toContain("Secret line");
  });
});

describe("focusSessions.room: a decided request keeps its card", () => {
  const at = (minute: number) =>
    new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
  const file = async (
    status: string,
    filed: number,
    reviewed: number | null,
    updated = reviewed ?? filed
  ) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, session_id, created_at, reviewed_at, updated_at)
       values ($1, 'entity', $2, 'create', '{"actsWithAccountOf":null,"name":"Note"}'::jsonb, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        randomUUID(),
        status,
        OWNER,
        SESSION_3,
        at(filed),
        reviewed === null ? null : at(reviewed),
        at(updated),
      ]
    );
    return id;
  };

  it("keeps the last 20 decided, with their state, beside at most 10 pending", async () => {
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, channel_id, created_at, updated_at, started_at)
       values ($1, $2, 'Decide things', 'active', '[]'::jsonb, '{}'::jsonb, $3, now(), now(), now())`,
      [SESSION_3, OWNER, ROOM_3]
    );
    await h.client!.query(
      `insert into channels (id, user_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
       values ($1, $2, 'group', 'focus_session', $3, now(), now())`,
      [ROOM_3, OWNER, SESSION_3]
    );
    // Eleven pending: the newest is past the cap.
    const pending: string[] = [];
    for (let i = 0; i < 11; i++) {
      pending.push(await file("pending", 100 + i, null));
    }
    // Decided, oldest decision first: the first is past the cap of 20.
    const dropped = await file("approved", 0, 1);
    for (let i = 0; i < 16; i++) await file("approved", 2 + i, 200 + i);
    const approved = await file("approved", 30, 300);
    const rejected = await file("rejected", 31, 301);
    const withdrawn = await file("withdrawn", 32, 302);
    // An expiry that stamped no review time is dated by its write.
    const expired = await file("expired", 33, null, 303);
    // A receipt was never asked of anyone.
    const receipt = await file("auto_approved", 34, 400);

    const answer = await trpc(OWNER).room({ channelId: ROOM_3 });
    expect(answer.cards.unavailable).toEqual([]);
    const cards = answer.cards.items.flatMap((i) =>
      i.kind === "proposal" ? [i.proposal] : []
    );
    const byId = new Map(cards.map((c) => [c.proposalId, c]));
    expect(cards.filter((c) => c.state === "pending")).toHaveLength(10);
    expect(cards.filter((c) => c.state !== "pending")).toHaveLength(20);
    expect(byId.has(pending[10]!)).toBe(false);
    expect(byId.has(dropped)).toBe(false);
    expect(byId.has(receipt)).toBe(false);
    expect(byId.get(approved)).toMatchObject({
      state: "approved",
      decidedAt: at(300),
    });
    expect(byId.get(rejected)?.state).toBe("rejected");
    expect(byId.get(withdrawn)?.state).toBe("withdrawn");
    expect(byId.get(expired)).toMatchObject({
      state: "expired",
      decidedAt: at(303),
    });
  });
});
