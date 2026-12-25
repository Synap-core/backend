/**
 * THE ANSWER LOOP (M5 + M3 + poll door), driven through the REAL doors and
 * read back out of PGlite.
 *
 *   - an agent's `kind:'question'` + `slotLabel` is PERSISTED on the message
 *     (MCP `postChannelMessage`, Hub `POST /threads/:id/messages`), and a
 *     client cannot forge the marker;
 *   - the session OWNER's plain reply in the room (Hub `POST /threads/:id/
 *     messages`, human key) resolves that slot — handed back to the agent with
 *     `answer`, status untouched — marks the question answered, emits ONE
 *     `focus_session.slot_answered.completed`, and wakes the asking pod-run
 *     agent through `triggerAutoRespond` with its agent type named;
 *   - the direct door (Hub `POST /focus-sessions/:id/outputs/answer`) lands
 *     the SAME answer + event + wake, and posts the answer into the room;
 *   - a NON-owner's reply does nothing; an external asker (owns a door key) is
 *     never woken; a session with no pod-run agent wakes nobody; an agent key
 *     cannot answer;
 *   - the poll door (`GET /focus-sessions/:id/answers`) honours `since`
 *     (exclusive), the owner floor, and merges a slot answer with the question
 *     it closed into ONE item.
 *
 * Real: both Hub route modules (parsing, acting context, reply shaping), the
 * services under test, the tables. Stubbed, and why: Expo + the socket bridge
 * (no transport), the channel visibility predicate (its own suite — this file
 * pins who ANSWERS, not who may post), the message event append, the event
 * history row + the reactor hop (CAPTURED — "one event" is asserted on them),
 * and `triggerAutoRespond` (CAPTURED at the door — pg-boss + IS resolution are
 * its own suite; the call and its named agent are what is under test).
 */

import { pgliteWaitsDdl } from "../../../__tests__/pglite-ddl.js";
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  events: [] as Array<{ type: string; data: Record<string, unknown> }>,
  effects: [] as Array<Record<string, unknown>>,
  triggers: [] as Array<Record<string, unknown>>,
  /** Binding verbs the loop-back door ran (`executeCapability`, captured). */
  sends: [] as Array<Record<string, unknown>>,
  sendResult: null as null | Record<string, unknown>,
  /** What the IS turn door answers (false = it could not queue the turn). */
  triggerAnswer: true,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        focusSessions: actual.focusSessions as never,
        notifications: actual.notifications as never,
        notificationPreferences: actual.notificationPreferences as never,
        users: actual.users as never,
        channels: actual.channels as never,
        channelMembers: actual.channelMembers as never,
        messages: actual.messages as never,
        apiKeys: actual.apiKeys as never,
        // The reach rule reads `dispatched_via` binding edges.
        links: actual.links as never,
        // The binding door + the loop back's run lookup.
        tools: actual.tools as never,
        playbookRuns: actual.playbookRuns as never,
      },
    }),
    eventRepository: { append: async () => undefined },
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // The session facts are OWED and delivered by the outbox (durable-events
  // E2, FULL): captured at the real door, in the shape their fan-out has.
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (f) => {
      h.effects.push(f);
      h.events.push({ type: f.type, data: f.data });
    }),
    emitSideEffects: async (p: Record<string, unknown>) => {
      h.effects.push(p);
    },
  };
});
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 1, revoked: 0, failed: 0 }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/channel-visibility.js", async (importOriginal) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await importOriginal<
      typeof import("../../../utils/channel-visibility.js")
    >()),
    channelVisibilityWhere: () => sql`true`,
  };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async (
    _userId: string,
    type: string,
    data: Record<string, unknown>
  ) => {
    h.events.push({ type, data });
    return "evt";
  },
}));
vi.mock("../../capabilities/execute-capability.js", () => ({
  executeCapability: async (p: Record<string, unknown>) => {
    h.sends.push(p);
    return h.sendResult ?? { kind: "run", skillId: "s", result: { ok: true } };
  },
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.triggers.push(p);
    return h.triggerAnswer;
  },
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  eventOutbox,
  lifecycleTransitionOutbox,
  notifications,
  notificationPreferences,
  users,
  channels,
  channelMembers,
  messages,
  apiKeys,
  links,
  tools,
  playbookRuns,
  sessionStageRuns,
  createWait,
  db,
} from "@synap/database";
import {
  ANSWER_WAKE_WAIT_ORIGIN,
  sessionWakeWaitInput,
} from "../session-wake-waits.js";
import { postChannelMessage } from "../../messaging/post-message.js";
import { FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE } from "../lifecycle-events.js";
import { recordOwnerRoomReply } from "../session-answer.js";
import { answerExpectedOutput } from "../answer-slot.js";
import {
  RUN_CONTINUE_SLOT_LABEL,
  RUN_TURNS_META_KEY,
} from "../../runs/run-turn-end.js";
import { REFUSED_RUN_LEAD } from "../../runs/run-access-refusals.js";
import { accessRefusals } from "@synap/database/schema";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import { registerThreadsRoutes } from "../../../routers/hub-protocol/rest/threads.js";
import { raiseRunAsk } from "../../runs/run-ask.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const IS_AGENT = "22222222-2222-4222-8222-222222222222";
const EXT_AGENT = "44444444-4444-4444-8444-444444444444";
const DISPATCH_AGENT = "55555555-5555-4555-8555-555555555555";
const DISPATCH_TOOL = "66666666-6666-4666-8666-666666666666";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${c.name === "created_at" || c.name === "timestamp" ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const LABEL = "Stripe key";
const WHY = "Which Stripe account — EU or US?";

async function seed(
  opts: {
    agentIds?: string[];
    blocked?: boolean;
    /**
     * A free-text answer through the DIRECT door needs a blocker other than
     * `decision`: an ask-less decision answers its derived Yes / No there
     * (#12). Words in the ROOM still answer one (the default below).
     */
    blockedReason?: string;
  } = {}
): Promise<{ sessionId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at) values ($1, $2, 'group', 'Ship billing', now(), now())`,
    [channelId, OWNER]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, created_at) values ($1, $2, $3, 'human', now())`,
    [randomUUID(), channelId, OWNER]
  );
  const sessionId = randomUUID();
  const slots = [
    opts.blocked === false
      ? // What its answer unblocks (decision E): an agent's question about a
        // slot that does not say it is refused before posting.
        { kind: "document", label: LABEL, unblocks: "The billing switch-over" }
      : {
          kind: "document",
          label: LABEL,
          owner: "human",
          blockedReason: opts.blockedReason ?? "decision",
          why: WHY,
          owedSince: "2026-09-25T09:00:00.000Z",
          unblocks: "The billing switch-over",
        },
    { kind: "document", label: "DNS record" },
  ];
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3::jsonb, $4, '{}'::jsonb, '[]'::jsonb, $5, now(), now(), now())`,
    [
      sessionId,
      OWNER,
      JSON.stringify(slots),
      opts.agentIds ?? [IS_AGENT],
      channelId,
    ]
  );
  return { sessionId, channelId };
}

/** A LIVE run of this session handed to the dispatch agent (the send target). */
async function dispatchedRun(sessionId: string): Promise<string> {
  const runId = randomUUID();
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, external_agent, started_at)
     values ($1, $2, $3, 'external-agent', 'running', '{}'::jsonb, $4, $5::jsonb, now())`,
    [
      runId,
      randomUUID(),
      sessionId,
      OWNER,
      JSON.stringify({
        agentUserId: DISPATCH_AGENT,
        toolId: DISPATCH_TOOL,
        provider: "acme",
        externalId: "task-1",
        url: null,
        status: "needs_input",
        startedAt: new Date().toISOString(),
      }),
    ]
  );
  return runId;
}

type Slot = Record<string, unknown> & {
  label: string;
  answer?: Record<string, unknown>;
};
const slotsOf = async (sessionId: string): Promise<Slot[]> =>
  (
    await q<{ expected_outputs: Slot[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.expected_outputs;
const slot = async (sessionId: string, label = LABEL) =>
  (await slotsOf(sessionId)).find((s) => s.label === label)!;
const metaOf = async (messageId: string) =>
  (
    await q<{ metadata: Record<string, unknown> | null }>(
      `select metadata from messages where id = $1`,
      [messageId]
    )
  ).rows[0]!.metadata;

function app(opts: { userId?: string; agentUserId?: string } = {}) {
  const a = new OpenAPIHono();
  a.use("*", async (c, next) => {
    c.set("userId" as never, (opts.userId ?? OWNER) as never);
    c.set(
      "scopes" as never,
      ["hub-protocol.write", "hub-protocol.read"] as never
    );
    if (opts.agentUserId) {
      c.set("agentUserId" as never, opts.agentUserId as never);
    }
    await next();
  });
  registerThreadsRoutes(a as never);
  registerFocusSessionsRoutes(a as never);
  return a;
}
const send = (
  a: ReturnType<typeof app>,
  method: string,
  path: string,
  body?: unknown
) =>
  a.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

/** An agent's question through the Hub door (an agent key). */
async function hubQuestion(
  channelId: string,
  agent: string,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const res = await send(
    app({ agentUserId: agent }),
    "POST",
    `/threads/${channelId}/messages`,
    {
      role: "assistant",
      content: WHY,
      userId: OWNER,
      kind: "question",
      slotLabel: LABEL,
      ...extra,
    }
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { messageId: string }).messageId;
}

/** A human's plain reply through the Hub door (no agent key). */
async function hubReply(
  channelId: string,
  content: string,
  userId = OWNER
): Promise<string> {
  const res = await send(
    app({ userId }),
    "POST",
    `/threads/${channelId}/messages`,
    { role: "user", content, userId }
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { messageId: string }).messageId;
}

const answeredEvents = () =>
  h.events.filter((e) => e.type === FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE);
/** The reactor hops for THIS event (other doors emit their own side effects). */
const answeredEffects = () =>
  h.effects.filter((e) => e.action === "slot_answered");

describe("the answer loop", () => {
  beforeAll(async () => {
    for (const t of [
      focusSessions,
      // Slot doors owe their transition.
      eventOutbox,
      lifecycleTransitionOutbox,
      notifications,
      notificationPreferences,
      users,
      channels,
      channelMembers,
      messages,
      apiKeys,
      links,
      tools,
      playbookRuns,
      // What a gate refused, and in which session (0484).
      accessRefusals,
      // A run's end fences its stage runs (`setRunStatus`).
      sessionStageRuns,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // The column's default (`state = 'active'`): the fixture's DDL emits
    // none, and every reader of these links reads live rows only (L7a).
    await h.client!.exec(
      `alter table links alter column state set default 'active'`
    );
    // A question's slot write binds its Wait (A6): `waits` and `events`.
    await h.client!.exec(pgliteWaitsDdl());
    await q(
      `insert into users (id, email, name, timezone, user_type, agent_type) values
        ($1, 'a@example.test', 'Antoine', 'UTC', 'human', null),
        ($2, 'o@example.test', 'Other', 'UTC', 'human', null),
        ($3, 'r@example.test', 'Researcher', 'UTC', 'agent', 'researcher'),
        ($4, 'c@example.test', 'Claude Code', 'UTC', 'agent', 'claude-code')`,
      [OWNER, OTHER, IS_AGENT, EXT_AGENT]
    );
    // A DISPATCH agent: external (its own key) AND bound to a dispatch tool.
    await q(
      `insert into users (id, email, name, timezone, user_type, agent_type) values ($1, 'd@example.test', 'Cloud coder', 'UTC', 'agent', 'cloud-coder')`,
      [DISPATCH_AGENT]
    );
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id) values ($1, $2, 'hub_inbound', $3)`,
      [randomUUID(), DISPATCH_AGENT, OWNER]
    );
    await q(
      `insert into tools (id, created_by, name, kind, executor, config, status) values ($1, $2, 'cloud', 'external', 'external-agent', $3::jsonb, 'active')`,
      [
        DISPATCH_TOOL,
        OWNER,
        JSON.stringify({
          agentBinding: {
            protocol: "a2a",
            provider: "acme",
            supports: { push: false, inputRequired: true, cancel: false },
            verbs: { start: "acme_start", send: "acme_send" },
          },
        }),
      ]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata) values ($1, 'participant', $2, 'tool', $3, 'dispatched_via', '{}'::jsonb)`,
      [randomUUID(), DISPATCH_AGENT, DISPATCH_TOOL]
    );
    // The external agent authenticates with its OWN door key.
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id) values ($1, $2, 'hub_inbound', $3)`,
      [randomUUID(), EXT_AGENT, OWNER]
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(() => {
    h.events.length = 0;
    h.effects.length = 0;
    h.triggers.length = 0;
    h.sends.length = 0;
    h.sendResult = null;
    h.triggerAnswer = true;
  });

  // ── persistence ────────────────────────────────────────────────────────────

  it("MCP post_message: an agent question persists kind + slotLabel on the row", async () => {
    const { channelId } = await seed();
    const r = await postChannelMessage({
      channelId,
      content: WHY,
      userId: OWNER,
      agentUserId: IS_AGENT,
      kind: "question",
      slotLabel: `  ${LABEL} `,
    });
    expect(await metaOf(r.messageId)).toEqual({
      roomPost: {
        kind: "question",
        slotLabel: LABEL,
        slotKey: expect.any(String),
      },
    });
  });

  it("Hub POST /threads: persists the question; a client-forged roomPost is dropped", async () => {
    const { channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    expect((await metaOf(qid))!.roomPost).toEqual({
      kind: "question",
      slotLabel: LABEL,
      slotKey: expect.any(String),
    });
    // A HUMAN key forging an answered question gets no marker at all.
    const res = await send(app(), "POST", `/threads/${channelId}/messages`, {
      role: "assistant",
      content: "fake",
      userId: OWNER,
      metadata: {
        roomPost: { kind: "question", answer: { messageId: "x" } },
        note: 1,
      },
    });
    const fake = ((await res.json()) as { messageId: string }).messageId;
    expect(await metaOf(fake)).toEqual({ note: 1 });
  });

  // ── M5 + M3 from the room ─────────────────────────────────────────────────

  it("the Hub and MCP doors write the SAME row for the same agent question", async () => {
    const hubRoom = await seed();
    const mcpRoom = await seed();
    const hubId = await hubQuestion(hubRoom.channelId, IS_AGENT);
    const mcp = await postChannelMessage({
      channelId: mcpRoom.channelId,
      content: WHY,
      role: "assistant",
      userId: OWNER,
      agentUserId: IS_AGENT,
      kind: "question",
      slotLabel: LABEL,
    });
    const rowOf = async (id: string) =>
      (
        await q<Record<string, unknown>>(
          `select role, content, author_type, user_id, routed_teammate_id, routed_source, previous_hash, message_category, metadata
             from messages where id = $1`,
          [id]
        )
      ).rows[0]!;
    expect(await rowOf(hubId)).toEqual(await rowOf(mcp.messageId));
  });

  it("the OWNER's room reply resolves the slot, marks the question, emits ONE event, wakes the asking agent", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    const rid = await hubReply(channelId, "EU account, please");

    const s = await slot(sessionId);
    // Handed BACK to the agent (ownership quartet cleared), never "done".
    expect(s.owner).toBeUndefined();
    expect(s.blockedReason).toBeUndefined();
    expect(s.owedSince).toBeUndefined();
    expect(s.status).toBeUndefined();
    expect(s.answer).toMatchObject({
      text: "EU account, please",
      messageId: rid,
      answeredBy: OWNER,
      question: WHY,
    });
    // The sibling slot is untouched — but for its KEY, stamped by the
    // locked writer on a slot stored before keys existed (A2).
    expect(await slot(sessionId, "DNS record")).toEqual({
      kind: "document",
      label: "DNS record",
      key: "dns-record",
    });
    expect(
      ((await metaOf(qid))!.roomPost as { answer: unknown }).answer
    ).toMatchObject({ messageId: rid, answeredBy: OWNER });

    expect(answeredEvents()).toHaveLength(1);
    expect(answeredEvents()[0]!.data).toMatchObject({
      sessionId,
      expectedLabel: LABEL,
      handedBack: true,
      messageId: rid,
    });
    expect(answeredEffects()).toHaveLength(1);
    expect(answeredEffects()[0]).toMatchObject({
      subjectType: "focus_session",
      action: "slot_answered",
      subjectId: sessionId,
    });

    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({
      channelId,
      userMessageId: rid,
      agentType: "researcher",
      focusSessionId: sessionId,
      sourceUserId: OWNER,
    });
  });

  it("a SECOND reply answers nothing — the question was answered once", async () => {
    const { sessionId, channelId } = await seed();
    await hubQuestion(channelId, IS_AGENT);
    const first = await hubReply(channelId, "EU");
    h.triggers.length = 0;
    h.events.length = 0;
    await hubReply(channelId, "thanks!");
    expect((await slot(sessionId)).answer).toMatchObject({ messageId: first });
    expect(answeredEvents()).toHaveLength(0);
    expect(h.triggers).toHaveLength(0);
  });

  it("a NON-owner's reply does nothing: slot still owed, question still open, no event, no wake", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    await hubReply(channelId, "US, obviously", OTHER);
    const s = await slot(sessionId);
    expect(s.owner).toBe("human");
    expect(s.answer).toBeUndefined();
    expect(
      ((await metaOf(qid))!.roomPost as Record<string, unknown>).answer
    ).toBeUndefined();
    expect(answeredEvents()).toHaveLength(0);
    expect(h.triggers).toHaveLength(0);
  });

  it("an EXTERNAL asker (owns a door key) gets the answer recorded but is NOT woken", async () => {
    const { sessionId, channelId } = await seed({ agentIds: [EXT_AGENT] });
    await hubQuestion(channelId, EXT_AGENT);
    await hubReply(channelId, "EU");
    expect((await slot(sessionId)).answer).toMatchObject({ text: "EU" });
    expect(answeredEvents()).toHaveLength(1);
    expect(h.triggers).toHaveLength(0);
  });

  it("a DISPATCH asker is woken through its binding's send verb — never an IS turn", async () => {
    const { sessionId, channelId } = await seed({ agentIds: [DISPATCH_AGENT] });
    const runId = await dispatchedRun(sessionId);
    await hubQuestion(channelId, DISPATCH_AGENT);
    const replyId = await hubReply(channelId, "EU");
    expect((await slot(sessionId)).answer).toMatchObject({ text: "EU" });
    expect(h.triggers).toHaveLength(0);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]).toMatchObject({
      verbId: "acme_send",
      toolId: DISPATCH_TOOL,
      agentUserId: DISPATCH_AGENT,
      userId: OWNER,
      sessionId,
    });
    const message = (
      h.sends[0]!.parameters as { message: Record<string, string> }
    ).message;
    expect(message.kind).toBe("answer");
    expect(message.slotKey).toBe(LABEL);
    expect(message.text).toContain("EU");
    expect(message.text).toMatch(/BEGIN UNTRUSTED CONTENT/);
    // Keyed on the answer's own message, through the execution door's
    // explicit-key idempotency — a replayed answer sends once.
    expect(h.sends[0]!.idempotencyKey).toBe(
      `agent-send:${runId}:answer:${replyId}`
    );
  });

  it("a DISPATCH asker with NO live dispatched run is not sent to (nothing to send to)", async () => {
    const { sessionId, channelId } = await seed({ agentIds: [DISPATCH_AGENT] });
    const runId = await dispatchedRun(sessionId);
    await q(`update playbook_runs set status = 'cancelled' where id = $1`, [
      runId,
    ]);
    await hubQuestion(channelId, DISPATCH_AGENT);
    await hubReply(channelId, "EU");
    expect((await slot(sessionId)).answer).toMatchObject({ text: "EU" });
    expect(h.sends).toHaveLength(0);
    expect(h.triggers).toHaveLength(0);
  });

  // ── the approval card (a provider tool call waiting for a person) ─────────

  const APPROVAL = "Approve: acme agent action";
  async function approvalCard(): Promise<{
    sessionId: string;
    channelId: string;
    cardId: string;
  }> {
    const { sessionId, channelId } = await seed({ agentIds: [DISPATCH_AGENT] });
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([
          {
            kind: "agent_approval",
            label: APPROVAL,
            owner: "human",
            blockedReason: "decision",
            why: "Approve running github.push_files?",
            owedSince: "2026-10-08T09:00:00.000Z",
            // As the poller stamps it (`oweAgentApprovalSlot`): the cause
            // says what the answer unblocks.
            askCause: { kind: "external_approval" },
            ask: {
              mode: "confirm",
              prompt: "Approve running github.push_files?",
            },
          },
        ]),
      ]
    );
    await dispatchedRun(sessionId);
    // Exactly what the status poll posts (`postDispatchNotice` → this door).
    const posted = await postChannelMessage({
      channelId,
      content: "Approve running github.push_files?",
      userId: OWNER,
      role: "assistant",
      agentUserId: DISPATCH_AGENT,
      kind: "question",
      slotLabel: APPROVAL,
      ask: { mode: "confirm", prompt: "Approve running github.push_files?" },
      providerConfirmationId: "sevt_push",
      idempotencyKey: `card:${randomUUID()}`,
    });
    return { sessionId, channelId, cardId: posted.messageId };
  }

  it("the approval card persists the call's id on the question, server-side", async () => {
    const { cardId } = await approvalCard();
    expect((await metaOf(cardId))?.roomPost).toMatchObject({
      kind: "question",
      slotLabel: APPROVAL,
      confirmationId: "sevt_push",
    });
  });

  it("a typed APPROVE of the card wakes the agent with a decision NAMING the call", async () => {
    const { sessionId } = await approvalCard();
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: APPROVAL, value: { type: "confirm", confirmed: true } }
    );
    expect(await res.json()).toMatchObject({ triggered: true });
    expect(h.sends).toHaveLength(1);
    expect(
      (h.sends[0]!.parameters as { message: Record<string, unknown> }).message
    ).toMatchObject({
      kind: "decision",
      decision: "approved",
      confirmationId: "sevt_push",
    });
  });

  it("a typed REJECT names the call with decision rejected", async () => {
    const { sessionId } = await approvalCard();
    await send(app(), "POST", `/focus-sessions/${sessionId}/outputs/answer`, {
      expectedLabel: APPROVAL,
      value: { type: "confirm", confirmed: false },
    });
    expect(
      (h.sends[0]!.parameters as { message: Record<string, unknown> }).message
    ).toMatchObject({ decision: "rejected", confirmationId: "sevt_push" });
  });

  it("WORDS on the card ('approve') never approve: sent as an answer, the card stays open and its slot owed", async () => {
    const { sessionId, channelId, cardId } = await approvalCard();
    await hubReply(channelId, "approve");
    expect(h.sends).toHaveLength(1);
    const message = (
      h.sends[0]!.parameters as { message: Record<string, unknown> }
    ).message;
    expect(message.kind).toBe("answer");
    expect(message).not.toHaveProperty("confirmationId");
    expect(message).not.toHaveProperty("decision");
    // Still answerable from the card — the words claimed nothing.
    expect((await metaOf(cardId))?.roomPost).not.toHaveProperty("answer");
    expect((await slot(sessionId, APPROVAL)).answer).toBeUndefined();
  });

  it("the direct door wakes a staffed DISPATCH agent through send; a failed send is said in the room", async () => {
    const { sessionId, channelId } = await seed({
      agentIds: [DISPATCH_AGENT],
      blockedReason: "credential",
    });
    await dispatchedRun(sessionId);
    const ok = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "EU" }
    );
    expect(await ok.json()).toMatchObject({
      wokeAgentType: "cloud-coder",
      triggered: true,
    });
    expect(h.sends).toHaveLength(1);
    expect(h.triggers).toHaveLength(0);

    h.sendResult = { kind: "error", message: "provider unreachable" };
    const second = await seed({
      agentIds: [DISPATCH_AGENT],
      blockedReason: "credential",
    });
    await dispatchedRun(second.sessionId);
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${second.sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "US" }
    );
    expect(await res.json()).toMatchObject({ triggered: false });
    const notices = (
      await q<{ content: string }>(
        `select content from messages where channel_id = $1 and content like 'Could not pass%'`,
        [second.channelId]
      )
    ).rows;
    expect(notices).toHaveLength(1);
    expect(notices[0]!.content).toContain("provider unreachable");
    void channelId;
  });

  it("a slotless question: the reply is marked on the question and wakes the asker, no slot event", async () => {
    const { sessionId, channelId } = await seed();
    const res = await send(
      app({ agentUserId: IS_AGENT }),
      "POST",
      `/threads/${channelId}/messages`,
      {
        role: "assistant",
        content: "Ship today?",
        userId: OWNER,
        kind: "question",
      }
    );
    const qid = ((await res.json()) as { messageId: string }).messageId;
    const rid = await hubReply(channelId, "yes");
    expect(
      ((await metaOf(qid))!.roomPost as { answer: unknown }).answer
    ).toMatchObject({ messageId: rid, text: "yes" });
    expect((await slot(sessionId)).owner).toBe("human");
    expect(answeredEvents()).toHaveLength(0);
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({ agentType: "researcher" });
  });

  it("wake:false (the send already starts a turn) records the answer but triggers nothing", async () => {
    const { sessionId, channelId } = await seed();
    await hubQuestion(channelId, IS_AGENT);
    const r = await recordOwnerRoomReply({
      channelId,
      messageId: randomUUID(),
      content: "EU",
      userId: OWNER,
      wake: false,
    });
    expect(r).toMatchObject({
      status: "answered",
      slot: "answered",
      woke: false,
    });
    expect((await slot(sessionId)).answer).toMatchObject({ text: "EU" });
    expect(h.triggers).toHaveLength(0);
  });

  // ── a revised ask (decision 36d5d901, D6 a) ────────────────────────────

  /** The first slot (LABEL) moved to ask version `n`, under its card. */
  const reviseSlot = (sessionId: string, n: number) =>
    q(
      `update focus_sessions set expected_outputs = jsonb_set(expected_outputs, '{0,askVersion}', to_jsonb($2::int), true) where id = $1`,
      [sessionId, n]
    );
  const changedLines = async (channelId: string) =>
    (
      await q<{ content: string }>(
        `select content from messages where channel_id = $1 and content like 'The question changed%'`,
        [channelId]
      )
    ).rows;
  const reply = (channelId: string, content = "EU", messageId = randomUUID()) =>
    recordOwnerRoomReply({
      channelId,
      messageId,
      content,
      userId: OWNER,
      wake: false,
    });
  const cardOf = async (questionId: string) =>
    (await metaOf(questionId))!.roomPost as Record<string, unknown>;

  it("a typed answer to a revised ask is refused, at the door and under the lock: slot owed, card open", async () => {
    const { sessionId, channelId } = await seed({
      blockedReason: "credential",
    });
    const qid = await hubQuestion(channelId, IS_AGENT);
    await reviseSlot(sessionId, 2);

    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "EU", askVersion: 1 }
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      "ask_changed: This question was changed after you opened it. Read the new version and answer again."
    );
    // The lock's own comparison. CONTROL: without it this answers.
    expect(
      await answerExpectedOutput({
        sessionId,
        userId: OWNER,
        expectedLabel: LABEL,
        text: "EU",
        messageId: null,
        askVersion: 1,
      })
    ).toEqual({ status: "ask_revised" });
    expect((await slot(sessionId)).owner).toBe("human");
    expect((await slot(sessionId)).answer).toBeUndefined();
    expect((await cardOf(qid)).answer).toBeUndefined();
    expect(answeredEvents()).toHaveLength(0);

    const seen = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "EU", askVersion: 2 }
    );
    expect(seen.status).toBe(200);
  });

  it("two concurrent owner replies are ONE answer", async () => {
    const { sessionId, channelId } = await seed();
    await hubQuestion(channelId, IS_AGENT);
    // CONTROL: without `requireUnanswered` both answer.
    const results = await Promise.all([
      reply(channelId, "EU"),
      reply(channelId, "US"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "answered",
      "no_open_question",
    ]);
    expect(answeredEvents()).toHaveLength(1);
    expect((await slot(sessionId)).answerHistory).toBeUndefined();
  });

  /** An agent's card left behind its slot, with no fact left to move it. */
  const legacyCard = async () => {
    const { sessionId, channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    await reviseSlot(sessionId, 2);
    await q(
      `update focus_sessions set expected_outputs = jsonb_set(expected_outputs, '{0,askedBy}', to_jsonb($2::text), true) where id = $1`,
      [sessionId, IS_AGENT]
    );
    return { sessionId, channelId, qid };
  };

  it("a reply to a legacy card behind its slot is refused, and the card shows the new version", async () => {
    const { channelId, qid } = await legacyCard();
    expect((await cardOf(qid)).askVersion).toBeUndefined();
    expect(await reply(channelId)).toEqual({
      status: "ask_revised",
      questionId: qid,
    });
    expect(await changedLines(channelId)).toHaveLength(1);
    // CONTROL: with no converge the card stays at the old version.
    expect((await cardOf(qid)).askVersion).toBe(2);
  });

  it("a redelivered refused reply stays refused once the card converged", async () => {
    const { sessionId, channelId, qid } = await legacyCard();
    const messageId = randomUUID();
    await reply(channelId, "EU", messageId);
    expect((await cardOf(qid)).askVersion).toBe(2);
    // CONTROL: with no stale-line check the old words answer the new version.
    expect(await reply(channelId, "EU", messageId)).toEqual({
      status: "ask_revised",
      questionId: qid,
    });
    expect((await slot(sessionId)).owner).toBe("human");
    expect((await slot(sessionId)).answer).toBeUndefined();
    expect((await cardOf(qid)).answer).toBeUndefined();
    expect(answeredEvents()).toHaveLength(0);
  });

  it("a room reply to a revised card records nothing and says so ONCE", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    await reviseSlot(sessionId, 2);
    const messageId = randomUUID();
    const refused = { status: "ask_revised", questionId: qid };
    expect(await reply(channelId, "EU", messageId)).toEqual(refused);
    // A redelivery says nothing more.
    expect(await reply(channelId, "EU", messageId)).toEqual(refused);
    expect(await changedLines(channelId)).toEqual([
      {
        content: "The question changed while you replied; here is the new one.",
      },
    ]);
    expect((await slot(sessionId)).owner).toBe("human");
    expect((await slot(sessionId)).answer).toBeUndefined();
    expect((await cardOf(qid)).answer).toBeUndefined();
    expect(answeredEvents()).toHaveLength(0);
    expect(h.triggers).toHaveLength(0);
  });

  it("a reply to the version the card shows is answered, and the card stamped from the slot", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    await reviseSlot(sessionId, 2);
    await q(
      `update messages set metadata = jsonb_set(metadata, '{roomPost,askVersion}', '2'::jsonb, true) where id = $1`,
      [qid]
    );
    const messageId = randomUUID();
    expect(await reply(channelId, "EU", messageId)).toMatchObject({
      status: "answered",
      slot: "answered",
    });
    expect(await cardOf(qid)).toMatchObject({
      state: "answered",
      answer: { messageId, text: "EU" },
    });
    expect(await changedLines(channelId)).toHaveLength(0);
  });

  it("the person's own words still settle a relay waiting for their tap", async () => {
    const { sessionId, channelId } = await seed();
    await hubQuestion(channelId, IS_AGENT);
    await q(
      `update focus_sessions set expected_outputs = jsonb_set(expected_outputs, '{0,pendingRelay}', $2::jsonb, true) where id = $1`,
      [
        sessionId,
        JSON.stringify({
          text: "US",
          relayedBy: IS_AGENT,
          quote: "US",
          relayedAt: "2026-09-25T10:00:00.000Z",
        }),
      ]
    );
    expect(await reply(channelId)).toMatchObject({ slot: "answered" });
    expect((await slot(sessionId)).pendingRelay).toBeUndefined();
  });

  // ── the direct door ──────────────────────────────────────────────────────

  it("the direct door lands the SAME answer + ONE event + the wake, and posts the answer into the room", async () => {
    const { sessionId, channelId } = await seed({
      blockedReason: "credential",
    });
    const qid = await hubQuestion(channelId, IS_AGENT);
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: "stripe KEY", text: "EU account, please" }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      expectedLabel: LABEL,
      handedBack: true,
      questionId: qid,
      wokeAgentType: "researcher",
      triggered: true,
    });
    const messageId = body.messageId as string;

    const s = await slot(sessionId);
    expect(s.owner).toBeUndefined();
    expect(s.status).toBeUndefined();
    expect(s.answer).toMatchObject({
      text: "EU account, please",
      messageId,
      answeredBy: OWNER,
      question: WHY,
    });
    const [posted] = (
      await q<{ content: string; author_type: string; role: string }>(
        `select content, author_type, role from messages where id = $1`,
        [messageId]
      )
    ).rows;
    expect(posted).toEqual({
      content: "EU account, please",
      author_type: "human",
      role: "user",
    });
    expect(
      ((await metaOf(qid))!.roomPost as { answer: unknown }).answer
    ).toMatchObject({ messageId });
    expect(answeredEvents()).toHaveLength(1);
    expect(answeredEffects()).toHaveLength(1);
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({
      channelId,
      userMessageId: messageId,
      agentType: "researcher",
    });
  });

  // ── a run that ended blocked on its question (D4a) ─────────────────────

  /** What a run ending blocked on the person binds (`session-wake-waits.ts`, whose own suite drives the producer). */
  async function answerWakeWait(sessionId: string): Promise<void> {
    const bound = await createWait(
      db,
      sessionWakeWaitInput(
        {
          sessionId,
          userId: OWNER,
          workspaceId: null,
          part: `answer:${LABEL.toLowerCase()}`,
          until: { moves: `answer:${sessionId}/${LABEL}` },
          idempotencyKey: `answer-wake:${sessionId}:run-1`,
          reason: "The person answered.",
          origin: ANSWER_WAKE_WAIT_ORIGIN,
          lapsesAt: new Date(Date.now() + 86_400_000),
        },
        new Date()
      )
    );
    expect(bound.status).toBe("created");
  }
  const answerWakeWaitsOf = async (sessionId: string) =>
    (
      await q<{
        state: string;
        outcome_code: string | null;
        until_at: string | Date | null;
      }>(
        `select state, outcome_code, until_at from waits where subject_id = $1 and origin = $2`,
        [sessionId, ANSWER_WAKE_WAIT_ORIGIN]
      )
    ).rows;

  it("a run that ended blocked on this question: the door wakes the agent ONCE, then ends the run's Wait on the answer", async () => {
    const { sessionId, channelId } = await seed({
      blockedReason: "credential",
    });
    await answerWakeWait(sessionId);
    await hubQuestion(channelId, IS_AGENT);
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "EU account, please" }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      triggered: true,
      wokeAgentType: "researcher",
    });
    // The door woke the agent; the Wait was ended, so it never wakes it too.
    expect(h.triggers).toHaveLength(1);
    expect(await answerWakeWaitsOf(sessionId)).toMatchObject([
      { state: "cancelled", outcome_code: "answer_woke" },
    ]);
  });

  it("the door's wake FAILED: the run's Wait stays, claimed, so it wakes the agent once its claim runs out", async () => {
    const { sessionId, channelId } = await seed({
      blockedReason: "credential",
    });
    await answerWakeWait(sessionId);
    await hubQuestion(channelId, IS_AGENT);
    h.triggerAnswer = false;
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "EU account, please" }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ triggered: false });
    const [wait] = await answerWakeWaitsOf(sessionId);
    expect(wait).toMatchObject({ state: "waiting", outcome_code: null });
    // Held by the door's claim, which runs out: then its tick sends it.
    expect(new Date(wait!.until_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it("wake:false (the send starts its own turn): the answered slot's Wait is ended, so it never starts a second turn", async () => {
    const { sessionId, channelId } = await seed();
    await answerWakeWait(sessionId);
    await hubQuestion(channelId, IS_AGENT);
    const r = await recordOwnerRoomReply({
      channelId,
      messageId: randomUUID(),
      content: "EU",
      userId: OWNER,
      wake: false,
    });
    expect(r).toMatchObject({ status: "answered", slot: "answered" });
    expect(h.triggers).toHaveLength(0);
    expect(await answerWakeWaitsOf(sessionId)).toMatchObject([
      { state: "cancelled", outcome_code: "answer_turn" },
    ]);
  });

  /**
   * A live pod run that stopped and asked "Keep the run going" (what
   * `askToKeepGoing` leaves), its ledger holding the last stop's checkpoint.
   */
  async function stoppedRunAsking(
    opts: {
      agentIds?: string[];
      /** `playbook_runs.holder`; omitted = none recorded (an older run). */
      holder?: { kind: string; id: string | null };
    } = {}
  ): Promise<{
    sessionId: string;
    channelId: string;
    idea: string;
    runId: string;
  }> {
    const { sessionId, channelId } = await seed(
      opts.agentIds ? { agentIds: opts.agentIds } : {}
    );
    const runId = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, started_at, holder)
       values ($1, $2, $3, 'is-agent', 'running', '{}'::jsonb, $4, now(), $5::jsonb)`,
      [
        runId,
        randomUUID(),
        sessionId,
        OWNER,
        opts.holder
          ? JSON.stringify({
              ...opts.holder,
              assignedAt: "2026-11-27T02:43:02.980Z",
              claimedAt: "2026-11-27T02:43:02.980Z",
            })
          : null,
      ]
    );
    const idea = "9d57a207-1c2b-4d3e-8f40-5a6b7c8d9e0f";
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb, metadata = $3::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([
          {
            kind: "decision",
            label: RUN_CONTINUE_SLOT_LABEL,
            owner: "human",
            blockedReason: "decision",
            why: "This run stopped before it was finished 3 times.",
            owedSince: "2026-11-05T09:00:00.000Z",
            ask: { mode: "confirm", prompt: "Keep it going?" },
          },
        ]),
        JSON.stringify({
          [RUN_TURNS_META_KEY]: {
            runId,
            stops: 3,
            autoContinues: 2,
            turns: [],
            lastCheckpoint: {
              records: [{ id: idea, tool: "propose_entity_graph" }],
              left: "Left: move the ideas to Used.",
            },
          },
        }),
      ]
    );
    return { sessionId, channelId, idea, runId };
  }

  it("a YES to 'Keep the run going' wakes a RUN turn: its declared tools, the checkpoint as turn context, the person's words untouched (review of backend#824)", async () => {
    const { sessionId, idea } = await stoppedRunAsking();
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: RUN_CONTINUE_SLOT_LABEL,
        value: { type: "confirm", confirmed: true },
        text: "Yes, keep going",
      }
    );
    expect(await res.json()).toMatchObject({ triggered: true });
    expect(h.triggers).toHaveLength(1);
    const turn = h.triggers[0]!;
    // The run profile reaches the approved continuation.
    expect(turn.run).toMatchObject({ playbookId: expect.any(String) });
    // The checkpoint rides as turn context (pod reference data) ...
    const entries = (
      turn.turnContext as { entries: Array<{ key: string; value: unknown }> }
    ).entries;
    expect(
      entries.find((e) => e.key === "run.checkpoint.ids.1")?.value
    ).toEqual([idea]);
    expect(entries.find((e) => e.key === "run.checkpoint.left")?.value).toBe(
      "Left: move the ideas to Used."
    );
    // ... never inside the person's message, which stays what they said.
    const [posted] = (
      await q<{ content: string }>(
        `select content from messages where id = $1`,
        [turn.userMessageId]
      )
    ).rows;
    expect(turn.content).toBe(posted!.content);
    expect(String(turn.content)).not.toContain(idea);
  });

  // Root causes ed69d327 (session 76625bfe): each Yes to "Continue at Read
  // the marks?" woke the agent into the refusal its last turn hit.
  it("ed69d327: a YES to 'Keep the run going' on a run a gate refused starts no turn: the run ends saying what to allow", async () => {
    const { sessionId, channelId, runId } = await stoppedRunAsking();
    await q(
      `insert into access_refusals (id, api_key_id, user_id, permissions, permissions_key, door, count, first_seen_at, last_seen_at, last_session_id)
       values ($1, $2, $3, $4, $5, 'POST /capabilities/run', 1, now(), now() + interval '1 second', $6)`,
      [
        randomUUID(),
        randomUUID(),
        IS_AGENT,
        ["capability.web_search.run"],
        "capability.web_search.run",
        sessionId,
      ]
    );
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: RUN_CONTINUE_SLOT_LABEL,
        value: { type: "confirm", confirmed: true },
        text: "Yes, keep going",
      }
    );
    expect(await res.json()).toMatchObject({ triggered: false });
    expect(h.triggers).toHaveLength(0);
    const [run] = (
      await q<{ status: string; error: string | null }>(
        `select status, error from playbook_runs where id = $1`,
        [runId]
      )
    ).rows;
    expect(run!.status).toBe("failed");
    expect(run!.error?.startsWith(REFUSED_RUN_LEAD)).toBe(true);
    expect(run!.error).toContain("(capability.web_search.run)");
    const notices = (
      await q<{ role: string; content: string }>(
        `select role, content from messages where channel_id = $1 and role = 'system'`,
        [channelId]
      )
    ).rows.filter((m) => m.content.startsWith(REFUSED_RUN_LEAD));
    expect(notices).toHaveLength(1);
  });

  it("a NO to 'Keep the run going' is still a run turn, with no checkpoint (review of backend#824)", async () => {
    const { sessionId, idea } = await stoppedRunAsking();
    await send(app(), "POST", `/focus-sessions/${sessionId}/outputs/answer`, {
      expectedLabel: RUN_CONTINUE_SLOT_LABEL,
      value: { type: "confirm", confirmed: false },
    });
    expect(h.triggers).toHaveLength(1);
    const turn = h.triggers[0]!;
    expect(turn.run).toBeDefined();
    expect(turn).not.toHaveProperty("turnContext");
    expect(String(turn.content)).not.toContain(idea);
  });

  /**
   * The live shape of session cf60123c (17-18 Nov 2026): a pod run (is-agent)
   * stopped after its automatic continuations; its roster names only the
   * agent that STARTED it, a pull agent on a computer (Hermes; here the
   * external agent, which owns a door key). Every answer recorded, no turn
   * followed: the answer door had no way to the run its roster does not name.
   */
  it("a YES to 'Keep the run going' wakes the RUN even when the roster names only a pull agent (cf60123c)", async () => {
    const { sessionId } = await stoppedRunAsking({ agentIds: [EXT_AGENT] });
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: RUN_CONTINUE_SLOT_LABEL,
        value: { type: "confirm", confirmed: true },
        text: "Yes",
      }
    );
    expect(await res.json()).toMatchObject({
      triggered: true,
      wokeAgentType: "meta",
    });
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({
      agentType: "meta",
      run: { playbookId: expect.any(String) },
    });
  });

  it("an answer to a card the run filed (no room question) wakes the run, the pull agent on the roster notwithstanding (cf60123c)", async () => {
    const { sessionId } = await stoppedRunAsking({ agentIds: [EXT_AGENT] });
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([
          {
            key: "validation-esteban-arias",
            kind: "decision",
            label: "Disposition Esteban Arias",
            owner: "human",
            blockedReason: "decision",
            why: "Prometheus est une association.",
            owedSince: "2026-11-17T14:11:30.000Z",
            unblocks: "La fiche est clôturée",
            ask: {
              mode: "choose",
              options: [
                { label: "Nurturing", value: "nurturing" },
                { label: "Disqualified", value: "disqualified" },
              ],
            },
          },
        ]),
      ]
    );
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: "Disposition Esteban Arias",
        value: {
          type: "chip",
          chip: { label: "Disqualified", value: "disqualified" },
        },
        text: "Disqualified",
      }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      triggered: true,
      wokeAgentType: "meta",
    });
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({ run: expect.any(Object) });
  });

  /**
   * Finding dd19a067, the live shape of session 5e2a465b (28 Nov 2026): a
   * "Run a wave" run (executor is-agent) HELD by the claude-web agent that
   * started it (`holder.kind = 'agent'`, pull: its own key, nothing can wake
   * it). The founder answered its card; the pod woke a "meta" Synap AI turn
   * in the agent's place, the turn broke, and its failure ended the run. The
   * run is the agent's: nothing is dispatched, the run stays live, and the
   * answer waits on the slot for the agent's next pull.
   */
  it("an answer on a run its PULL agent holds wakes no Synap AI turn: the run stays live, the answer waits for the agent (dd19a067)", async () => {
    const { sessionId, runId } = await stoppedRunAsking({
      agentIds: [EXT_AGENT],
      holder: { kind: "agent", id: EXT_AGENT },
    });
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: RUN_CONTINUE_SLOT_LABEL,
        value: { type: "confirm", confirmed: true },
        text: "Yes, keep going",
      }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      triggered: false,
      wokeAgentType: null,
    });
    expect(h.triggers).toHaveLength(0);
    const [run] = (
      await q<{ status: string }>(
        `select status from playbook_runs where id = $1`,
        [runId]
      )
    ).rows;
    expect(run!.status).toBe("running");
    // The answer is on the slot, where the agent's next pull reads it.
    const [row] = (
      await q<{ expected_outputs: Array<Record<string, unknown>> }>(
        `select expected_outputs from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    expect(
      row!.expected_outputs.find((o) => o.label === RUN_CONTINUE_SLOT_LABEL)
    ).toMatchObject({ answer: expect.any(Object) });
  });

  it("the owner's FREE message wakes the Synap AI run, never the run its pull agent holds (dd19a067)", async () => {
    const freeMessage = async (holder: { kind: string; id: string | null }) => {
      const { sessionId, channelId } = await stoppedRunAsking({
        agentIds: [EXT_AGENT],
        holder,
      });
      // No open card: the message answers nothing, it only wakes.
      await q(
        `update focus_sessions set expected_outputs = '[]'::jsonb where id = $1`,
        [sessionId]
      );
      return recordOwnerRoomReply({
        channelId,
        messageId: randomUUID(),
        userId: OWNER,
        content: "Landed it, go on.",
        wake: true,
      });
    };
    expect(await freeMessage({ kind: "agent", id: EXT_AGENT })).toEqual({
      status: "no_open_question",
    });
    expect(h.triggers).toHaveLength(0);
    // The same message on a run Synap AI holds still wakes it (the control).
    expect(await freeMessage({ kind: "synap_ai", id: null })).toEqual({
      status: "no_open_question",
      woke: true,
    });
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({ agentType: "meta" });
  });

  it("a run Synap AI holds is still woken by the answer (the holder is read, not assumed)", async () => {
    const { sessionId } = await stoppedRunAsking({
      agentIds: [EXT_AGENT],
      holder: { kind: "synap_ai", id: null },
    });
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: RUN_CONTINUE_SLOT_LABEL,
        value: { type: "confirm", confirmed: true },
        text: "Yes",
      }
    );
    expect(await res.json()).toMatchObject({
      triggered: true,
      wokeAgentType: "meta",
    });
    expect(h.triggers).toHaveLength(1);
  });

  it("ONE CARD PER QUESTION: an agent's room question on a second slot asking the open card's question files on the open card", async () => {
    const { sessionId, channelId } = await seed();
    const choose = {
      mode: "choose",
      options: [
        { label: "EU", value: "eu" },
        { label: "US", value: "us" },
      ],
    };
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([
          {
            key: "stripe-account",
            kind: "decision",
            label: "Stripe account",
            owner: "human",
            blockedReason: "decision",
            why: WHY,
            owedSince: "2026-09-25T09:00:00.000Z",
            unblocks: "The billing switch-over",
            ask: choose,
          },
          {
            key: "stripe-account-billing",
            kind: "decision",
            label: "Stripe account (billing)",
            unblocks: "The billing switch-over",
          },
        ]),
      ]
    );
    const updatedAt = async () =>
      (
        await q<{ updated_at: unknown }>(
          `select updated_at::text as updated_at from focus_sessions where id = $1`,
          [sessionId]
        )
      ).rows[0]!.updated_at;
    const before = await updatedAt();
    const res = await send(
      app({ agentUserId: IS_AGENT }),
      "POST",
      `/threads/${channelId}/messages`,
      {
        role: "assistant",
        content: "EU or US for billing?",
        userId: OWNER,
        kind: "question",
        slotLabel: "Stripe account (billing)",
        ask: choose,
      }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      messageId: string;
      slot: Record<string, unknown>;
    };
    expect(body.slot).toMatchObject({
      status: "blocked",
      deduped: {
        key: "stripe-account",
        label: "Stripe account",
        asked: "Stripe account (billing)",
      },
    });
    // No second card: the second slot is still the agent's.
    const slots = await slotsOf(sessionId);
    expect(
      slots.filter((s) => s.owner === "human").map((s) => s.label)
    ).toEqual(["Stripe account"]);
    // The question sits on the card the person answers.
    expect((await metaOf(body.messageId))!.roomPost).toMatchObject({
      kind: "question",
      slotLabel: "Stripe account",
    });
    // A deduped hand-over writes nothing to the session row.
    expect(await updatedAt()).toBe(before);
  });

  it("ONE CARD PER QUESTION: a run's ask that the agent's update_run card already asks leaves no stray slot (cf60123c)", async () => {
    const { sessionId, channelId } = await seed();
    const options = [
      { label: "Nurturing", value: "nurturing" },
      { label: "Disqualified", value: "disqualified" },
    ];
    // The card the agent filed through update_run (no room question).
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        sessionId,
        JSON.stringify([
          {
            key: "validation-esteban-arias",
            kind: "decision",
            label: "Disposition Esteban Arias — Nurturing ou Disqualified",
            owner: "human",
            blockedReason: "decision",
            why: "Antoine doit choisir.",
            owedSince: "2026-11-17T14:11:30.000Z",
            unblocks: "La fiche est clôturée",
            ask: { mode: "choose", options },
          },
        ]),
      ]
    );
    const asked = await raiseRunAsk({
      runId: randomUUID(),
      session: { id: sessionId, userId: OWNER, channelId },
      askingAgentUserId: IS_AGENT,
      slot: {
        kind: "decision",
        label: "Disposition d'Esteban Arias (Prometheus)",
        status: "pending",
        unblocks: "La fiche est clôturée",
      },
      blockedReason: "decision",
      why: "Prometheus a répondu : pas un fit actuel.",
      question: "Nurturing ou Disqualified ?",
      ask: { mode: "choose", options } as never,
      idempotencyKey: `run-ask:${randomUUID()}`,
    });
    expect(asked).toBe(true);
    const slots = await slotsOf(sessionId);
    expect(slots.map((s) => s.label)).toEqual([
      "Disposition Esteban Arias — Nurturing ou Disqualified",
    ]);
  });

  it("a PAUSED session's answer does not wake its run (the wake fallback holds for an active session only)", async () => {
    const { sessionId } = await stoppedRunAsking({ agentIds: [EXT_AGENT] });
    await q(`update focus_sessions set status = 'paused' where id = $1`, [
      sessionId,
    ]);
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      {
        expectedLabel: RUN_CONTINUE_SLOT_LABEL,
        value: { type: "confirm", confirmed: true },
        text: "Yes",
      }
    );
    expect(await res.json()).toMatchObject({ triggered: false });
    expect(h.triggers).toHaveLength(0);
  });

  it("the direct door with NO pod-run agent staffed and no question wakes nobody", async () => {
    const { sessionId } = await seed({
      agentIds: [EXT_AGENT],
      blockedReason: "credential",
    });
    const res = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "EU" }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      wokeAgentType: null,
      triggered: false,
    });
    expect(h.triggers).toHaveLength(0);
    expect(answeredEvents()).toHaveLength(1);
  });

  it("an AGENT key cannot answer (403); a non-owner gets 404; a refusal posts nothing", async () => {
    const { sessionId, channelId } = await seed();
    const asAgent = await send(
      app({ agentUserId: IS_AGENT }),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "ship it" }
    );
    expect(asAgent.status).toBe(403);
    const asOther = await send(
      app({ userId: OTHER }),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, text: "US" }
    );
    expect(asOther.status).toBe(404);
    const unknown = await send(
      app(),
      "POST",
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: "Nope", text: "US" }
    );
    expect(unknown.status).toBe(404);
    const count = (
      await q<{ n: number }>(
        `select count(*)::int as n from messages where channel_id = $1`,
        [channelId]
      )
    ).rows[0]!.n;
    expect(count).toBe(0);
    expect((await slot(sessionId)).owner).toBe("human");
  });

  // ── the poll door ────────────────────────────────────────────────────────

  it("GET /answers: one merged item per answer, since is exclusive, owner-floored", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await hubQuestion(channelId, IS_AGENT);
    const rid = await hubReply(channelId, "EU");
    // A slotless question answered afterwards.
    const res2 = await send(
      app({ agentUserId: IS_AGENT }),
      "POST",
      `/threads/${channelId}/messages`,
      {
        role: "assistant",
        content: "Ship today?",
        userId: OWNER,
        kind: "question",
      }
    );
    const q2 = ((await res2.json()) as { messageId: string }).messageId;
    await new Promise((r) => setTimeout(r, 5));
    const rid2 = await hubReply(channelId, "yes");

    const page = (await (
      await send(app(), "GET", `/focus-sessions/${sessionId}/answers`)
    ).json()) as {
      answers: Array<Record<string, unknown>>;
      nextSince: string;
      hasMore: boolean;
      since: string | null;
    };
    expect(page.since).toBeNull();
    expect(page.hasMore).toBe(false);
    expect(page.answers.map((a) => a.id)).toEqual([rid, rid2]);
    expect(page.answers[0]).toMatchObject({
      text: "EU",
      messageId: rid,
      answeredBy: OWNER,
      slot: { label: LABEL, kind: "document", question: WHY },
      question: { messageId: qid, text: WHY, askedBy: IS_AGENT },
    });
    expect(page.answers[1]).toMatchObject({
      slot: null,
      question: { messageId: q2, text: "Ship today?" },
    });

    // Exclusive cursor: from the first answer's time, only the second remains.
    const after = (await (
      await send(
        app(),
        "GET",
        `/focus-sessions/${sessionId}/answers?since=${encodeURIComponent(page.answers[0]!.answeredAt as string)}`
      )
    ).json()) as { answers: Array<{ id: string }>; nextSince: string };
    expect(after.answers.map((a) => a.id)).toEqual([rid2]);
    // Nothing newer: an empty page echoes the cursor.
    const none = (await (
      await send(
        app(),
        "GET",
        `/focus-sessions/${sessionId}/answers?since=${encodeURIComponent(page.nextSince)}`
      )
    ).json()) as { answers: unknown[]; nextSince: string };
    expect(none.answers).toEqual([]);
    expect(none.nextSince).toBe(page.nextSince);

    // limit + hasMore.
    const one = (await (
      await send(app(), "GET", `/focus-sessions/${sessionId}/answers?limit=1`)
    ).json()) as { answers: Array<{ id: string }>; hasMore: boolean };
    expect(one.answers.map((a) => a.id)).toEqual([rid]);
    expect(one.hasMore).toBe(true);

    // Owner floor: another person sees nothing — 404, not an empty page.
    expect(
      (
        await send(
          app({ userId: OTHER }),
          "GET",
          `/focus-sessions/${sessionId}/answers`
        )
      ).status
    ).toBe(404);
    // A garbage cursor is a 400, never "from the beginning".
    expect(
      (
        await send(
          app(),
          "GET",
          `/focus-sessions/${sessionId}/answers?since=yesterday`
        )
      ).status
    ).toBe(400);
  });

  it("GET /answers/wait with NO since returns only UNREAD answers: a second wait never gets the first answer back", async () => {
    const { sessionId, channelId } = await seed();
    await hubQuestion(channelId, IS_AGENT);
    const rid = await hubReply(channelId, "EU");
    // A slotless room question answered BEFORE the wait: not unread (no cursor).
    const res2 = await send(
      app({ agentUserId: IS_AGENT }),
      "POST",
      `/threads/${channelId}/messages`,
      {
        role: "assistant",
        content: "Ship today?",
        userId: OWNER,
        kind: "question",
      }
    );
    expect(res2.status).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 5));
    await hubReply(channelId, "yes");

    type WaitPage = { status: string; answers?: Array<{ id: string }> };
    const wait = async () =>
      (await (
        await send(
          app({ agentUserId: IS_AGENT }),
          "GET",
          `/focus-sessions/${sessionId}/answers/wait?timeoutSeconds=1`
        )
      ).json()) as WaitPage;

    // First wait: the slot answer, not yet picked up — and the agent's read stamps it.
    const first = await wait();
    expect(first.status).toBe("answered");
    expect(first.answers!.map((a) => a.id)).toEqual([rid]);

    // Second wait: nothing unread — the first answer is NOT returned as new.
    const second = await wait();
    expect(second.status).toBe("timeout");
  });
});
