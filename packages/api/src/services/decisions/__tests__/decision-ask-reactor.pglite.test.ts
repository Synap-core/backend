/**
 * W3 of the decision mesh — a `proposed` decision becomes ONE owed ask, driven
 * through the REAL `convergeDecisionAsk` (what the two built-in rules' effect
 * runs) and the rules' REAL matchers against PGlite, and answered through the REAL answer door.
 * Stubbed: session creation (inserts the row it would — its own suites own
 * the rest), the needs-you push, the event append, and the decision entity
 * door (CAPTURED — the update an answer makes is asserted).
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
  createdSessions: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ id: string; properties: Record<string, unknown> }>,
  notified: [] as Array<Record<string, unknown>>,
  closed: [] as Array<Record<string, unknown>>,
  asked: [] as Array<Record<string, unknown>>,
  roomLines: [] as string[],
}));

vi.mock("../../focus-sessions/needs-you-raised.js", async () => ({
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
        entities: actual.entities as never,
        podSettings: actual.podSettings as never,
      },
    }),
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // `slot_asked` is OWED and delivered by the outbox (durable-events E2,
  // FULL): captured at the real door.
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (f) => {
      if (f.type.includes("slot_asked")) h.asked.push(f.data);
    }),
  };
});
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async (
    _u: string,
    type: string,
    data: Record<string, unknown>
  ) => {
    if (type.includes("slot_asked")) h.asked.push(data);
    return "evt";
  },
}));
vi.mock("../../focus-sessions/notify-needs-you.js", () => ({
  notifySessionNeedsYou: async (p: Record<string, unknown>) => {
    h.notified.push(p);
    return true;
  },
}));
vi.mock("../../focus-sessions/accept-on-engagement.js", () => ({
  acceptDraftOnEngagement: async () => undefined,
}));
vi.mock("../../focus-sessions/create-session.js", () => ({
  createFocusSession: async (p: Record<string, unknown>) => {
    h.createdSessions.push(p);
    const id = randomUUID();
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, $3, $4, 'active', '[]'::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [id, p.userId, p.goal, p.title]
    );
    return { status: "created", session: { id } };
  },
}));
// The ONE close door — its own suites own what a close does; here we assert
// WHICH session the reactor hands it, and stamp the status it would.
vi.mock("../../focus-sessions/complete-session.js", () => ({
  completeFocusSession: async (p: Record<string, unknown>) => {
    h.closed.push(p);
    await h.client!.query(
      `update focus_sessions set status = 'closed' where id = $1`,
      [p.sessionId]
    );
    return { session: { id: p.sessionId } };
  },
}));
// The key's channel floor has its own suite; here the room is readable.
vi.mock("../../../utils/channel-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canUserSeeChannel: async () => true,
}));
vi.mock("../../messaging/post-message.js", () => ({
  postChannelMessage: async (p: { content: string }) => {
    h.roomLines.push(p.content);
    return { messageId: "m" };
  },
}));
vi.mock("../decision-entity-door.js", () => ({
  createDecisionEntity: async () => {
    throw new Error("must not CREATE — the slot names its decision");
  },
  updateDecisionEntity: async (
    _s: unknown,
    id: string,
    properties: Record<string, unknown>
  ) => {
    h.updates.push({ id, properties });
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  entities,
  podSettings,
  messages,
  users,
  eventOutbox,
  lifecycleTransitionOutbox,
} from "@synap/database";
import { readFileSync } from "node:fs";
import { citedAnswerProperties } from "../cited-answer.js";
import {
  BUILT_IN_REACTIONS,
  factReactionMatches,
  reactionMatches,
  type ReactionFact,
  type ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";
import { reactionsReactor } from "@synap/jobs/workers/reactions.js";
import { convergeDecisionAsk } from "../decision-ask-reactor.js";
import { retireUnaskedDecisionAsks } from "../retire-unasked-decision-asks.js";
import { answerExpectedOutput } from "../../focus-sessions/answer-slot.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const AGENT = "22222222-2222-4222-8222-222222222222";
const OPTIONS = [
  { label: "Per seat", value: "seat" },
  { label: "Usage based", value: "usage" },
];
/**
 * A decision row. A `proposed` one carries real alternatives (`OPTIONS`)
 * unless it names its own or is `bare`: the reactor asks only those (founder
 * D1, 21 Dec 2026).
 */
async function decision(
  props: Record<string, unknown>,
  createdByKind: string | null = "ai_agent",
  opts: { bare?: boolean } = {}
) {
  if (
    props.decisionStatus === "proposed" &&
    !opts.bare &&
    !("decisionOptions" in props) &&
    !("alternatives" in props)
  ) {
    props = { ...props, decisionOptions: OPTIONS };
  }
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data, created_by_kind, agent_user_id, created_at, updated_at)
     values ($1, $2, null, 'decision', 'Pricing model', $3::jsonb, '{}'::jsonb, $4, $5, now(), now())`,
    [
      id,
      OWNER,
      JSON.stringify(props),
      createdByKind,
      createdByKind === "ai_agent" ? AGENT : null,
    ]
  );
  return id;
}
const setProps = (id: string, props: Record<string, unknown>) =>
  q(`update entities set properties = $2::jsonb where id = $1`, [
    id,
    JSON.stringify(props),
  ]);
async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'Pricing work', 'active', '[]'::jsonb, '{agent-1}', '{}'::jsonb, now(), now(), now())`,
    [id, OWNER]
  );
  return id;
}
const RULES = BUILT_IN_REACTIONS.filter((r) => r.do.effect === "ask_decision");
/** Does a rule hear this owed write, or this status move? */
const heardAsWrite = (f: ReactionFact) =>
  RULES.some((r) => factReactionMatches(r, f));
const heardAsMove = (t: ReactionTrigger) =>
  RULES.some((r) => reactionMatches(r, t as never));
/** An entity write as its door owes it. */
const fact = (
  id: string,
  action: "create" | "update",
  data: Record<string, unknown> = {},
  over: Partial<ReactionFact> = {}
): ReactionFact => ({
  kind: "fact",
  transitionId: randomUUID(),
  type: `entity.${action}.completed`,
  subjectType: "entity",
  subjectId: id,
  userId: OWNER,
  workspaceId: null,
  sessionId: null,
  agentUserId: null,
  occurredAt: new Date().toISOString(),
  data: { profileSlug: "decision", ...data },
  ...over,
});
const fire = (
  id: string,
  action: "create" | "update",
  sessionId?: string,
  data: Record<string, unknown> = {}
) => {
  const f = fact(id, action, data, { sessionId: sessionId ?? null });
  expect(heardAsWrite(f)).toBe(true);
  return convergeDecisionAsk(f);
};
const slotsCarrying = async (decisionId: string) =>
  (
    await q<{ id: string; expected_outputs: Array<Record<string, unknown>> }>(
      `select id, expected_outputs from focus_sessions where user_id = $1`,
      [OWNER]
    )
  ).rows.flatMap((r) =>
    r.expected_outputs
      .filter((o) => o.decisionId === decisionId)
      .map((o) => ({ sessionId: r.id, ...o }) as Record<string, unknown>)
  );

describe("a proposed decision asks the person (W3)", () => {
  beforeAll(async () => {
    for (const t of [
      eventOutbox,
      lifecycleTransitionOutbox,
      focusSessions,
      entities,
      podSettings,
      messages,
      // A decision's card speaks its owner's language (room-projector).
      users,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // A question's slot write binds its Wait (A6): `waits` and `events`.
    await h.client!.exec(pgliteWaitsDdl());
  }, 120_000);
  afterAll(async () => h.client?.close());
  beforeEach(() => {
    h.createdSessions.length = 0;
    h.updates.length = 0;
    h.notified.length = 0;
    h.closed.length = 0;
    h.asked.length = 0;
    h.roomLines.length = 0;
  });

  // ── Recorded from the person's answer (`cited-answer.ts`, B5) ────────────

  async function room(agent = AGENT) {
    const id = await session();
    const channelId = randomUUID();
    await q(
      `update focus_sessions set channel_id = $2, agent_ids = $3 where id = $1`,
      [id, channelId, `{${agent}}`]
    );
    return { sessionId: id, channelId };
  }
  async function said(
    channelId: string,
    content: string,
    userId = OWNER,
    authorType = "human"
  ) {
    const id = randomUUID();
    await q(
      `insert into messages (id, channel_id, role, author_type, content, user_id, timestamp)
       values ($1, $2, 'user', $3, $4, $5, now())`,
      [id, channelId, authorType, content, userId]
    );
    return id;
  }
  const cite = (fromAnswer: { messageId?: string; quote?: string }) =>
    citedAnswerProperties({ userId: OWNER, agentUserId: AGENT, fromAnswer });
  async function record(fromAnswer: { messageId?: string; quote?: string }) {
    const cited = await cite(fromAnswer);
    if (cited.status !== "cited") throw new Error(cited.reasonCode);
    return decision(cited.properties);
  }
  const tap = (sessionId: string, confirmed: boolean) =>
    answerExpectedOutput({
      sessionId,
      userId: OWNER,
      expectedLabel: "Pricing model",
      text: confirmed ? "Yes" : "No",
      messageId: null,
      value: { type: "confirm", confirmed },
    });

  it("a cited message: ONE confirm card with the words the pod read, nothing decided", async () => {
    const { sessionId, channelId } = await room();
    const messageId = await said(channelId, "Go per seat");
    const id = await record({ messageId });
    await fire(id, "create");
    const slots = await slotsCarrying(id);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      sessionId,
      why: "From a room message under your name: “Go per seat”",
      ask: {
        mode: "confirm",
        prompt: "Pricing model",
        yes: { label: "Accept" },
        no: { label: "Not what I said" },
      },
    });
    expect(h.updates).toEqual([]);
  });

  it("a terminal quote: the card says the agent relays it; Accept by the person accepts", async () => {
    const sid = await session();
    const id = await record({ quote: "per seat for now" });
    await fire(id, "create", sid);
    const [slot] = await slotsCarrying(id);
    expect(slot!.why).toBe(
      "Your words, as the agent relays them: “per seat for now”"
    );
    expect(h.updates).toEqual([]);
    await tap(sid, true);
    expect(h.updates).toEqual([
      expect.objectContaining({
        id,
        properties: expect.objectContaining({ decisionStatus: "accepted" }),
      }),
    ]);
    expect(h.roomLines).toEqual([]);
  });

  it("“Not what I said” rejects it and says so in the session room", async () => {
    const { sessionId, channelId } = await room();
    const id = await record({ messageId: await said(channelId, "not sure") });
    await fire(id, "create");
    const { projectRoomAsks } =
      await import("../../focus-sessions/room-projector.js");
    await projectRoomAsks(sessionId);
    await tap(sessionId, false);
    expect(h.updates[0]!.properties.decisionStatus).toBe("rejected");
    // The ask's own card comes first (the room is its session's full record:
    // room-projector), then the rejection said once.
    expect(h.roomLines).toHaveLength(2);
    expect(h.roomLines[0]).toContain("Pricing model");
    expect(h.roomLines[1]).toBe(
      "Not what I said. The decision “Pricing model” is rejected."
    );
  });

  it("a message id written by hand that holds no words of theirs is shown as relayed", async () => {
    const sid = await session();
    const { channelId } = await room();
    const messageId = await said(channelId, "agent text", OWNER, "ai_agent");
    const id = await decision({
      decisionStatus: "proposed",
      answerMessageId: messageId,
      answerQuote: "I agree",
    });
    await fire(id, "create", sid);
    const [slot] = await slotsCarrying(id);
    expect(slot!.why).toBe("Your words, as the agent relays them: “I agree”");
  });

  it("refuses another person's message, and a room the agent is not on", async () => {
    const mine = await room();
    const theirs = await said(mine.channelId, "yes", randomUUID());
    expect(await cite({ messageId: theirs })).toMatchObject({
      reasonCode: "FROM_ANSWER_NOT_THE_PERSONS",
    });
    const other = await room("33333333-3333-4333-8333-333333333333");
    expect(
      await cite({ messageId: await said(other.channelId, "yes") })
    ).toMatchObject({ reasonCode: "FROM_ANSWER_ROOM_NOT_YOURS" });
  });

  it("tripwire: the citing module writes no status but `proposed`", () => {
    const src = readFileSync(
      new URL("../cited-answer.ts", import.meta.url),
      "utf8"
    );
    expect(src).not.toContain("decision-entity-door");
    expect(
      [...src.matchAll(/decisionStatus:\s*"(\w+)"/g)].map((m) => m[1])
    ).toEqual(["proposed"]);
  });

  it("homes the ask in the writing session, as a choose with the recommendation marked", async () => {
    const sid = await session();
    const id = await decision({
      decisionStatus: "proposed",
      decisionOptions: OPTIONS,
      recommendedOption: "usage",
    });
    await fire(id, "create", sid);
    const slots = await slotsCarrying(id);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      sessionId: sid,
      kind: "decision",
      label: "Pricing model",
      owner: "human",
      blockedReason: "decision",
      decisionId: id,
      ref: { kind: "entity", id },
      ask: {
        mode: "choose",
        options: [
          { label: "Per seat", value: "seat" },
          { label: "Usage based", value: "usage", recommended: true },
        ],
      },
    });
    expect(slots[0]!.owedSince).toBeTruthy();
    expect(h.createdSessions).toHaveLength(0);
    expect(h.notified[0]).toMatchObject({ sessionId: sid, byAgent: true });
  });

  it("is IDEMPOTENT — an update while still proposed never adds a second slot", async () => {
    const sid = await session();
    const id = await decision({ decisionStatus: "proposed" });
    await fire(id, "create", sid);
    await fire(id, "update", sid);
    await fire(id, "update");
    expect(await slotsCarrying(id)).toHaveLength(1);
  });

  // MEASURED BOUNDARY: PGlite serializes these calls, so the second emit's
  // early dedupe always sees the first's write. Deleting the re-check UNDER
  // the row lock (`updateExpectedOutputsLocked`) leaves this test GREEN — it
  // pins the two-emit outcome, not the lock. Real interleaving needs Postgres.
  it("two concurrent emits land ONE slot", async () => {
    const sid = await session();
    const id = await decision({ decisionStatus: "proposed" });
    await Promise.all([fire(id, "create", sid), fire(id, "update", sid)]);
    expect(await slotsCarrying(id)).toHaveLength(1);
  });

  it("no known session ⇒ a one-slot session named after it, its title the slot's label", async () => {
    const id = await decision({
      decisionStatus: "proposed",
      summary: "Pricing model",
    });
    await fire(id, "create");
    expect(h.createdSessions).toEqual([
      expect.objectContaining({ userId: OWNER, title: "Pricing model" }),
    ]);
    const [slot] = await slotsCarrying(id);
    // Said once: the label is the title, never "Decide: …"; the summary that
    // only restates the title is not repeated as the why.
    expect(slot!.label).toBe("Pricing model");
    expect(slot).not.toHaveProperty("why");
    // The asker and the cause, stamped server-side: the card's door.
    expect(slot).toMatchObject({
      askedBy: AGENT,
      askCause: { kind: "decision", ref: { kind: "entity", id } },
    });
  });

  // Founder D1 (21 Dec 2026, plan aad5dabc S5): outside a session, a card
  // only when there is something to choose between. Accept / Reject is a
  // person-only status move on the decision itself, its needs-you row
  // derived from its status.
  it("NO real alternatives and no open session ⇒ no card and no session: the person decides on the decision itself", async () => {
    const bare = await decision(
      { decisionStatus: "proposed", summary: "Seats until usage data." },
      "ai_agent",
      { bare: true }
    );
    // One option is not a choice; prose alternatives list nothing.
    const one = await decision({
      decisionStatus: "proposed",
      decisionOptions: [OPTIONS[0]],
      alternatives: "We looked at usage pricing but it was too early.",
    });
    // A session that ended is no home either.
    const ended = await session();
    await q(`update focus_sessions set status = 'closed' where id = $1`, [
      ended,
    ]);
    await fire(bare, "create", ended);
    await fire(one, "create");
    expect(await slotsCarrying(bare)).toEqual([]);
    expect(await slotsCarrying(one)).toEqual([]);
    expect(h.createdSessions).toEqual([]);
    expect(h.notified).toEqual([]);
  });

  // Founder, 28 Dec 2026: an AI asking the person to decide inside a session
  // asks in its room, even a plain yes / no.
  it("NO real alternatives inside an open session ⇒ ONE Accept / Reject confirm there", async () => {
    const sid = await session();
    const homed = await decision(
      { decisionStatus: "proposed", summary: "Seats until usage data." },
      "ai_agent",
      { bare: true }
    );
    await fire(homed, "create", sid);
    const slots = await slotsCarrying(homed);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      sessionId: sid,
      kind: "decision",
      label: "Pricing model",
      decisionId: homed,
      ask: {
        mode: "confirm",
        yes: { label: "Accept", description: "Marks the decision accepted" },
        no: { label: "Reject", description: "Marks the decision rejected" },
      },
    });
    // Nothing recommends it but its own field: no mark here.
    expect(JSON.stringify(slots[0]!.ask)).not.toContain("recommended");
    expect(h.createdSessions).toEqual([]);
  });

  it("the confirm marks Accept recommended only from `recommendedOption`, and its answer accepts or rejects", async () => {
    const sid = await session();
    const id = await decision(
      { decisionStatus: "proposed", recommendedOption: "yes" },
      "ai_agent",
      { bare: true }
    );
    // The writing session, by its `sourceSessionId` alone.
    await setProps(id, {
      decisionStatus: "proposed",
      recommendedOption: "yes",
      sourceSessionId: sid,
    });
    await fire(id, "create");
    const [slot] = await slotsCarrying(id);
    expect(slot!.ask).toMatchObject({
      mode: "confirm",
      yes: { label: "Accept", recommended: true },
      no: { label: "Reject" },
    });
    expect((slot!.ask as { no: object }).no).not.toHaveProperty("recommended");

    const r = await answerExpectedOutput({
      sessionId: sid,
      userId: OWNER,
      expectedLabel: "Pricing model",
      text: "No",
      messageId: null,
      value: { type: "confirm", confirmed: false },
    });
    expect(r.status).toBe("answered");
    expect(h.updates).toEqual([
      {
        id,
        properties: expect.objectContaining({
          decisionStatus: "rejected",
          chosenOption: "no",
        }),
      },
    ]);
  });

  it("an `alternatives` LIST ⇒ a choose: the decision itself (recommended) against each listed alternative", async () => {
    const id = await decision({
      decisionStatus: "proposed",
      alternatives:
        "- Usage based — Bills by API call (recommended)\n* Flat fee\nnot a list line\n2. Free tier only — No revenue yet",
    });
    await fire(id, "create");
    const [slot] = await slotsCarrying(id);
    expect(slot!.ask).toEqual({
      mode: "choose",
      options: [
        { label: "Pricing model", recommended: true },
        { label: "Usage based", description: "Bills by API call" },
        { label: "Flat fee" },
        { label: "Free tier only", description: "No revenue yet" },
      ],
    });
  });

  it("the why is what the summary says beyond the title", async () => {
    const other = await decision({
      decisionStatus: "proposed",
      summary: "Seats are what buyers compare today.",
    });
    // The 10-18 backfill shape: the title is the summary's first sentence.
    const opened = await decision({
      decisionStatus: "proposed",
      summary: "Pricing model. Seats until usage data exists.",
    });
    for (const id of [other, opened]) await fire(id, "create");
    expect((await slotsCarrying(other))[0]!.why).toBe(
      "Seats are what buyers compare today."
    );
    expect((await slotsCarrying(opened))[0]!.why).toBe(
      "Seats until usage data exists."
    );
  });

  it("strips the title the summary opens with in any case — never drops the rest", async () => {
    // One fold for "does it restate" and "what is left": the summary opens
    // with the title in another case, and still says something beyond it.
    const id = await decision({
      decisionStatus: "proposed",
      summary: "pricing model: three tiers, reviewed yearly.",
    });
    await fire(id, "create");
    expect((await slotsCarrying(id))[0]!.why).toBe(
      "three tiers, reviewed yearly."
    );
  });

  it("two decisions with one title in one session: an ordinal, never an id fragment", async () => {
    const sid = await session();
    const first = await decision({ decisionStatus: "proposed" });
    const second = await decision({ decisionStatus: "proposed" });
    await fire(first, "create", sid);
    await fire(second, "create", sid);
    expect((await slotsCarrying(first))[0]!.label).toBe("Pricing model");
    // The label heads the card on every surface.
    expect((await slotsCarrying(second))[0]!.label).toBe("Pricing model (2)");
  });

  it("resolved elsewhere ⇒ the owed slot is retired 'decision_resolved'", async () => {
    const sid = await session();
    const id = await decision({ decisionStatus: "proposed" });
    await fire(id, "create", sid);
    await setProps(id, { decisionStatus: "accepted" });
    await fire(id, "update");
    const [slot] = await slotsCarrying(id);
    expect(slot).toMatchObject({ retiredReason: "decision_resolved" });
    expect(slot!.retiredAt).toBeTruthy();
  });

  // W7: a decision's status MOVE arrives on the status door's transition;
  // the update the door still sends beside it is not seen a second time.
  const move = (
    id: string,
    from: string,
    to: string,
    role: string | null = null
  ) =>
    ({
      transitionId: `t-${id}-${to}`,
      subjectType: "entity",
      subjectId: id,
      entityId: id,
      userId: OWNER,
      sessionId: null,
      profileSlug: "decision",
      role,
      property: "decisionStatus",
      from,
      to,
      category: "open",
    }) as unknown as ReactionTrigger;

  it("a MOVE into proposed asks on its transition; the update sent beside it reaches no rule", async () => {
    const sid = await session();
    const id = await decision({ decisionStatus: "accepted" });
    await setProps(id, {
      decisionStatus: "proposed",
      decisionOptions: OPTIONS,
    });
    const tr = {
      ...move(id, "accepted", "proposed"),
      sessionId: sid,
    } as ReactionTrigger;
    expect(heardAsMove(tr)).toBe(true);
    await convergeDecisionAsk(tr);
    expect(await slotsCarrying(id)).toHaveLength(1);
    expect(
      reactionsReactor.match!({
        subjectType: "entity",
        action: "update",
        subjectId: id,
        userId: OWNER,
        data: {
          profileSlug: "decision",
          transitionId: `t-${id}-proposed`,
          changedKeys: ["decisionStatus"],
          "changed.decisionStatus": true,
          "previous.decisionStatus": "accepted",
          decisionStatus: "proposed",
        },
      })
    ).toBe(false);
  });

  it("a MOVE out of proposed retires the ask on its transition", async () => {
    const sid = await session();
    const id = await decision({ decisionStatus: "proposed" });
    await fire(id, "create", sid);
    await setProps(id, { decisionStatus: "rejected" });
    const tr = move(id, "proposed", "rejected");
    expect(heardAsMove(tr)).toBe(true);
    await convergeDecisionAsk(tr);
    const [slot] = await slotsCarrying(id);
    expect(slot).toMatchObject({ retiredReason: "decision_resolved" });
  });

  it("a ROLE's move on a decision entity is not the decision's own move", () => {
    expect(heardAsMove(move(randomUUID(), "a", "b", "client"))).toBe(false);
  });

  it("another kind's write is heard by neither rule, nor one whose door left the kind off", () => {
    const id = randomUUID();
    expect(heardAsWrite(fact(id, "create", { profileSlug: "task" }))).toBe(
      false
    );
    expect(heardAsWrite(fact(id, "create", { profileSlug: undefined }))).toBe(
      false
    );
  });

  it("the session it opens has the decision as its SUBJECT (its work type)", async () => {
    const id = await decision({ decisionStatus: "proposed" });
    await fire(id, "create");
    expect(h.createdSessions).toHaveLength(1);
    expect(h.createdSessions[0]).toMatchObject({ subjectEntityId: id });
  });

  it("answering the slot UPDATES that decision — never files a new one", async () => {
    const sid = await session();
    const id = await decision({
      decisionStatus: "proposed",
      decisionOptions: OPTIONS,
    });
    await fire(id, "create", sid);
    const [slot] = await slotsCarrying(id);
    const r = await answerExpectedOutput({
      sessionId: sid,
      userId: OWNER,
      expectedLabel: slot!.label as string,
      text: "Usage based",
      messageId: null,
      value: { type: "chip", chip: { label: "Usage based", value: "usage" } },
    });
    expect(r.status).toBe("answered");
    expect(h.updates).toEqual([
      {
        id,
        properties: expect.objectContaining({
          decisionStatus: "accepted",
          chosenOption: "usage",
        }),
      },
    ]);
    expect((r as { decision?: unknown }).decision).toEqual({
      status: "updated",
      decisionId: id,
    });
  });

  it("answering NEVER rewrites the person's summary, options or rationale; the note is appended", async () => {
    const sid = await session();
    const id = await decision({
      decisionStatus: "proposed",
      summary: "Four observations will confirm or kill H1 and H2",
      rationale: "Dated, falsifiable.",
    });
    await fire(id, "create", sid);
    const [slot] = await slotsCarrying(id);
    await answerExpectedOutput({
      sessionId: sid,
      userId: OWNER,
      expectedLabel: slot!.label as string,
      text: "Per seat — not before the October data",
      messageId: null,
      value: { type: "chip", chip: { label: "Per seat", value: "seat" } },
    });
    const [update] = h.updates;
    expect(update!.properties).toMatchObject({
      decisionStatus: "accepted",
      chosenOption: "seat",
      rationale:
        "Dated, falsifiable.\n\nWhen deciding: not before the October data",
    });
    for (const key of ["summary", "decisionOptions", "alternatives"]) {
      expect(update!.properties).not.toHaveProperty(key);
    }
  });

  describe("closes the 'Decide:' session it opened, once decided", () => {
    const decideSession = async (id: string) => {
      await fire(id, "create");
      const [slot] = await slotsCarrying(id);
      return slot!.sessionId as string;
    };
    const statusOf = async (sid: string) =>
      (
        await q<{ status: string; metadata: Record<string, unknown> }>(
          `select status, metadata from focus_sessions where id = $1`,
          [sid]
        )
      ).rows[0]!;

    it("marks the session it created, and closes it after the slot is answered", async () => {
      const id = await decision({
        decisionStatus: "proposed",
        decisionOptions: OPTIONS,
      });
      const sid = await decideSession(id);
      expect((await statusOf(sid)).metadata).toMatchObject({
        decisionAskFor: id,
      });
      const [slot] = await slotsCarrying(id);
      await answerExpectedOutput({
        sessionId: sid,
        userId: OWNER,
        expectedLabel: slot!.label as string,
        text: "Usage based",
        messageId: null,
        value: { type: "chip", chip: { label: "Usage based", value: "usage" } },
      });
      // Still open: the answer alone does not close it — the decision update
      // it makes (captured above; its emit replayed here) does.
      expect((await statusOf(sid)).status).toBe("active");
      await setProps(id, h.updates[0]!.properties);
      await fire(id, "update");
      expect(h.closed).toEqual([
        { sessionId: sid, userId: OWNER, summary: "Accepted" },
      ]);
      expect((await statusOf(sid)).status).toBe("closed");
    });

    it("closes it when the decision is resolved elsewhere (slot retired)", async () => {
      const id = await decision({ decisionStatus: "proposed" });
      const sid = await decideSession(id);
      await setProps(id, { decisionStatus: "rejected" });
      await fire(id, "update");
      const [slot] = await slotsCarrying(id);
      expect(slot).toMatchObject({ retiredReason: "decision_resolved" });
      expect(h.closed.map((c) => c.sessionId)).toEqual([sid]);
    });

    it("NEVER closes a session the ask was only homed in (unmarked)", async () => {
      const sid = await session();
      const id = await decision({ decisionStatus: "proposed" });
      await fire(id, "create", sid);
      await setProps(id, { decisionStatus: "accepted" });
      await fire(id, "update");
      expect(h.closed).toEqual([]);
      expect((await statusOf(sid)).status).toBe("active");
    });

    it("keeps it open while something else is still owed there", async () => {
      const id = await decision({ decisionStatus: "proposed" });
      const sid = await decideSession(id);
      await q(
        `update focus_sessions set expected_outputs = expected_outputs || $2::jsonb where id = $1`,
        [sid, JSON.stringify([{ label: "Draft brief", status: "pending" }])]
      );
      await setProps(id, { decisionStatus: "accepted" });
      await fire(id, "update");
      expect(h.closed).toEqual([]);
    });
  });
  describe("asks only when an AGENT puts a decision into proposed", () => {
    it("a person's own proposed decision asks nothing", async () => {
      const id = await decision({ decisionStatus: "proposed" }, null);
      await fire(id, "create");
      expect(await slotsCarrying(id)).toEqual([]);
      expect(h.createdSessions).toEqual([]);
    });

    it("an edit of a proposed decision that does not move its status asks nothing (the title backfill)", async () => {
      const id = await decision({ decisionStatus: "proposed" });
      await fire(id, "update", undefined, {
        changedKeys: ["summary"],
        "changed.summary": true,
      });
      expect(await slotsCarrying(id)).toEqual([]);
    });

    it("a move INTO proposed asks, and names the agent on the slot_asked row", async () => {
      const id = await decision({ decisionStatus: "proposed" });
      await fire(id, "update", undefined, {
        changedKeys: ["decisionStatus"],
        "changed.decisionStatus": true,
        "previous.decisionStatus": "accepted",
        decisionStatus: "proposed",
      });
      expect(await slotsCarrying(id)).toHaveLength(1);
      expect(h.asked).toEqual([
        expect.objectContaining({ askedByAgentUserId: AGENT, decisionId: id }),
      ]);
    });
  });

  describe("retires the asks nobody asked (not_asked), once, through the close door", () => {
    beforeEach(() => q(`delete from pod_settings`));
    // The shape the old reactor left: a person's decision, asked in a
    // Decide session it opened (marked), with nothing else owed there.
    const legacyAsk = async (
      decisionId: string,
      marked: boolean,
      extra: unknown[] = [],
      over: Record<string, unknown> = {}
    ) => {
      const sid = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
         values ($1, $2, 'Decide: Pricing model', 'active', $3::jsonb, '{}', $4::jsonb, now(), now(), now())`,
        [
          sid,
          OWNER,
          JSON.stringify([
            {
              kind: "decision",
              label: `Decide: Pricing model (${decisionId.slice(0, 8)})`,
              status: "pending",
              owner: "human",
              blockedReason: "decision",
              owedSince: "2026-10-18T10:00:00.000Z",
              ask: { mode: "confirm", prompt: "Accept: Pricing model?" },
              ref: { kind: "entity", id: decisionId },
              decisionId,
              ...over,
            },
            ...extra,
          ]),
          JSON.stringify(marked ? { decisionAskFor: decisionId } : {}),
        ]
      );
      return sid;
    };
    const statusOf = async (sid: string) =>
      (
        await q<{ status: string }>(
          `select status from focus_sessions where id = $1`,
          [sid]
        )
      ).rows[0]!.status;

    it("retires the person's asks, closes only the settled Decide sessions, leaves an agent's ask, and a rerun touches nothing", async () => {
      await q(`delete from focus_sessions`);
      const mine = await decision({ decisionStatus: "proposed" }, null);
      const mine2 = await decision({ decisionStatus: "proposed" }, "human");
      const busy = await decision({ decisionStatus: "proposed" }, null);
      const agents = await decision({ decisionStatus: "proposed" });
      const s1 = await legacyAsk(mine, true);
      const s2 = await legacyAsk(mine2, true);
      const s3 = await legacyAsk(busy, true, [
        { label: "Draft brief", status: "pending" },
      ]);
      const s4 = await legacyAsk(agents, true);

      expect(await retireUnaskedDecisionAsks()).toEqual({
        status: "completed",
        retiredSlots: 3,
        closedSessions: 2,
      });
      for (const id of [mine, mine2, busy]) {
        const [slot] = await slotsCarrying(id);
        expect(slot).toMatchObject({ retiredReason: "not_asked" });
      }
      expect((await slotsCarrying(agents))[0]).not.toHaveProperty("retiredAt");
      expect(h.closed.map((c) => c.sessionId).sort()).toEqual([s1, s2].sort());
      for (const c of h.closed) {
        expect(c).toMatchObject({
          userId: OWNER,
          summary: "Not asked by anyone",
        });
      }
      expect(await statusOf(s3)).toBe("active");
      expect(await statusOf(s4)).toBe("active");

      // Run once: the marker answers every later boot.
      expect(await retireUnaskedDecisionAsks()).toEqual({
        status: "already-complete",
        retiredSlots: 0,
        closedSessions: 0,
      });
    });

    it("never retires a question somebody asked: re-asked after an answer, asked by a named agent, or filed from an answer", async () => {
      await q(`delete from focus_sessions`);
      // Answered, then re-asked ("Not what I said", an agent's block).
      const reasked = await decision({ decisionStatus: "proposed" }, null);
      await legacyAsk(reasked, false, [], {
        answerHistory: [
          {
            text: "Yes",
            answeredBy: OWNER,
            answeredAt: "2026-10-20T10:00:00.000Z",
          },
        ],
      });
      // Asked by a named agent.
      const named = await decision({ decisionStatus: "proposed" }, null);
      await legacyAsk(named, false, [], { askedBy: AGENT });
      // A decision an answer FILED: the slot's ref is not the decision.
      const filed = await decision({ decisionStatus: "proposed" }, "human");
      await legacyAsk(filed, false, [], {
        ref: { kind: "entity", id: randomUUID() },
      });

      expect(await retireUnaskedDecisionAsks()).toEqual({
        status: "completed",
        retiredSlots: 0,
        closedSessions: 0,
      });
      for (const id of [reasked, named, filed]) {
        expect((await slotsCarrying(id))[0]).not.toHaveProperty("retiredAt");
      }
    });
  });

  describe("who set a decision's default (the timeout arm, P5)", () => {
    // The write's audit row is where the author comes from: `events` stands
    // since the suite's setup (`pgliteWaitsDdl`, a question's Wait appends there).
    const stampOf = async (id: string) =>
      (
        await q<{ system_data: Record<string, unknown> }>(
          `select system_data from entities where id = $1`,
          [id]
        )
      ).rows[0]!.system_data.defaultOptionBy as
        Record<string, unknown> | undefined;
    const auditRow = async (id: string, agentUserId: string | null) => {
      const eventId = randomUUID();
      await q(
        `insert into events (id, type, subject_id, subject_type, data, user_id, agent_user_id)
         values ($1, 'entities.update.completed', $2, 'entity', '{}'::jsonb, $3, $4)`,
        [eventId, id, OWNER, agentUserId]
      );
      return eventId;
    };

    it("an update that changed defaultOption is stamped from ITS audit row: person, or agent", async () => {
      const mine = await decision(
        {
          decisionStatus: "proposed",
          decisionOptions: OPTIONS,
          defaultOption: "seat",
        },
        null
      );
      const setBy = (id: string, eventId: string) =>
        convergeDecisionAsk(
          fact(
            id,
            "update",
            { "changed.defaultOption": true },
            { transitionId: eventId }
          )
        );
      const byMe = await auditRow(mine, null);
      await setBy(mine, byMe);
      expect(await stampOf(mine)).toMatchObject({
        option: "seat",
        kind: "person",
      });

      const theirs = await decision(
        {
          decisionStatus: "proposed",
          decisionOptions: OPTIONS,
          defaultOption: "seat",
        },
        null
      );
      await setBy(theirs, await auditRow(theirs, AGENT));
      expect(await stampOf(theirs)).toMatchObject({ kind: "agent" });

      // The agent changes the person's default after them, then the person's
      // own job runs again, late: they are not made the author of its choice.
      await q(
        `update events set timestamp = now() - interval '1 minute' where id = $1`,
        [byMe]
      );
      await q(
        `update entities set system_data = jsonb_set(system_data, '{defaultOptionBy,at}', to_jsonb((now() - interval '1 minute')::text)) where id = $1`,
        [mine]
      );
      await setBy(mine, await auditRow(mine, AGENT));
      expect(await stampOf(mine)).toMatchObject({ kind: "agent" });
      await setBy(mine, byMe);
      expect(await stampOf(mine)).toMatchObject({ kind: "agent" });
    });

    it("CONTROL: an edit that did not touch defaultOption stamps nothing (rules out 'the last writer of anything owns the default')", async () => {
      const id = await decision(
        {
          decisionStatus: "proposed",
          decisionOptions: OPTIONS,
          defaultOption: "seat",
        },
        null
      );
      await convergeDecisionAsk(
        fact(
          id,
          "update",
          { "changed.title": true },
          { transitionId: await auditRow(id, null) }
        )
      );
      expect(await stampOf(id)).toBeUndefined();
    });
  });
});
