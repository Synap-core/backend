/**
 * Focused test for the keystone fact: `recordInboundMessage` must OWE a
 * `message.received` fact (via `oweMessageEvent`, in the insert's own
 * transaction, W-b) exactly when a NEW `messages` row lands, then dispatch it
 * after commit, and must NOT owe one on an idempotent-conflict re-delivery
 * (the `onConflictDoNothing` no-op path).
 *
 * `db` and its collaborators are mocked so this exercises `recordInboundMessage`
 * itself without a real database.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  oweMessageEvent,
  dispatchMessageEvent,
  getBossSend,
  channelsFindFirst,
  messagesFindFirst,
  insertChain,
  updateChain,
  db,
} = vi.hoisted(() => {
  const insertChain = {
    values: vi.fn(),
    onConflictDoNothing: vi.fn(),
    returning: vi.fn(),
  };
  insertChain.values.mockReturnValue(insertChain);
  insertChain.onConflictDoNothing.mockReturnValue(insertChain);

  const updateChain = {
    set: vi.fn(),
    where: vi.fn(),
  };
  updateChain.set.mockReturnValue(updateChain);
  updateChain.where.mockResolvedValue(undefined);

  const channelsFindFirst = vi.fn();
  const messagesFindFirst = vi.fn();

  const db = {
    query: {
      channels: { findFirst: channelsFindFirst },
      messages: { findFirst: messagesFindFirst },
    },
    insert: vi.fn().mockReturnValue(insertChain),
    update: vi.fn().mockReturnValue(updateChain),
    // The insert and its owed fact run in ONE transaction (W-b).
    transaction: async (
      fn: (tx: unknown) => Promise<unknown>
    ): Promise<unknown> => fn(db),
  };

  return {
    oweMessageEvent: vi.fn(async (..._args: unknown[]) => ({ id: "owed-1" })),
    dispatchMessageEvent: vi.fn(async (..._args: unknown[]) => undefined),
    getBossSend: vi.fn().mockResolvedValue(undefined),
    channelsFindFirst,
    messagesFindFirst,
    insertChain,
    updateChain,
    db,
  };
});

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db,
  eq: vi.fn(),
  and: vi.fn(),
  asc: vi.fn(),
  desc: vi.fn(),
  ne: vi.fn(),
  lte: vi.fn(),
  isNull: vi.fn(),
  isNotNull: vi.fn(),
  drizzleSql: vi.fn(),
  channels: {},
  entities: {},
  messages: {},
  proposals: {},
  ChannelType: { EXTERNAL: "external" },
  ChannelScope: { WORKSPACE: "workspace", POD: "pod" },
  MessageRole: { USER: "user", ASSISTANT: "assistant" },
  MessageAuthorType: { EXTERNAL: "external", HUMAN: "human" },
  MessageCategory: { CHAT: "chat" },
  MessageDirection: { INBOUND: "inbound", OUTBOUND: "outbound" },
  MessageDeliveryStatus: {
    SENT: "sent",
    DELIVERED: "delivered",
    READ: "read",
    FAILED: "failed",
  },
  resolveIdentity: vi.fn(),
  oweMessageEvent: (...args: unknown[]) => oweMessageEvent(...args),
  dispatchMessageEvent: (...args: unknown[]) => dispatchMessageEvent(...args),
}));

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: (...args: unknown[]) => getBossSend(...args) }),
  // The fan-out fact is owed in the insert's transaction (W-b): faked here.
  oweEvent: async (_tx: unknown, fact: { subjectType: string }) => ({
    id: "owed-fact-1",
    type: `${fact.subjectType}.owed`,
    duplicate: false,
  }),
  dispatchOwed: async () => 0,
}));

vi.mock("@synap/jobs/workers/inbound-attachment-worker.js", () => ({
  INBOUND_ATTACHMENT_QUEUE: "inbound-attachment",
}));
vi.mock("@synap/jobs/workers/messaging-sync.js", () => ({
  MESSAGING_HISTORY_IMPORT_QUEUE: "messaging-history-import",
}));
// The withdraw path (a draft sent outside the pod) has its own DB test,
// channels-inbound.pglite.test.ts; here it is a collaborator like the others,
// and held-sends reaches the proposal and permission modules this file stubs.
vi.mock("../channels/held-sends.js", () => ({
  withdrawDraftsSentOutside: vi.fn(async () => []),
}));
// Who registers a conversation of the pod's mailbox has its own rows
// (`sender-conversation.pglite.test.ts`): here it is a pod admin's.
vi.mock("./sees-conversation.js", () => ({
  MAILBOX_REGISTER_MESSAGE: "",
  POD_MAILBOX: "proton",
  mayRegisterConversation: async () => true,
}));
vi.mock("./participant-lookup.js", () => ({
  storedProviderId: vi.fn(async () => null),
}));
vi.mock("./account-home-workspace.js", () => ({
  accountHomeWorkspaceFor: vi.fn(async () => null),
}));

vi.mock("../external-user-mapping.js", () => ({
  resolveExistingExternalUser: vi.fn(),
}));

vi.mock("../channels/channel-origin.js", () => ({
  recordChannelOrigin: vi.fn(),
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { recordInboundMessage } from "./inbound-recorder.js";

const EXISTING_CHANNEL = {
  id: "chan-1",
  userId: "user-1",
  workspaceId: null,
  contextObjectId: null,
  contextObjectType: null,
  branchPurpose: null,
};

const BASE_ARGS = {
  provider: "proton",
  externalId: "thread-1",
  userId: "user-1",
  workspaceId: null,
  text: "hello there",
  title: "Proton · alice",
  idempotencySeed: "seed-1",
  suppressSideEffects: true,
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  channelsFindFirst.mockResolvedValue(EXISTING_CHANNEL);
  insertChain.values.mockReturnValue(insertChain);
  insertChain.onConflictDoNothing.mockReturnValue(insertChain);
  db.insert.mockReturnValue(insertChain);
  db.update.mockReturnValue(updateChain);
  updateChain.set.mockReturnValue(updateChain);
  updateChain.where.mockResolvedValue(undefined);
});

/** The fact args of the one owe (its second argument; the first is the tx). */
const owedArgs = () =>
  oweMessageEvent.mock.calls[0]![1] as {
    data: Record<string, unknown>;
    timestamp?: Date;
    entityId?: string | null;
  };

describe("recordInboundMessage — message.received fact", () => {
  it("owes a message.received fact in the insert's transaction when a NEW message row is inserted", async () => {
    insertChain.returning.mockResolvedValue([{ id: "msg-1" }]);

    const result = await recordInboundMessage({ ...BASE_ARGS });

    expect(result.recorded).toBe(true);
    expect(oweMessageEvent).toHaveBeenCalledTimes(1);
    expect(oweMessageEvent).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        type: "message.received",
        channelId: "chan-1",
        messageId: "msg-1",
        userId: "user-1",
      })
    );
    // Delivered after commit.
    expect(dispatchMessageEvent).toHaveBeenCalledWith({ id: "owed-1" });

    // Never copies the message body into the fact's `data`.
    const call = owedArgs();
    expect(JSON.stringify(call.data)).not.toContain("hello there");
    // Stamps the fact with a real occurrence time (backfill-replay honesty).
    expect(call.timestamp).toBeInstanceOf(Date);
    // Unbound channel → no entity label.
    expect(call.entityId).toBeUndefined();
  });

  it("labels entityId ONLY when the bound context object is an entity", async () => {
    insertChain.returning.mockResolvedValue([{ id: "msg-2" }]);
    // Channel rebound to a DOCUMENT (via channel.bind) — contextObjectId is set
    // but it is NOT an entity, so it must never be labeled `entityId`.
    channelsFindFirst.mockResolvedValue({
      ...EXISTING_CHANNEL,
      contextObjectId: "doc-1",
      contextObjectType: "document",
    });

    await recordInboundMessage({ ...BASE_ARGS });

    const call = owedArgs();
    expect(call.entityId).toBeUndefined();
    expect(call.data.entityId).toBeUndefined();
  });

  it("passes entityId when the channel IS entity-bound", async () => {
    insertChain.returning.mockResolvedValue([{ id: "msg-3" }]);
    channelsFindFirst.mockResolvedValue({
      ...EXISTING_CHANNEL,
      contextObjectId: "ent-1",
      contextObjectType: "entity",
    });

    await recordInboundMessage({ ...BASE_ARGS });

    const call = owedArgs();
    expect(call.entityId).toBe("ent-1");
  });

  it("does NOT owe a fact on an idempotent-conflict re-delivery", async () => {
    // onConflictDoNothing no-op → empty `.returning()` result.
    insertChain.returning.mockResolvedValue([]);
    // Re-SELECT of the surviving row (existing insert already claimed the hash).
    messagesFindFirst.mockResolvedValue({ id: "msg-1" });

    const result = await recordInboundMessage({ ...BASE_ARGS });

    expect(result.recorded).toBe(false);
    expect(oweMessageEvent).not.toHaveBeenCalled();
  });
});
