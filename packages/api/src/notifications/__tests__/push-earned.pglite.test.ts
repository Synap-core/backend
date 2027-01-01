/**
 * W8 "Phone magic" — does a notification EARN a push, and does a blocking
 * ask's push carry what the lock screen needs? Driven through the REAL doors
 * and read back out of PGlite.
 *
 * 1. `proposal.created` pushes ONLY when the proposal blocks an open session
 *    or run (`push-decision.ts`): an explicit, open session ⇒ push; a derived
 *    receipt session, a closed session, no session ⇒ the row is written (the
 *    tray still shows it) and NO push. A per-TYPE `"all"` rule still forces it.
 * 2. Push categories are the person's, on their POD-WIDE row
 *    (`writePushPrefs` → `notification_preferences.push_prefs`): a category
 *    turned off stops its pushes; a workspace override row never shadows it.
 * 3. A blocking ask (`blockExpectedOutput` with a typed ask) pushes to
 *    `owed/<sessionId>?slot=<label>`, a normal (active) push, threaded by session,
 *    with a quick answer — and that quick answer, sent unchanged through the
 *    owed page's own answer service, ANSWERS the slot (the seam, not a shape).
 *
 * 4. The lock-screen "I did it" (an `act` ask) goes through the attest door
 *    BOUND to the ask it showed: the same fingerprint attests; a re-asked
 *    slot is refused `ask_changed` instead of attesting a different question.
 *
 * Real: the doors above, `NotificationService.create`, `push-decision`,
 * `push-prefs`, `answerSessionSlot`, the tables. Stubbed: Expo + socket (no
 * transport; captured), governance (granted), side-effect emitters.
 */

import { pgliteWaitsDdl } from "../../__tests__/pglite-ddl.js";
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
  pushes: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../services/focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../../__tests__/needs-you-inline.js")).needsYouInline(),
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
        proposals: actual.proposals as never,
        messages: actual.messages as never,
        apiKeys: actual.apiKeys as never,
      },
    }),
    eventRepository: { append: async () => undefined },
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("../subject-access.js", () => ({
  // Who may open what it is about: `notices-follow-their-reader`.
  noticeReach: async () => ({ opens: true, names: true }),
}));
vi.mock("../expo-push.js", () => ({
  sendExpoPush: async (input: Record<string, unknown>) => {
    h.pushes.push(input);
    return { sent: 1, revoked: 0, failed: 0 };
  },
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock(
  "../../services/focus-sessions/block-guidelines.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, guidanceForBlockedSlots: async () => undefined };
  }
);
vi.mock("../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  notifications,
  notificationPreferences,
  users,
  proposals,
  messages,
  apiKeys,
  eventOutbox,
  lifecycleTransitionOutbox,
} from "@synap/database";
import { askFingerprint, type Ask } from "@synap-core/types/ask";
import { PUSH_DAILY_CAP, type PushQuickAnswer } from "@synap-core/types/push";
import { NotificationService } from "../NotificationService.js";
import { writePushPrefs, readPushPrefs } from "../push-prefs.js";
import { blockExpectedOutput } from "../../services/focus-sessions/block-output.js";
import {
  runAskLaterReturn,
  setAskLater,
} from "../../services/focus-sessions/ask-later.js";
import {
  answerSessionSlot,
  attestSessionSlot,
} from "../../services/focus-sessions/session-answer.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WORKSPACE = "33333333-3333-4333-8333-333333333333";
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

const SLOTS = [{ kind: "document", label: "Tone", status: "pending" }];

async function seedSession(status = "active"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Post', 'LinkedIn post', $3, $4::jsonb, $5, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, USER, status, JSON.stringify(SLOTS), []]
  );
  return id;
}

async function seedProposal(opts: {
  sessionId?: string | null;
  derived?: boolean;
  /** Filing agent; `null` = a person's own proposal. Default AGENT. */
  agentUserId?: string | null;
  createdAt?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, proposal_type, status, data, session_id, agent_user_id, created_at, updated_at)
     values ($1, $2, 'entity', 'create', 'pending', $3::jsonb, $4, $5, coalesce($6::timestamptz, now()), now())`,
    [
      id,
      WORKSPACE,
      JSON.stringify(opts.derived ? { sessionSource: "derived" } : {}),
      opts.sessionId ?? null,
      opts.agentUserId === undefined ? AGENT : opts.agentUserId,
      opts.createdAt ?? null,
    ]
  );
  return id;
}

/** Give AGENT a hub key last used `minutesAgo` minutes ago. */
async function agentSeen(minutesAgo: number) {
  await q(
    `insert into api_keys (id, user_id, key_type, is_active, last_used_at, linked_user_id)
     values ($1, $2, 'hub_inbound', true, now() - ($3 || ' minutes')::interval, $4)`,
    [randomUUID(), AGENT, String(minutesAgo), USER]
  );
}

const proposalCreated = (proposalId: string) =>
  NotificationService.create({
    type: "proposal.created",
    workspaceId: WORKSPACE,
    userId: USER,
    sourceType: "proposal",
    sourceId: proposalId,
    data: { proposalType: "entity.create", description: "Create ACME" },
  });

const rowsFor = (sourceId: string) =>
  q<{ id: string }>(`select id from notifications where source_id = $1`, [
    sourceId,
  ]).then((r) => r.rows);

describe("W8 — a push is earned", () => {
  beforeAll(async () => {
    for (const t of [
      eventOutbox,
      lifecycleTransitionOutbox,
      focusSessions,
      notifications,
      notificationPreferences,
      users,
      proposals,
      messages,
      apiKeys,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // A question's slot write binds its Wait (A6): `waits` and `events`.
    await h.client!.exec(pgliteWaitsDdl());
    await h.client!.exec(
      `alter table notifications alter column status set default 'unread'`
    );
    await h.client!.exec(
      `alter table notification_preferences alter column enabled set default true`
    );
    // 0290 — the conflict target of the push-prefs upsert.
    await h.client!.exec(
      `create unique index notif_prefs_user_pod_unique on notification_preferences (user_id) where workspace_id is null`
    );
    await q(
      `insert into users (id, email, name, timezone) values ($1, 'a@example.test', 'Antoine', 'UTC'), ($2, 'agent@example.test', 'Claude Code', 'UTC')`,
      [USER, AGENT]
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(async () => {
    h.pushes.length = 0;
    await q(`delete from notifications`);
    await q(`delete from notification_preferences`);
    await q(`delete from proposals`);
    await q(`delete from api_keys`);
  });

  // ── 1. proposal pushes only when blocking ──────────────────────────────────
  it("a proposal filed from an OPEN session the agent named pushes, as a normal push", async () => {
    const p = await seedProposal({ sessionId: await seedSession("active") });
    expect(await proposalCreated(p)).toBeTruthy();
    expect(h.pushes).toHaveLength(1);
    expect(h.pushes[0]).toMatchObject({
      // Push levels (decision 9bc9f75c): waiting on you is not breaking Focus.
      interruptionLevel: "active",
      channelId: "needs-you",
      sound: "default",
      data: { pushCategory: "decision-blocking", kind: "proposal", id: p },
    });
  });

  it("a DERIVED receipt session blocks nothing — row written, no push", async () => {
    const p = await seedProposal({
      sessionId: await seedSession("active"),
      derived: true,
    });
    expect(await proposalCreated(p)).toBeTruthy();
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("a CLOSED session blocks nothing — no push", async () => {
    const p = await seedProposal({ sessionId: await seedSession("closed") });
    await proposalCreated(p);
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("a STALE session still blocks: the agent filing from it is back", async () => {
    const p = await seedProposal({ sessionId: await seedSession("stale") });
    await proposalCreated(p);
    expect(h.pushes).toHaveLength(1);
  });

  // Measured boundary: removing clause 3 (`agent_user_id` required) leaves
  // this GREEN — clause 5 ("the agent's newest proposal is here") also finds
  // no agent for a person's proposal. Clause 3 is kept as the explicit rule.
  it("a PERSON's own proposal blocks no agent — no push", async () => {
    const p = await seedProposal({
      sessionId: await seedSession("active"),
      agentUserId: null,
    });
    await proposalCreated(p);
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("an agent last seen 2h ago is not waiting — no push; seen 1 min ago — push", async () => {
    await agentSeen(120);
    const stale = await seedProposal({
      sessionId: await seedSession("active"),
    });
    await proposalCreated(stale);
    expect(h.pushes).toHaveLength(0);

    await agentSeen(1);
    const fresh = await seedProposal({
      sessionId: await seedSession("active"),
    });
    await proposalCreated(fresh);
    expect(h.pushes).toHaveLength(1);
  });

  it("an agent that moved on to ANOTHER session is not waiting here — no push", async () => {
    const here = await seedSession("active");
    const p = await seedProposal({
      sessionId: here,
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await seedProposal({ sessionId: await seedSession("active") }); // newer, elsewhere
    await proposalCreated(p);
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("a proposal with no session (pod-wide recommendation shape) — no push", async () => {
    const p = await seedProposal({ sessionId: null });
    await proposalCreated(p);
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("a per-TYPE 'all' rule the person set still forces the push", async () => {
    await q(
      `insert into notification_preferences (id, user_id, workspace_id, enabled, routing_rules) values ($1, $2, null, true, $3::jsonb)`,
      [randomUUID(), USER, JSON.stringify({ "proposal.created": "all" })]
    );
    const p = await seedProposal({ sessionId: null });
    await proposalCreated(p);
    expect(h.pushes).toHaveLength(1);
  });

  // ── 2. categories are the person's ────────────────────────────────────────
  it("turning a category off stops its pushes; the tray row still lands", async () => {
    await writePushPrefs(USER, { categories: { "decision-blocking": false } });
    const p = await seedProposal({ sessionId: await seedSession("active") });
    await proposalCreated(p);
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("a per-TYPE 'all' rule on a WORKSPACE override row does NOT force a push", async () => {
    await q(
      `insert into notification_preferences (id, user_id, workspace_id, enabled, routing_rules) values ($1, $2, $3, true, $4::jsonb)`,
      [
        randomUUID(),
        USER,
        WORKSPACE,
        JSON.stringify({ "proposal.created": "all" }),
      ]
    );
    const p = await seedProposal({ sessionId: null });
    await proposalCreated(p);
    expect(await rowsFor(p)).toHaveLength(1);
    expect(h.pushes).toHaveLength(0);
  });

  it("a workspace override row does not shadow the pod-wide push prefs", async () => {
    await writePushPrefs(USER, { categories: { "decision-blocking": false } });
    await q(
      `insert into notification_preferences (id, user_id, workspace_id, enabled, routing_rules, push_prefs) values ($1, $2, $3, true, '{}'::jsonb, '{}'::jsonb)`,
      [randomUUID(), USER, WORKSPACE]
    );
    const p = await seedProposal({ sessionId: await seedSession("active") });
    await proposalCreated(p);
    expect(h.pushes).toHaveLength(0);
  });

  it("writes MERGE: a second category does not erase the first; bad keys are dropped", async () => {
    await writePushPrefs(USER, { categories: { "decision-blocking": false } });
    await writePushPrefs(USER, {
      categories: { system: true, bogus: true } as never,
    });
    expect(await readPushPrefs(USER)).toEqual({
      categories: { "decision-blocking": false, system: true },
    });
    const pod = await q<{ n: number }>(
      `select count(*)::int as n from notification_preferences where user_id = $1 and workspace_id is null`,
      [USER]
    );
    expect(pod.rows[0]!.n).toBe(1);
  });

  // ── 3. the blocking ask's push, and its quick answer through the real door ─
  it("a typed confirm ask pushes to the ASK with a quick answer that answers it", async () => {
    process.env.PUBLIC_URL = "http://pod.example.test/";
    const sessionId = await seedSession("active");
    const ask: Ask = { mode: "confirm", prompt: "Casual tone?" };
    const r = await blockExpectedOutput({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "Tone",
      blockedReason: "decision",
      why: "casual or formal",
      ask,
    } as Parameters<typeof blockExpectedOutput>[0]);
    expect(r.status).toBe("blocked");

    expect(h.pushes).toHaveLength(1);
    const push = h.pushes[0] as {
      interruptionLevel: string;
      threadId: string;
      categoryId: string;
      data: Record<string, unknown>;
    };
    expect(push.interruptionLevel).toBe("active");
    // The body shows the question Yes/No answers: the PROMPT, not the why.
    expect((push as unknown as { body: string }).body).toBe(
      "Tone: Casual tone?"
    );
    expect(push.threadId).toBe(sessionId);
    expect(push.categoryId).toBe("ask-confirm");
    expect(push.data).toMatchObject({
      pushCategory: "blocking-ask",
      kind: "owed",
      id: sessionId,
      slot: "Tone",
    });
    // Which pod sent it — relay refuses a quick answer after a pod switch.
    expect(push.data.podUrl).toBe("https://pod.example.test");
    const quick = push.data.quickAnswer as PushQuickAnswer;
    expect(quick.askFingerprint).toBe(askFingerprint(ask));

    // THE SEAM: what the lock screen sends, unchanged, through the owed
    // page's own answer service.
    delete process.env.PUBLIC_URL;
    const yes = quick.actions.find((a) => a.id === "yes")!;
    const answered = await answerSessionSlot({
      sessionId: quick.sessionId,
      userId: USER,
      expectedLabel: quick.expectedLabel,
      value: yes.value,
      askFingerprint: quick.askFingerprint,
    });
    expect(answered.status).toBe("answered");
  });

  it("a choose-recommended push names the recommended option in its body", async () => {
    const sessionId = await seedSession("active");
    await blockExpectedOutput({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "Tone",
      blockedReason: "decision",
      why: "casual or formal",
      ask: {
        mode: "choose",
        options: [{ label: "Casual", recommended: true }, { label: "Formal" }],
      },
    } as Parameters<typeof blockExpectedOutput>[0]);
    const push = h.pushes[0] as {
      body: string;
      categoryId: string;
      data: Record<string, unknown>;
    };
    expect(push.categoryId).toBe("ask-choose-recommended");
    // PUBLIC_URL unset ⇒ no podUrl (relay answers as before), never a guess.
    expect(push.data).not.toHaveProperty("podUrl");
    expect(push.body).toBe("Tone: casual or formal\nRecommended: Casual");
  });

  const blockAct = async (sessionId: string, ask: Ask) => {
    h.pushes.length = 0;
    const r = await blockExpectedOutput({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "Tone",
      blockedReason: "decision",
      why: "rotate the key",
      ask,
    } as Parameters<typeof blockExpectedOutput>[0]);
    expect(r.status).toBe("blocked");
    return (h.pushes[0]!.data as { quickAnswer: PushQuickAnswer }).quickAnswer;
  };

  it("an act ask's 'I did it' attests through the fingerprint-bound attest door", async () => {
    const sessionId = await seedSession("active");
    const quick = await blockAct(sessionId, { mode: "act", steps: ["Rotate"] });
    expect(quick).toMatchObject({ door: "attest", category: "ask-act" });
    const r = await attestSessionSlot({
      sessionId: quick.sessionId,
      userId: USER,
      expectedLabel: quick.expectedLabel,
      askFingerprint: quick.askFingerprint,
    });
    expect(r.status).toBe("attested");
  });

  it("a re-asked slot refuses the stale 'I did it' (ask_changed), attesting nothing", async () => {
    const sessionId = await seedSession("active");
    const quick = await blockAct(sessionId, { mode: "act", steps: ["Rotate"] });
    // The agent re-asks the same slot with a different act.
    await q(
      `update focus_sessions set expected_outputs = jsonb_set(expected_outputs, '{0,ask}', $1::jsonb) where id = $2`,
      [JSON.stringify({ mode: "act", steps: ["Revoke instead"] }), sessionId]
    );
    const r = await attestSessionSlot({
      sessionId,
      userId: USER,
      expectedLabel: quick.expectedLabel,
      askFingerprint: quick.askFingerprint,
    });
    expect(r.status).toBe("ask_changed");
    const row = await q<{ s: string }>(
      `select expected_outputs->0->>'status' as s from focus_sessions where id = $1`,
      [sessionId]
    );
    expect(row.rows[0]!.s).not.toBe("done");
  });

  // ── 4. push levels (founder decision 9bc9f75c, 2026-11-04) ────────────────
  const blockAsk = (sessionId: string, ask: Ask) =>
    blockExpectedOutput({
      sessionId,
      userId: USER,
      agentUserId: AGENT,
      expectedLabel: "Tone",
      blockedReason: "decision",
      why: "casual or formal",
      ask,
    } as Parameters<typeof blockExpectedOutput>[0]);

  it("an ask due within the hour breaks through Focus; one due tomorrow does not", async () => {
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const later = new Date(Date.now() + 26 * 3_600_000).toISOString();
    await blockAsk(await seedSession("active"), {
      mode: "confirm",
      prompt: "Casual tone?",
      answerBy: soon,
    } as Ask);
    await blockAsk(await seedSession("active"), {
      mode: "confirm",
      prompt: "Casual tone?",
      answerBy: later,
    } as Ask);
    expect(h.pushes).toHaveLength(2);
    expect(h.pushes[0]).toMatchObject({
      interruptionLevel: "time-sensitive",
      channelId: "breaks-focus",
    });
    expect(h.pushes[1]).toMatchObject({
      interruptionLevel: "active",
      channelId: "needs-you",
    });
  });

  it("an ask back from Later is told again at its level, not swallowed by the session's earlier push (founder D3)", async () => {
    const sessionId = await seedSession("active");
    await blockAsk(sessionId, { mode: "confirm", prompt: "Casual tone?" });
    expect(h.pushes).toHaveLength(1);
    const until = new Date(Date.now() + 3 * 3_600_000);
    await setAskLater({
      sessionId,
      userId: USER,
      expectedLabel: "Tone",
      until,
      schedule: async () => undefined,
    });
    // The job runs at its time (pg-boss `startAfter`); here, directly.
    expect(
      await runAskLaterReturn({
        sessionId,
        label: "Tone",
        laterUntil: until.toISOString(),
      })
    ).toEqual({ status: "told" });
    expect(h.pushes).toHaveLength(2);
    expect(h.pushes[1]).toMatchObject({
      interruptionLevel: "active",
      channelId: "needs-you",
    });
    // A second delivery of the same return is still one push.
    await runAskLaterReturn({
      sessionId,
      label: "Tone",
      laterUntil: until.toISOString(),
    });
    expect(h.pushes).toHaveLength(2);
  });

  it("one agent breaks through Focus once a day: its next due-soon ask is a normal push (review 5 Nov 2026)", async () => {
    const soon = () => new Date(Date.now() + 20 * 60_000).toISOString();
    for (let i = 0; i < 2; i++) {
      await blockAsk(await seedSession("active"), {
        mode: "confirm",
        prompt: "Casual tone?",
        answerBy: soon(),
      } as Ask);
    }
    expect(h.pushes).toHaveLength(2);
    expect(h.pushes[0]).toMatchObject({
      interruptionLevel: "time-sensitive",
      channelId: "breaks-focus",
    });
    // The same agent's second due-soon ask that day: a normal push.
    expect(h.pushes[1]).toMatchObject({
      interruptionLevel: "active",
      channelId: "needs-you",
    });
  });

  it("a due-soon ask past the budget is held back by the person's daily cap like any other push", async () => {
    const soon = () => new Date(Date.now() + 20 * 60_000).toISOString();
    for (let i = 0; i < PUSH_DAILY_CAP + 2; i++) {
      await blockAsk(await seedSession("active"), {
        mode: "confirm",
        prompt: "Casual tone?",
        answerBy: soon(),
      } as Ask);
    }
    // The first breaks through and is never capped; the rest are normal
    // pushes, and the cap holds the ones past it.
    expect(h.pushes).toHaveLength(PUSH_DAILY_CAP);
  });

  it("an answerBy already past is refused at write: nothing is asked, nothing rings", async () => {
    const sessionId = await seedSession("active");
    const result = await blockAsk(sessionId, {
      mode: "confirm",
      prompt: "Casual tone?",
      answerBy: new Date(Date.now() - 60_000).toISOString(),
    } as Ask);
    expect(result).toMatchObject({ status: "ask_refused" });
    expect(h.pushes).toHaveLength(0);
  });

  it("an agent has no push limit by default; the limit its person sets holds back its pushes past it", async () => {
    // Default: no limit — three asks, three pushes, each stamped with AGENT.
    for (let i = 0; i < 3; i++) {
      await blockAsk(await seedSession("active"), {
        mode: "confirm",
        prompt: "Casual tone?",
      });
    }
    expect(h.pushes).toHaveLength(3);
    const stamped = await q<{ n: number }>(
      `select count(*)::int as n from notifications where push_agent_id = $1 and pushed_at is not null`,
      [AGENT]
    );
    expect(stamped.rows[0]!.n).toBe(3);

    // The person limits AGENT to 1 a day (under their own budget of 3, so
    // only the agent's limit can hold the push back).
    await q(
      `update users set agent_metadata = '{"pushDailyLimit": 1}'::jsonb where id = $1`,
      [AGENT]
    );
    try {
      await q(`delete from notifications`);
      h.pushes.length = 0;
      await blockAsk(await seedSession("active"), {
        mode: "confirm",
        prompt: "Casual tone?",
      });
      await blockAsk(await seedSession("active"), {
        mode: "confirm",
        prompt: "Casual tone?",
      });
      expect(h.pushes).toHaveLength(1);
      const rows = await q<{ total: number; pushed: number }>(
        `select count(*)::int as total, count(pushed_at)::int as pushed from notifications where type = 'session.needs_you'`
      );
      // Both asks land in the bell; only one rang the phone.
      expect(rows.rows[0]).toEqual({ total: 2, pushed: 1 });
    } finally {
      await q(`update users set agent_metadata = null where id = $1`, [AGENT]);
    }
  });
});
