/**
 * AN AGENT WAITING ON ITS PROPOSAL WAKES KNOWING HOW IT WAS DECIDED AND WHAT
 * LANDED (R2 W3, plan 7bf4b122 §3.4 "How the AI continues").
 *
 * An agent files a space-pack install under its session (R2 W1: the proposal
 * carries `session_id`), holds that session on `proposal:<id>` with `wake`,
 * and is woken when the person decides. Before this, the wake said only
 * "What it waited on (proposal:<id>) was decided." — not whether it was
 * approved, nor the new space to go on in.
 *
 * Through the REAL pause door (`setSessionStatus`, which refuses a wait on a
 * proposal not filed under the waiter's own session), the REAL hold-resume
 * worker (`handleHoldResume`, its sweep of wait holds), the REAL api follow-up
 * in its slot (`holdResumeFollowUp`) and the REAL wake door, on one PGlite:
 *  - approved: the agent's ONE turn names the verdict and the space it
 *    landed (read through THE landed reader, `proposalLanded`);
 *  - rejected: the turn says nothing was applied, and names no space.
 *
 * Stubbed as in `hold-resume-wake.pglite.test.ts` (same reasons): the IS turn
 * door (CAPTURED), the stage runner's tool re-check, event fan-out and
 * realtime transports, the channel visibility predicate.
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
    /** What the IS turn door answers (false = it could not queue the turn). */
    triggerAnswer: true,
    /** The stage runner's tool re-check throws (an earlier follow-up fails). */
    recheckThrows: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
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
  emitSideEffects: vi.fn(async () => undefined),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => undefined,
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
vi.mock("../../playbooks/stage-runner.js", () => ({
  recheckStageTools: async () => {
    if (h.recheckThrows) throw new Error("tool re-check failed");
  },
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.triggers.push(p);
    return h.triggerAnswer;
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { setSessionStatus } from "@synap/database";
import {
  handleHoldResume,
  registerHoldResumeFollowUp,
} from "@synap/jobs/workers/hold-resume.js";
import { holdResumeFollowUp } from "../../lifecycle/hold-resume-follow-up.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const POD_AGENT = randomUUID();
const DAY = 24 * 60 * 60 * 1000;
/** The hourly sweep's clock, past every hold's start. */
const AFTER = new Date(Date.now() + 2 * DAY);

/** An active session in its own room, worked by the pod agent. */
async function session(): Promise<{ sessionId: string; channelId: string }> {
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title, created_at, updated_at)
     values ($1, $2, 'group', 'Track the leads', now(), now())`,
    [channelId, OWNER]
  );
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, expected_outputs, criteria, metadata, agent_ids, channel_id, started_at, created_at, updated_at)
     values ($1, $2, 'Track the leads', 'Track the leads', 'active', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, $4, now(), now(), now())`,
    [sessionId, OWNER, [POD_AGENT], channelId]
  );
  return { sessionId, channelId };
}

/** A pending space-pack install filed under `sessionId` (R2 W1's row). */
async function installProposal(sessionId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, agent_user_id, created_at, updated_at)
     values ($1, 'workspace', $2, 'create', '{}'::jsonb, 'pending', $3, $4, now(), now())`,
    [id, randomUUID(), sessionId, POD_AGENT]
  );
  return id;
}

/** Hold the session on the proposal, asking to be woken, through the real door. */
async function waitOn(sessionId: string, proposalId: string): Promise<void> {
  await setSessionStatus(
    h.db as never,
    {
      sessionId,
      from: "active",
      to: "paused",
      actor: { kind: "human", userId: OWNER },
      hold: {
        on: "person",
        reason: "Waits for the Lead desk install",
        until: { moves: `proposal:${proposalId}` },
        wake: true,
      },
    } as never
  );
}

const statusOf = async (sessionId: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.status;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [OWNER]
  );
  // A pod-run agent: an agent user with a type, no key of its own, no binding.
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Researcher', 'r@x', 'agent', 'researcher', '{}'::jsonb, $2)`,
    [POD_AGENT, OWNER]
  );
  // The api's follow-up in the worker's slot, as apps/api registers it at boot.
  registerHoldResumeFollowUp((resumed) => holdResumeFollowUp(resumed));
}, 120_000);

beforeEach(() => {
  h.triggers = [];
  h.triggerAnswer = true;
  h.recheckThrows = false;
});

describe("an agent holding its session on a space-pack install proposal", () => {
  it("approved: wakes once, told it was approved and which space landed", async () => {
    const { sessionId, channelId } = await session();
    const pid = await installProposal(sessionId);
    await waitOn(sessionId, pid);
    expect(await statusOf(sessionId)).toBe("paused");

    // The person approves: the approval tail stamped the space it landed.
    const space = randomUUID();
    await q(
      `update proposals set status = 'approved', data = $2::jsonb where id = $1`,
      [
        pid,
        JSON.stringify({
          landed: [{ kind: "workspace", id: space, role: "created" }],
        }),
      ]
    );
    expect((await handleHoldResume({}, AFTER)).resumed).toBeGreaterThanOrEqual(
      1
    );
    expect(await statusOf(sessionId)).toBe("active");

    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]).toMatchObject({
      channelId,
      focusSessionId: sessionId,
      agentType: "researcher",
    });
    const content = String(h.triggers[0]!.content);
    expect(content).toContain(
      `The proposal ${pid} was approved. It landed: workspace ${space} (created).`
    );
  });

  it("rejected: wakes once, told nothing was applied, and names no space", async () => {
    const { sessionId } = await session();
    const pid = await installProposal(sessionId);
    await waitOn(sessionId, pid);

    await q(`update proposals set status = 'rejected' where id = $1`, [pid]);
    expect((await handleHoldResume({}, AFTER)).resumed).toBeGreaterThanOrEqual(
      1
    );
    expect(await statusOf(sessionId)).toBe("active");

    expect(h.triggers).toHaveLength(1);
    const content = String(h.triggers[0]!.content);
    expect(content).toContain(
      `The proposal ${pid} was rejected: nothing was applied.`
    );
    expect(content).not.toContain("It landed:");
  });
});
