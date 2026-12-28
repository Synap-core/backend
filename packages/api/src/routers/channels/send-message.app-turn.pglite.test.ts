/**
 * An APP's turn (`ctx.appTurn`, Hub `POST /chat/turns`) through the REAL
 * `channels.sendMessage` procedure, on PGlite: the person's own thread is
 * answered with no agent assigned to it.
 *
 * The bug: the door made a thread with no `assignedAgentId`, the THREAD gate
 * read that as "not AI-active", and the turn ended `completed` with no reply.
 *
 * The pod here has NO `orchestrator` agent row (the affected pod), and the
 * thread is made as the door makes it (`createChatThread`, no agent).
 *
 * Stubbed: the model (a canned stream), the agent overrides read, the reply's
 * persist door (it writes through its own pool), the message facts' delivery, the realtime fan-out, the read-only probe.
 *
 * NOT covered: the HTTP door itself and the Intelligence Service.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  streamRequests: [] as Array<Record<string, unknown>>,
  deliver: (async () => 0) as () => Promise<number>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    dispatchMessageEvent: async () => undefined,
    agentOverridesForTurn: async () => undefined,
    // The ONE reply door, on the test's handle (its own is the real pool).
    persistAssistantReply: async (p: {
      assistantId: string;
      channelId: string;
      content: string;
    }) => {
      const id = p.assistantId;
      await db.insert(schema.messages).values({
        id,
        channelId: p.channelId,
        role: "assistant" as never,
        content: p.content,
        userId: "user-app",
        previousHash: "",
        hash: id,
      });
      return { assistantId: id, hash: id };
    },
  };
});

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: () => h.deliver(),
}));

vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));

vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    serviceId: "is-test",
    client: {
      sendMessageStream: async function* (req: Record<string, unknown>) {
        h.streamRequests.push(req);
        yield { type: "chunk", content: "Two quotes are due." };
      },
    },
  }),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { db } from "@synap/database";
import { createChatThread } from "../../utils/resolve-chat-target.js";
import { channelsRouter } from "../channels.js";

const USER = "user-app";

async function ask(channelId: string, extra: Record<string, unknown> = {}) {
  await channelsRouter
    .createCaller({ userId: USER, authenticated: true, ...extra } as never)
    .sendMessage({
      channelId,
      content: "What is due this week?",
      clientRequestId: randomUUID(),
    });
}

async function thread(): Promise<string> {
  const id = randomUUID();
  await createChatThread(db, {
    id,
    userId: USER,
    workspaceId: null,
    title: "What is due this week?",
  });
  return id;
}

const replies = async (channelId: string) =>
  (
    await h.client!.query<{ content: string }>(
      `select content from messages where channel_id = $1 and role = 'assistant'`,
      [channelId]
    )
  ).rows.map((r) => r.content);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The durable turn's ON CONFLICT target (the derived DDL has no indexes).
  await h.client!.exec(
    `create unique index on chat_turns (user_id, request_id)`
  );
  await h.client!.query(
    `insert into users (id, email, name) values ($1, 'app@example.test', 'A')`,
    [USER]
  );
});

describe("an app's turn on the person's own thread with no agent", () => {
  it("a new conversation is answered, on a pod with no orchestrator, as the person's Synap AI", async () => {
    const { rows } = await h.client!.query(`select 1 from agents`);
    expect(rows).toEqual([]);
    const id = await thread();

    await ask(id, { appTurn: true });

    expect(await replies(id)).toEqual(["Two quotes are due."]);
    const req = h.streamRequests.at(-1)!;
    expect(req).toMatchObject({ agentType: "meta", ceilingRequired: true });
    const { rows: agent } = await h.client!.query(
      `select 1 from users where id = $1 and user_type = 'agent'`,
      [req.agentUserId]
    );
    expect(agent).toHaveLength(1);
  });

  it("the assistant is not told it speaks in a group", async () => {
    const id = await thread();

    await ask(id, { appTurn: true });

    expect(h.streamRequests.at(-1)).toMatchObject({ threadId: id });
    expect(h.streamRequests.at(-1)).not.toHaveProperty("channelKind");
  });

  it("an existing conversation that stayed silent is answered on its next turn", async () => {
    const id = await thread();
    await ask(id);
    expect(await replies(id)).toEqual([]);

    await ask(id, { appTurn: true });

    expect(await replies(id)).toEqual(["Two quotes are due."]);
  });

  it("the AI service is told the conversation is new on its first turn only", async () => {
    const id = await thread();
    await ask(id, { appTurn: true, newThread: true });
    expect(h.streamRequests.at(-1)).toMatchObject({ newThread: true });
    await ask(id, { appTurn: true });
    expect(h.streamRequests.at(-1)).not.toHaveProperty("newThread");
  });

  it("the answer does not wait for the question's facts to be delivered, nor falls with them", async () => {
    let delivered!: (n: number) => void;
    h.deliver = vi.fn(() => new Promise<number>((done) => (delivered = done)));
    const slow = await thread();
    await ask(slow, { appTurn: true });
    expect(h.deliver).toHaveBeenCalled();
    expect(await replies(slow)).toEqual(["Two quotes are due."]);
    delivered(1);

    h.deliver = async () => {
      throw new Error("the queue is down");
    };
    const failing = await thread();
    await ask(failing, { appTurn: true });
    expect(await replies(failing)).toEqual(["Two quotes are due."]);
    h.deliver = async () => 0;
  });

  it("a new conversation is given its session, and asks for no focus session or open question", async () => {
    const asked = vi.spyOn(db.query.focusSessions, "findFirst");
    const id = await thread();
    await ask(id, { appTurn: true, newThread: true });
    expect(asked).not.toHaveBeenCalled();
    const { rows } = await h.client!.query<{ session_id: string | null }>(
      `select session_id from messages where channel_id = $1 and role = 'user'`,
      [id]
    );
    expect(rows[0]!.session_id).toBeTruthy();

    await ask(id, { appTurn: true });
    expect(asked).toHaveBeenCalled();
    asked.mockRestore();
    const { rows: kept } = await h.client!.query<{ n: number }>(
      `select count(distinct session_id)::int as n from messages where channel_id = $1 and role = 'user'`,
      [id]
    );
    expect(kept[0]!.n).toBe(1);
  });

  it("outside an app turn, and for an outside AI's turn, it stays silent", async () => {
    const before = h.streamRequests.length;
    const id = await thread();

    await ask(id);
    await ask(id, {
      appTurn: true,
      outsideAgentTurn: { agentUserId: "outside-ai", agentName: "Claude" },
    });

    expect(await replies(id)).toEqual([]);
    expect(h.streamRequests).toHaveLength(before);
  });
});
