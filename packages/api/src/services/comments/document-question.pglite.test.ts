/**
 * A QUESTION ON A DOCUMENT IS ONE ASK, DRAWN TWICE (plan 9a8aa325 D5), on
 * PGlite: the comment door files ONE session ask anchored at the passage; the
 * thread root at the passage (`askRef`) and the session room's card both follow
 * that slot; answering in either place answers it. A `:::synap-ask` block
 * written by `createDocument` carries the same anchor.
 *
 * Real: the MCP `synap_post_message` door, the comments service, the ask ladder,
 * `updateFocusSession`, the locked slot writer, the room projector, the answer
 * door and the hub `createDocument`. Stubbed: governance (granted), object
 * storage, realtime, message events, the push write, the needs-you fact and
 * block guidance.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    blobs: new Map<string, string>(),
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
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  eventRepository: {
    append: async () => ({ id: randomUUID() }),
    emitCompleted: async () => undefined,
  },
  oweMessageEvent: async () => null,
  dispatchMessageEvent: async () => undefined,
  resolveSessionProjectPlacement: async () => ({ projectId: null }),
}));
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
  previewPermissionDecision: async () => ({ decision: "allow" }),
}));
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../middleware/api-key-auth.js")>();
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return { ...actual, scopedProcedure: () => t.procedure };
});
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => undefined,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../focus-sessions/block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock("../../notifications/NotificationService.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    NotificationService: {
      ...(actual.NotificationService as object),
      create: async () => "n-1",
    },
  };
});
vi.mock("../focus-sessions/needs-you-raised.js", () => ({
  oweSessionNeedsYou: async () => null,
  dispatchNeedsYou: async () => undefined,
}));
vi.mock("../focus-sessions/session-nudges.js", () => ({
  loadSessionNudges: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import type { ExpectedOutput } from "@synap/playbooks";
import { askCardSlotOf, askCardView } from "@synap-core/types/ask";

// `update-session` FIRST (as `ask-person.pglite.test.ts`).
await import("../focus-sessions/update-session.js");
const { buildHandlers } = await import("../../routers/mcp/handlers/build.js");
const { askPersonHandlers } =
  await import("../../routers/mcp/handlers/ask-person.js");
const { postComment, listObjectComments } = await import("./comments.js");
const { projectRoomAsks } = await import("../focus-sessions/room-projector.js");
const {
  answerSessionSlot,
  recordOwnerRoomReply,
  attestSessionSlot,
  notMineSessionSlot,
} = await import("../focus-sessions/session-answer.js");
const { updateFocusSession } =
  await import("../focus-sessions/update-session.js");
const { documentsRouter: hubDocumentsRouter } =
  await import("../../routers/hub-protocol/documents.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const BOT = "44444444-4444-4444-8444-444444444444";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The 0279 arbiter of the object room, from the migration itself.
  const migration = readFileSync(
    new URL(
      "../../../../database/migrations/0279_object_rooms_and_comment_resolve.sql",
      import.meta.url
    ),
    "utf8"
  );
  await h.client!.exec(
    migration.match(
      /CREATE UNIQUE INDEX IF NOT EXISTS "channels_object_room_lens_uniq"[\s\S]*?;/
    )![0]
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human'), ($2, 'bot@x.test', 'Claude', 'agent')`,
    [OWNER, BOT]
  );
}, 120_000);

async function seed() {
  const channelId = randomUUID();
  const sessionId = randomUUID();
  const documentId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Room')`,
    [channelId, OWNER]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, metadata, criteria, channel_id, started_at)
     values ($1, $2, 'Plan', 'Plan', 'active', '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, $3, now())`,
    [sessionId, OWNER, channelId]
  );
  await q(
    `insert into documents (id, user_id, title, type, current_version, content_revision) values ($1, $2, 'Plan', 'markdown', 1, 1)`,
    [documentId, OWNER]
  );
  return { sessionId, channelId, documentId };
}

const anchorOf = (documentId: string, heading = "Retention") => ({
  kind: "document" as const,
  documentId,
  blockRef: { kind: "heading" as const, text: heading, occurrence: 0 },
});

async function askInDocument(
  s: { sessionId: string; documentId: string },
  content: string,
  extra: Record<string, unknown> = {},
  heading?: string
) {
  const res = (await buildHandlers.synap_post_message!({
    toolName: "synap_post_message",
    args: {
      content,
      kind: "question",
      comment: { anchor: anchorOf(s.documentId, heading) },
      sessionId: s.sessionId,
      ...extra,
    },
    userId: OWNER,
    agentUserId: BOT,
    sessionId: s.sessionId,
    apiKeyScopes: ["mcp.write"],
  } as never)) as { isError?: boolean; content: Array<{ text: string }> };
  expect(res.isError, res.content[0]!.text).toBeFalsy();
  return JSON.parse(res.content[0]!.text) as {
    success: boolean;
    status: string;
    message?: string;
    rootId: string;
    slotKey: string;
  };
}

const slotsOf = async (sessionId: string): Promise<ExpectedOutput[]> =>
  (
    await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.expected_outputs;

type Meta = {
  askRef?: { sessionId: string; slotKey: string };
  anchor?: unknown;
  roomPost?: Record<string, unknown>;
};
const messagesIn = async (channelId: string) =>
  (
    await q<{ id: string; metadata: Meta }>(
      `select id, metadata from messages where channel_id = $1`,
      [channelId]
    )
  ).rows;
const rootOf = async (id: string) =>
  (
    await q<{ metadata: Meta }>(`select metadata from messages where id = $1`, [
      id,
    ])
  ).rows[0]!.metadata;
/** The session room's card for the ask (the projector's copy). */
const cardOf = async (channelId: string) =>
  (await messagesIn(channelId)).filter(
    (m) => m.metadata?.roomPost?.kind === "question"
  );

describe("one ask, two renderings", () => {
  it("an agent's question in a comment files ONE anchored ask, drawn at the passage and in the room", async () => {
    const s = await seed();
    const res = await askInDocument(s, "Is 30 days right?");
    expect(res).toMatchObject({ success: true, status: "asked" });

    const slots = await slotsOf(s.sessionId);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      label: "Is 30 days right?",
      owner: "human",
      askedBy: BOT,
      anchor: anchorOf(s.documentId),
      ref: { kind: "document", id: s.documentId },
    });
    expect(await rootOf(res.rootId)).toMatchObject({
      anchor: anchorOf(s.documentId),
      askRef: { sessionId: s.sessionId, slotKey: res.slotKey },
      roomPost: { kind: "question", slotKey: res.slotKey, askVersion: 1 },
    });

    await projectRoomAsks(s.sessionId);
    const cards = await cardOf(s.channelId);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.metadata.roomPost).toMatchObject({
      slotKey: res.slotKey,
      slotCopy: true,
    });
    // The room card links back to the passage.
    expect(askCardView(askCardSlotOf(slots[0]!)).about).toEqual({
      kind: "document",
      id: s.documentId,
      heading: "Retention",
      quote: null,
    });

    // The rail learns it is an ask, and who may answer it.
    const listing = await listObjectComments({
      userId: OWNER,
      object: { type: "document", id: s.documentId },
      state: "open",
    });
    expect(listing.threads[0]!.ask).toMatchObject({
      sessionId: s.sessionId,
      slotKey: res.slotKey,
      canAnswer: true,
    });
  });

  it("asked again on the same passage: the same thread; on another passage: refused", async () => {
    const s = await seed();
    const first = await askInDocument(s, "Is 30 days right?");
    const again = await askInDocument(s, "Is 30 days right?");
    expect(again.rootId).toBe(first.rootId);
    const elsewhere = await askInDocument(
      s,
      "Is 30 days right?",
      {},
      "Billing"
    );
    expect(elsewhere).toMatchObject({ success: false, status: "refused" });
    expect(await slotsOf(s.sessionId)).toHaveLength(1);
  });

  it("answered IN THE THREAD: the slot is answered and the room card says so", async () => {
    const s = await seed();
    const res = await askInDocument(s, "How long do we keep logs?");
    await projectRoomAsks(s.sessionId);
    // A loose message in the document's conversation is not the thread.
    const [root] = (
      await q<{ channel_id: string }>(
        `select channel_id from messages where id = $1`,
        [res.rootId]
      )
    ).rows;
    const loose = await recordOwnerRoomReply({
      channelId: root!.channel_id,
      messageId: randomUUID(),
      content: "Unrelated note",
      userId: OWNER,
      wake: false,
    });
    expect(loose.status).not.toBe("answered");
    expect((await slotsOf(s.sessionId))[0]!.answer).toBeUndefined();

    const reply = await postComment({
      userId: OWNER,
      parentId: res.rootId,
      content: "Ninety days",
    });
    expect(reply.answered).toBe("answered");
    expect((await slotsOf(s.sessionId))[0]!.answer?.text).toBe("Ninety days");
    expect((await cardOf(s.channelId))[0]!.metadata.roomPost).toMatchObject({
      state: "answered",
    });
    expect((await rootOf(res.rootId)).roomPost).toMatchObject({
      state: "answered",
    });
  });

  it("answered FROM THE ROOM CARD: the thread at the passage says so", async () => {
    const s = await seed();
    const res = await askInDocument(s, "Keep logs 30 days?", {
      ask: { mode: "confirm", prompt: "Keep logs 30 days?" },
    });
    await projectRoomAsks(s.sessionId);
    // Words a yes/no does not take stay conversation.
    const chat = await postComment({
      userId: OWNER,
      parentId: res.rootId,
      content: "Depends on the region",
    });
    expect(chat.answered).toBe("ask_invalid");
    expect((await slotsOf(s.sessionId))[0]!.answer).toBeUndefined();

    const answered = await answerSessionSlot({
      sessionId: s.sessionId,
      userId: OWNER,
      expectedLabel: res.slotKey,
      value: { type: "confirm", confirmed: true },
    });
    expect(answered.status).toBe("answered");
    expect((await rootOf(res.rootId)).roomPost).toMatchObject({
      state: "approved",
    });
  });

  it("a yes typed in the thread stands for the Yes tap, as in the room", async () => {
    const s = await seed();
    const res = await askInDocument(s, "Keep logs 30 days?", {
      ask: { mode: "confirm", prompt: "Keep logs 30 days?" },
    });
    await projectRoomAsks(s.sessionId);
    const reply = await postComment({
      userId: OWNER,
      parentId: res.rootId,
      content: "Yes",
    });
    expect(reply.answered).toBe("answered");
    expect((await slotsOf(s.sessionId))[0]!.answer).toMatchObject({
      value: { type: "confirm", confirmed: true },
    });
  });

  it("an agent's reply answers nothing; withdrawn, the thread says so (no session room needed)", async () => {
    const s = await seed();
    await q(`update focus_sessions set channel_id = null where id = $1`, [
      s.sessionId,
    ]);
    const res = await askInDocument(s, "Which region first?");
    const reply = await postComment({
      userId: OWNER,
      agentUserId: BOT,
      parentId: res.rootId,
      content: "I think EU",
    });
    expect(reply.answered).toBeUndefined();
    expect((await rootOf(res.rootId)).roomPost).not.toHaveProperty("state");

    await updateFocusSession({
      sessionId: s.sessionId,
      userId: OWNER,
      agentUserId: BOT,
      retireOutput: res.slotKey,
    } as never);
    await projectRoomAsks(s.sessionId);
    expect((await rootOf(res.rootId)).roomPost).toMatchObject({
      state: "withdrawn",
    });
  });
});

describe("how a thread's question was settled, without reading the words", () => {
  const askOf = async (
    documentId: string,
    state: "open" | "resolved" = "open"
  ) =>
    (
      await listObjectComments({
        userId: OWNER,
        object: { type: "document", id: documentId },
        state,
      })
    ).threads[0]!.ask!;

  it.each([
    [
      "answer",
      (at: { sessionId: string; slotKey: string }) =>
        answerSessionSlot({
          sessionId: at.sessionId,
          userId: OWNER,
          expectedLabel: at.slotKey,
          // The words an attestation's receipt starts with.
          text: "Done: yesterday",
        }),
    ],
    [
      "attested",
      (at: { sessionId: string; slotKey: string }) =>
        attestSessionSlot({
          sessionId: at.sessionId,
          userId: OWNER,
          expectedLabel: at.slotKey,
        }),
    ],
    [
      "handed_back",
      (at: { sessionId: string; slotKey: string }) =>
        notMineSessionSlot({
          sessionId: at.sessionId,
          userId: OWNER,
          expectedLabel: at.slotKey,
        }),
    ],
    [
      "withdrawn",
      (at: { sessionId: string; slotKey: string }) =>
        updateFocusSession({
          sessionId: at.sessionId,
          userId: OWNER,
          agentUserId: BOT,
          retireOutput: at.slotKey,
        } as never),
    ],
  ] as const)("%s", async (settledBy, settle) => {
    const s = await seed();
    const res = await askInDocument(s, "Have you rotated the key?");
    // The session room's card, before anything settles it.
    await projectRoomAsks(s.sessionId);
    expect(await askOf(s.documentId)).toMatchObject({
      settledBy: null,
      canAnswer: true,
    });
    await settle({ sessionId: s.sessionId, slotKey: res.slotKey });
    await projectRoomAsks(s.sessionId);
    expect(await askOf(s.documentId)).toMatchObject({
      settledBy,
      canAnswer: false,
    });
    // One value, stamped on both renderings.
    expect((await rootOf(res.rootId)).roomPost).toMatchObject({ settledBy });
    expect((await cardOf(s.channelId))[0]!.metadata.roomPost).toMatchObject({
      settledBy,
    });
  });
});

describe("a :::synap-ask block carries the same anchor", () => {
  it("synap_create_document: the slot points at the document and the heading above the block", async () => {
    const s = await seed();
    const props = JSON.stringify({
      key: "which-database",
      label: "Which database?",
      ask: {
        mode: "choose",
        options: [{ label: "PostgreSQL" }, { label: "SQLite" }],
      },
    });
    const caller = hubDocumentsRouter.createCaller({
      userId: OWNER,
      agentUserId: BOT,
      sessionId: s.sessionId,
      scopes: [],
    } as never);
    const created = (await caller.createDocument({
      userId: OWNER,
      title: "Storage",
      content: [
        "## Database",
        "",
        ":::synap-ask",
        "```json",
        props,
        "```",
        "",
        "Which database?",
        ":::",
      ].join("\n"),
    })) as { documentId: string };
    expect((await slotsOf(s.sessionId))[0]).toMatchObject({
      key: "which-database",
      anchor: {
        kind: "document",
        documentId: created.documentId,
        blockRef: { kind: "heading", text: "Database", occurrence: 0 },
      },
    });
  });
});

describe("synap_ask_person `about`: the same ask, filed from the person-asking door", () => {
  const CONFIRM = {
    mode: "confirm",
    prompt: "Keep 30 days?",
    yes: { label: "Keep it", recommended: true },
  };
  async function askPerson(
    s: { sessionId: string },
    args: Record<string, unknown>
  ) {
    // Named, as an agent in that session names it: the adapter has resolved
    // it to `ctx.sessionId` (else the ask goes to the conversation's or the
    // standing session, which this test does not seed).
    const res = (await askPersonHandlers.synap_ask_person!({
      toolName: "synap_ask_person",
      args: { sessionId: s.sessionId, ...args },
      userId: OWNER,
      agentUserId: BOT,
      sessionId: s.sessionId,
      apiKeyScopes: ["mcp.write"],
    } as never)) as { content: Array<{ text: string }> };
    return JSON.parse(res.content[0]!.text) as Record<string, unknown>;
  }
  const threadRoots = async (channelId: string) =>
    (await messagesIn(channelId)).filter((m) => m.metadata?.askRef);

  it("with `about`: ONE slot carrying the server-stamped anchor, plus ONE thread at the passage that the comments read returns as an ask", async () => {
    const s = await seed();
    const out = await askPerson(s, {
      question: "Keep 30 days?",
      ask: CONFIRM,
      why: "Retention drives the cost",
      about: anchorOf(s.documentId),
    });
    expect(out).toMatchObject({ status: "asked", sessionId: s.sessionId });
    const slots = await slotsOf(s.sessionId);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      label: "Keep 30 days?",
      owner: "human",
      why: "Retention drives the cost",
      askedBy: BOT,
      anchor: anchorOf(s.documentId),
      ask: { mode: "confirm" },
    });
    const listing = await listObjectComments({
      userId: OWNER,
      object: { type: "document", id: s.documentId },
      state: "open",
    });
    expect(listing.threads).toHaveLength(1);
    expect(listing.threads[0]!.ask).toMatchObject({
      sessionId: s.sessionId,
      slotKey: out.slotKey,
      canAnswer: true,
    });
  });

  it("a document the caller cannot read refuses the WHOLE ask: no slot, no thread", async () => {
    const s = await seed();
    const STRANGER = "55555555-5555-4555-8555-555555555555";
    const hidden = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1, 's@x.test', 'Stranger', 'human')`,
      [STRANGER]
    );
    await q(
      `insert into documents (id, user_id, title, type, current_version, content_revision) values ($1, $2, 'Private', 'markdown', 1, 1)`,
      [hidden, STRANGER]
    );
    const out = await askPerson(s, {
      question: "Keep 30 days?",
      ask: CONFIRM,
      about: anchorOf(hidden),
    });
    expect(String(out.error)).toContain("NOTHING WAS FILED");
    expect(await slotsOf(s.sessionId)).toHaveLength(0);
    expect(await threadRoots(s.channelId)).toHaveLength(0);
  });

  it("the same dedupeKey twice: ONE ask and ONE thread", async () => {
    const s = await seed();
    const args = {
      question: "Keep 30 days?",
      ask: CONFIRM,
      dedupeKey: "retention-30",
      about: anchorOf(s.documentId),
    };
    const first = await askPerson(s, args);
    const second = await askPerson(s, args);
    expect(first.status).toBe("asked");
    expect(second).toMatchObject({ status: "asked", slotKey: first.slotKey });
    expect(await slotsOf(s.sessionId)).toHaveLength(1);
    const listing = await listObjectComments({
      userId: OWNER,
      object: { type: "document", id: s.documentId },
      state: "open",
    });
    expect(listing.threads).toHaveLength(1);
  });

  it("`about` with `ref` is refused: nothing filed", async () => {
    const s = await seed();
    const out = await askPerson(s, {
      question: "Keep 30 days?",
      ask: CONFIRM,
      about: anchorOf(s.documentId),
      ref: { kind: "document", id: s.documentId },
    });
    expect(String(out.error)).toContain("NOTHING WAS FILED");
    expect(await slotsOf(s.sessionId)).toHaveLength(0);
  });

  it("without `about`: unchanged. One slot, no anchor, no thread", async () => {
    const s = await seed();
    const out = await askPerson(s, {
      question: "Keep 30 days?",
      ask: CONFIRM,
    });
    expect(out.status).toBe("asked");
    const slots = await slotsOf(s.sessionId);
    expect(slots).toHaveLength(1);
    expect(slots[0]!.anchor).toBeUndefined();
    expect(await threadRoots(s.channelId)).toHaveLength(0);
  });
});
