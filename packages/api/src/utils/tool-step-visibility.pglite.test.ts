/**
 * Tool details go to the person the turn ran for.
 *
 * Two members, one shared room, one turn by `member`: the REAL history door and
 * the `chat.getTimeline` / `chat.listPinnedMessages` procedures on PGlite (real
 * channel rule), and the REAL live broadcast door (bridge POSTs observed).
 *
 * Mocked: the tRPC auth middleware (ctx is handed in) and webhook fan-out.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  webhooks: [] as unknown[],
}));

vi.mock("../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../trpc.js")>();
  return { ...actual, protectedProcedure: actual.t.procedure };
});
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("./webhook-delivery.js", () => ({
  dispatchWebhooksForEvent: (_e: string, data: unknown) =>
    holder.webhooks.push(data),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { router } from "../trpc.js";
import { messagingProcedures } from "../routers/channels/messaging.js";
import { queryChannelMessages } from "./query-channel-messages.js";
import { emitChatEvent } from "./chat-realtime-broadcast.js";
import { runWithChatTurnObserver } from "./chat-turn-observer.js";
import { reduceToolStep } from "./tool-step-visibility.js";

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

const WS = "11111111-1111-4111-8111-111111111111";
const SESSION = "33333333-3333-4333-8333-333333333333";
const ROOM = "44444444-4444-4444-8444-444444444444";

const STEPS = [
  {
    id: "call-1",
    type: "tool_call",
    content: "Searching your workspace…",
    title: "Searching your workspace…",
    toolName: "search_unified",
    toolInput: { query: "marker-input" },
    timestamp: "2026-01-01T10:00:00.000Z",
    status: "running",
    surprise: "marker-unknown",
  },
  {
    id: "result-1",
    type: "tool_result",
    content: "Creating item — 1 result(s)",
    toolName: "create_entity",
    toolOutput: {
      status: "proposed",
      proposalId: "p-1",
      data: "marker-output",
    },
    timestamp: "2026-01-01T10:00:01.000Z",
    status: "complete",
  },
  {
    id: "error-1",
    type: "error",
    content: "marker-error-content",
    error: "marker-error",
    toolName: "get_entity",
    timestamp: "2026-01-01T10:00:02.000Z",
    status: "error",
  },
];

const SECRETS = /marker-/;

let client: PGlite;

const chat = (userId: string) =>
  router({
    timeline: messagingProcedures.getTimeline,
    pinned: messagingProcedures.listPinnedMessages,
  }).createCaller({ userId, authenticated: true, workspaceId: null } as never);

async function reply(stamp: string | null): Promise<void> {
  await client.query(
    `insert into messages (channel_id, role, author_type, content, user_id, hash, timestamp, metadata)
     values ($1, 'user', 'human', 'ask', 'member', 'h1', '2026-01-01T09:59:00Z', null),
            ($1, 'assistant', 'ai_agent', 'answer', 'member', 'h2', '2026-01-01T10:00:00Z', $2)`,
    [
      ROOM,
      JSON.stringify({
        aiSteps: STEPS,
        pinned: true,
        ...(stamp ? { turnUserId: stamp } : {}),
      }),
    ]
  );
}

/** Every door here that hands a reply's steps to a reader, as strings. */
async function historyFor(userId: string): Promise<string[]> {
  return [
    // The hub thread read: the door gated by `userId`.
    await queryChannelMessages(holder.db as never, {
      channelId: ROOM,
      userId,
      order: "asc",
    }),
    await chat(userId).pinned({ channelId: ROOM }),
    await chat(userId).timeline({ channelId: ROOM }),
  ].map((r) => JSON.stringify(r));
}

beforeEach(async () => {
  client = new PGlite();
  // EVERY table (the channel read rule reaches several floors), once by name.
  const tables = new Map(
    (Object.values(schema) as unknown[])
      .filter(
        (v): v is PgTable =>
          !!v &&
          typeof v === "object" &&
          Symbol.for("drizzle:IsDrizzleTable") in v
      )
      .map((t) => [getTableConfig(t).name, t])
  );
  for (const t of tables.values()) {
    await client.exec(ddlFor(t));
  }
  holder.db = drizzle(client, { schema });
  holder.webhooks.length = 0;
  await client.exec(`
    insert into users (id, email, name, user_type) values
      ('owner', 'o@x', 'Olive Owner', 'human'),
      ('member', 'm@x', 'Max Member', 'human');
    insert into workspace_members (workspace_id, user_id, role) values
      ('${WS}', 'owner', 'owner'),
      ('${WS}', 'member', 'editor');
    insert into focus_sessions (id, user_id, workspace_id, title, status, channel_id) values
      ('${SESSION}', 'owner', '${WS}', 'Budget review', 'active', '${ROOM}');
    insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
      values ('${ROOM}', 'owner', '${WS}', 'group', 'workspace', 'active', 'Budget review', 'focus_session', '${SESSION}');
    insert into channel_members (channel_id, member_id, member_kind, role) values
      ('${ROOM}', 'owner', 'human', 'owner'),
      ('${ROOM}', 'member', 'human', 'member');
  `);
});

describe("reduceToolStep", () => {
  it("passes on only the named fields", () => {
    expect(reduceToolStep({ ...STEPS[0], another: "marker-new" })).toEqual({
      id: "call-1",
      type: "tool_call",
      content: "Searching your workspace…",
      title: "Searching your workspace…",
      toolName: "search_unified",
      timestamp: "2026-01-01T10:00:00.000Z",
      status: "running",
    });
    expect(reduceToolStep(STEPS[1]).toolOutput).toEqual({
      status: "proposed",
      proposalId: "p-1",
    });
    expect(JSON.stringify(reduceToolStep(STEPS[2]))).not.toMatch(SECRETS);
  });
});

describe("history", () => {
  it("gives the asker the full steps and another member none of the details", async () => {
    await reply("member");
    for (const read of await historyFor("member")) {
      expect(read).toContain("marker-input");
      expect(read).toContain("marker-output");
    }
    for (const read of await historyFor("owner")) {
      expect(read).toContain("search_unified");
      expect(read).not.toMatch(SECRETS);
    }
  });

  it("reduces a read that names no reader", async () => {
    await reply("member");
    const rows = await queryChannelMessages(holder.db as never, {
      channelId: ROOM,
      order: "asc",
    });
    expect(JSON.stringify(rows)).not.toMatch(SECRETS);
  });

  it("an unstamped reply stays with its author and is reduced for others", async () => {
    await reply(null);
    for (const read of await historyFor("member")) {
      expect(read).toContain("marker-input");
    }
    for (const read of await historyFor("owner")) {
      expect(read).not.toMatch(SECRETS);
    }
  });
});

describe("live", () => {
  const bodies: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    bodies.length = 0;
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true };
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the step in full to the asker only", async () => {
    const observed: unknown[] = [];
    await runWithChatTurnObserver(
      (e) => observed.push(e.data),
      async () =>
        emitChatEvent({
          event: "ai:step",
          data: { threadId: ROOM, messageId: "m", step: STEPS[0] },
          userId: "member",
          channelId: ROOM,
        })
    );
    await vi.waitFor(() => expect(bodies).toHaveLength(2));

    const room = bodies.find((b) => b.channelId === ROOM)!;
    expect(room.exceptUserId).toBe("member");
    expect(room.userId).toBeUndefined();
    expect(JSON.stringify(room)).not.toMatch(SECRETS);

    const own = bodies.find((b) => b.userId === "member")!;
    expect(own.channelId).toBeUndefined();
    expect(JSON.stringify(own)).toContain("marker-input");
    expect(JSON.stringify(observed)).toContain("marker-input");
    expect(JSON.stringify(holder.webhooks)).not.toMatch(SECRETS);
  });

  const REQUEST = {
    proposalId: "p-1",
    toolName: "create_entity",
    sessionId: SESSION,
    description: "marker-description",
    typeKey: "marker-type",
  };
  const REDUCED = {
    proposalId: "p-1",
    toolName: "create_entity",
    sessionId: SESSION,
    description: "",
  };

  it.each([
    {
      event: "ai:proposal",
      data: { threadId: ROOM, messageId: "m", ...REQUEST },
      expected: { threadId: ROOM, messageId: "m", ...REDUCED },
    },
    {
      event: "chat:stream",
      data: { threadId: ROOM, type: "proposal", proposal: REQUEST },
      expected: { threadId: ROOM, type: "proposal", proposal: REDUCED },
    },
    {
      event: "chat:stream",
      data: { threadId: ROOM, type: "complete", createdProposals: [REQUEST] },
      expected: {
        threadId: ROOM,
        type: "complete",
        createdProposals: [REDUCED],
      },
    },
  ])(
    "keeps a filed request's description for the asker ($event)",
    async ({ event, data, expected }) => {
      emitChatEvent({ event, data, userId: "member", channelId: ROOM });
      await vi.waitFor(() =>
        expect(bodies.some((b) => b.userId === "member")).toBe(true)
      );
      await vi.waitFor(() =>
        expect(bodies.some((b) => b.channelId === ROOM)).toBe(true)
      );

      const room = bodies.find((b) => b.channelId === ROOM)!;
      expect(room.exceptUserId).toBe("member");
      expect(room.data).toEqual(expected);
      expect(bodies.find((b) => b.userId === "member")!.data).toEqual(data);
      for (const other of bodies.filter((b) => b.userId !== "member")) {
        expect(JSON.stringify(other)).not.toMatch(SECRETS);
      }
    }
  );

  it("reduces a finished message for every other reader", async () => {
    emitChatEvent({
      event: "chat:message",
      data: {
        threadId: ROOM,
        message: { id: "m", metadata: { aiSteps: STEPS } },
      },
      userId: "member",
    });
    await vi.waitFor(() => expect(bodies).toHaveLength(3));

    const other = bodies.find((b) => b.userId === "owner")!;
    expect(JSON.stringify(other)).not.toMatch(SECRETS);
    const room = bodies.find((b) => b.channelId === ROOM)!;
    expect(room.exceptUserId).toBe("member");
    expect(JSON.stringify(room)).not.toMatch(SECRETS);
    const own = bodies.find((b) => b.userId === "member")!;
    expect(JSON.stringify(own)).toContain("marker-output");
  });
});
