/**
 * EVERY ASK LANDS IN THE ROOM, on PGlite: each door that hands the person a
 * question writes ONE question post into the session's room (`roomPost.kind
 * 'question'` + `slotLabel`), and the `post_message` path, which already wrote
 * one, gets no second. Also the births with no slot door: an approved session
 * start, a stage entry, a playbook followed and a start from a playbook.
 * The ONE writer is the room projector: `deliver()` runs its reactor for what
 * the doors owed, before every room read.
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
    /** Sessions an agent's door handed something over on (needs-you fact). */
    handedOff: [] as string[],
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
vi.mock("../needs-you-raised.js", () => ({
  oweSessionNeedsYou: async (
    _tx: unknown,
    p: { sessionId: string; byAgent?: boolean; reason: { kind: string } }
  ) => {
    h.needsYou.push(p.reason);
    if (p.byAgent) h.handedOff.push(p.sessionId);
    return null;
  },
  dispatchNeedsYou: async () => undefined,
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
const { reconcileGradeSlots } = await import("../evaluations/record.js");
const { postChannelMessage } = await import("../../messaging/post-message.js");
const { completeFocusSession } = await import("../complete-session.js");
const { newlyOwedSlots } = await import("../notify-needs-you.js");
const { openRoomQuestionConditions, openRoomQuestionIn, db, drizzleSql } =
  await import("@synap/database");
const { askPersonHandlers } =
  await import("../../../routers/mcp/handlers/ask-person.js");
const { registerFocusSessionExecutors } =
  await import("../../../routers/proposals/executors/focus-session.js");
const { proposalExecRegistry } =
  await import("../../../routers/proposals/execution-registry.js");
const { mergeEnteredStageSlots } = await import("../stage-slots.js");
const { followPlaybook } = await import("../follow-playbook.js");
const { createFocusSession } = await import("../create-session.js");
const { projectRoomAsks } = await import("../room-projector.js");
const { effectiveSlotAsk } = await import("@synap-core/types/ask");
const { answerSessionSlot, recordOwnerRoomReply, relaySessionAnswer } =
  await import("../session-answer.js");
const { roomProjectorInline } =
  await import("../../../__tests__/room-projector-inline.js");
const { oweSlotsAsked, newQuestionIds } =
  await import("../slot-asked-event.js");

const { handleReactions } = await import("@synap/jobs/workers/reactions.js");
const { registerReactionEffect } =
  await import("@synap/jobs/utils/reaction-effects.js");
const { convergeAsksReactionEffect } =
  await import("../../reactions/converge-asks-effect.js");
const { whileWritesFail } =
  await import("../../../__tests__/while-writes-fail.js");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const deliver = roomProjectorInline(
  (sql, params) => q(sql, params),
  h.handedOff
);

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

/** The room's messages, once the projector has heard what is owed. */
const room = async (channelId: string) => {
  await deliver();
  return rowsOf(channelId);
};
const rowsOf = async (channelId: string) =>
  (
    await h.client!.query<{
      id: string;
      content: string;
      author_type: string;
      metadata: { roomPost?: Record<string, unknown> };
    }>(
      `select id, content, author_type, metadata from messages where channel_id = $1`,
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
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [OWNER]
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

  it("fileAsk with a typed ask; a re-pose is the next version of the same card", async () => {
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
    const first = await expectOneCard(channelId);
    expect(first.content).toContain("Use the EU account?");
    await file("Use the EU account for billing?");
    // CONTROL: with no `editRoomAskCard` the old words and version stay.
    const card = await expectOneCard(channelId);
    expect(card.id).toBe(first.id);
    expect(card.content).toContain("Use the EU account for billing?");
    expect(card.metadata.roomPost).toMatchObject({ askVersion: 2 });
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

  it("an owed grade (declared up front, its output made, no agent)", async () => {
    const { sessionId, channelId } = await seed([
      { key: "copy", kind: "document", label: "Copy", status: "done" },
    ] as never);
    const criterion = {
      key: "tone",
      statement: "The tone is right",
      required: true,
      check: { kind: "human" },
      outputKey: "copy",
    } as never;
    await updateExpectedOutputsLocked(
      sessionId,
      (current) =>
        fileAskList(
          current,
          reconcileGradeSlots(current, [criterion])!.outputs,
          { door: "criterion_grade" }
        ),
      // The grade door owes the ask in this transaction (`record.ts`).
      {
        owe: async (tx, slots) => {
          await oweSlotsAsked(tx, { userId: OWNER, sessionId, ...slots });
        },
      }
    );
    const [row] = (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    await expectOneCard(channelId, row!.expected_outputs[1]!.label);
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
      [proposalId, targetId, JSON.stringify({ actsWithAccountOf: null, data })]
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

    await q(
      `update focus_sessions
          set expected_outputs = jsonb_set(expected_outputs, '{0,label}', '"Payment account"')
        where id = $1`,
      [sessionId]
    );
    await projectRoomAsks(sessionId);
    await expectOneCard(channelId);
  });

  // ── ENDED: the card converges from its slot ──────────────────────────────

  const metaOf = async (channelId: string) =>
    (await room(channelId))[0]!.metadata.roomPost!;
  const patchSlot = (sessionId: string, patch: Partial<ExpectedOutput>) =>
    updateExpectedOutputsLocked(sessionId, (current) =>
      current.map((o, i) => (i === 0 ? { ...o, ...patch } : o))
    );
  const openIn = async (channelId: string) =>
    (
      (await db.execute(
        drizzleSql`select count(*)::int as n from messages where channel_id = ${channelId}::uuid and ${drizzleSql.join(openRoomQuestionConditions(), drizzleSql` and `)}`
      )) as unknown as { rows: Array<{ n: number }> }
    ).rows[0]!.n;

  it("answered: the card is stamped from the slot, once", async () => {
    const { sessionId, channelId } = await seedCard();
    const answer = {
      text: "Yes",
      messageId: null,
      answeredBy: OWNER,
      answeredAt: new Date().toISOString(),
      value: { type: "confirm" as const, confirmed: true },
    };
    await patchSlot(sessionId, { answer, owner: undefined });
    await projectRoomAsks(sessionId);
    const first = await metaOf(channelId);
    expect(first).toMatchObject({
      state: "approved",
      answer: { text: "Yes", answeredBy: OWNER },
    });
    // CONTROL: without the "already terminal" skip the second words land.
    await patchSlot(sessionId, { answer: { ...answer, text: "No" } });
    await projectRoomAsks(sessionId);
    expect(await metaOf(channelId)).toEqual(first);
  });

  const retired = (retiredReason: ExpectedOutput["retiredReason"]) => ({
    retiredAt: new Date().toISOString(),
    retiredReason,
  });

  it("lapsed: state expired, closed withdrawn, one line across redeliveries", async () => {
    const { sessionId, channelId } = await seedCard();
    await patchSlot(sessionId, retired("lapsed"));
    await projectRoomAsks(sessionId);
    // CONTROL: with no key on the line the second delivery posts a second.
    await projectRoomAsks(sessionId);
    const rows = await rowsOf(channelId);
    const card = rows.find((r) => r.metadata?.roomPost?.kind === "question")!;
    expect(card.metadata.roomPost).toMatchObject({
      state: "expired",
      closed: { reason: "withdrawn" },
    });
    expect(rows.filter((r) => r.id !== card.id)).toHaveLength(1);
  });

  it("superseded: state superseded, closed withdrawn", async () => {
    const { sessionId, channelId } = await seedCard();
    await patchSlot(sessionId, retired("superseded"));
    expect(await metaOf(channelId)).toMatchObject({
      state: "superseded",
      closed: { reason: "withdrawn" },
    });
  });

  it("a session that ends closes its slot's card session_ended, the slot still owed", async () => {
    const { sessionId, channelId } = await seedCard();
    await completeFocusSession({ sessionId, userId: OWNER });
    const meta = await metaOf(channelId);
    expect(meta.closed).toMatchObject({ reason: "session_ended" });
    expect(meta).not.toHaveProperty("state");
  });

  it("a card with a terminal state alone is not open", async () => {
    const { sessionId, channelId } = await seed([]);
    await askAgain(channelId, "Ship today?");
    expect(await openIn(channelId)).toBe(1);
    // CONTROL: without the predicate's `state` clause this stays 1.
    await q(
      `update messages set metadata = jsonb_set(metadata, '{roomPost,state}', '"resolved"') where channel_id = $1`,
      [channelId]
    );
    expect(await openIn(channelId)).toBe(0);
    expect(sessionId).toBeTruthy();
  });
});

describe("the room projector", () => {
  const owedSlot = (extra: Record<string, unknown> = {}) => ({
    kind: "document",
    key: "billing",
    label: LABEL,
    owner: "human",
    blockedReason: "decision",
    why: "EU or US?",
    askedBy: BOT,
    owedSince: new Date(Date.now() - 1000).toISOString(),
    ...extra,
  });
  /** A card written before cards named their slot's key. */
  const insertCard = async (channelId: string, roomPost: object) => {
    const id = randomUUID();
    await q(
      `insert into messages (id, channel_id, role, author_type, content, user_id, routed_teammate_id, metadata, timestamp)
       values ($1, $2, 'assistant', 'ai_agent', 'My own words', $3, $4, $5::jsonb, now() - interval '1 hour')`,
      [id, channelId, OWNER, BOT, JSON.stringify({ roomPost })]
    );
    return id;
  };

  it("a door only owes the fact: the card is the projector's", async () => {
    const { channelId } = await seed(agentSlot());
    await blockExpectedOutput({
      sessionId: (
        await q<{ id: string }>(
          `select id from focus_sessions where channel_id = $1`,
          [channelId]
        )
      ).rows[0]!.id,
      userId: OWNER,
      expectedLabel: LABEL,
      blockedReason: "decision",
      ask: ASK,
      agentUserId: BOT,
    });
    expect(await rowsOf(channelId)).toHaveLength(0);
    await expectOneCard(channelId);
  });

  /** A question just asked, its move owed and its room still empty. */
  async function askedMove() {
    registerReactionEffect(convergeAsksReactionEffect);
    const { sessionId, channelId } = await seed(agentSlot());
    await blockExpectedOutput({
      sessionId,
      userId: OWNER,
      expectedLabel: LABEL,
      blockedReason: "decision",
      ask: ASK,
      agentUserId: BOT,
    });
    const { rows } = await q<{ id: string }>(
      `select transition_id as id from lifecycle_transition_outbox
        where transition->>'subjectType' = 'slot'
          and transition->>'sessionId' = $1 and transition->>'to' = 'owed'`,
      [sessionId]
    );
    expect(rows).toHaveLength(1);
    expect(await rowsOf(channelId)).toHaveLength(0);
    return { transitionId: rows[0]!.id, channelId };
  }

  it("one move's reactions job delivered twice posts one card", async () => {
    const { transitionId, channelId } = await askedMove();
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    const posted = await rowsOf(channelId);
    expect(posted).toHaveLength(1);
    expect((await handleReactions({ transitionId })).applied).toBe(0);
    expect(await rowsOf(channelId)).toEqual(posted);
  });

  it("a post that failed fails the job, and its retry posts one card", async () => {
    const { transitionId, channelId } = await askedMove();
    await whileWritesFail(h.client, "messages", () =>
      expect(handleReactions({ transitionId })).rejects.toThrow()
    );
    expect(await rowsOf(channelId)).toHaveLength(0);
    expect((await handleReactions({ transitionId })).applied).toBe(1);
    expect(await rowsOf(channelId)).toHaveLength(1);
  });

  it("concurrent redeliveries post one card", async () => {
    const { sessionId, channelId } = await seed([owedSlot()]);
    const redeliver = () => projectRoomAsks(sessionId);
    // CONTROL: with no `idempotencyKey` each delivery posts its own.
    await Promise.all([redeliver(), redeliver()]);
    await expectOneCard(channelId);
  });

  it("a card with no key is adopted, not doubled; an agent's words stay", async () => {
    const { sessionId, channelId } = await seed([owedSlot({ askVersion: 2 })]);
    const id = await insertCard(channelId, {
      kind: "question",
      slotLabel: LABEL,
    });
    // CONTROL: matching by key only posts a second card.
    await projectRoomAsks(sessionId);
    const card = await expectOneCard(channelId);
    expect(card.id).toBe(id);
    expect(card.content).toBe("My own words");
    expect(card.metadata.roomPost).toMatchObject({
      slotKey: "billing",
      askVersion: 2,
    });
  });

  it("a card carrying an earlier episode's version follows its slot down", async () => {
    const { sessionId, channelId } = await seed([owedSlot()]);
    await insertCard(channelId, {
      kind: "question",
      slotLabel: LABEL,
      slotKey: "billing",
      askVersion: 3,
    });
    // CONTROL: editing only a card BEHIND its slot keeps the 3, and every
    // reply to it is refused.
    await projectRoomAsks(sessionId);
    const card = await expectOneCard(channelId);
    expect(card.metadata.roomPost).not.toHaveProperty("askVersion");
  });

  it("an approval card is never touched", async () => {
    const { sessionId, channelId } = await seed([owedSlot({ askVersion: 2 })]);
    const roomPost = {
      kind: "question",
      slotLabel: LABEL,
      confirmationId: "call-1",
    };
    await insertCard(channelId, roomPost);
    await projectRoomAsks(sessionId);
    const card = await expectOneCard(channelId);
    expect(card.metadata.roomPost).toEqual(roomPost);
  });

  it("a planned session asks nothing until it starts", async () => {
    const { sessionId, channelId } = await seed([owedSlot()]);
    const setStatus = (status: string) =>
      q(`update focus_sessions set status = $2 where id = $1`, [
        sessionId,
        status,
      ]);
    await setStatus("forming");
    // CONTROL: with the planned check dropped this posts.
    await projectRoomAsks(sessionId);
    expect(await rowsOf(channelId)).toHaveLength(0);
    await setStatus("active");
    await projectRoomAsks(sessionId);
    await expectOneCard(channelId);
  });
});

/**
 * EVERY ASK BORN ON A SLOT IS ANNOUNCED (`focus_session.slot_asked`), once,
 * with the slot's key, by whichever door wrote it: what one room projector
 * reads. The person is still pushed once (the needs-you fact, recorded here);
 * `slot_asked` pushes nothing.
 */
describe("every born ask owes one slot_asked fact", () => {
  const asked = async (sessionId: string) =>
    (
      await q<{ data: Record<string, unknown> }>(
        `select payload->'data' as data from event_outbox
          where subject_key = $1 and type = 'focus_session.slot_asked.completed'
          order by seq`,
        [`focus_session:${sessionId}`]
      )
    ).rows.map((r) => r.data);
  const slotsOf = async (sessionId: string) =>
    (
      await q<{ expected_outputs: ExpectedOutput[] }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!.expected_outputs;
  const pushes = () =>
    h.needsYou.flatMap((r) =>
      r.kind === "slots"
        ? newlyOwedSlots(
            r.before as ExpectedOutput[],
            r.after as ExpectedOutput[]
          ).map((o) => o.label)
        : []
    );
  const personAsk = () => ({
    kind: "decision",
    label: LABEL,
    owner: "human" as const,
    blockedReason: "decision" as const,
    ask: ASK,
  });
  const room_ = async () => {
    const id = randomUUID();
    await q(
      `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Room')`,
      [id, OWNER]
    );
    return id;
  };
  const start = async (extra: Record<string, unknown>) =>
    createFocusSession({
      userId: OWNER,
      channelId: await room_(),
      matchTemplate: false,
      ...extra,
    } as Parameters<typeof createFocusSession>[0]);

  it("a started session: one fact with the slot's key and its agent, one push, none on the dedupe", async () => {
    h.needsYou.length = 0;
    const goal = `Set up billing ${randomUUID()}`;
    const params = {
      goal,
      agentUserId: BOT,
      expectedOutputs: [personAsk()],
    };
    const res = await start(params);
    if (res.status !== "created") throw new Error(res.status);
    const [slot] = await slotsOf(res.session.id);
    const facts = await asked(res.session.id);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      slotKey: slot!.key,
      expectedLabel: LABEL,
      askedByAgentUserId: BOT,
    });
    expect(slot!.key).toBeTruthy();
    // The agent asked it, not a playbook.
    expect(slot!.askCause).toBeUndefined();
    expect(pushes()).toEqual([LABEL]);

    expect((await start(params)).status).toBe("deduped");
    expect(await asked(res.session.id)).toHaveLength(1);
  });

  it("an adopted receipt: only the ask it did not already hold is announced", async () => {
    const clientKey = `agent:${BOT}|conv:${randomUUID()}`;
    const held = {
      ...personAsk(),
      key: "held",
      owedSince: new Date().toISOString(),
    };
    const { sessionId } = await seed([held]);
    await q(`update focus_sessions set metadata = $2::jsonb where id = $1`, [
      sessionId,
      JSON.stringify({ autoOpened: true, clientKey }),
    ]);
    const res = await start({
      goal: `Adopt ${randomUUID()}`,
      agentUserId: BOT,
      clientKey,
      expectedOutputs: [personAsk(), { ...personAsk(), label: "DNS record" }],
    });
    if (res.status !== "created") throw new Error(res.status);
    // It really adopted (or this proves nothing).
    expect(res.session.id).toBe(sessionId);
    // Control: with an empty `before`, the held ask would be a second fact.
    expect((await asked(sessionId)).map((f) => f.expectedLabel)).toEqual([
      "DNS record",
    ]);
  });

  it("an agent rewording a playbook's ask is not charged for it; its own is", async () => {
    const reblock = async (slot: Record<string, unknown>) => {
      const before = [
        { ...personAsk(), blockedReason: undefined, ...slot },
      ] as unknown as ExpectedOutput[];
      const after = [
        { ...personAsk(), ask: { ...ASK, prompt: "US then?" }, ...slot },
      ] as unknown as ExpectedOutput[];
      const { sessionId } = await seed(after);
      const owed = await db.transaction((tx) =>
        oweSlotsAsked(tx, {
          userId: OWNER,
          sessionId,
          before,
          after,
          agentUserId: BOT,
        })
      );
      return {
        counted: newQuestionIds(owed).length,
        asker: (await asked(sessionId))[0]!.askedByAgentUserId,
      };
    };
    expect(await reblock({ askCause: { kind: "playbook" } })).toEqual({
      counted: 0,
      asker: null,
    });
    // Control: the same write on an ask no playbook declared is the agent's.
    expect(await reblock({})).toEqual({ counted: 1, asker: BOT });
  });

  it("a start from a playbook: one fact, asked by the playbook, not the agent", async () => {
    const playbookId = await seedAsking();
    const res = await start({
      goal: `Launch billing ${randomUUID()}`,
      templateId: playbookId,
      agentUserId: BOT,
      forceCreate: true,
    });
    if (res.status !== "created") throw new Error(res.status);
    const [slot] = await slotsOf(res.session.id);
    expect(slot!.askCause).toEqual({ kind: "playbook" });
    const facts = await asked(res.session.id);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      slotKey: slot!.key,
      askedByAgentUserId: null,
    });
  });

  it("a stage entry: one fact and one push, none on re-entry", async () => {
    h.needsYou.length = 0;
    const { sessionId } = await seed([]);
    const enter = () =>
      mergeEnteredStageSlots({
        sessionId,
        stageKey: "setup",
        stages: [
          { key: "setup", name: "Setup", expectedOutputs: [personAsk()] },
        ],
        byAgent: true,
      });
    await enter();
    await enter();
    const [slot] = await slotsOf(sessionId);
    expect(slot!.askCause).toEqual({ kind: "playbook" });
    const facts = await asked(sessionId);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ slotKey: slot!.key });
    expect(pushes()).toEqual([LABEL]);
  });

  it("a followed playbook: one fact, none on a second follow", async () => {
    const playbookId = await seedAsking();
    const { sessionId } = await seed([]);
    const follow = () =>
      followPlaybook({
        sessionId,
        userId: OWNER,
        followPlaybookId: playbookId,
      });
    expect((await follow()).status).toBe("ok");
    await follow();
    const [slot] = await slotsOf(sessionId);
    expect(slot!.askCause).toEqual({ kind: "playbook" });
    const facts = await asked(sessionId);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ slotKey: slot!.key });
  });

  it("a start whose grade card is filed after the insert: one fact per slot", async () => {
    const res = await start({
      goal: `Grade it ${randomUUID()}`,
      agentUserId: BOT,
      expectedOutputs: [{ ...personAsk(), key: "billing" }],
      criteria: [
        {
          key: "tone",
          statement: "The tone is right",
          check: { kind: "human" },
          outputKey: "billing",
        },
      ],
    });
    if (res.status !== "created") throw new Error(res.status);
    const slots = await slotsOf(res.session.id);
    // The grade card really was filed (or this proves nothing).
    expect(slots).toHaveLength(2);
    expect((await asked(res.session.id)).map((f) => f.slotKey).sort()).toEqual(
      slots.map((o) => o.key).sort()
    );
  });

  async function seedAsking() {
    const id = randomUUID();
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
       values ($1, null, $2, 'Billing launch', 'Launch billing', 'is-agent',
               '[]'::jsonb, '[]'::jsonb, $3::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
      [id, OWNER, JSON.stringify([personAsk()])]
    );
    return id;
  }
});

/**
 * EVERY QUESTION IS AN ASK (one ask path, D2; founder 26 Dec 2026: every room,
 * not only session rooms). An agent's `post_message` kind `question` with no
 * `slotLabel` files ONE ask and its message is that ask's ONE card.
 */
describe("a question with no output named is its own ask", () => {
  const QUESTION = "Which region should we bill?";

  const bareRoom = async () => {
    const channelId = randomUUID();
    await q(
      `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Lobby')`,
      [channelId, OWNER]
    );
    return channelId;
  };
  const post = (channelId: string, extra: Record<string, unknown> = {}) =>
    postChannelMessage({
      channelId,
      content: QUESTION,
      userId: OWNER,
      agentUserId: BOT,
      role: "assistant",
      kind: "question",
      ...extra,
    } as never);
  const sessionOf = async (sessionId: string) =>
    (
      await q<{ expected_outputs: ExpectedOutput[]; channel_id: string }>(
        `select expected_outputs, channel_id from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows[0]!;
  const asksOf = async (sessionId: string) =>
    (await sessionOf(sessionId)).expected_outputs.filter(
      (o) => o.label === QUESTION
    );

  /** Where the ask of the card in `channelId` lives. */
  const askOf = async (channelId: string, roomSession?: string) => {
    const card = await expectOneCard(channelId, QUESTION);
    const sessionId =
      (card.metadata.roomPost!.askSessionId as string) ?? roomSession!;
    return { card, sessionId };
  };

  it("session room: one ask on that session, one card, told once", async () => {
    const { sessionId, channelId } = await seed([]);
    h.needsYou.length = 0;
    const out = await post(channelId);
    expect(out.slot).toMatchObject({ status: "blocked", sessionId });
    const card = await expectOneCard(channelId, QUESTION);
    expect(card.id).toBe(out.messageId);
    const asks = await asksOf(sessionId);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      kind: "ask",
      owner: "human",
      askedBy: BOT,
    });
    // Free text: no ask, and no `decision` blocker (that would draw Yes / No).
    expect(asks[0]!.ask).toBeUndefined();
    expect(asks[0]!.blockedReason).toBeUndefined();
    expect(card.metadata.roomPost).toMatchObject({ slotKey: asks[0]!.key });
    expect(card.metadata.roomPost!.askSessionId).toBeUndefined();
    // The slot door told the person; the question push is not owed too.
    expect(h.needsYou.filter((r) => r.kind === "question")).toHaveLength(0);
    expect(h.needsYou.filter((r) => r.kind === "slots")).toHaveLength(1);
  });

  it("a room of no session: the asker's standing session owns it, one card here and none there", async () => {
    const channelId = await bareRoom();
    const out = await post(channelId);
    expect(out.slot?.status).toBe("blocked");
    const { card, sessionId } = await askOf(channelId);
    expect(card.id).toBe(out.messageId);
    expect(sessionId).toBe(out.slot!.sessionId);
    expect(await asksOf(sessionId)).toHaveLength(1);
    const own = (await sessionOf(sessionId)).channel_id;
    expect(own).not.toBe(channelId);
    // The projector adopted the post: no copy in the session's own room.
    expect(
      (await rowsOf(own)).filter((r) => r.content.includes(QUESTION))
    ).toHaveLength(0);
  });

  for (const where of ["session room", "room of no session"] as const) {
    it(`${where}: the person's answer lands on the ask and closes the card`, async () => {
      const seeded = where === "session room" ? await seed([]) : undefined;
      const channelId = seeded?.channelId ?? (await bareRoom());
      await post(channelId);
      const { sessionId } = await askOf(channelId, seeded?.sessionId);
      const answered = await answerSessionSlot({
        sessionId,
        userId: OWNER,
        expectedLabel: QUESTION,
        text: "EU",
      });
      expect(answered.status).toBe("answered");
      expect((await asksOf(sessionId))[0]!.answer).toMatchObject({
        text: "EU",
      });
      await deliver();
      const card = (await rowsOf(channelId)).find(
        (r) => r.content === QUESTION
      )!;
      expect(card.metadata.roomPost).toMatchObject({
        answer: { text: "EU", answeredBy: OWNER },
      });
    });

    it(`${where}: the person's plain reply in that room answers it`, async () => {
      const seeded = where === "session room" ? await seed([]) : undefined;
      const channelId = seeded?.channelId ?? (await bareRoom());
      await post(channelId);
      const { sessionId } = await askOf(channelId, seeded?.sessionId);
      const reply = await recordOwnerRoomReply({
        channelId,
        messageId: randomUUID(),
        content: "US",
        userId: OWNER,
        wake: false,
      });
      expect(reply).toMatchObject({ status: "answered", slot: "answered" });
      expect((await asksOf(sessionId))[0]!.answer).toMatchObject({
        text: "US",
      });
    });
  }

  it("a room of no session: the agent relays the answer by the question's id", async () => {
    const channelId = await bareRoom();
    const out = await post(channelId);
    const { sessionId } = await askOf(channelId);
    const relayed = await relaySessionAnswer({
      sessionId,
      userId: OWNER,
      agentUserId: BOT,
      disposition: "answered",
      messageId: out.messageId,
      quote: "EU",
    });
    expect(relayed).toMatchObject({ status: "relayed" });
    expect((await asksOf(sessionId))[0]!.answer).toMatchObject({
      text: "EU",
    });
  });

  it("a free-text question stays free text, re-asked by its label too", async () => {
    const { sessionId, channelId } = await seed([]);
    await post(channelId);
    const freeText = async () => {
      const [slot] = await asksOf(sessionId);
      expect(slot!.kind).toBe("ask");
      // What every card and answer door resolves: no Yes / No.
      expect(effectiveSlotAsk(slot!)).toBeNull();
    };
    await freeText();
    expect((await asksOf(sessionId))[0]!.blockedReason).toBeUndefined();
    // The slot door stamps `decision` on a re-ask by label.
    await post(channelId, { slotLabel: QUESTION });
    await freeText();
  });

  it("a passed ask rides the slot", async () => {
    const { sessionId, channelId } = await seed([]);
    const ask = { mode: "choose", options: [{ label: "EU" }, { label: "US" }] };
    await post(channelId, { ask });
    expect((await asksOf(sessionId))[0]!.ask).toMatchObject(ask);
  });

  it("the same question asked twice: one ask, one card", async () => {
    const { sessionId, channelId } = await seed([]);
    const first = await post(channelId);
    const second = await post(channelId);
    expect(second.messageId).toBe(first.messageId);
    expect(await asksOf(sessionId)).toHaveLength(1);
    await expectOneCard(channelId, QUESTION);
  });

  it("CONTROL: an undeclared slotLabel is still refused, filing nothing", async () => {
    const { sessionId, channelId } = await seed([]);
    await expect(post(channelId, { slotLabel: "Nope" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect((await sessionOf(sessionId)).expected_outputs).toHaveLength(0);
    expect(await rowsOf(channelId)).toHaveLength(0);
  });

  it("CONTROL: a person's own question files nothing", async () => {
    const { sessionId, channelId } = await seed([]);
    await post(channelId, { agentUserId: undefined, role: "user" });
    expect((await sessionOf(sessionId)).expected_outputs).toHaveLength(0);
  });
});

// Founder, 28 Dec 2026: when an AI asks the person to decide, the room shows
// the whole decision and, once decided, what they decided, as TEXT any AI
// reading the room gets.
describe("a decision's card is the whole decision, and says what was decided", () => {
  const TITLE = "Pricing model";
  const CHOOSE = {
    mode: "choose" as const,
    options: [
      { label: "Per seat", value: "seat" },
      { label: "Usage based", value: "usage", recommended: true },
    ],
  };
  const CONFIRM = {
    mode: "confirm" as const,
    yes: { label: "Accept", description: "Marks the decision accepted" },
    no: { label: "Reject", description: "Marks the decision rejected" },
  };

  async function seedDecision(ask: object = CHOOSE) {
    const decisionId = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, created_by_kind, agent_user_id, created_at, updated_at)
       values ($1, $2, 'decision', $3, '{"decisionStatus":"proposed"}'::jsonb, 'ai_agent', $4, now(), now())`,
      [decisionId, OWNER, TITLE, BOT]
    );
    const seeded = await seed([
      {
        kind: "decision",
        key: "pricing",
        label: TITLE,
        status: "pending",
        owner: "human",
        blockedReason: "decision",
        why: "Seats until we have usage data.",
        ref: { kind: "entity", id: decisionId },
        decisionId,
        ask,
        askedBy: BOT,
        askCause: { kind: "decision", ref: { kind: "entity", id: decisionId } },
        owedSince: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    await projectRoomAsks(seeded.sessionId);
    return { ...seeded, decisionId };
  }
  const cardOf = async (channelId: string) =>
    (await rowsOf(channelId)).find(
      (r) => r.metadata?.roomPost?.kind === "question"
    )!;
  const patchDecisionSlot = (
    sessionId: string,
    patch: Partial<ExpectedOutput>
  ) =>
    updateExpectedOutputsLocked(sessionId, (current) =>
      current.map((o, i) => (i === 0 ? { ...o, ...patch } : o))
    );

  it("open: the card's text holds the question, its summary and every option, the recommended marked; the same as data", async () => {
    const { channelId, decisionId } = await seedDecision();
    const card = await cardOf(channelId);
    expect(card.content).toBe(
      "Pricing model\n\nSeats until we have usage data.\n\nOptions:\n- Per seat\n- Usage based (recommended)"
    );
    expect(card.metadata.roomPost!.decision).toEqual({
      entityId: decisionId,
      title: TITLE,
      summary: "Seats until we have usage data.",
      options: [
        { label: "Per seat" },
        { label: "Usage based", recommended: true },
      ],
    });
  });

  it("a yes / no decision's card offers Accept and Reject", async () => {
    const { channelId } = await seedDecision(CONFIRM);
    expect((await cardOf(channelId)).content).toContain(
      "Options:\n- Accept\n- Reject"
    );
  });

  it("tapped: the room post says the decision, and the card is rewritten to say who decided what, once", async () => {
    const { sessionId, channelId } = await seedDecision();
    const answered = await answerSessionSlot({
      sessionId,
      userId: OWNER,
      expectedLabel: TITLE,
      value: { type: "chip", chip: { label: "Usage based", value: "usage" } },
    });
    expect(answered.status).toBe("answered");
    await deliver();
    await projectRoomAsks(sessionId);
    const rows = await rowsOf(channelId);
    const card = rows.find((r) => r.metadata?.roomPost?.kind === "question")!;
    // CONTROL: before, the post was the bare pick ("Usage based").
    const others = rows.filter((r) => r.id !== card.id).map((r) => r.content);
    expect(others).toContain("Antoine decided “Pricing model”: Usage based");
    expect(others).not.toContain("Usage based");
    expect(card.content).toMatch(
      /^Decided: Pricing model → Usage based, by Antoine, /
    );
    // The decision stays whole beneath it.
    expect(card.content).toContain("- Usage based (recommended)");
    expect(card.metadata.roomPost!.decision).toMatchObject({
      chosen: "Usage based",
      decidedBy: { id: OWNER, name: "Antoine" },
    });
  });

  it("a confirm answered (a typed yes reads the same): Decided … → Accept, no line beside it", async () => {
    const { sessionId, channelId } = await seedDecision(CONFIRM);
    await patchDecisionSlot(sessionId, {
      answer: {
        text: "Yes",
        messageId: null,
        answeredBy: OWNER,
        answeredAt: new Date().toISOString(),
        value: { type: "confirm", confirmed: true },
      },
      owner: undefined,
    });
    await projectRoomAsks(sessionId);
    const rows = await rowsOf(channelId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.content).toMatch(
      /^Decided: Pricing model → Accept, by Antoine, /
    );
  });

  it("decided on the decision itself: the card says it and the room gets ONE line saying the same", async () => {
    const { sessionId, channelId, decisionId } = await seedDecision();
    await q(`update entities set properties = $2::jsonb where id = $1`, [
      decisionId,
      JSON.stringify({
        decisionStatus: "accepted",
        chosenOption: "usage",
        decidedAt: new Date().toISOString(),
      }),
    ]);
    await patchDecisionSlot(sessionId, {
      retiredAt: new Date().toISOString(),
      retiredReason: "decision_resolved",
    });
    await projectRoomAsks(sessionId);
    // CONTROL: without the key on the line a redelivery posts a second.
    await projectRoomAsks(sessionId);
    const rows = await rowsOf(channelId);
    const card = rows.find((r) => r.metadata?.roomPost?.kind === "question")!;
    expect(card.metadata.roomPost).toMatchObject({ state: "resolved" });
    const decided = card.content.split("\n\n")[0]!;
    expect(decided).toMatch(
      /^Decided: Pricing model → Usage based, by Antoine, /
    );
    expect(rows.filter((r) => r.id !== card.id).map((r) => r.content)).toEqual([
      decided,
    ]);
  });

  it("CONTROL: a withdrawn decision ask is not decided: its words stay", async () => {
    const { sessionId, channelId } = await seedDecision();
    const before = (await cardOf(channelId)).content;
    await patchDecisionSlot(sessionId, {
      retiredAt: new Date().toISOString(),
      retiredReason: "superseded",
    });
    await projectRoomAsks(sessionId);
    const card = await cardOf(channelId);
    expect(card.content).toBe(before);
    expect(card.metadata.roomPost).not.toHaveProperty("decision.chosen");
  });
});
