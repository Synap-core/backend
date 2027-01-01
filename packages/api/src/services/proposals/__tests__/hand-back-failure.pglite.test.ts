/**
 * A FAILED REQUEST GOES BACK TO THE AI THAT ASKED (founder, 3 Dec 2026,
 * decisions A1, A2 and A4 of the errors design), on one PGlite.
 *
 * Through the REAL hand-back (`handBackFailedApproval`), the REAL wake door
 * (`wakeSessionHolder`: the room note, the wake cap) and the REAL needs-you
 * classifier (`classifyPendingProposals`) over the row as the database holds
 * it afterwards:
 *  - a failure of each of the five classes the AI can fix, filed in an active
 *    session an AI works, is stamped `ai`, its AI is woken ONCE with why and
 *    what to do (never the agent-only detail), and the row leaves needs-you;
 *  - a class outside the five, or no session, stays with the person;
 *  - the third failure of one class goes to the person, and nobody is woken;
 *  - past the wake cap the note is still delivered, without a wake;
 *  - the same failure handled twice does nothing the second time;
 *  - the trail: one `proposal.failure_handled.completed` event by the pod.
 *
 * Stubbed, and why (as `hold-resume-wake.pglite.test.ts`): the IS turn door
 * (`triggerAutoRespond`, CAPTURED: the call is what is under test), event
 * fan-out and realtime transports, the channel visibility predicate.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    triggers: [] as Array<Record<string, unknown>>,
    /** Open real transactions (a rollback is under test). */
    realTransactions: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        const open = db.transaction.bind(db);
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => (state.realTransactions ? open(fn as never) : fn(db));
        state.db = db;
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
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: vi.fn(async () => 0),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 1, revoked: 0, failed: 0 }),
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
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.triggers.push(p);
    return true;
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { AI_FIXABLE_FAILURE_CLASSES } from "@synap-core/types/proposals/failure-handling";
import { resolveProposalAttention } from "@synap-core/types/proposals/attention";
import {
  FAILURE_HANDLED_EVENT_TYPE,
  handBackFailedApproval,
} from "../hand-back-failure.js";
import { classifyPendingProposals } from "../proposal-needs-you.js";
import { notifyUnseenApprovalFailure } from "../unseen-approval-failure.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

// Synthetic ids: this repository is public.
const OWNER = randomUUID();
const POD_AGENT = randomUUID();
const SECRET_DETAIL = "Upstream 422: field email is required (raw)";

async function session(
  status = "active"
): Promise<{ sessionId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at)
     values ($1, $2, 'group', 'Add contacts', now(), now())`,
    [channelId, OWNER]
  );
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, channel_id, started_at, created_at, updated_at)
     values ($1, $2, 'Add contacts', 'Add contacts', $3, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $4, $5, now(), now(), now())`,
    [sessionId, OWNER, status, [POD_AGENT], channelId]
  );
  return { sessionId, channelId };
}

/** A request whose approval failed, as the approve door writes it. */
async function failed(opts: {
  errorClass: string;
  sessionId?: string | null;
  revisionHistory?: unknown[];
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, agent_user_id, created_by, reviewed_by, reviewed_at, rejection_reason, revision_history, created_at, updated_at)
     values ($1, 'entity', null, 'create', $2::jsonb, 'approval_failed', $3, $4, $4, $5, now(), 'Couldn’t apply: something it needs is missing.', $6::jsonb, now(), now())`,
    [
      id,
      JSON.stringify({
        actsWithAccountOf: null,
        title: "Ada Lovelace",
        failure: {
          errorClass: opts.errorClass,
          missingFields: ["email"],
          detail: SECRET_DETAIL,
          errorId: randomUUID(),
        },
      }),
      opts.sessionId ?? null,
      POD_AGENT,
      OWNER,
      JSON.stringify(opts.revisionHistory ?? []),
    ]
  );
  return id;
}

const rowOf = async (id: string) =>
  (
    await q<{
      id: string;
      status: string;
      proposal_type: string;
      session_id: string | null;
      data: Record<string, any>;
    }>(
      `select id, status, proposal_type, session_id, data from proposals where id = $1`,
      [id]
    )
  ).rows[0]!;
const roomOf = async (channelId: string) =>
  (
    await q<{ role: string; content: string }>(
      `select role, content from messages where channel_id = $1 order by timestamp`,
      [channelId]
    )
  ).rows;
const eventsOf = async (id: string) =>
  (
    await q<{
      type: string;
      source: string;
      session_id: string | null;
      data: any;
    }>(
      // Owed with the stamp (`event_outbox`); its delivery appends the log row.
      `select type, payload->>'source' as source, payload->>'sessionId' as session_id,
              payload->'data' as data
       from event_outbox where type = $2 and subject_key = $1`,
      [`proposal:${id}`, FAILURE_HANDLED_EVENT_TYPE]
    )
  ).rows;

/** The needs-you class the groups door reads for this row, from the DB row. */
async function needsYouClassOf(id: string) {
  const r = await rowOf(id);
  const classes = await classifyPendingProposals(
    [
      {
        id: r.id,
        status: r.status,
        proposalType: r.proposal_type,
        sessionId: r.session_id,
        data: r.data,
        createdAt: new Date(),
      },
    ],
    { userId: OWNER }
  );
  return classes.get(id) ?? null;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Researcher', 'r@x', 'agent', 'researcher', '{}'::jsonb, $2)`,
    [POD_AGENT, OWNER]
  );
}, 120_000);

beforeEach(() => {
  h.triggers = [];
});

describe("a failure the AI can fix is handed back to it", () => {
  it.each(AI_FIXABLE_FAILURE_CLASSES.map((c) => [c]))(
    "%s: stamped ai, its AI woken once with why and what to do, out of needs-you",
    async (errorClass) => {
      const { sessionId, channelId } = await session();
      const id = await failed({ errorClass, sessionId });
      // Before: the person's decision, in the headline.
      expect(await needsYouClassOf(id)).toBeNull();

      const r = await handBackFailedApproval(id);
      expect(r).toMatchObject({ status: "stamped", wake: "woken" });

      const row = await rowOf(id);
      expect(row.status).toBe("approval_failed");
      expect(row.data.failure.handling).toMatchObject({
        owner: "ai",
        why: "returned",
        errorClass,
        errorId: row.data.failure.errorId,
        returns: { [errorClass]: 1 },
      });
      // The cause itself is untouched beside the stamp.
      expect(row.data.failure.errorClass).toBe(errorClass);

      // ONE turn for the agent working the session, told why and what to do.
      expect(h.triggers).toHaveLength(1);
      expect(h.triggers[0]).toMatchObject({
        channelId,
        focusSessionId: sessionId,
        agentType: "researcher",
      });
      const said = String(h.triggers[0]!.content);
      expect(said).toContain(`proposal ${id}`);
      expect(said).toContain("synap_revise_proposal");
      expect(said).toMatch(/BEGIN UNTRUSTED CONTENT[\s\S]*Missing: email/);
      // The agent-only raw error reaches no room.
      const room = await roomOf(channelId);
      expect(room).toHaveLength(1);
      expect(room[0]!.role).toBe("system");
      expect(room[0]!.content).not.toContain(SECRET_DETAIL);

      // Out of the person's count: the attention rule and the classifier.
      expect(
        resolveProposalAttention({ status: row.status, data: row.data })
      ).toBe("notice");
      expect(await needsYouClassOf(id)).toBe("working");

      // The trail, by the pod, on the session.
      const ev = await eventsOf(id);
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({
        type: FAILURE_HANDLED_EVENT_TYPE,
        source: "system",
        session_id: sessionId,
      });
      expect(ev[0]!.data).toMatchObject({ owner: "ai", why: "returned" });
    }
  );

  it("one that already removed records stays with the person: the AI is never told nothing was applied", async () => {
    const { sessionId } = await session();
    const id = await failed({ errorClass: "validation", sessionId });
    await q(
      `update proposals set data = data || '{"outcomes":{"r1":{"outcome":"applied","at":"2026-12-29"}}}'::jsonb where id = $1`,
      [id]
    );
    expect((await handBackFailedApproval(id)).status).toBe("stamped");
    expect((await rowOf(id)).data.failure.handling.owner).toBe("person");
    expect(h.triggers).toHaveLength(0);
  });

  it("the same failure handled again does nothing the second time", async () => {
    const { sessionId, channelId } = await session();
    const id = await failed({ errorClass: "validation", sessionId });
    expect((await handBackFailedApproval(id)).status).toBe("stamped");
    expect(await handBackFailedApproval(id)).toEqual({
      status: "skipped",
      why: "already",
    });
    expect(h.triggers).toHaveLength(1);
    expect(await roomOf(channelId)).toHaveLength(1);
    expect(await eventsOf(id)).toHaveLength(1);
  });

  it("nobody rings the person for a failure the AI holds", async () => {
    const { sessionId } = await session();
    const id = await failed({ errorClass: "provider", sessionId });
    await handBackFailedApproval(id);
    expect(await notifyUnseenApprovalFailure(id)).toBe(false);
    // Control: the same notice for a failure the person holds does ring.
    const theirs = await failed({ errorClass: "auth", sessionId });
    await handBackFailedApproval(theirs);
    expect(await notifyUnseenApprovalFailure(theirs)).toBe(true);
  });
});

describe("a failure that stays with the person", () => {
  // `transient` is the pod's to retry (decision A5): `auto-apply-failed.pglite.test.ts`.
  it.each([["auth"], ["permission"], ["unknown"]])(
    "%s (outside the five): stamped person, nobody woken, still in needs-you",
    async (errorClass) => {
      const { sessionId, channelId } = await session();
      const id = await failed({ errorClass, sessionId });
      expect(await handBackFailedApproval(id)).toMatchObject({
        status: "stamped",
        handling: { owner: "person", why: "not_fixable" },
      });
      expect(h.triggers).toHaveLength(0);
      expect(await roomOf(channelId)).toHaveLength(0);
      const row = await rowOf(id);
      expect(
        resolveProposalAttention({ status: row.status, data: row.data })
      ).toBe("decide");
      expect(await needsYouClassOf(id)).toBeNull();
    }
  );

  it("filed outside a session: the person's", async () => {
    const id = await failed({ errorClass: "missing_field", sessionId: null });
    expect(await handBackFailedApproval(id)).toMatchObject({
      status: "stamped",
      handling: { owner: "person", why: "no_session" },
    });
    expect(h.triggers).toHaveLength(0);
    expect(await needsYouClassOf(id)).toBeNull();
  });

  it("a stamp whose fact cannot be owed is not written: the row stays as it failed", async () => {
    const id = await failed({ errorClass: "missing_field", sessionId: null });
    h.realTransactions = true;
    await q(
      `alter table event_outbox add constraint refuse_fact check (type <> '${FAILURE_HANDLED_EVENT_TYPE}') not valid`
    );
    try {
      expect(await handBackFailedApproval(id)).toMatchObject({
        status: "failed",
      });
    } finally {
      await q(`alter table event_outbox drop constraint refuse_fact`);
      h.realTransactions = false;
    }
    expect((await rowOf(id)).data.failure).not.toHaveProperty("handling");
    expect(await eventsOf(id)).toEqual([]);
  });

  it("a session no longer active: the person's, said as unreachable", async () => {
    const { sessionId, channelId } = await session("closed");
    const id = await failed({ errorClass: "validation", sessionId });
    expect(await handBackFailedApproval(id)).toMatchObject({
      status: "stamped",
      handling: { owner: "person", why: "unreachable" },
      wake: "nobody",
    });
    expect(h.triggers).toHaveLength(0);
    expect(await roomOf(channelId)).toHaveLength(0);
    expect(await needsYouClassOf(id)).toBeNull();
  });
});

describe("the loop cap", () => {
  it("the third failure of one class goes to the person, once", async () => {
    const { sessionId, channelId } = await session();
    // Two earlier failures of this class, each revised by the AI (the revise
    // door records the class it reopened from).
    const reopened = {
      reopened: { from: "approval_failed", failure: "validation" },
    };
    const second = await failed({
      errorClass: "validation",
      sessionId,
      revisionHistory: [reopened],
    });
    expect(await handBackFailedApproval(second)).toMatchObject({
      handling: { owner: "ai", returns: { validation: 2 } },
    });
    h.triggers = [];

    const third = await failed({
      errorClass: "validation",
      sessionId,
      revisionHistory: [reopened, reopened],
    });
    expect(await handBackFailedApproval(third)).toMatchObject({
      status: "stamped",
      handling: { owner: "person", why: "loop_cap" },
    });
    expect(h.triggers).toHaveLength(0);
    expect(await needsYouClassOf(third)).toBeNull();
    // Only the second one's note is in the room.
    expect(await roomOf(channelId)).toHaveLength(1);
  });
});

describe("the wake cap", () => {
  it("past 3 wakes in 10 minutes the note is delivered without a wake", async () => {
    const { sessionId, channelId } = await session();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push(await failed({ errorClass: "conflict", sessionId }));
    }
    const results: Array<Awaited<ReturnType<typeof handBackFailedApproval>>> =
      [];
    for (const id of ids) results.push(await handBackFailedApproval(id));
    expect(results.map((r) => (r as { wake?: string }).wake)).toEqual([
      "woken",
      "woken",
      "woken",
      "held",
    ]);
    // Three turns, four notes: the fourth is mail the AI reads at its next turn.
    expect(h.triggers).toHaveLength(3);
    expect(await roomOf(channelId)).toHaveLength(4);
    // Delivered, so still handed back and out of the person's count.
    expect((await rowOf(ids[3]!)).data.failure.handling.owner).toBe("ai");
  });
});
