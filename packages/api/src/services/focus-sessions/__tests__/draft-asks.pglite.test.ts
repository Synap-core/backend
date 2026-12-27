/**
 * DRAFT ASKS, driven through the REAL doors against PGlite (founder decision
 * 2026-09-27, "draft row carries its asks"):
 *
 *   - the read: `listOwedSlots({ onlyDrafts })` returns a pending draft's owed
 *     slots and nothing else; `excludeDrafts` keeps hiding them individually;
 *     `listDraftAskSlots` names the starting agent off the session roster;
 *   - ANSWERING an ask on a pending draft accepts it through the ONE door
 *     (`acceptFromTriage`: `metadata.triage.acceptedAt` + one accepted
 *     event), after which its asks list individually and the draft row's
 *     input is empty;
 *   - ATTESTING ("I did this") accepts it too;
 *   - "Not mine" (unblock) does NOT;
 *   - a second answer is a no-op on acceptance (no second stamp, no event);
 *   - a person's own session is never stamped;
 *   - an agent's session is BORN OPEN now (founder decision 6207d8da, 22 Dec
 *     2026, `born-open.ts`): its asks list individually from birth, never in
 *     the draft lens. A draft exists only when the start asked for one
 *     (`draft: true`) or a run is held; the rows below seed such drafts.
 *
 * Harness copied from `ask-doors.pglite.test.ts` (same stubs, same reasons).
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
  /** Make the answer door's post-commit steps throw (best-effort tail). */
  failPost: false,
  failWake: false,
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
        proposals: actual.proposals as never,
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
vi.mock("../../../utils/channel-visibility.js", async () => {
  const { sql } = await import("drizzle-orm");
  return { channelVisibilityWhere: () => sql`true` };
});
vi.mock("../../../lib/event-helpers.js", () => ({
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
    if (h.failWake) throw new Error("pg-boss is down");
    h.triggers.push(p);
    return true;
  },
}));
vi.mock("../../messaging/post-message.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../messaging/post-message.js")>();
  return {
    ...actual,
    postChannelMessage: async (
      p: Parameters<typeof actual.postChannelMessage>[0]
    ) => {
      if (h.failPost && p.idempotencyKey?.startsWith("slot-answer:")) {
        throw new Error("room insert failed");
      }
      return actual.postChannelMessage(p);
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  notifications,
  notificationPreferences,
  users,
  channels,
  channelMembers,
  messages,
  apiKeys,
  proposals,
  workspaces,
  workspaceMembers,
  podMembers,
  projectMembers,
  chatTurns,
  events,
  playbookRuns,
  eventOutbox,
  lifecycleTransitionOutbox,
} from "@synap/database";
import { FOCUS_SESSION_TRIAGE_ACCEPTED_EVENT_TYPE } from "../lifecycle-events.js";
import { answerSessionSlot, attestSessionSlot } from "../session-answer.js";
import { unblockExpectedOutput } from "../block-output.js";
import { listOwedSlots } from "../owed-outputs.js";
import { listDraftAskSlots } from "../draft-asks.js";
import { bornOpenReceipt } from "../born-open.js";
import {
  asksYouSessionIds,
  listNeedsYouOwed,
} from "../../signals/needs-you-owed.js";
import {
  foldOwedByPerson,
  readOwedByPersonSlots,
} from "../../discover/owed-by-person.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const OWNER = "11111111-1111-4111-8111-111111111111";
const EXT_AGENT = "44444444-4444-4444-8444-444444444444";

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

const ASK_A = "Pick a region";
const ASK_B = "Stripe key";
const POD_WIDE = { workspaceLens: undefined, projectLens: undefined };

/**
 * An owed stamp `hours` ago, on the REAL clock: the needs-you rule ages an ask
 * into Review later after 7 days (decision E), so a fixed date would drift out
 * of the headline as the calendar moves.
 */
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

async function seedSession(opts: {
  origin: "agent" | "human";
  owed: string[];
  /** Owed labels that carry a stored `confirm` ask (the rest carry none). */
  asks?: string[];
  agentIds?: string[];
  /** The row's metadata (default `{}`: a draft, as `draft: true` writes it). */
  metadata?: Record<string, unknown>;
}): Promise<{ sessionId: string }> {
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
    ...opts.owed.map((label, i) => ({
      kind: "document",
      label,
      owner: "human",
      // Not `decision`: these asks are answered in words and attested; an
      // ask-less decision answers Yes / No only (#12).
      blockedReason: "credential",
      why: `why ${label}`,
      // Later labels are newer, as the fixed dates were.
      owedSince: hoursAgo(10 - i),
      ...(opts.asks?.includes(label)
        ? { ask: { mode: "confirm", prompt: `ok ${label}?` } }
        : {}),
    })),
    { kind: "document", label: "Agent work" },
  ];
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, expected_outputs, agent_ids, metadata, criteria, channel_id, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3, $4::jsonb, $5, $7::jsonb, '[]'::jsonb, $6, now(), now(), now())`,
    [
      sessionId,
      OWNER,
      opts.origin,
      JSON.stringify(slots),
      opts.agentIds ?? [EXT_AGENT],
      channelId,
      JSON.stringify(opts.metadata ?? {}),
    ]
  );
  return { sessionId };
}

const triageOf = async (sessionId: string) =>
  (
    await q<{ metadata: { triage?: { acceptedAt?: string } } }>(
      `select metadata from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.metadata.triage;
const accepts = () =>
  h.events.filter((e) => e.type === FOCUS_SESSION_TRIAGE_ACCEPTED_EVENT_TYPE);
const owedIn = async (sessionId: string, lens: "exclude" | "only") =>
  (
    await listOwedSlots({
      userId: OWNER,
      scope: POD_WIDE,
      limit: 100,
      ...(lens === "exclude" ? { excludeDrafts: true } : { onlyDrafts: true }),
    })
  )
    .filter((s) => s.sessionId === sessionId)
    .map((s) => s.label)
    .sort();

describe("draft asks: the read and acceptance on engagement", () => {
  beforeAll(async () => {
    for (const t of [
      eventOutbox,
      lifecycleTransitionOutbox,
      focusSessions,
      notifications,
      notificationPreferences,
      users,
      channels,
      channelMembers,
      messages,
      apiKeys,
      proposals,
      // The roster's proposal read carries the `userVisibleWhere` floor.
      workspaces,
      workspaceMembers,
      podMembers,
      projectMembers,
      // The needs-you rule's facts (agent evidence, proposal waits).
      chatTurns,
      events,
      playbookRuns,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // The needs-you clock reads the agent clock's projection (0550): its
    // table and triggers, from the migrations, as on a pod.
    await installEventProjections((s) => h.client!.exec(s));
    // A question's slot write binds its Wait (A6): `waits` and `events`.
    await h.client!.exec(pgliteWaitsDdl());
    await q(
      `insert into users (id, email, name, timezone, user_type, agent_type) values
        ($1, 'a@example.test', 'Antoine', 'UTC', 'human', null),
        ($2, 'c@example.test', 'Claude Code', 'UTC', 'agent', 'claude-code')`,
      [OWNER, EXT_AGENT]
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(() => {
    h.events.length = 0;
    h.effects.length = 0;
    h.triggers.length = 0;
  });

  it("an agent's session BORN OPEN: its asks list individually from birth, never in the draft lens", async () => {
    const { sessionId } = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
      metadata: bornOpenReceipt({ acceptedBy: OWNER, agentStarted: true }),
    });
    expect(await owedIn(sessionId, "exclude")).toEqual([ASK_A, ASK_B].sort());
    expect(await owedIn(sessionId, "only")).toEqual([]);
    expect(await triageOf(sessionId)).toMatchObject({ via: "agent_start" });
  });

  it("the read: a draft's asks are ONLY in the draft lens, with the starter named", async () => {
    const { sessionId } = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
    });
    expect(await owedIn(sessionId, "only")).toEqual([ASK_A, ASK_B].sort());
    expect(await owedIn(sessionId, "exclude")).toEqual([]);
    const draft = await listDraftAskSlots({
      userId: OWNER,
      scope: POD_WIDE,
      limit: 100,
    });
    expect(draft.slots.filter((s) => s.sessionId === sessionId)).toHaveLength(
      2
    );
    expect(draft.starterNames.get(sessionId)).toBe("Claude Code");
  });

  /**
   * FOUNDER DECISION 2026-10-22: a blocking question an agent asks (an owed
   * slot WITH an ask) counts in Needs you even on an undecided draft; the
   * draft's ask-less slots stay out. ONE predicate (`listNeedsYouOwed`) feeds
   * the count, the list and the homes' `asksYouSessionIds`, so all three move
   * together. Live case: session 6fbc2b5c's Q4/Q5/Q8 sat on a draft and
   * reached no Needs-you surface.
   */
  it("NEEDS YOU: a draft's ASKS count, its ask-less slots do not — one predicate for list and homes", async () => {
    const draft = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
      asks: [ASK_A],
    });
    const needsYou = (
      await listNeedsYouOwed({ userId: OWNER, scope: POD_WIDE, limit: 100 })
    ).filter((s) => s.sessionId === draft.sessionId);
    expect(needsYou.map((s) => s.label)).toEqual([ASK_A]);
    expect(needsYou[0]!.ask).toMatchObject({ mode: "confirm" });
    expect(await asksYouSessionIds(OWNER, [draft.sessionId])).toEqual(
      new Set([draft.sessionId])
    );
    // The draft row (Proposed) still stands for the draft.
    expect(await owedIn(draft.sessionId, "only")).toEqual(
      [ASK_A, ASK_B].sort()
    );
  });

  it("NEEDS YOU: a draft with NO ask stays out entirely (homes agree)", async () => {
    const draft = await seedSession({ origin: "agent", owed: [ASK_B] });
    const needsYou = (
      await listNeedsYouOwed({ userId: OWNER, scope: POD_WIDE, limit: 100 })
    ).filter((s) => s.sessionId === draft.sessionId);
    expect(needsYou).toEqual([]);
    expect(await asksYouSessionIds(OWNER, [draft.sessionId])).toEqual(
      new Set()
    );
  });

  it("NEEDS YOU: an ask-less DECISION slot counts as its derived Yes / No (effectiveSlotAsk)", async () => {
    const draft = await seedSession({ origin: "agent", owed: [] });
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        draft.sessionId,
        JSON.stringify([
          {
            kind: "decision",
            label: "Ship it?",
            owner: "human",
            blockedReason: "decision",
            why: "Ship it?",
            owedSince: hoursAgo(5),
          },
        ]),
      ]
    );
    const needsYou = (
      await listNeedsYouOwed({ userId: OWNER, scope: POD_WIDE, limit: 100 })
    ).filter((s) => s.sessionId === draft.sessionId);
    expect(needsYou.map((s) => s.label)).toEqual(["Ship it?"]);
  });

  it("ANSWERING a draft's ask still accepts the draft (accept-on-engagement)", async () => {
    const draft = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
      asks: [ASK_A],
    });
    const r = await answerSessionSlot({
      sessionId: draft.sessionId,
      userId: OWNER,
      expectedLabel: ASK_A,
      value: { type: "confirm", confirmed: true },
    });
    expect(r.status).toBe("answered");
    expect(typeof (await triageOf(draft.sessionId))?.acceptedAt).toBe("string");
    expect(accepts()).toHaveLength(1);
    // Accepted: no longer a draft; its remaining slot is plain needs-you.
    expect(await owedIn(draft.sessionId, "only")).toEqual([]);
    const needsYou = (
      await listNeedsYouOwed({ userId: OWNER, scope: POD_WIDE, limit: 100 })
    ).filter((s) => s.sessionId === draft.sessionId);
    expect(needsYou.map((s) => s.label)).toEqual([ASK_B]);
  });

  /**
   * orient's `owedByPerson` SEAM (live 2026-10-22: the founder's three owed
   * decisions sat on an agent draft and no orient section named them). Reads
   * the ONE needs-you predicate: a draft's asks make it a "needs-you" row;
   * a draft owing only ask-less slots is a "proposed" row; a slot is never
   * counted twice.
   */
  it("orient owedByPerson: the needs-you predicate, one row per session, each naming its inbox", async () => {
    const asking = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
      asks: [ASK_A],
    });
    const quiet = await seedSession({ origin: "agent", owed: [ASK_B] });
    const own = await seedSession({ origin: "human", owed: [ASK_A] });
    const folded = foldOwedByPerson({
      ...(await readOwedByPersonSlots(OWNER)),
      link: (id) => `/open/${id}`,
      limit: 1000,
      // A day after the seeds: the predicate under test, not the 7-day
      // Review later fold the real clock would apply to 2026-09-27 asks.
      now: new Date("2026-09-28T00:00:00.000Z"),
    });
    const rowOf = (id: string) =>
      folded.items.filter((i) => i.sessionId === id);
    expect(rowOf(asking.sessionId)).toEqual([
      expect.objectContaining({ inbox: "needs-you", owed: 2, asks: 1 }),
    ]);
    expect(rowOf(quiet.sessionId)).toEqual([
      expect.objectContaining({ inbox: "proposed", owed: 1, asks: 0 }),
    ]);
    expect(rowOf(own.sessionId)).toEqual([
      expect.objectContaining({ inbox: "needs-you", owed: 1 }),
    ]);
  });

  it("a person's own session is never in the draft lens (and never stamped by an answer)", async () => {
    const { sessionId } = await seedSession({ origin: "human", owed: [ASK_A] });
    expect(await owedIn(sessionId, "only")).toEqual([]);
    expect(await owedIn(sessionId, "exclude")).toEqual([ASK_A]);
    const r = await answerSessionSlot({
      sessionId,
      userId: OWNER,
      expectedLabel: ASK_A,
      text: "EU",
    });
    expect(r.status).toBe("answered");
    expect(await triageOf(sessionId)).toBeUndefined();
    expect(accepts()).toHaveLength(0);
  });

  it("ANSWERING an ask accepts the draft: its other asks now list individually", async () => {
    const { sessionId } = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
    });
    const r = await answerSessionSlot({
      sessionId,
      userId: OWNER,
      expectedLabel: ASK_A,
      text: "EU",
    });
    expect(r.status).toBe("answered");
    const triage = await triageOf(sessionId);
    expect(typeof triage?.acceptedAt).toBe("string");
    expect(accepts()).toHaveLength(1);
    // The draft row's input is gone; the remaining ask is its own row now.
    expect(await owedIn(sessionId, "only")).toEqual([]);
    expect(await owedIn(sessionId, "exclude")).toEqual([ASK_B]);

    // A second answer is a no-op on acceptance: same stamp, no second event.
    const again = await answerSessionSlot({
      sessionId,
      userId: OWNER,
      expectedLabel: ASK_B,
      text: "sk_test is in the vault",
    });
    expect(again.status).toBe("answered");
    expect((await triageOf(sessionId))?.acceptedAt).toBe(triage?.acceptedAt);
    expect(accepts()).toHaveLength(1);
  });

  it("ATTESTING ('I did this') accepts the draft", async () => {
    const { sessionId } = await seedSession({ origin: "agent", owed: [ASK_A] });
    const r = await attestSessionSlot({
      sessionId,
      userId: OWNER,
      expectedLabel: ASK_A,
    });
    expect(r.status).toBe("attested");
    expect(typeof (await triageOf(sessionId))?.acceptedAt).toBe("string");
    expect(accepts()).toHaveLength(1);
  });

  it("'Not mine' (unblock) does NOT accept the draft", async () => {
    const { sessionId } = await seedSession({
      origin: "agent",
      owed: [ASK_A, ASK_B],
    });
    const r = await unblockExpectedOutput({
      sessionId,
      userId: OWNER,
      expectedLabel: ASK_A,
    });
    expect(r.status).not.toBe("not_found");
    expect(await triageOf(sessionId)).toBeUndefined();
    expect(accepts()).toHaveLength(0);
    // Still a draft: the remaining ask stays folded under the draft row.
    expect(await owedIn(sessionId, "only")).toEqual([ASK_B]);
  });
});
