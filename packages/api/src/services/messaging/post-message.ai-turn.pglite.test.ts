/**
 * `triggerAI` is honest (permission wave, 19 Dec 2026): `postChannelMessage`
 * (the MCP `synap_post_message` door) answers `aiTurn: { status: "started" }`
 * or `{ status: "skipped", reason }`, never a silent `success` when no agent
 * turn will come. On a real Postgres (PGlite), through the real post door and
 * the real `triggerAutoRespond`.
 *
 * Rows, each ruling out a wrong implementation:
 *  - a user message in a THREAD starts a turn (`started`, one job queued);
 *  - a user message in a GROUP room naming no agent says
 *    `group_room_not_summoned` (the case that answered `success` with nothing
 *    queued, `post-message.ts` + `trigger-auto-respond.ts`);
 *  - an assistant message says `not_a_user_message` (the role gate);
 *  - an enqueue that fails says `enqueue_failed`;
 *  - an idempotent replay says `duplicate_post` and queues nothing again;
 *  - a post without `triggerAI` carries no `aiTurn`.
 *
 * Stubbed: IS routing and pg-boss (the enqueue is recorded), the channel
 * visibility predicate and who hears about a post (their own suites), and the
 * message fact outbox.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  sent: [] as unknown[],
  failEnqueue: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("../../utils/channel-visibility.js", () => ({
  channelVisibilityWhere: () => undefined,
}));
vi.mock("./notify-room-post.js", () => ({
  notifyRoomPost: async () => undefined,
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: async () => ({
    endpoint: "http://is.test",
    serviceApiKey: "k",
    serviceId: "svc",
    agentUserId: "agent",
  }),
}));
vi.mock("@synap/jobs", () => ({
  A2AI_TRIGGER_JOB_OPTIONS: {},
  A2AI_TRIGGER_QUEUE: "queue",
  getBoss: () => ({
    send: async (_q: string, data: unknown) => {
      if (holder.failEnqueue) throw new Error("pg-boss is down");
      holder.sent.push(data);
      return "job-1";
    },
  }),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { focusSessions, channels, messages } from "@synap/database";
import { postChannelMessage } from "./post-message.js";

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

let client: PGlite;

beforeEach(async () => {
  client = new PGlite();
  for (const t of [focusSessions, channels, messages]) {
    await client.exec(ddlFor(t as unknown as PgTable));
  }
  holder.db = drizzle(client, {
    schema: { focusSessions, channels, messages },
  });
  holder.sent.length = 0;
  holder.failEnqueue = false;
});

async function room(channelType: "group" | "thread"): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into channels (user_id, channel_type, scope, status, title, ai_reaction_mode)
     values ('user-1', $1, 'pod', 'active', 'room', 'only_mentioned') returning id`,
    [channelType]
  );
  return rows[0]!.id;
}

const post = (
  channelId: string,
  over: Partial<Parameters<typeof postChannelMessage>[0]> = {}
) =>
  postChannelMessage({
    channelId,
    content: "please look at this",
    role: "user",
    triggerAI: true,
    userId: "user-1",
    ...over,
  });

describe("triggerAI says what happened", () => {
  it("a user message in a thread starts a turn", async () => {
    const r = await post(await room("thread"));
    expect(r.aiTurn).toEqual({ status: "started" });
    expect(holder.sent).toHaveLength(1);
  });

  it("a group room naming no agent: skipped, group_room_not_summoned", async () => {
    const r = await post(await room("group"));
    expect(r.success).toBe(true);
    expect(r.aiTurn).toEqual({
      status: "skipped",
      reason: "group_room_not_summoned",
    });
    expect(holder.sent).toHaveLength(0);
  });

  it("an assistant message: skipped, not_a_user_message", async () => {
    const r = await post(await room("thread"), { role: "assistant" });
    expect(r.aiTurn).toEqual({
      status: "skipped",
      reason: "not_a_user_message",
    });
    expect(holder.sent).toHaveLength(0);
  });

  it("an enqueue that fails: skipped, enqueue_failed", async () => {
    holder.failEnqueue = true;
    const r = await post(await room("thread"));
    expect(r.aiTurn).toEqual({ status: "skipped", reason: "enqueue_failed" });
  });

  it("an idempotent replay: skipped, duplicate_post, nothing queued again", async () => {
    const channelId = await room("thread");
    const first = await post(channelId, { idempotencyKey: "turn-1" });
    expect(first.aiTurn).toEqual({ status: "started" });
    const again = await post(channelId, { idempotencyKey: "turn-1" });
    expect(again.ackState).toBe("duplicate-ignored");
    expect(again.aiTurn).toEqual({
      status: "skipped",
      reason: "duplicate_post",
    });
    expect(holder.sent).toHaveLength(1);
  });

  it("no triggerAI: no aiTurn", async () => {
    const r = await post(await room("thread"), { triggerAI: false });
    expect(r.aiTurn).toBeUndefined();
    expect(holder.sent).toHaveLength(0);
  });
});
