/**
 * EVERY ASK LANDS IN THE ROOM, on PGlite: each door that hands the person a
 * question writes ONE question post into the session's room (`roomPost.kind
 * 'question'` + `slotLabel`), and the `post_message` path, which already wrote
 * one, gets no second. Also the births with no slot door: an approved session
 * start, a stage entry, a playbook followed and a start from a playbook.
 *
 * Real: the slot doors, THE locked slot writer, `updateFocusSession`, the
 * `synap_ask_person` handler and `postChannelMessage`. Stubbed: governance
 * (granted), channel visibility, realtime, message events, the push write, the
 * needs-you fact (recorded, not delivered) and block guidance.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Every needs-you hand-off a door owed (its `reason`). */
    needsYou: [] as Array<{
      kind: string;
      before?: unknown;
      after?: unknown;
    }>,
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  oweMessageEvent: async () => null,
  resolveSessionProjectPlacement: async () => ({ projectId: null }),
  dispatchMessageEvent: async () => undefined,
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../../utils/channel-visibility.js", async (importOriginal) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    channelVisibilityWhere: () => sql`true`,
  };
});
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock("../../../notifications/NotificationService.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    NotificationService: {
      ...(actual.NotificationService as object),
      create: async () => "n-1",
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock("../needs-you-raised.js", () => ({
  oweSessionNeedsYou: async (_tx: unknown, p: { reason: { kind: string } }) => {
    h.needsYou.push(p.reason);
    return null;
  },
  dispatchNeedsYou: async () => undefined,
  registerSessionNeedsYouReactor: () => undefined,
}));
vi.mock("../session-nudges.js", () => ({
  loadSessionNudges: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import type { ExpectedOutput } from "@synap/playbooks";

// `update-session` FIRST (as `ask-person.pglite.test.ts`).
const { updateFocusSession } = await import("../update-session.js");
const { blockExpectedOutput } = await import("../block-output.js");
const { fileAsk } = await import("../file-ask.js");
const { updateExpectedOutputsLocked } = await import("../delegate-output.js");
const { fileAskList } = await import("../file-ask-list.js");
const { withEscalationSlot } = await import("../evaluations/record.js");
const { postChannelMessage } = await import("../../messaging/post-message.js");
const { completeFocusSession } = await import("../complete-session.js");
const { newlyOwedSlots } = await import("../notify-needs-you.js");
const { openRoomQuestionIn, db, drizzleSql } = await import("@synap/database");
const { askPersonHandlers } =
  await import("../../../routers/mcp/handlers/ask-person.js");
const { registerFocusSessionExecutors } =
  await import("../../../routers/proposals/executors/focus-session.js");
const { proposalExecRegistry } =
  await import("../../../routers/proposals/execution-registry.js");
const { mergeEnteredStageSlots } = await import("../stage-slots.js");
const { followPlaybook } = await import("../follow-playbook.js");
const { createFocusSession } = await import("../create-session.js");
const { postRoomAskCards } = await import("../room-ask-card.js");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = "11111111-1111-4111-8111-111111111111";
const BOT = "44444444-4444-4444-8444-444444444444";
const LABEL = "Stripe account";
const ASK = { mode: "confirm" as const, prompt: "Use the EU account?" };

async function seed(slots: unknown[]) {
  const channelId = randomUUID();
  const sessionId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Room')`,
    [channelId, OWNER]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, metadata, criteria, channel_id, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3::jsonb, '{}'::jsonb, '[]'::jsonb, $4, now())`,
    [sessionId, OWNER, JSON.stringify(slots), channelId]
  );
  return { sessionId, channelId };
}
const agentSlot = () => [{ kind: "document", label: LABEL }];

const room = async (channelId: string) =>
  (
    await h.client!.query<{
      content: string;
      author_type: string;
      metadata: { roomPost?: Record<string, unknown> };
    }>(
      `select content, author_type, metadata from messages where channel_id = $1`,
      [channelId]
    )
  ).rows;

async function expectOneCard(channelId: string, label = LABEL) {
  const rows = await room(channelId);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.metadata.roomPost).toMatchObject({
    kind: "question",
    slotLabel: label,
  });
  return rows[0]!;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The follow door's provenance edge is idempotent on this index.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human'), ($2, 'bot@x.test', 'Claude', 'agent')`,
    [OWNER, BOT]
  );
}, 120_000);

describe("every ask lands in the room", () => {
  it("block_output (blockExpectedOutput), with no typed ask", async () => {
    const { sessionId, channelId } = await seed(agentSlot());
    const out = await blockExpectedOutput({
      sessionId,
      userId: OWNER,
      expectedLabel: LABEL,
      blockedReason: "decision",
      why: "EU or US?",
      agentUserId: BOT,
    });
    expect(out.status).toBe("blocked");
    const card = await expectOneCard(channelId);
    expect(card.author_type).toBe("ai_agent");
    expect(card.content).toContain("EU or US?");
  });

  it("fileAsk with a typed ask; a re-pose keeps the one card", async () => {
    const { sessionId, channelId } = await seed(agentSlot());
    const file = (prompt: string) =>
      fileAsk({
        sessionId,
        userId: OWNER,
        expectedLabel: LABEL,
        blockedReason: "decision",
        ask: { ...ASK, prompt },
        agentUserId: BOT,
      });
    await file("Use the EU account?");
    await file("Use the EU account for billing?");
    const card = await expectOneCard(channelId);
    expect(card.content).toContain("Use the EU account?");
  });

  it("update_session: an outcome an agent hands the person", async () => {
    const { sessionId, channelId } = await seed([]);
    const out = await updateFocusSession({
      sessionId,
      userId: OWNER,
      agentUserId: BOT,
      addOutput: {
        kind: "decision",
        label: LABEL,
        owner: "human",
        blockedReason: "decision",
        why: "EU or US?",
      },
    });
    expect(out.status).toBe("updated");
    await expectOneCard(channelId);
  });

  it("CONTROL: a slot the person hands themselves is not a question in the room", async () => {
    const { sessionId, channelId } = await seed([]);
    await updateFocusSession({
      sessionId,
      userId: OWNER,
      addOutput: {
        kind: "decision",
        label: LABEL,
        owner: "human",
        blockedReason: "decision",
      },
    });
    expect(await room(channelId)).toHaveLength(0);
  });

  it("synap_ask_person", async () => {
    const { sessionId, channelId } = await seed([]);
    await askPersonHandlers.synap_ask_person!({
      toolName: "synap_ask_person",
      args: {
        question: "Publish the launch post?",
        ask: ASK,
        sessionId,
      },
      userId: OWNER,
      agentUserId: BOT,
      sessionId,
      apiKeyScopes: ["mcp.write"],
    } as never);
    await expectOneCard(channelId, "Publish the launch post?");
  });

  it("an evaluation's owed grade (the escalation slot, no agent)", async () => {
    const { sessionId, channelId } = await seed([]);
    const criterion = {
      key: "tone",
      statement: "The tone is right",
      required: true,
      check: { kind: "human" },
    } as never;
    await updateExpectedOutputsLocked(sessionId, (current) =>
      fileAskList(
        current,
        withEscalationSlot(
          current,
          criterion,
          "Failed twice"
        ) as ExpectedOutput[],
        { door: "criterion_escalation" }
      )
    );
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    await expectOneCard(channelId, row!.expected_outputs[0]!.label);
  });

  it("post_message question + slotLabel already wrote it: no second card", async () => {
    const { sessionId, channelId } = await seed(agentSlot());
    await postChannelMessage({
      channelId,
      content: "EU or US account?",
      userId: OWNER,
      agentUserId: BOT,
      role: "assistant",
      kind: "question",
      slotLabel: LABEL,
    });
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    // The path really handed the slot over (or this proves nothing).
    expect(row!.expected_outputs[0]).toMatchObject({
      owner: "human",
      askedBy: BOT,
    });
    const card = await expectOneCard(channelId);
    expect(card.content).toBe("EU or US account?");
  });

  const rePose = (sessionId: string) =>
    fileAsk({
      sessionId,
      userId: OWNER,
      expectedLabel: LABEL,
      blockedReason: "decision",
      ask: { ...ASK, prompt: "Use the EU account for billing?" },
      agentUserId: BOT,
    });

  it("an approved session start: the agent's ask is in the new room, once", async () => {
    registerFocusSessionExecutors();
    const channelId = randomUUID();
    await q(
      `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Room')`,
      [channelId, OWNER]
    );
    const proposalId = randomUUID();
    const targetId = randomUUID();
    const data = {
      goal: `Set up billing ${targetId}`,
      channelId,
      expectedOutputs: [
        {
          kind: "decision",
          label: LABEL,
          owner: "human",
          blockedReason: "decision",
          ask: ASK,
        },
      ],
    };
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_at, updated_at)
       values ($1, 'pending', 'create', 'focus_session', $2, $3::jsonb, now(), now())`,
      [proposalId, targetId, JSON.stringify({ data })]
    );
    const approve = () =>
      proposalExecRegistry.resolveExact("focus_session/create")!.execute({
        proposal: {
          id: proposalId,
          targetId,
          targetType: "focus_session",
          proposalType: "create",
          workspaceId: null,
          projectId: null,
          subjectUserId: OWNER,
          agentUserId: BOT,
          correlationId: null,
          data: { data },
        },
        payload: null,
        userId: OWNER,
        input: { proposalId },
        ctx: {},
        deps: {
          emitProposalReviewed: () => undefined,
          reportProposalOutcome: () => undefined,
        },
      } as never);

    await approve();
    const card = await expectOneCard(channelId);
    expect(card.author_type).toBe("ai_agent");

    // Approved again, then the same slot asked again: still the one card.
    await approve();
    await rePose(targetId);
    await expectOneCard(channelId);
  });

  it("a stage entry: the stage's declared ask is in the room, once", async () => {
    const { sessionId, channelId } = await seed([]);
    const enter = () =>
      mergeEnteredStageSlots({
        sessionId,
        stageKey: "setup",
        stages: [
          {
            key: "setup",
            name: "Setup",
            expectedOutputs: [
              {
                kind: "decision",
                label: LABEL,
                owner: "human",
                blockedReason: "decision",
                ask: ASK,
              },
            ],
          },
        ],
        byAgent: true,
      });

    expect(await enter()).toEqual({ added: [LABEL] });
    await expectOneCard(channelId);

    expect(await enter()).toEqual({ added: [] });
    await rePose(sessionId);
    await expectOneCard(channelId);
  });

  /** A pod-wide playbook whose one deliverable asks the person. */
  async function seedAskingPlaybook() {
    const id = randomUUID();
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
       values ($1, null, $2, 'Billing launch', 'Launch billing', 'is-agent',
               '[]'::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
      [
        id,
        OWNER,
        JSON.stringify([
          {
            kind: "decision",
            label: LABEL,
            owner: "human",
            blockedReason: "decision",
            ask: ASK,
          },
        ]),
      ]
    );
    return id;
  }

  it("a followed playbook's declared ask is in the room, once", async () => {
    const playbookId = await seedAskingPlaybook();
    const { sessionId, channelId } = await seed([]);
    const follow = () =>
      followPlaybook({
        sessionId,
        userId: OWNER,
        followPlaybookId: playbookId,
      });

    expect((await follow()).status).toBe("ok");
    await expectOneCard(channelId);

    await follow();
    await rePose(sessionId);
    await expectOneCard(channelId);
  });

  it("a start from a playbook has its declared ask in the room, once", async () => {
    const playbookId = await seedAskingPlaybook();
    const channelId = randomUUID();
    await q(
      `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Room')`,
      [channelId, OWNER]
    );
    const res = await createFocusSession({
      userId: OWNER,
      goal: `Launch billing ${channelId}`,
      templateId: playbookId,
      channelId,
      matchTemplate: false,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(res.status);
    await expectOneCard(channelId);

    await rePose(res.session.id);
    await expectOneCard(channelId);
  });

  async function seedCard() {
    const seeded = await seed(agentSlot());
    await blockExpectedOutput({
      sessionId: seeded.sessionId,
      userId: OWNER,
      expectedLabel: LABEL,
      blockedReason: "decision",
      why: "EU or US?",
      agentUserId: BOT,
    });
    await expectOneCard(seeded.channelId);
    return seeded;
  }

  it("the card is a copy: it holds no session by itself", async () => {
    const { channelId } = await seedCard();
    const held = await db.execute(
      drizzleSql`select ${openRoomQuestionIn(drizzleSql`${channelId}::uuid`)} as w`
    );
    expect(
      (held as unknown as { rows: Array<{ w: boolean }> }).rows[0]!.w
    ).toBe(false);
  });

  it("the card is a copy: the close door asks no word on it", async () => {
    const { sessionId } = await seedCard();
    // Refused for the owed SLOT, which is checked after the open questions:
    // a card counted as one would refuse first, with another code.
    await expect(
      completeFocusSession({ sessionId, userId: OWNER, agentUserId: BOT })
    ).rejects.toMatchObject({ code: "NOT_DONE" });
  });

  const askAgain = (channelId: string, prompt: string, slotLabel?: string) =>
    postChannelMessage({
      channelId,
      content: prompt,
      userId: OWNER,
      agentUserId: BOT,
      role: "assistant",
      kind: "question",
      ...(slotLabel ? { slotLabel, ask: { ...ASK, prompt } } : {}),
    });

  const slotAsk = async (sessionId: string) =>
    (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!.expected_outputs[0]!.ask;

  it("asking again on a slot edits its open question: one card, the new words and ask", async () => {
    const { sessionId, channelId } = await seed(agentSlot());
    const first = await askAgain(channelId, "EU or US account?", LABEL);
    const second = await askAgain(channelId, "EU, US or UK account?", LABEL);
    expect(second.messageId).toBe(first.messageId);
    expect(second.updated).toBe(true);
    expect(second.slot?.status).toBe("blocked");
    const card = await expectOneCard(channelId);
    expect(card.content).toBe("EU, US or UK account?");
    expect(await slotAsk(sessionId)).toMatchObject({
      prompt: "EU, US or UK account?",
    });
  });

  it("a post_message on a slot whose card is the pod's copy edits that card", async () => {
    const { sessionId, channelId } = await seedCard();
    const out = await askAgain(channelId, "EU, US or UK account?", LABEL);
    expect(out.updated).toBe(true);
    const card = await expectOneCard(channelId);
    expect(card.content).toBe("EU, US or UK account?");
    // Still the copy: the slot carries the debt.
    expect(card.metadata.roomPost).toMatchObject({ slotCopy: true });
    expect(await slotAsk(sessionId)).toMatchObject({
      prompt: "EU, US or UK account?",
    });
  });

  it("CONTROL: with no slotLabel, two questions are two messages", async () => {
    const { channelId } = await seed(agentSlot());
    const first = await askAgain(channelId, "Any preference?");
    const second = await askAgain(channelId, "Any other preference?");
    expect(second.messageId).not.toBe(first.messageId);
    expect(await room(channelId)).toHaveLength(2);
  });

  it("the edit tells the person nothing again", async () => {
    const { channelId } = await seed(agentSlot());
    h.needsYou.length = 0;
    const told = () => ({
      questions: h.needsYou.filter((r) => r.kind === "question").length,
      slots: h.needsYou
        .filter((r) => r.kind === "slots")
        .flatMap((r) =>
          newlyOwedSlots(
            r.before as ExpectedOutput[],
            r.after as ExpectedOutput[]
          )
        ).length,
    });
    await askAgain(channelId, "EU or US account?", LABEL);
    const afterFirst = told();
    // The first ask really is told (or this proves nothing).
    expect(afterFirst.questions).toBe(1);
    await askAgain(channelId, "EU, US or UK account?", LABEL);
    expect(told()).toEqual(afterFirst);
  });

  const keyedSlot = () => [{ kind: "document", label: LABEL, key: "billing" }];

  it("a post_message slot question carries the slot's key", async () => {
    const { channelId } = await seed(keyedSlot());
    await askAgain(channelId, "EU or US account?", LABEL);
    const card = await expectOneCard(channelId);
    expect(card.metadata.roomPost).toMatchObject({ slotKey: "billing" });
  });

  it("the pod's card carries the slot's key, and a renamed slot keeps that one card", async () => {
    const { sessionId, channelId } = await seed(keyedSlot());
    await blockExpectedOutput({
      sessionId,
      userId: OWNER,
      expectedLabel: LABEL,
      blockedReason: "decision",
      why: "EU or US?",
      agentUserId: BOT,
    });
    const card = await expectOneCard(channelId);
    expect(card.metadata.roomPost).toMatchObject({ slotKey: "billing" });

    await postRoomAskCards({
      sessionId,
      before: [],
      after: [
        {
          kind: "document",
          label: "Payment account",
          key: "billing",
          owner: "human",
          askedBy: BOT,
          owedSince: new Date().toISOString(),
        } as ExpectedOutput,
      ],
    });
    await expectOneCard(channelId);
  });
});
