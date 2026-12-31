/**
 * The decision line reaches the session's room (`proposal-reviewed-notifier.ts`),
 * through the real handler on PGlite: a proposal with a session posts into the
 * session's channel, and into its origin (thread, else source message) when that
 * is another channel, once per channel; with no session, the origin only; a
 * withdrawal writes a line; a retried job writes once per channel.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import * as schema from "@synap/database/schema";

const { handleProposalReviewedNotify } =
  await import("../proposal-reviewed-notifier.js");

const emit = vi.fn(async () => new Response());

const SESSION = randomUUID();
const ROOM = randomUUID();
const THREAD = randomUUID();

async function proposal(
  over: {
    threadId?: string;
    sessionId?: string | null;
    sourceMessageId?: string;
    /** A message going out from a person's own account. */
    message?: boolean;
    /** Another request about that account. */
    accountAct?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, session_id, thread_id, source_message_id)
     values ($1, $6, $2, $7, '{"actsWithAccountOf":null}'::jsonb, 'pending', 'user-owner', $3, $4, $5)`,
    [
      id,
      randomUUID(),
      over.sessionId === undefined ? SESSION : over.sessionId,
      over.threadId ?? null,
      over.sourceMessageId ?? null,
      over.message || over.accountAct ? "messaging" : "entity",
      over.accountAct ?? (over.message ? "messaging.external.send" : "create"),
    ]
  );
  return id;
}

const notify = (proposalId: string, status: string) =>
  handleProposalReviewedNotify({ data: { proposalId, status } } as never);

const lines = async (proposalId: string) =>
  (
    await h.client!.query<{
      channel_id: string;
      content: string;
      role: string;
      metadata: unknown;
    }>(
      `select channel_id, content, role, metadata from messages
       where metadata->'proposalDecision'->>'proposalId' = $1`,
      [proposalId]
    )
  ).rows;

beforeAll(async () => {
  for (const table of Object.values(schema))
    if (is(table, PgTable)) await h.client!.exec(pgliteTableDdl(table));
  await h.client!.query(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, 'user-owner', 'Ship', 'active', $2)`,
    [SESSION, ROOM]
  );
});

beforeEach(() => {
  emit.mockClear();
  vi.stubGlobal("fetch", emit);
});

describe("the proposal decision line", () => {
  it("goes to the session's room when the proposal names no thread", async () => {
    const id = await proposal();
    await notify(id, "approved");
    expect(await lines(id)).toEqual([
      {
        channel_id: ROOM,
        role: "system",
        content: expect.stringMatching(/ approved\. You may continue/),
        metadata: {
          proposalDecision: { proposalId: id, outcome: "approved" },
        },
      },
    ]);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  const channelsOf = async (proposalId: string) =>
    (await lines(proposalId)).map((l) => l.channel_id).sort();

  it("goes to both the proposal's thread and the session's room", async () => {
    const id = await proposal({ threadId: THREAD });
    await notify(id, "rejected");
    expect(await channelsOf(id)).toEqual([THREAD, ROOM].sort());
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("goes to both the source message's channel and the session's room", async () => {
    const sourceMessageId = randomUUID();
    await h.client!.query(
      `insert into messages (id, channel_id, role, content, user_id, hash)
       values ($1, $2, 'user', 'Do it', 'user-owner', 'h')`,
      [sourceMessageId, THREAD]
    );
    const id = await proposal({ sourceMessageId });
    await notify(id, "approved");
    expect(await channelsOf(id)).toEqual([THREAD, ROOM].sort());
  });

  it("goes to no room for a message sent from a person's own account", async () => {
    const id = await proposal({ threadId: THREAD, message: true });
    await notify(id, "approved");
    expect(await lines(id)).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
    // Any other request about the account is its person's too: no line in a
    // room somebody else may read. An ordinary request keeps its line.
    const other = await proposal({ accountAct: "import_history" });
    await notify(other, "approved");
    expect(await lines(other)).toHaveLength(0);
    const plain = await proposal();
    await notify(plain, "approved");
    expect(await lines(plain)).toHaveLength(1);
  });

  it("posts once when the thread is the session's room", async () => {
    const id = await proposal({ threadId: ROOM });
    await notify(id, "approved");
    expect(await channelsOf(id)).toEqual([ROOM]);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("goes to the thread only when the proposal has no session", async () => {
    const id = await proposal({ threadId: THREAD, sessionId: null });
    await notify(id, "approved");
    expect(await channelsOf(id)).toEqual([THREAD]);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("records a withdrawal, telling nobody to continue", async () => {
    const id = await proposal();
    await notify(id, "withdrawn");
    const [line] = await lines(id);
    expect(line?.content).toMatch(/ withdrawn$/);
  });

  it("writes and emits once per channel when the job is retried", async () => {
    const id = await proposal({ threadId: THREAD });
    await notify(id, "approved");
    await notify(id, "approved");
    expect(await lines(id)).toHaveLength(2);
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it("writes nothing in a Pod care room; the origin still hears it", async () => {
    const care = randomUUID();
    const careRoom = randomUUID();
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, status, channel_id, metadata) values ($1, 'user-owner', 'Review', 'active', $2, '{"standing":"pod-care"}'::jsonb)`,
      [care, careRoom]
    );
    const alone = await proposal({ sessionId: care });
    await notify(alone, "approved");
    expect(await lines(alone)).toEqual([]);
    expect(emit).not.toHaveBeenCalled();

    const threaded = await proposal({ sessionId: care, threadId: THREAD });
    await notify(threaded, "approved");
    expect(await channelsOf(threaded)).toEqual([THREAD]);

    // Control: the same proposal in an ordinary session writes in its room.
    const ordinary = await proposal();
    await notify(ordinary, "approved");
    expect(await channelsOf(ordinary)).toEqual([ROOM]);
  });

  it("writes nothing with no thread and no session", async () => {
    const id = await proposal({ sessionId: null });
    await notify(id, "approved");
    expect(await lines(id)).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("a personal request's decision line", () => {
  const [ANA, BEN, AGENT] = ["user-ana", "user-ben", "agent-of-ana"];
  const room = async (members: string[]) => {
    const id = randomUUID();
    await h.client!.query(
      `insert into channels (id, user_id, channel_type) values ($1, $2, 'thread')`,
      [id, ANA]
    );
    for (const member of members)
      await h.client!.query(
        `insert into channel_members (channel_id, member_id, member_kind) values ($1, $2, 'human')`,
        [id, member]
      );
    return id;
  };
  /** Ana's, by its target, its type or the account it uses; or nobody's own. */
  const REQUESTS = {
    message: ["messaging", "messaging.external.send", {}],
    "provider action": ["capability", "provider.action", {}],
    run: ["capability", "capability.run", { actsWithAccountOf: ANA }],
    record: ["entity", "update", { actsWithAccountOf: ANA }],
    ordinary: ["entity", "update", { actsWithAccountOf: null }],
  } as const;
  const request = async (threadId: string, kind: keyof typeof REQUESTS) => {
    const id = randomUUID();
    const [target, type, data] = REQUESTS[kind];
    await h.client!.query(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, subject_user_id, thread_id)
       values ($1, $2, 'target', $3, $4::jsonb, 'approved', $5, $5, $6)`,
      [id, target, type, JSON.stringify(data), ANA, threadId]
    );
    return id;
  };
  const said = async (channelId: string) =>
    (
      await h.client!.query<{ content: string; metadata: unknown }>(
        `select content, metadata from messages where channel_id = $1`,
        [channelId]
      )
    ).rows;

  beforeAll(async () => {
    for (const [id, type, by] of [
      [ANA, "human", null],
      [BEN, "human", null],
      [AGENT, "agent", ANA],
    ])
      await h.client!.query(
        `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
        [id, `${id}@test.test`, type, by]
      );
  });

  it.each(["message", "provider action", "run", "record"] as const)(
    "a %s: in no room somebody else reads, and in the person's own",
    async (kind) => {
      const shared = await room([BEN]);
      await notify(await request(shared, kind), "approved");
      expect(await said(shared)).toEqual([]);
      expect(emit).not.toHaveBeenCalled();

      const own = await room([AGENT]);
      const id = await request(own, kind);
      await notify(id, "approved");
      expect(await said(own)).toEqual([
        {
          content: expect.stringMatching(/ approved\. You may continue/),
          metadata: {
            proposalDecision: { proposalId: id, outcome: "approved" },
          },
        },
      ]);
    }
  );

  it("an ordinary one is said in the room others read", async () => {
    const shared = await room([BEN]);
    await notify(await request(shared, "ordinary"), "approved");
    expect(await said(shared)).toHaveLength(1);
  });
});
