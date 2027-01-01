/**
 * A SEAT IN A SPACE'S ROOM HOLDS WHILE ITS PERSON BELONGS TO THE SPACE, on
 * PGlite with the real rules: the channel read rule (`channelVisibilityWhere`,
 * its audience, the history door) and the session rule
 * (`sessionReadableWhere`, `sessionReaderIds`, the session's document).
 *
 * The seat is a `channel_members` row, never touched here: only the person's
 * membership of the space changes. What needs no space (a room with none, an
 * outside conversation, the seat of an agent that acts for nobody, somebody's
 * own chat) keeps its readers. The doors that write in a room, manage it or
 * poll it ask the same rule.
 *
 * Cannot see: production Postgres, the member doors (rows are written here).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  // The event log appends over its own connection: not under test.
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: "event" }) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
// What a post sets off (the live fan-out, the AI's turn) and the gate that files
// a request to join: which of them a post reaches is under test, not their work.
vi.mock("../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../utils/trigger-auto-respond.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerAutoRespond: async () => true,
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({
    granted: false,
    proposalId: "request",
  }),
}));

import { and, eq } from "drizzle-orm";
import { db } from "@synap/database";
import { channels, documents, focusSessions } from "@synap/database/schema";
import {
  channelMembersUniqueDdl,
  pgliteAllTablesDdl,
} from "../__tests__/pglite-ddl.js";
import { channelsEverybodyReads } from "@synap/database/channel-visibility";
import {
  channelVisibilityWhere,
  listChannelAudienceUserIds,
} from "../utils/channel-visibility.js";
import { queryChannelMessages } from "../utils/query-channel-messages.js";
import { channelsRouter } from "../routers/channels.js";
import { assertChannelMembershipAccess } from "../routers/channels/helpers.js";
import { seatableInSpace } from "../routers/channels/seatable-in-space.js";
import { channelsRouter as hubChannels } from "../routers/hub-protocol/channels.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import { registerChannelExecutors } from "../routers/proposals/executors/channel.js";
import { SESSION_DOCUMENT_LABEL } from "../services/session-document/label.js";
import {
  sessionDocumentReadableWhere,
  sessionReadableWhere,
  sessionReaderIds,
} from "./session-visibility.js";

const OWNER = randomUUID(); // the space's owner, by name and with no seat there
const HOST = randomUUID(); // a member who owns the rooms
const PERSON = randomUUID(); // joins, leaves and joins again
const AGENT = randomUUID(); // a pod agent with a live key and no person
const LINKED = randomUUID(); // an agent with a live key linked to PERSON
const INSTALLED = randomUUID(); // PERSON installed it; a live key linked to nobody
const OWNERS = randomUUID(); // an agent with a live key linked to OWNER
const STRANGER = randomUUID(); // in the pod, never in the space
const AGENTS: string[] = [AGENT, LINKED, INSTALLED, OWNERS];
const WS = randomUUID();
const ELSEWHERE = randomUUID(); // a space whose people are HOST and PERSON

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const join = (userId: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'editor')`,
    [WS, userId]
  );
const leave = (userId: string) =>
  q(`delete from workspace_members where workspace_id = $1 and user_id = $2`, [
    WS,
    userId,
  ]);

/** A channel with one message, and a seat for each of `seats`. */
async function room(args: {
  type: "group" | "thread" | "external" | "agent_collab";
  owner?: string;
  space?: string | null;
  seats?: string[];
  session?: string;
  source?: string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title,
       context_object_type, context_object_id, external_source, metadata)
     values ($1, $2, $3, $4, 'workspace', 'active', 'room', $5, $6, $7, $8::jsonb)`,
    [
      id,
      args.owner ?? HOST,
      args.space === undefined ? WS : args.space,
      args.type,
      args.session ? "focus_session" : null,
      args.session ?? null,
      args.source ?? null,
      JSON.stringify(args.metadata ?? {}),
    ]
  );
  for (const seat of args.seats ?? []) {
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role)
       values (gen_random_uuid(), $1, $2, $3, 'member')`,
      [id, seat, AGENTS.includes(seat) ? "ai_agent" : "human"]
    );
  }
  await q(
    `insert into messages (id, channel_id, user_id, role, content, ephemeral, hash, timestamp)
     values (gen_random_uuid(), $1, $2, 'user', 'hello', false, 'h', now())`,
    [id, args.owner ?? HOST]
  );
  return id;
}

/** HOST's session with its own room, which seats PERSON, and its document. */
async function sessionRoom(sessionSpace: string | null) {
  const session = randomUUID();
  const document = randomUUID();
  const id = await room({ type: "group", session, seats: [HOST, PERSON] });
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, channel_id)
     values ($1, $2, $3, 'Plan', 'active', $4)`,
    [session, HOST, sessionSpace, id]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title) values ($1, $2, $3, 'Plan')`,
    [document, HOST, sessionSpace]
  );
  await q(
    `insert into artifacts (id, user_id, session_id, kind, ref_id, props)
     values (gen_random_uuid(), $1, $2, 'document', $3, $4::jsonb)`,
    [
      HOST,
      session,
      document,
      JSON.stringify({ expectedLabel: SESSION_DOCUMENT_LABEL }),
    ]
  );
  return { id, session, document };
}

/** Every door of a room answers `userId` the same: all of them, or none. */
async function reads(channelId: string, userId: string): Promise<boolean> {
  const listed = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.id, channelId), channelVisibilityWhere(userId)));
  const history = await queryChannelMessages(db, {
    channelId,
    userId,
    order: "asc",
  }).then(
    (rows) => rows.length,
    (err: { code?: string }) => {
      if (err.code !== "NOT_FOUND") throw err;
      return 0;
    }
  );
  const audience = await listChannelAudienceUserIds(db, channelId);
  const answers = {
    list: listed.length === 1,
    messages: history === 1,
    audience: audience.includes(userId),
  };
  const any = Object.values(answers).some(Boolean);
  expect(answers).toEqual({ list: any, messages: any, audience: any });
  return any;
}

/** The same for a session: the read rule, its readers, its document. */
async function readsSession(
  of: { session: string; document: string },
  userId: string
): Promise<boolean> {
  const reader = { userId, roster: true };
  const rows = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(eq(focusSessions.id, of.session), sessionReadableWhere(reader)));
  const docs = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.id, of.document),
        sessionDocumentReadableWhere(documents.id, reader)
      )
    );
  const answers = {
    session: rows.length === 1,
    readers: (await sessionReaderIds(of.session)).includes(userId),
    document: docs.length === 1,
  };
  const any = Object.values(answers).some(Boolean);
  expect(answers).toEqual({ session: any, readers: any, document: any });
  return any;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(channelMembersUniqueDdl());
  for (const id of [
    OWNER,
    HOST,
    PERSON,
    AGENT,
    LINKED,
    INSTALLED,
    OWNERS,
    STRANGER,
  ]) {
    await q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
      id,
      `${id}@example.test`,
      AGENTS.includes(id) ? "agent" : "human",
    ]);
  }
  // PERSON is in the pod whatever spaces they are in.
  for (const [id, role] of [
    [OWNER, "owner"],
    [HOST, "member"],
    [PERSON, "member"],
    [STRANGER, "member"],
  ] as const) {
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, $2)`,
      [id, role]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [WS, OWNER]
  );
  await join(HOST);
  await q(
    `insert into api_keys (id, user_id, linked_user_id, key_name, is_active)
     values (gen_random_uuid(), $1, $2, 'key', true), (gen_random_uuid(), $3, $4, 'key', true),
            (gen_random_uuid(), $5, null, 'key', true), (gen_random_uuid(), $6, null, 'key', true)`,
    [LINKED, PERSON, OWNERS, OWNER, INSTALLED, AGENT]
  );
  await q(`update users set created_by_user_id = $1 where id = $2`, [
    PERSON,
    INSTALLED,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Elsewhere', $2, '{}'::jsonb)`,
    [ELSEWHERE, HOST]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'editor')`,
    [ELSEWHERE, PERSON]
  );
}, 120_000);

beforeEach(async () => {
  await leave(PERSON);
  await join(PERSON);
});

describe("a seat in a space's room holds while its person belongs to the space", () => {
  it.each(["group", "thread"] as const)(
    "a %s of the space: read by a member with a seat, while they are a member",
    async (type) => {
      const id = await room({ type, seats: [PERSON] });
      expect(await reads(id, PERSON)).toBe(true);
      await leave(PERSON);
      expect(await reads(id, PERSON)).toBe(false);
      await join(PERSON);
      expect(await reads(id, PERSON)).toBe(true);
    }
  );

  it.each([
    ["in the space", WS],
    ["with no space of its own", null],
  ])(
    "a session %s: its room, itself and its document, while they are a member",
    async (_, space) => {
      const of = await sessionRoom(space);
      expect(await reads(of.id, PERSON)).toBe(true);
      expect(await readsSession(of, PERSON)).toBe(true);
      await leave(PERSON);
      expect(await reads(of.id, PERSON)).toBe(false);
      expect(await readsSession(of, PERSON)).toBe(false);
      await join(PERSON);
      expect(await reads(of.id, PERSON)).toBe(true);
      expect(await readsSession(of, PERSON)).toBe(true);
      expect(await readsSession(of, HOST)).toBe(true);
    }
  );

  it("a Discord server's room is its space's", async () => {
    const id = await room({
      type: "external",
      source: "discord",
      metadata: { external: { guildId: "123456789012345678" } },
      seats: [PERSON],
    });
    expect(await reads(id, PERSON)).toBe(true);
    await leave(PERSON);
    expect(await reads(id, PERSON)).toBe(false);
  });

  it("what everybody in another space reads counts a seat the same way", async () => {
    const id = await room({ type: "thread", seats: [PERSON] });
    const everybodyReads = async () =>
      (
        await channelsEverybodyReads(db, [id], {
          workspaceId: ELSEWHERE,
          knownReader: HOST,
        })
      ).has(id);
    expect(await everybodyReads()).toBe(true);
    await leave(PERSON);
    expect(await everybodyReads()).toBe(false);
  });

  it.each([
    ["the person its key is linked to", LINKED],
    ["the person who installed it", INSTALLED],
  ])("an agent holds its seat while %s is a member", async (_, agent) => {
    const id = await room({ type: "thread", seats: [agent] });
    expect(await reads(id, agent)).toBe(true);
    await leave(PERSON);
    expect(await reads(id, agent)).toBe(false);
    await join(PERSON);
    expect(await reads(id, agent)).toBe(true);
  });

  it.each(["closed", "open"] as const)(
    "an agent posts in a %s collaboration room while its seat holds",
    async (visibility) => {
      const id = await room({
        type: "agent_collab",
        seats: [LINKED],
        metadata: { visibility },
      });
      const post = () =>
        hubChannels
          .createCaller({
            db,
            authenticated: true,
            userId: PERSON,
            agentUserId: LINKED,
            apiKeyId: "key",
            scopes: ["hub-protocol.write"],
            isHubProtocol: true,
          } as never)
          .postToA2AIChannel({
            agentUserId: LINKED,
            channelId: id,
            // A space the person is always in; the room's own space decides.
            workspaceId: ELSEWHERE,
            content: "hello",
          });
      const count = async () =>
        (
          await q<{ n: number }>(
            `select count(*)::int as n from messages where channel_id = $1`,
            [id]
          )
        ).rows[0]!.n;
      expect((await post()).status).toBe("sent");
      expect(await count()).toBe(2);
      await leave(PERSON);
      expect((await post()).status).toBe(
        visibility === "closed" ? "denied" : "proposed"
      );
      expect(await count()).toBe(2);
    }
  );

  it("a request to join is approved for an agent that belongs to the space", async () => {
    if (!proposalExecRegistry.resolveExact("a2ai/join"))
      registerChannelExecutors();
    const executor = proposalExecRegistry.resolveExact("a2ai/join")!;
    const proposalId = randomUUID();
    await q(
      `insert into proposals (id, status, target_type, proposal_type, data)
       values ($1, 'pending', 'a2ai', 'join', '{}'::jsonb)`,
      [proposalId]
    );
    const id = await room({ type: "agent_collab" });
    const approve = () =>
      executor.execute({
        proposal: { data: { channelId: id, agentUserId: LINKED } },
        userId: HOST,
        input: { proposalId },
        deps: {
          emitProposalReviewed: () => undefined,
          reportProposalOutcome: () => undefined,
        },
      } as never);
    const seated = async () =>
      (
        await q(
          `select 1 from channel_members where channel_id = $1 and member_id = $2`,
          [id, LINKED]
        )
      ).rows.length === 1;
    await leave(PERSON);
    await expect(approve()).rejects.toThrow("not in this workspace");
    expect(await seated()).toBe(false);
    await join(PERSON);
    await approve();
    expect(await seated()).toBe(true);
  });

  it("the space's owner, and an agent that acts for them, hold a seat with no membership row", async () => {
    const id = await room({ type: "thread", seats: [OWNER, OWNERS] });
    expect(await reads(id, OWNER)).toBe(true);
    expect(await reads(id, OWNERS)).toBe(true);
  });
});

describe("a shared room of a space is the space's", () => {
  it.each(["group", "agent_collab"] as const)(
    "its creator reads a %s while they belong to the space",
    async (type) => {
      const id = await room({ type, owner: PERSON, seats: [PERSON] });
      expect(await reads(id, PERSON)).toBe(true);
      await leave(PERSON);
      expect(await reads(id, PERSON)).toBe(false);
      // The space's people read it, with a seat or not.
      expect(await reads(id, HOST)).toBe(true);
      expect(await reads(id, OWNER)).toBe(true);
    }
  );

  it("its creator manages it while they belong to the space", async () => {
    const id = await room({ type: "group", owner: PERSON, seats: [HOST] });
    const manages = (userId: string) =>
      assertChannelMembershipAccess(id, userId).then(
        () => true,
        (err: { code?: string }) => {
          if (err.code !== "FORBIDDEN") throw err;
          return false;
        }
      );
    expect(await manages(PERSON)).toBe(true);
    await leave(PERSON);
    expect(await manages(PERSON)).toBe(false);
    expect(await manages(HOST)).toBe(true);
  });

  it("an owner or admin of the space manages it with no seat, a plain member needs one", async () => {
    const ADMIN = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [ADMIN, `${ADMIN}@example.test`]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'admin')`,
      [WS, ADMIN]
    );
    const manages = (id: string, userId: string) =>
      assertChannelMembershipAccess(id, userId).then(
        () => true,
        (err: { code?: string }) => {
          if (err.code !== "FORBIDDEN") throw err;
          return false;
        }
      );
    const shared = await room({ type: "group", owner: PERSON });
    const thread = await room({ type: "thread", owner: PERSON });
    const session = await room({
      type: "group",
      owner: PERSON,
      session: randomUUID(),
    });
    await leave(PERSON);
    try {
      expect(await manages(shared, ADMIN)).toBe(true);
      expect(await manages(shared, OWNER)).toBe(true);
      expect(await manages(shared, HOST)).toBe(false);
      expect(await manages(thread, ADMIN)).toBe(false);
      expect(await manages(session, ADMIN)).toBe(false);
    } finally {
      await leave(ADMIN);
    }
  });

  it("its creator changes what it holds while they belong to the space", async () => {
    const id = await room({ type: "group", owner: PERSON });
    const as = channelsRouter.createCaller({
      db,
      authenticated: true,
      userId: PERSON,
    } as never);
    const missing = randomUUID();
    const codeOf = (call: Promise<unknown>) =>
      call.then(
        () => "done",
        (err: { code?: string }) => err.code
      );
    const answers = async () => ({
      addMcp: await codeOf(
        as.addMcpToChannel({ channelId: id, mcpServerId: missing })
      ),
      removeMcp: await codeOf(
        as.removeMcpFromChannel({ channelId: id, mcpServerId: missing })
      ),
      deleteFrom: await codeOf(
        as.deleteMessagesFrom({ channelId: id, fromMessageId: missing })
      ),
      patch: await codeOf(
        as.patchMessageMetadata({
          channelId: id,
          messageId: missing,
          metadata: {},
        })
      ),
    });
    // The room is theirs; what they name in it does not exist.
    expect(await answers()).toEqual({
      addMcp: "BAD_REQUEST",
      removeMcp: "done",
      deleteFrom: "NOT_FOUND",
      patch: "NOT_FOUND",
    });
    await leave(PERSON);
    expect(await answers()).toEqual({
      addMcp: "NOT_FOUND",
      removeMcp: "NOT_FOUND",
      deleteFrom: "FORBIDDEN",
      patch: "FORBIDDEN",
    });
  });

  it("a collaboration room answers a poll of its creator while they belong to the space", async () => {
    const id = await room({
      type: "agent_collab",
      owner: PERSON,
      seats: [PERSON],
      metadata: { visibility: "open" },
    });
    const poll = (userId: string) =>
      hubChannels
        .createCaller({
          db,
          authenticated: true,
          userId,
          apiKeyId: "key",
          scopes: ["hub-protocol.read"],
          isHubProtocol: true,
        } as never)
        .pollA2AIChannel({ channelId: id })
        .then(
          (r) => r.messages.length,
          (err: { code?: string; message: string }) => [err.code, err.message]
        );
    expect(await poll(PERSON)).toBe(1);
    await leave(PERSON);
    const refused = await poll(STRANGER);
    expect(refused).toEqual(["NOT_FOUND", expect.any(String)]);
    expect(await poll(PERSON)).toEqual(refused);
  });

  it("a new collaboration room seats the space's people, their agents, and agents with no person", async () => {
    const seat = (ids: string[]) => seatableInSpace(WS, ids);
    expect(await seat([HOST, OWNER, PERSON, LINKED, AGENT])).toEqual(
      new Map([
        [HOST, "human"],
        [OWNER, "human"],
        [PERSON, "human"],
        [LINKED, "ai_agent"],
        [AGENT, "ai_agent"],
      ])
    );
    await leave(PERSON);
    const unknown = randomUUID();
    for (const id of [PERSON, LINKED, STRANGER, unknown]) {
      await expect(seat([HOST, id])).rejects.toThrow(
        `Participant(s) not in this workspace: ${id}`
      );
    }
  });
});

describe("what needs no space keeps its readers", () => {
  beforeEach(async () => {
    await leave(PERSON);
  });

  it("somebody's own chat with the AI in the space is theirs", async () => {
    const id = await room({ type: "thread", owner: PERSON, seats: [AGENT] });
    expect(await reads(id, PERSON)).toBe(true);
    expect(await reads(id, HOST)).toBe(false);
  });

  it("a session room with no space is read by who is seated in it", async () => {
    const id = await room({
      type: "group",
      space: null,
      session: randomUUID(),
      seats: [PERSON],
    });
    expect(await reads(id, PERSON)).toBe(true);
  });

  it("an outside conversation filed in the space is read by who it is shared with", async () => {
    const id = await room({
      type: "external",
      source: "gmail",
      seats: [PERSON],
    });
    expect(await reads(id, PERSON)).toBe(true);
    expect(await reads(id, OWNER)).toBe(false);
  });

  it("the seat of an agent that acts for nobody, and a room it owns, are enough for it", async () => {
    const seated = await room({ type: "thread", seats: [AGENT] });
    const owned = await room({ type: "agent_collab", owner: AGENT });
    expect(await reads(seated, AGENT)).toBe(true);
    expect(await reads(owned, AGENT)).toBe(true);
  });
});
