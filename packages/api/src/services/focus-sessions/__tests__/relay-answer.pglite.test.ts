/**
 * THE RELAY DOOR, driven through the REAL Hub doors and read
 * back out of PGlite.
 *
 *   - an agent relays the person's chat words to the EXACT question it asked
 *     (`POST /focus-sessions/:id/answers/relay`): a ROUTINE ask is answered,
 *     stamped `via: 'relayed'` + `relayedBy` + `quote` on the slot AND the
 *     room question, its decision PROPOSED by the relaying agent with the
 *     relay recorded (never filed as the person: founder, 4 Dec 2026), nobody
 *     woken;
 *   - a COMMITMENT is not answered: `pendingRelay` on the slot and the
 *     question, the slot still owed (and its needs-you row carries the relay),
 *     no event, no decision, no wake;
 *   - the person's Confirm (`/outputs/answer` `confirmRelayed`) records the
 *     relay as THEIR tap (`via: 'tap'` + `confirmedAt`, relay kept);
 *   - "Not what I said" (`rejectRelayed`) drops a pending relay, or undoes an
 *     unconfirmed routine relay (archived, re-asked), on a slot or a slotless
 *     question, and emits ONE `focus_session.relay_corrected.completed`;
 *   - withdraw closes the agent's own question and hands its slot back;
 *   - who may relay: the asker, or any agent of the owner relaying the
 *     person's ANSWER to a question it names exactly (A8: its id or
 *     `Q-<id8>`); a withdraw stays the asker's; only an agent key, only an
 *     exact address, only inside the key's grant (MCP too); and
 *     `/outputs/unblock` refuses an agent key;
 *   - only an OPEN question: never over the person's tap, never a slot
 *     nobody asked them; a withdraw never takes back a step only the person
 *     may take, and always leaves its note on the record;
 *   - the pod forces the tap for a session stopped at its gate and for a
 *     slot about a pending human-only status move, and pushes for it;
 *   - "Not what I said" re-opens the decision the relay answered, and never
 *     re-asks an ended session.
 *
 * Stubbed, and why — the same seams as `answer-loop.pglite.test.ts`: transport
 * (Expo, sockets), channel visibility (its own suite), the event history row +
 * reactor hop (CAPTURED), `triggerAutoRespond` (CAPTURED: "nobody woken" is
 * asserted on it), and the decision entity door (CAPTURED: the decision's
 * fields are what is under test, its writes have their own suites).
 */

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
  decisions: [] as Array<Record<string, unknown>>,
  decisionUpdates: [] as Array<{
    id: string;
    properties: Record<string, unknown>;
    deleteProperties?: string[];
  }>,
  /**
   * Decisions a relay PROPOSED through the removed 4 Dec path
   * (`proposeRelayedDecision`): kept captured so a relay that proposes again
   * is seen (S10: an answer never asks twice).
   */
  proposals: [] as Array<Record<string, unknown>>,
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
}));

vi.mock("../needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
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
        links: actual.links as never,
        tools: actual.tools as never,
        playbookRuns: actual.playbookRuns as never,
        // What an ask cites (`lookedAt`) is floored through scopedDb's
        // relational read of the cited table.
        entities: actual.entities as never,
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
    ...captureOwedFacts(
      actual,
      (f) => {
        h.effects.push(f);
        h.events.push({ type: f.type, data: f.data });
      },
      { failType: () => h.failOwe }
    ),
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
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async (
    _userId: string,
    type: string,
    data: Record<string, unknown>
  ) => {
    h.events.push({ type, data });
    return "evt";
  },
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.triggers.push(p);
    return true;
  },
}));
vi.mock("../../decisions/decision-entity-door.js", () => ({
  createDecisionEntity: async (
    _scope: unknown,
    input: Record<string, unknown>
  ) => {
    h.decisions.push(input);
    return "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  },
  updateDecisionEntity: async (
    _scope: unknown,
    id: string,
    properties: Record<string, unknown>,
    deleteProperties?: string[]
  ) => {
    h.decisionUpdates.push({ id, properties, deleteProperties });
  },
  proposeRelayedDecision: async (
    _scope: unknown,
    relayedBy: string,
    write: Record<string, unknown>
  ) => {
    h.proposals.push({ relayedBy, ...write });
    return "pppppppp-pppp-4ppp-8ppp-pppppppppppp";
  },
}));

// The whole words of a long relay (ticket 2771d2bc): the document writer is
// CAPTURED (object storage is its own suite's); its id is what the answer names.
const docs = vi.hoisted(() => ({
  written: [] as Array<Record<string, unknown>>,
}));
vi.mock("../../proposals/materialize-approved-document.js", () => ({
  materializeApprovedDocument: async (input: Record<string, unknown>) => {
    docs.written.push(input);
    return { id: input.documentId as string };
  },
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { allSchemaTables } from "../../../__tests__/pglite-ddl.js";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { grantOfScope, runWithGrant } from "@synap/database";
import {
  FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE,
  FOCUS_SESSION_RELAY_CORRECTED_EVENT_TYPE,
  FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE,
} from "../lifecycle-events.js";
import { projectOwedSlots } from "../owed-outputs.js";
import {
  relaySessionAnswer,
  RelaySessionAnswerInputSchema,
} from "../session-answer.js";
import { RELAY_SURFACE_MAX_CHARS } from "@synap-core/types/ask";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import { registerThreadsRoutes } from "../../../routers/hub-protocol/rest/threads.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const AGENT = "44444444-4444-4444-8444-444444444444";
const OTHER_AGENT = "22222222-2222-4222-8222-222222222222";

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

const LABEL = "Stripe account";
const WHY = "Which Stripe account bills EU customers?";
const CHOOSE = {
  mode: "choose",
  options: [
    { label: "EU account", value: "eu", recommended: true },
    { label: "US account", value: "us" },
  ],
};
const DEPLOY = {
  mode: "confirm",
  prompt: "Deploy to prod?",
  stakes: "commitment",
};
const EU = { type: "chip", chip: { label: "EU account", value: "eu" } };

async function seed(
  opts: { workspaceId?: string; outputs?: unknown[] } = {}
): Promise<{ sessionId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at) values ($1, $2, 'group', 'Billing', now(), now())`,
    [channelId, OWNER]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, created_at) values ($1, $2, $3, 'human', now())`,
    [randomUUID(), channelId, OWNER]
  );
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, channel_id, workspace_id, created_at, updated_at, started_at)
     values ($1, $2, 'Billing', 'Billing', 'active', $3::jsonb, $4, '{}'::jsonb, '[]'::jsonb, $5, $6, now(), now(), now())`,
    [
      sessionId,
      OWNER,
      JSON.stringify(
        opts.outputs ?? [
          {
            kind: "document",
            label: LABEL,
            unblocks: "The billing switch-over",
          },
        ]
      ),
      [AGENT],
      channelId,
      opts.workspaceId ?? null,
    ]
  );
  return { sessionId, channelId };
}

type Slot = Record<string, unknown> & {
  label: string;
  answer?: Record<string, unknown>;
  pendingRelay?: Record<string, unknown>;
};
const slot = async (sessionId: string): Promise<Slot> =>
  (
    await q<{ expected_outputs: Slot[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.expected_outputs.find((s) => s.label === LABEL)!;
const roomPost = async (messageId: string) =>
  (
    (
      await q<{ metadata: { roomPost?: Record<string, unknown> } | null }>(
        `select metadata from messages where id = $1`,
        [messageId]
      )
    ).rows[0]!.metadata ?? {}
  ).roomPost ?? {};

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
const send = (a: ReturnType<typeof app>, path: string, body: unknown) =>
  a.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** The agent's question, through the Hub door; with an ask it is filed ON the slot. */
async function ask(
  channelId: string,
  extra: Record<string, unknown> = {},
  agent = AGENT
): Promise<string> {
  const res = await send(
    app({ agentUserId: agent }),
    `/threads/${channelId}/messages`,
    {
      role: "assistant",
      content: WHY,
      userId: OWNER,
      kind: "question",
      ...extra,
    }
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { messageId: string }).messageId;
}
/**
 * A slotless question stored BEFORE every question became an ask (D2): no door
 * writes one now, and the open ones keep their path until they are answered.
 */
async function legacyQuestion(
  channelId: string,
  content: string,
  agent: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into messages (id, channel_id, user_id, role, content, author_type, routed_teammate_id, routed_source, hash, metadata, timestamp)
     values ($1, $2, $3, 'assistant', $4, 'ai_agent', $5, 'direct', 'h', '{"roomPost":{"kind":"question"}}'::jsonb, now())`,
    [id, channelId, OWNER, content, agent]
  );
  return id;
}

const relay = (
  sessionId: string,
  body: Record<string, unknown>,
  agent = AGENT
) =>
  send(
    app({ agentUserId: agent }),
    `/focus-sessions/${sessionId}/answers/relay`,
    body
  );
const personAnswer = (sessionId: string, body: Record<string, unknown>) =>
  send(app(), `/focus-sessions/${sessionId}/outputs/answer`, body);

const answered = () =>
  h.events.filter((e) => e.type === FOCUS_SESSION_SLOT_ANSWERED_EVENT_TYPE);
const corrected = () =>
  h.events.filter((e) => e.type === FOCUS_SESSION_RELAY_CORRECTED_EVENT_TYPE);

describe("the relay door", () => {
  beforeAll(async () => {
    // Every schema table: the relay door now reads proposals and raises a
    // notification, and a hand-picked list rots the day it reads one more.
    for (const t of allSchemaTables()) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // The derived DDL carries no column defaults; the real table defaults
    // `status` to 'unread' (0000 baseline) — the dedupe reads OPEN rows only.
    await h.client!.exec(
      `alter table notifications alter column status set default 'unread'`
    );
    await q(
      `insert into users (id, email, name, timezone, user_type, agent_type) values
        ($1, 'a@example.test', 'Antoine', 'UTC', 'human', null),
        ($2, 'c@example.test', 'Claude Code', 'UTC', 'agent', 'claude-code'),
        ($3, 'r@example.test', 'Researcher', 'UTC', 'agent', 'researcher')`,
      [OWNER, AGENT, OTHER_AGENT]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'owner')`,
      [randomUUID(), OWNER]
    );
    // An external agent: it holds its own door key (never woken by the pod).
    await q(
      `insert into api_keys (id, user_id, key_type, linked_user_id) values ($1, $2, 'hub_inbound', $3)`,
      [randomUUID(), AGENT, OWNER]
    );
  }, 120_000);
  afterAll(async () => h.client?.close());
  beforeEach(() => {
    h.failOwe = null;
    h.events.length = 0;
    h.effects.length = 0;
    h.triggers.length = 0;
    h.decisions.length = 0;
    h.decisionUpdates.length = 0;
    h.proposals.length = 0;
  });

  it("ROUTINE: answers the slot and its question, marked relayed; FILES the decision as the person (an answer never asks twice); wakes nobody", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const res = await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: "the EU one obviously",
      value: EU,
      relaySurface: "claude-code",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      status: "relayed",
      stakes: "routine",
      questionId: qid,
      expectedLabel: LABEL,
      // The person's words decided it: filed, never a proposal to approve again.
      decision: {
        status: "filed",
        decisionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      },
    });

    const s = await slot(sessionId);
    expect(s.owner).toBeUndefined(); // handed back to the agent
    expect(s.answer).toMatchObject({
      answeredBy: OWNER,
      messageId: qid,
      value: EU,
      via: "relayed",
      relayedBy: AGENT,
      relaySurface: "claude-code",
      quote: "the EU one obviously",
    });
    expect(s.answer!.confirmedAt).toBeUndefined();
    expect((await roomPost(qid)).answer).toMatchObject({
      via: "relayed",
      relayedBy: AGENT,
      quote: "the EU one obviously",
    });
    expect(answered()).toHaveLength(1);
    expect(answered()[0]!.data).toMatchObject({
      via: "relayed",
      relayedBy: AGENT,
    });
    // An answer never asks twice (plan aad5dabc S10, finding 9281f15f): the
    // person's own words, relayed verbatim at routine stakes, file the
    // decision as theirs, ACCEPTED, with the relay on the record. No proposal.
    expect(h.proposals).toHaveLength(0);
    expect(h.decisions).toHaveLength(1);
    expect(h.decisions[0]).toMatchObject({
      properties: {
        decisionStatus: "accepted",
        chosenOption: "eu",
        answeredVia: "relayed",
        relayedBy: AGENT,
        relayQuote: "the EU one obviously",
      },
    });
    // The decision exists, so "Not what I said" can re-open it.
    expect((await slot(sessionId)).decisionId).toBe(
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    );
    expect(h.triggers).toHaveLength(0);
  });

  it("LONG words are kept whole as a document the answer names; the answer holds their start (ticket 2771d2bc)", async () => {
    docs.written.length = 0;
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const words = `the EU one. ${"Because the film needs room to breathe. ".repeat(110)}`;
    expect(words.length).toBeGreaterThan(4000);
    const res = await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: words,
      value: EU,
    });
    expect(res.status).toBe(200);
    expect(docs.written).toHaveLength(1);
    expect(docs.written[0]).toMatchObject({
      content: words.trim(),
      userId: OWNER,
    });
    const s = await slot(sessionId);
    expect(s.answer!.quoteDocumentId).toBe(docs.written[0]!.documentId);
    const kept = String(s.answer!.quote);
    expect(kept.length).toBeLessThanOrEqual(2000);
    expect(kept.startsWith("the EU one.")).toBe(true);

    // Short words write no document.
    const short = await seed();
    const q2 = await ask(short.channelId, { slotLabel: LABEL, ask: CHOOSE });
    await relay(short.sessionId, {
      disposition: "answered",
      messageId: q2,
      quote: "the EU one",
      value: EU,
    });
    expect(docs.written).toHaveLength(1);
    expect(
      (await slot(short.sessionId)).answer!.quoteDocumentId
    ).toBeUndefined();
  });

  it("COMMITMENT: never answers, never unblocks, never files, never wakes — it waits for the tap, and the needs-you row carries it", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: DEPLOY });
    const res = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "yes ship it",
      value: { type: "confirm", confirmed: true },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "awaiting_tap",
      stakes: "commitment",
      questionId: qid,
    });
    const s = await slot(sessionId);
    expect(s.owner).toBe("human");
    expect(s.answer).toBeUndefined();
    expect(s.pendingRelay).toMatchObject({
      relayedBy: AGENT,
      quote: "yes ship it",
      value: { type: "confirm", confirmed: true },
    });
    const post = await roomPost(qid);
    expect(post.answer).toBeUndefined();
    expect(post.pendingRelay).toMatchObject({ relayedBy: AGENT });
    expect(answered()).toHaveLength(0);
    expect(h.decisions).toHaveLength(0);
    expect(h.triggers).toHaveLength(0);
    // The owed row a tray renders: the one-tap Confirm rides on it.
    const [row] = projectOwedSlots({
      id: sessionId,
      goal: "Billing",
      status: "active",
      workspaceId: null,
      projectId: null,
      expectedOutputs: [s],
    });
    expect(row!.pendingRelay).toMatchObject({ relayedBy: AGENT });

    // A second relay over it is refused: the tap is still owed.
    const again = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "yes",
      value: { type: "confirm", confirmed: true },
    });
    expect(again.status).toBe(409);
  });

  it("CONFIRM: the person's tap records the relay as theirs — via tap + confirmedAt, the relay kept", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: DEPLOY });
    await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: "yes ship it",
      value: { type: "confirm", confirmed: true },
    });
    const res = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      confirmRelayed: true,
    });
    expect(res.status).toBe(200);
    const s = await slot(sessionId);
    expect(s.pendingRelay).toBeUndefined();
    expect(s.owner).toBeUndefined();
    expect(s.answer).toMatchObject({
      answeredBy: OWNER,
      value: { type: "confirm", confirmed: true },
      via: "tap",
      relayedBy: AGENT,
      quote: "yes ship it",
    });
    expect(typeof s.answer!.confirmedAt).toBe("string");
    const post = await roomPost(qid);
    expect(post.pendingRelay).toBeUndefined();
    expect(post.answer).toMatchObject({ via: "tap", relayedBy: AGENT });
    expect(answered()).toHaveLength(1);
    expect(h.decisions[0]!.properties).toMatchObject({
      answeredVia: "tap",
      relayedBy: AGENT,
    });

    // Nothing pending any more: a second Confirm is refused, said.
    const twice = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      confirmRelayed: true,
    });
    expect(twice.status).toBe(400);
  });

  it("CONFIRM of a free-text commitment: the relayed words are the answer the tap records", async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, {
      slotLabel: LABEL,
      ask: { ...CHOOSE, allowOther: true, stakes: "commitment" },
    });
    const words = "the Irish entity, not either of those";
    const res = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: words,
      value: { type: "text" },
    });
    expect(await res.json()).toMatchObject({ status: "awaiting_tap" });
    const confirmed = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      confirmRelayed: true,
    });
    expect(confirmed.status).toBe(200);
    const s = await slot(sessionId);
    expect(s.pendingRelay).toBeUndefined();
    expect(s.answer).toMatchObject({
      text: words,
      value: { type: "text" },
      via: "tap",
      quote: words,
    });
  });

  it("the relay surface is stored within its wire bound, whatever a caller sends", async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const result = await relaySessionAnswer({
      sessionId,
      userId: OWNER,
      agentUserId: AGENT,
      disposition: "answered",
      slotLabel: LABEL,
      quote: "EU",
      value: EU as never,
      relaySurface: ` ${"x".repeat(RELAY_SURFACE_MAX_CHARS * 3)} `,
    });
    expect(result.status).toBe("relayed");
    const s = await slot(sessionId);
    expect(s.answer!.relaySurface).toBe("x".repeat(RELAY_SURFACE_MAX_CHARS));
  });

  it("NOT WHAT I SAID on a pending relay: dropped from slot and question, the slot still owed, ONE correction event", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: DEPLOY });
    await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: "yes",
      value: { type: "confirm", confirmed: true },
    });
    const res = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      rejectRelayed: true,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "corrected",
      dropped: "pending",
      relayedBy: AGENT,
    });
    const s = await slot(sessionId);
    expect(s.pendingRelay).toBeUndefined();
    expect(s.owner).toBe("human");
    expect((await roomPost(qid)).pendingRelay).toBeUndefined();
    expect(corrected()).toHaveLength(1);
    expect(corrected()[0]!.data).toMatchObject({
      relayedBy: AGENT,
      dropped: "pending",
    });
  });

  it("NOT WHAT I SAID on a routine relay: archived, the slot re-asked to the person, the question open again", async () => {
    const { sessionId, channelId } = await seed();
    // Filed with its own question, on the slot and in the room.
    const posed = { ...CHOOSE, prompt: "Which account bills the EU?" };
    await q(
      `update focus_sessions set expected_outputs = jsonb_set(expected_outputs, '{0,ask}', $2::jsonb) where id = $1`,
      [sessionId, JSON.stringify(posed)]
    );
    const qid = await ask(channelId, { slotLabel: LABEL, ask: posed });
    await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: "the EU one",
      value: EU,
    });
    const res = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      rejectRelayed: true,
    });
    expect(res.status).toBe(200);
    const s = await slot(sessionId);
    expect(s.answer).toBeUndefined();
    expect(s.owner).toBe("human");
    // Asked again as it was asked: the question and its options.
    expect(s.ask).toMatchObject(posed);
    expect(s.answerHistory).toEqual([
      expect.objectContaining({ via: "relayed", relayedBy: AGENT }),
    ]);
    expect((await roomPost(qid)).answer).toBeUndefined();
    expect(corrected()).toHaveLength(1);

    // A TAP is never undone this way.
    await personAnswer(sessionId, { expectedLabel: LABEL, value: EU });
    const tap = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      rejectRelayed: true,
    });
    expect(tap.status).toBe(400);
    expect((await slot(sessionId)).answer).toMatchObject({ value: EU });
  });

  it("SLOTLESS question: always routine; corrected by questionId", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await legacyQuestion(channelId, WHY, AGENT);
    const res = await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: "Tuesday works",
    });
    expect(await res.json()).toMatchObject({
      status: "relayed",
      stakes: "routine",
    });
    expect((await roomPost(qid)).answer).toMatchObject({
      text: "Tuesday works",
      answeredBy: OWNER,
      via: "relayed",
      relayedBy: AGENT,
    });
    const fix = await personAnswer(sessionId, {
      questionId: qid,
      rejectRelayed: true,
    });
    expect(fix.status).toBe(200);
    expect((await roomPost(qid)).answer).toBeUndefined();
    expect(corrected()).toHaveLength(1);
  });

  it("WITHDRAW: closes the agent's own question with its note, hands the slot back — never retires it", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, {
      slotLabel: LABEL,
      ask: {
        mode: "provide",
        provide: { kind: "connection", service: "stripe" },
      },
    });
    const res = await relay(sessionId, {
      disposition: "withdrawn",
      messageId: qid,
      note: "found the key in the vault",
    });
    expect(await res.json()).toMatchObject({
      status: "withdrawn",
      questionId: qid,
      handedBack: true,
    });
    expect((await roomPost(qid)).closed).toMatchObject({
      reason: "withdrawn",
      by: AGENT,
      note: "found the key in the vault",
    });
    const s = await slot(sessionId);
    expect(s.owner).toBeUndefined();
    expect(s.retiredAt).toBeUndefined();
    expect(s.status).toBeUndefined();
  });

  it("WITHDRAW owes its event in its own transaction: a failed owe closes nothing and hands nothing back (W-a)", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    h.failOwe = FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE;
    const res = await relay(sessionId, {
      disposition: "withdrawn",
      messageId: qid,
      note: "found it myself",
    });
    expect(res.status).not.toBe(200);
    // Rolled back with the owe: the question is open, the slot the person's.
    expect((await roomPost(qid)).closed).toBeUndefined();
    expect((await slot(sessionId)).owner).toBe("human");
    expect(
      h.events.filter(
        (e) => e.type === FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE
      )
    ).toEqual([]);
  });

  it("NOT WHAT I SAID owes its correction in its own transaction: a failed owe leaves the relay as it was (W-a)", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: DEPLOY });
    await relay(sessionId, {
      disposition: "answered",
      messageId: qid,
      quote: "yes",
      value: { type: "confirm", confirmed: true },
    });
    expect((await slot(sessionId)).pendingRelay).toBeDefined();
    h.failOwe = FOCUS_SESSION_RELAY_CORRECTED_EVENT_TYPE;
    const res = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      rejectRelayed: true,
    });
    expect(res.status).not.toBe(200);
    // The slot's half and the room's half both stand: nothing was corrected.
    expect((await slot(sessionId)).pendingRelay).toBeDefined();
    expect((await roomPost(qid)).pendingRelay).toBeDefined();
    expect(corrected()).toEqual([]);
  });

  it("WHO and WHICH: an exact address, a withdraw by the asker only, an agent key only; quote and note required", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const base = { disposition: "answered", quote: "EU", value: EU };
    // No address: never "the newest open question".
    expect((await relay(sessionId, base)).status).toBe(400);
    // Another agent's question: it may not take it back (A8 lets it relay
    // the person's answer, never withdraw).
    expect(
      (
        await relay(
          sessionId,
          { disposition: "withdrawn", messageId: qid, note: "not needed" },
          OTHER_AGENT
        )
      ).status
    ).toBe(403);
    // A short id that names no question of this room.
    expect(
      (await relay(sessionId, { ...base, messageId: "Q-00000000" })).status
    ).toBe(404);
    // A person's key cannot relay.
    expect(
      (
        await send(app(), `/focus-sessions/${sessionId}/answers/relay`, {
          ...base,
          messageId: qid,
        })
      ).status
    ).toBe(403);
    // Words required, verbatim; a withdraw needs its reason.
    expect(
      (
        await relay(sessionId, {
          disposition: "answered",
          messageId: qid,
          value: EU,
        })
      ).status
    ).toBe(400);
    expect(
      (await relay(sessionId, { disposition: "withdrawn", messageId: qid }))
        .status
    ).toBe(400);
    // Nothing moved.
    const s = await slot(sessionId);
    expect(s.owner).toBe("human");
    expect(s.answer).toBeUndefined();
  });

  it("an AGENT key can never write a tap: the answer door refuses it, Confirm included", async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, { slotLabel: LABEL, ask: DEPLOY });
    await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "yes",
      value: { type: "confirm", confirmed: true },
    });
    const res = await send(
      app({ agentUserId: AGENT }),
      `/focus-sessions/${sessionId}/outputs/answer`,
      { expectedLabel: LABEL, confirmRelayed: true }
    );
    expect(res.status).toBe(403);
    expect((await slot(sessionId)).answer).toBeUndefined();
  });

  it('/outputs/unblock refuses an agent key; the person\'s "Not mine" still works', async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const asAgent = await send(
      app({ agentUserId: AGENT }),
      `/focus-sessions/${sessionId}/outputs/unblock`,
      { expectedLabel: LABEL }
    );
    expect(asAgent.status).toBe(403);
    expect((await slot(sessionId)).owner).toBe("human");
    const asPerson = await send(
      app(),
      `/focus-sessions/${sessionId}/outputs/unblock`,
      { expectedLabel: LABEL }
    );
    expect(asPerson.status).toBe(200);
    expect((await slot(sessionId)).owner).toBeUndefined();
  });

  // ── Only an OPEN question, only inside the grant ───────────────────────────

  it("a relay never overwrites the person's tap, and never answers a slot nobody asked them", async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    // The person taps "EU" in Synap…
    expect(
      (await personAnswer(sessionId, { expectedLabel: LABEL, value: EU }))
        .status
    ).toBe(200);
    const decided = h.decisions.length;
    // …and the agent then relays the chat's "US" onto the same slot.
    const over = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "the US one",
      value: { type: "chip", chip: { label: "US account", value: "us" } },
    });
    expect(over.status).toBe(409);
    const s = await slot(sessionId);
    expect(s.answer).toMatchObject({ value: EU });
    expect(s.answer!.via).toBeUndefined();
    expect(h.decisions).toHaveLength(decided);

    // A slot that was never the person's: nothing to relay onto.
    const fresh = await seed();
    const homework = await relay(fresh.sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "looks done to me",
    });
    expect(homework.status).toBe(409);
    expect((await slot(fresh.sessionId)).answer).toBeUndefined();
  });

  // A slot filed by an agent that is NOT on the session's roster (filed
  // through `update_session`, so `askedBy` names it, and no room question).
  // The 2 Nov 14:13Z case: the person tapped the card, then the asker relayed
  // the same answer from the chat and was told "not yours" — the hand-back of
  // the tap drops `askedBy`, so the identity check fell to the roster.
  const askedOffRoster = () =>
    seed({
      outputs: [
        {
          kind: "decision",
          label: LABEL,
          owner: "human",
          blockedReason: "decision",
          owedSince: "2026-11-02T14:00:00.000Z",
          ask: CHOOSE,
          askedBy: OTHER_AGENT,
        },
      ],
    });

  it("the agent that asked a slot relays it, on the session's roster or not; another agent may not withdraw it", async () => {
    const { sessionId } = await askedOffRoster();
    const body = {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "the EU one",
      value: EU,
    };
    // AGENT is on the roster but did not ask this slot: no withdraw.
    const notAsker = await relay(
      sessionId,
      { disposition: "withdrawn", slotLabel: LABEL, note: "not needed" },
      AGENT
    );
    expect(notAsker.status).toBe(403);
    expect((await slot(sessionId)).answer).toBeUndefined();
    // The asker is not on the roster, and relays it.
    const res = await relay(sessionId, body, OTHER_AGENT);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "relayed" });
    expect((await slot(sessionId)).answer).toMatchObject({
      via: "relayed",
      relayedBy: OTHER_AGENT,
    });
  });

  it("A8: ANOTHER agent of the owner relays the person's verbatim answer, naming the question by Q-<id8>; a commitment still waits for the tap", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const res = await relay(
      sessionId,
      {
        disposition: "answered",
        messageId: `Q-${qid.slice(0, 8)}`,
        quote: "EU, as I told you",
        value: EU,
      },
      OTHER_AGENT
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "relayed",
      stakes: "routine",
      questionId: qid,
    });
    expect((await slot(sessionId)).answer).toMatchObject({
      answeredBy: OWNER,
      via: "relayed",
      relayedBy: OTHER_AGENT,
      quote: "EU, as I told you",
    });
    expect((await roomPost(qid)).answer).toMatchObject({
      relayedBy: OTHER_AGENT,
    });

    // A commitment another agent relays is never answered: the tap decides.
    const deploy = await seed();
    const dq = await ask(deploy.channelId, { slotLabel: LABEL, ask: DEPLOY });
    const held = await relay(
      deploy.sessionId,
      {
        disposition: "answered",
        messageId: dq,
        quote: "yes ship it",
        value: { type: "confirm", confirmed: true },
      },
      OTHER_AGENT
    );
    expect(held.status).toBe(200);
    expect(await held.json()).toMatchObject({
      status: "awaiting_tap",
      stakes: "commitment",
    });
    const s = await slot(deploy.sessionId);
    expect(s.owner).toBe("human");
    expect(s.answer).toBeUndefined();
    expect(s.pendingRelay).toMatchObject({ relayedBy: OTHER_AGENT });
  });

  it("a relay after the person's tap is told the slot is no longer open, never that it is not the asker's", async () => {
    const { sessionId } = await askedOffRoster();
    expect(
      (await personAnswer(sessionId, { expectedLabel: LABEL, value: EU }))
        .status
    ).toBe(200);
    // The tap handed the slot back: who asked it is gone with the ask.
    expect((await slot(sessionId)).askedBy).toBeUndefined();
    const late = await relay(
      sessionId,
      {
        disposition: "answered",
        slotLabel: LABEL,
        quote: "it says everything updated, and agree",
      },
      OTHER_AGENT
    );
    expect(late.status).toBe(409);
    // It names the real state: the person's answer, and when they gave it.
    const tapped = (await slot(sessionId)).answer!.answeredAt as string;
    expect(((await late.json()) as { error: string }).error).toBe(
      `That question is no longer open: the person already answered it at ${tapped}, and a relay never overwrites their answer. Read it with synap_get_session.`
    );
    // Withdrawing it is no longer possible either, for the same reason.
    const withdraw = await relay(
      sessionId,
      { disposition: "withdrawn", slotLabel: LABEL, note: "settled" },
      OTHER_AGENT
    );
    expect(withdraw.status).toBe(409);
    const s = await slot(sessionId);
    expect(s.answer).toMatchObject({ value: EU });
    expect(s.answer!.via).toBeUndefined();
  });

  it("the MCP door is bounded by the key's grant, like the Hub door", async () => {
    const SPACE_A = randomUUID();
    const SPACE_B = randomUUID();
    const { sessionHandlers } =
      await import("../../../routers/mcp/handlers/session.js");
    const mcpRelay = async (sessionId: string, qid: string) => {
      const res = await runWithGrant(
        grantOfScope({ permissions: ["*"], workspaceIds: [SPACE_A] }),
        () =>
          sessionHandlers.synap_relay_answer!({
            toolName: "synap_relay_answer",
            args: {
              sessionId,
              disposition: "answered",
              messageId: qid,
              quote: "the EU one",
              value: EU,
            },
            userId: OWNER,
            agentUserId: AGENT,
            apiKeyScopes: ["mcp.read", "mcp.write"],
          } as never)
      );
      return JSON.parse(
        (res.content as Array<{ text: string }>)[0]!.text
      ) as Record<string, unknown>;
    };
    // A session in a space the key does not reach: refused, nothing moved.
    const outside = await seed({ workspaceId: SPACE_B });
    const qOut = await ask(outside.channelId, {
      slotLabel: LABEL,
      ask: CHOOSE,
    });
    const refused = await mcpRelay(outside.sessionId, qOut);
    expect(refused.error).toBeTruthy();
    expect(refused.status).toBeUndefined();
    expect((await slot(outside.sessionId)).answer).toBeUndefined();
    // Inside its space the same call relays (the refusal is the grant's).
    const inside = await seed({ workspaceId: SPACE_A });
    const qIn = await ask(inside.channelId, { slotLabel: LABEL, ask: CHOOSE });
    expect(await mcpRelay(inside.sessionId, qIn)).toMatchObject({
      status: "relayed",
    });
  });

  it("the MCP door reads the relay through the one schema, and advertises every field of it", async () => {
    const { sessionHandlers } =
      await import("../../../routers/mcp/handlers/session.js");
    const { tools } = await import("../../../routers/mcp/tools/index.js");
    const def = (await tools.list()).find(
      (t) => t.name === "synap_relay_answer"
    )!;
    const advertised = Object.keys(
      (def.inputSchema as { properties: Record<string, unknown> }).properties
    );
    expect(advertised.sort()).toEqual(
      ["sessionId", ...Object.keys(RelaySessionAnswerInputSchema.shape)].sort()
    );

    // A field past its bound is refused at the door, as the Hub door refuses it.
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const res = await sessionHandlers.synap_relay_answer!({
      toolName: "synap_relay_answer",
      args: {
        sessionId,
        disposition: "answered",
        messageId: qid,
        quote: "the EU one",
        value: EU,
        relaySurface: "x".repeat(RELAY_SURFACE_MAX_CHARS + 1),
      },
      userId: OWNER,
      agentUserId: AGENT,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    } as never);
    const body = JSON.parse(
      (res.content as Array<{ text: string }>)[0]!.text
    ) as Record<string, unknown>;
    expect(body.error).toMatch(/^relaySurface:/);
    expect((await slot(sessionId)).answer).toBeUndefined();
  });

  // ── Withdraw ───────────────────────────────────────────────────────────────

  it("WITHDRAW never takes back a step only the person may take", async () => {
    const { sessionId, channelId } = await seed();
    const qid = await ask(channelId, { slotLabel: LABEL, ask: DEPLOY });
    const res = await relay(sessionId, {
      disposition: "withdrawn",
      messageId: qid,
      note: "no longer needed",
    });
    expect(res.status).toBe(409);
    expect((await slot(sessionId)).owner).toBe("human");
    expect((await roomPost(qid)).closed).toBeUndefined();
    expect(
      h.events.filter(
        (e) => e.type === FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE
      )
    ).toHaveLength(0);
  });

  it("WITHDRAW by slot, with no room question, keeps its note on the record", async () => {
    // The fact carries the session's space, as every slot fact does (a fact
    // with none never reaches the automation matcher).
    const space = randomUUID();
    const { sessionId } = await seed({
      workspaceId: space,
      outputs: [
        {
          kind: "document",
          label: LABEL,
          owner: "human",
          blockedReason: "decision",
          owedSince: "2026-10-26T09:00:00.000Z",
          ask: CHOOSE,
          askedBy: AGENT,
        },
      ],
    });
    const res = await relay(sessionId, {
      disposition: "withdrawn",
      slotLabel: LABEL,
      note: "the invoice settled it",
    });
    expect(await res.json()).toMatchObject({
      status: "withdrawn",
      questionId: null,
      handedBack: true,
    });
    const withdrawn = h.events.filter(
      (e) => e.type === FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE
    );
    expect(withdrawn).toHaveLength(1);
    expect(
      h.effects.find(
        (e) => e.type === FOCUS_SESSION_QUESTION_WITHDRAWN_EVENT_TYPE
      )?.workspaceId
    ).toBe(space);
    expect(withdrawn[0]!.data).toMatchObject({
      sessionId,
      expectedLabel: LABEL,
      withdrawnBy: AGENT,
      note: "the invoice settled it",
      handedBack: true,
    });
  });

  // ── Two live slots, one label: the door acts on the one its KEY names ──────

  describe("the second of two live namesakes, addressed by its key", () => {
    const twin = (key: string, ask: Record<string, unknown>) => ({
      kind: "document",
      label: LABEL,
      key,
      owner: "human",
      blockedReason: "decision",
      owedSince: "2026-10-26T09:00:00.000Z",
      ask,
      askedBy: AGENT,
    });
    const seedTwins = async (ask: Record<string, unknown>) =>
      (await seed({ outputs: [twin("first", ask), twin("second", ask)] }))
        .sessionId;
    const twins = async (sessionId: string): Promise<[Slot, Slot]> =>
      (
        await q<{ expected_outputs: [Slot, Slot] }>(
          `select expected_outputs from focus_sessions where id = $1`,
          [sessionId]
        )
      ).rows[0]!.expected_outputs;
    /** The first namesake is exactly as it was: still owed, unanswered. */
    const untouched = (s: Slot, ask: Record<string, unknown>) =>
      expect(s).toEqual(twin("first", ask));

    it("ANSWER: the answer and the hand-back land on it", async () => {
      const id = await seedTwins(CHOOSE);
      const res = await personAnswer(id, {
        expectedLabel: "second",
        value: EU,
      });
      expect(res.status).toBe(200);
      const [a, b] = await twins(id);
      untouched(a, CHOOSE);
      expect(b.owner).toBeUndefined();
      expect(b.answer).toMatchObject({ value: EU });
    });

    it("NOT MINE: it is handed back", async () => {
      const id = await seedTwins(CHOOSE);
      const res = await send(app(), `/focus-sessions/${id}/outputs/unblock`, {
        expectedLabel: "second",
      });
      expect(res.status).toBe(200);
      const [a, b] = await twins(id);
      untouched(a, CHOOSE);
      expect(b.owner).toBeUndefined();
    });

    it("WITHDRAW: it is handed back", async () => {
      const id = await seedTwins(CHOOSE);
      const res = await relay(id, {
        disposition: "withdrawn",
        slotLabel: "second",
        note: "the invoice settled it",
      });
      expect(await res.json()).toMatchObject({ handedBack: true });
      const [a, b] = await twins(id);
      untouched(a, CHOOSE);
      expect(b.owner).toBeUndefined();
    });

    it("RELAY, then NOT WHAT I SAID: answered, then re-asked", async () => {
      const id = await seedTwins(CHOOSE);
      const relayed = await relay(id, {
        disposition: "answered",
        slotLabel: "second",
        quote: "the EU one",
        value: EU,
      });
      expect(await relayed.json()).toMatchObject({ status: "relayed" });
      const [a, b] = await twins(id);
      untouched(a, CHOOSE);
      expect(b.owner).toBeUndefined();
      expect(b.answer).toMatchObject({ via: "relayed" });

      const fix = await personAnswer(id, {
        expectedLabel: "second",
        rejectRelayed: true,
      });
      expect(fix.status).toBe(200);
      const [a2, b2] = await twins(id);
      untouched(a2, CHOOSE);
      expect(b2.owner).toBe("human");
      expect(b2.answer).toBeUndefined();
    });

    it("RELAY of a commitment waits for the tap on it", async () => {
      const id = await seedTwins(DEPLOY);
      const res = await relay(id, {
        disposition: "answered",
        slotLabel: "second",
        quote: "yes",
        value: { type: "confirm", confirmed: true },
      });
      expect(await res.json()).toMatchObject({ status: "awaiting_tap" });
      const [a, b] = await twins(id);
      untouched(a, DEPLOY);
      expect(b.pendingRelay).toMatchObject({ relayedBy: AGENT });
    });
  });

  // ── Pod-forced commitments + the push (R4 F8, F15) ─────────────────────────

  const pendingProposal = (p: {
    sessionId?: string | null;
    targetId: string;
    proposalType: string;
    governanceReason?: string;
  }) =>
    q(
      `insert into proposals (id, target_type, target_id, proposal_type, status, session_id, governance_reason, data, created_at, updated_at)
       values ($1, 'entity', $2, $3, 'pending', $4, $5, '{"actsWithAccountOf":null}'::jsonb, now(), now())`,
      [
        randomUUID(),
        p.targetId,
        p.proposalType,
        p.sessionId ?? null,
        p.governanceReason ?? null,
      ]
    );

  it("a session stopped at its plan/deploy gate forces the tap, and the person is pushed for it", async () => {
    const { sessionId, channelId } = await seed();
    await pendingProposal({
      sessionId,
      targetId: sessionId,
      proposalType: "dev.plan_approval",
    });
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const res = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "the EU one",
      value: EU,
    });
    expect(await res.json()).toMatchObject({
      status: "awaiting_tap",
      stakes: "commitment",
    });
    expect((await slot(sessionId)).answer).toBeUndefined();
    const pushed = (
      await q<{ group_key: string | null; body: string }>(
        `select group_key, body from notifications where type = 'session.needs_you' and source_id = $1`,
        [sessionId]
      )
    ).rows.filter((r) => r.group_key?.includes(":relay:"));
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.body).toContain("the EU one");
  });

  it("a slot about an object with a pending human-only status move forces the tap", async () => {
    const DEAL = randomUUID();
    // The ask may only cite what the person can see (the lookedAt floor), so
    // the deal is a real entity they own.
    await q(
      `insert into entities (id, title, type, user_id) values ($1, 'Acme deal', 'deal', $2)`,
      [DEAL, OWNER]
    );
    const { sessionId, channelId } = await seed();
    await pendingProposal({
      targetId: DEAL,
      proposalType: "entity.update",
      governanceReason: "HUMAN_ONLY_STATUS",
    });
    const posted = await send(
      app({ agentUserId: AGENT }),
      `/threads/${channelId}/messages`,
      {
        role: "assistant",
        content: WHY,
        userId: OWNER,
        kind: "question",
        slotLabel: LABEL,
        ask: { ...CHOOSE, lookedAt: [{ kind: "entity", id: DEAL }] },
      }
    );
    // The question really was filed on the slot (a refused citation still
    // posts, so without this the relay would be refused for the wrong reason).
    expect(await posted.json()).toMatchObject({ slot: { status: "blocked" } });
    const res = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "mark it won",
      value: EU,
    });
    expect(await res.json()).toMatchObject({
      status: "awaiting_tap",
      stakes: "commitment",
    });
    expect((await slot(sessionId)).answer).toBeUndefined();
  });

  // ── "Not what I said" ──────────────────────────────────────────────────────

  it("a DECISION'S OWN ASK: the relay waits for the person's tap; the tap records it accepted as the person, no proposal (founder D1, review of #2325)", async () => {
    // A slot opened for a decision (the decision-ask reactor's). Its asker is
    // the agent that proposed the decision: a relay alone would let it accept
    // its own decision, so the person's one tap is the answer.
    const decisionId = randomUUID();
    await q(
      `insert into entities (id, title, properties) values ($1, $2, $3::jsonb)`,
      [
        decisionId,
        "Which Stripe account?",
        JSON.stringify({ decisionStatus: "proposed" }),
      ]
    );
    const { sessionId, channelId } = await seed({
      outputs: [
        {
          kind: "document",
          label: LABEL,
          unblocks: "The billing switch-over",
          decisionId,
        },
      ],
    });
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    const res = await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "the EU one",
      value: EU,
    });
    expect(await res.json()).toMatchObject({
      status: "awaiting_tap",
      stakes: "commitment",
    });
    // Nothing decided by the relay: no update, no proposal.
    expect((await slot(sessionId)).answer).toBeUndefined();
    expect(h.decisionUpdates).toHaveLength(0);
    expect(h.proposals).toHaveLength(0);

    const tap = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      confirmRelayed: true,
    });
    expect(tap.status).toBe(200);
    expect(h.proposals).toHaveLength(0);
    expect(h.decisionUpdates).toHaveLength(1);
    expect(h.decisionUpdates[0]).toMatchObject({
      id: decisionId,
      properties: {
        decisionStatus: "accepted",
        chosenOption: "eu",
        answeredVia: "tap",
        relayedBy: AGENT,
      },
    });
  });

  it("NOT WHAT I SAID re-opens the decision a routine relay filed, without its pick or its words (the safety net of S10)", async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "the EU one",
      value: EU,
    });
    // Filed as the person, and named on the slot so it can be re-opened.
    expect(h.decisions).toHaveLength(1);
    expect((await slot(sessionId)).decisionId).toBe(
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    );
    const res = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      rejectRelayed: true,
    });
    expect(await res.json()).toMatchObject({
      status: "corrected",
      decision: { status: "reopened" },
    });
    expect(h.decisionUpdates).toHaveLength(1);
    expect(h.decisionUpdates[0]!.properties).toEqual({
      decisionStatus: "proposed",
    });
    expect(h.decisionUpdates[0]!.deleteProperties).toEqual(
      expect.arrayContaining(["chosenOption", "relayedBy", "relayQuote"])
    );
  });

  it("NOT WHAT I SAID never re-asks an ended session", async () => {
    const { sessionId, channelId } = await seed();
    await ask(channelId, { slotLabel: LABEL, ask: CHOOSE });
    await relay(sessionId, {
      disposition: "answered",
      slotLabel: LABEL,
      quote: "the EU one",
      value: EU,
    });
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      sessionId,
    ]);
    const res = await personAnswer(sessionId, {
      expectedLabel: LABEL,
      rejectRelayed: true,
    });
    expect(res.status).toBe(400);
    const s = await slot(sessionId);
    expect(s.owner).toBeUndefined();
    expect(s.answer).toMatchObject({ via: "relayed" });
    expect(corrected()).toHaveLength(0);
  });
});
