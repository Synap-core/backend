import { describe, it, expect, vi, beforeEach } from "vitest";

// Mutable mock state — configured per test.
const state = vi.hoisted(() => ({
  selectRows: [] as Array<{ id: string }>,
  /**
   * Rows the CHANNEL WRITE FLOOR lookup returns. Non-empty = the caller may see
   * (and therefore post to) the channel. Default visible so the ack-integrity
   * assertions below keep testing what they were written to test; the floor
   * itself is covered by `post-message.channel-floor.test.ts`.
   */
  channelRows: [{ id: "chan-1" }] as Array<{ id: string }>,
  insertRows: [] as Array<{ id: string }>,
  insertCalls: 0,
  notifyRoomPost: vi.fn(async () => undefined),
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));

// The channel floor's predicate is the canonical `channelVisibilityWhere`; it is
// unit-tested at its own door. Stub it here so this file's DB mock does not have
// to model the whole channels/workspace-membership schema.
vi.mock("../../utils/channel-visibility.js", () => ({
  channelVisibilityWhere: () => undefined,
}));

vi.mock("@synap/database", async (importOriginal) => {
  // Two distinct selects reach this mock: the channel floor
  // (`from().where().limit()`) and the dedup lookup (which also calls
  // `orderBy()`). Key off `orderBy` so each resolves its own rows.
  const makeSelectChain = () => {
    let ordered = false;
    const chain: Record<string, unknown> = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => {
        ordered = true;
        return chain;
      }),
      limit: vi.fn(() =>
        Promise.resolve(ordered ? state.selectRows : state.channelRows)
      ),
    };
    return chain;
  };
  return {
    ...(await importOriginal<typeof import("@synap/database")>()),
    db: {
      // The insert and its owed fact run in ONE transaction (W-b).
      async transaction(fn: (tx: unknown) => Promise<unknown>) {
        return fn(this);
      },
      select: vi.fn(() => makeSelectChain()),
      insert: vi.fn(() => {
        state.insertCalls += 1;
        return {
          values: vi.fn().mockReturnThis(),
          onConflictDoNothing: vi.fn().mockReturnThis(),
          returning: vi.fn(() => Promise.resolve(state.insertRows)),
        };
      }),
    },
    // Channel WRITE floor (the door now authorizes `channelId` before writing).
    channels: { id: "channels.id" },
    messages: {
      id: "id",
      channelId: "channel_id",
      userId: "user_id",
      role: "role",
      content: "content",
      deletedAt: "deleted_at",
      timestamp: "timestamp",
    },
    MessageRole: { USER: "user", ASSISTANT: "assistant", SYSTEM: "system" },
    // The message fact door (W-b) is not under test here: stubbed so the
    // INSERT path runs.
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
    // Attribution: the insert stamps authorType (agent vs human) from the
    // acting principal — see `agentUserId` on PostChannelMessageParams.
    // A comment post stamps `message_category` (Documents v2).
    MessageCategory: { CHAT: "chat", COMMENT: "comment" },
    MessageAuthorType: {
      HUMAN: "human",
      AI_AGENT: "ai_agent",
      EXTERNAL: "external",
      BOT: "bot",
    },
    // An AGENT post stamps routedSource (attribution) on the insert.
    RoutedSource: { DIRECT: "direct" },
    computeMessageHash: () => "hash",
    and: vi.fn(),
    eq: vi.fn(),
    isNull: vi.fn(),
    desc: vi.fn(),
    drizzleSql: vi.fn((strings: TemplateStringsArray) => ({
      sql: strings.join("?"),
    })),
  };
});

// Who-hears-about-it is `notify-room-post.ts`'s own suite
// (`room-first-notifications.pglite.test.ts`); stubbed so this file's
// hand-built database mock does not have to model the notification tables.
const { fileRoomQuestionOnSlot, checkRoomQuestionSlot } = vi.hoisted(() => ({
  fileRoomQuestionOnSlot: vi.fn(async () => ({ status: "blocked" })),
  checkRoomQuestionSlot: vi.fn(async (): Promise<Record<string, unknown>> => ({
    status: "ok",
  })),
}));
// The two DB-bound reads are stubbed; the refusal WORDING is the real leaf
// (`room-question-slot-refusal.ts`), not mocked.
vi.mock("../focus-sessions/room-question-slot.js", () => ({
  fileRoomQuestionOnSlot,
  checkRoomQuestionSlot,
}));

vi.mock("./notify-room-post.js", () => ({
  notifyRoomPost: state.notifyRoomPost,
}));

import { postChannelMessage } from "./post-message.js";

const base = {
  channelId: "11111111-1111-1111-1111-111111111111",
  userId: "user-1",
  content: "hello world",
};

beforeEach(() => {
  state.channelRows = [{ id: "chan-1" }];
  state.selectRows = [];
  state.insertRows = [];
  state.insertCalls = 0;
  vi.clearAllMocks();
});

describe("postChannelMessage — ack integrity", () => {
  it("applies a fresh message (ackState=applied) and inserts once", async () => {
    state.insertRows = [{ id: "new-msg" }];
    const r = await postChannelMessage({ ...base });
    expect(r.ackState).toBe("applied");
    expect(r.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.insertCalls).toBe(1);
    // A NEW row tells the room's people — once, with the landed message id.
    expect(state.notifyRoomPost).toHaveBeenCalledTimes(1);
    expect(state.notifyRoomPost).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: r.messageId, kind: undefined })
    );
  });

  it("no-key retry: a prior identical (non-triggering) message returns duplicate-ignored, no insert", async () => {
    state.selectRows = [{ id: "prior-msg" }];
    // A plain post (no triggerAI) → the short-window content lookup catches the retry.
    const r = await postChannelMessage({ ...base });
    expect(r.ackState).toBe("duplicate-ignored");
    expect(r.messageId).toBe("prior-msg");
    expect(r.priorMessageId).toBe("prior-msg");
    // At-most-once: no second row written.
    expect(state.insertCalls).toBe(0);
    // …and nobody is notified twice about a replayed post.
    expect(state.notifyRoomPost).not.toHaveBeenCalled();
  });

  it("triggerAI post bypasses content-dedup: an identical prior row still inserts a fresh turn", async () => {
    // A same-text message that turns the AI ON is a DELIBERATE invocation, not an
    // accidental retry — content-dedup must NOT collapse it (that would silently
    // drop a distinct agent turn, e.g. two "yes" answers to two questions). Retry
    // safety for triggerAI lives on the explicit idempotencyKey path instead.
    state.selectRows = [{ id: "prior-msg" }];
    state.insertRows = [{ id: "fresh-msg" }];
    // role="assistant" keeps this a pure dedup-bypass assertion: the bypass lives
    // before the insert (independent of role), and an assistant post never reaches
    // the USER-gated triggerAutoRespond chain, so no autorespond mocks are needed.
    const r = await postChannelMessage({
      ...base,
      triggerAI: true,
      role: "assistant",
    });
    expect(r.ackState).toBe("applied");
    expect(state.insertCalls).toBe(1);
  });

  it("explicit-key retry: ON CONFLICT no-op returns duplicate-ignored", async () => {
    state.insertRows = []; // conflict → nothing returned
    const r = await postChannelMessage({ ...base, idempotencyKey: "k-1" });
    expect(r.ackState).toBe("duplicate-ignored");
    // Explicit key skips the content lookup and keys on the derived PK.
    expect(state.insertCalls).toBe(1);
    // The conflict no-op is a replay: nobody is notified again.
    expect(state.notifyRoomPost).not.toHaveBeenCalled();
  });

  it("explicit key derives a stable message id across retries", async () => {
    state.insertRows = [{ id: "ignored" }];
    const r1 = await postChannelMessage({ ...base, idempotencyKey: "k-9" });
    const r2 = await postChannelMessage({ ...base, idempotencyKey: "k-9" });
    // First returns applied with the derived id; both calls compute the SAME id.
    expect(r1.messageId).toBe(r2.messageId);
    expect(r1.messageId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("postChannelMessage — a replayed slot question still files on its slot", () => {
  it("content-dedup replay runs the slot filing against the prior message", async () => {
    state.selectRows = [{ id: "prior-msg" }];
    const r = await postChannelMessage({
      ...base,
      kind: "question",
      slotLabel: "DF region",
      agentUserId: "agent-1",
    });
    expect(r.ackState).toBe("duplicate-ignored");
    expect(state.insertCalls).toBe(0);
    expect(fileRoomQuestionOnSlot).toHaveBeenCalledTimes(1);
    expect(r.slot).toEqual({ status: "blocked" });
  });

  it("explicit-key replay also files", async () => {
    state.insertRows = [];
    const r = await postChannelMessage({
      ...base,
      idempotencyKey: "k-2",
      kind: "question",
      slotLabel: "DF region",
      agentUserId: "agent-1",
    });
    expect(r.ackState).toBe("duplicate-ignored");
    expect(r.slot).toEqual({ status: "blocked" });
  });
});

describe("postChannelMessage — a question about an UNDECLARED slot is refused before posting", () => {
  // Live 2026-10-22 (session 5382a350): ask + an undeclared slotLabel posted
  // and returned `slot: unknown_label`; the ask attached to nothing.
  it("unknown slot: throws BAD_REQUEST naming the declared keys, inserts nothing, files nothing", async () => {
    checkRoomQuestionSlot.mockResolvedValueOnce({
      status: "unknown_label",
      declared: [{ key: "q4-drafts-home", label: "Q4: drafts" }],
    });
    await expect(
      postChannelMessage({
        ...base,
        kind: "question",
        slotLabel: "Q9",
        ask: { mode: "confirm" } as never,
        agentUserId: "agent-1",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(
        /^NOTHING WAS POSTED: slotLabel "Q9".*q4-drafts-home/
      ),
    });
    expect(state.insertCalls).toBe(0);
    expect(fileRoomQuestionOnSlot).not.toHaveBeenCalled();
  });

  it("a room with no session: refused the same way", async () => {
    checkRoomQuestionSlot.mockResolvedValueOnce({ status: "no_session" });
    await expect(
      postChannelMessage({
        ...base,
        kind: "question",
        slotLabel: "Q9",
        agentUserId: "agent-1",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.insertCalls).toBe(0);
  });

  it("not the caller's session: posts as before (no existence oracle)", async () => {
    checkRoomQuestionSlot.mockResolvedValueOnce({ status: "not_owner" });
    const r = await postChannelMessage({
      ...base,
      kind: "question",
      slotLabel: "Q9",
      agentUserId: "agent-1",
    });
    expect(r.success).toBe(true);
  });

  it("an update and a human post are never checked", async () => {
    await postChannelMessage({ ...base, kind: "update", agentUserId: "a" });
    await postChannelMessage({ ...base, kind: "question", slotLabel: "Q9" });
    expect(checkRoomQuestionSlot).not.toHaveBeenCalled();
  });
});

describe("postChannelMessage — the escalation stop (P11) meets EVERY agent question", () => {
  // Review of #2027, item 1: the stop ran only on a question naming a slot,
  // so dropping `slotLabel` walked around it.
  it("a SLOTLESS agent question is checked, and a stopped one posts nothing", async () => {
    checkRoomQuestionSlot.mockResolvedValueOnce({
      status: "stopped",
      reason: "Refused: 3 of your questions in this session were declined.",
    });
    await expect(
      postChannelMessage({ ...base, kind: "question", agentUserId: "agent-1" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/^NOTHING WAS POSTED: Refused: 3/),
    });
    expect(checkRoomQuestionSlot).toHaveBeenCalledWith(
      expect.objectContaining({ agentUserId: "agent-1", slotLabel: undefined })
    );
    expect(state.insertCalls).toBe(0);
    expect(fileRoomQuestionOnSlot).not.toHaveBeenCalled();
  });

  it("CONTROL: a slotless agent question that may be asked posts", async () => {
    const r = await postChannelMessage({
      ...base,
      kind: "question",
      agentUserId: "agent-1",
    });
    expect(r.success).toBe(true);
    expect(checkRoomQuestionSlot).toHaveBeenCalledTimes(1);
  });
});
