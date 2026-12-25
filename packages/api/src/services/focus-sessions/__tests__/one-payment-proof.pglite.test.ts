/**
 * One proof of payment answers both payment checks of "Bill a client", on
 * PGlite through the REAL doors (the agent's session update, the check gate
 * with its `onFail`, the grading door, the close door).
 *
 * The playbook has two waiting steps, "Awaiting payment" and "Chase", each with
 * a REQUIRED check; both listen to the evidence key `payment-reference`. An
 * invoice paid on time never enters Chase, and a close waits for every required
 * check. Each test rules one thing out:
 *  - an invoice paid on time that cannot be closed because Chase was not run;
 *  - "Paid" opening, or the run closing as done, with no proof posted;
 *  - "Paid" reached by jumping over the step that asks for the proof.
 *
 * Stubbed as in `stale-check-gate-record.pglite.test.ts`, whose harness it is.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the IS judge endpoint answers next: status + JSON body. */
    judge: { status: 200, body: {} as unknown },
    judgeCalls: 0,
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
  await h.init();
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  const EventRepository = actual.EventRepository as new (s: unknown) => {
    append: (e: unknown) => Promise<unknown>;
  };
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    eventRepository: new EventRepository(sql),
    sql,
    registerIdentitySignals: async () => undefined,
  };
});
// The service lookup only: the judge client and its transport stay real.
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    endpoint: "http://is.test",
    serviceApiKey: "k",
    agentUserId: null,
  }),
}));
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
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
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<{
    checkPermissionOrPropose: (o: { subjectType?: string }) => unknown;
  }>();
  return {
    ...actual,
    checkPermissionOrPropose: async (o: { subjectType?: string }) =>
      o.subjectType === "focus_session"
        ? { granted: true }
        : actual.checkPermissionOrPropose(o),
  };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => undefined,
}));
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: async () => ({ messageId: "m-1", ackState: "acked" }),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { updateFocusSession } from "../update-session.js";
import { completeFocusSession } from "../complete-session.js";
import { evaluateSession } from "../evaluations/evaluate.js";

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();

const SENT = "Invoice sent to the client";

/** The steps of "Bill a client" (synap-app `workspace-templates/src/finance.yaml`). */
const STAGES = [
  { key: "prepare", name: "Prepare" },
  {
    key: "send",
    name: "Send",
    gate: { kind: "human" },
    onFail: { toStage: "prepare" },
    expectedOutputs: [{ kind: "document", label: SENT }],
  },
  { key: "due", name: "Awaiting payment", indefinite: true },
  {
    key: "paid",
    name: "Paid",
    gate: { kind: "check" },
    onFail: { toStage: "chase" },
  },
  { key: "chase", name: "Chase", indefinite: true },
];

const CRITERIA = [
  {
    key: "invoice-amount-matches",
    statement: "The amount matches what was agreed.",
    check: { kind: "judge" },
    stageKey: "prepare",
  },
  {
    key: "payment-matched",
    statement: "A payment of this invoice's amount was found.",
    check: { kind: "evidence", evidenceKey: "payment-reference" },
    stageKey: "due",
  },
  {
    key: "late-payment-matched",
    statement:
      "The invoice's payment is proven, whether it came on time or late.",
    check: { kind: "evidence", evidenceKey: "payment-reference" },
    stageKey: "chase",
  },
];

/** The invoice went out: the Send step's output is delivered. */
const OUTPUTS = [
  {
    kind: "document",
    label: SENT,
    key: "invoice-sent-to-the-client",
    status: "done",
    done: true,
  },
];

/** A live session standing at `stage`, its run frozen on {@link STAGES}. */
async function runAt(input: {
  stage: string;
  status?: string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const playbookId = randomUUID();
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
     values ($1, null, $2, 'Bill a client', 'Bill', 'is-agent',
             $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
    [playbookId, USER, JSON.stringify(STAGES)]
  );
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, current_stage, expected_outputs, criteria, metadata, stages, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Bill', 'Bill this invoice', $3, 'playbook', $4, $5,
             $9::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, '{}', now(), now(), now())`,
    [
      id,
      USER,
      input.status ?? "active",
      playbookId,
      input.stage,
      JSON.stringify(CRITERIA),
      JSON.stringify(input.metadata ?? {}),
      JSON.stringify(STAGES),
      JSON.stringify(OUTPUTS),
    ]
  );
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, created_by, definition_snapshot, started_at)
     values ($1, $2, $3, 'is-agent', 'running', $4, $5::jsonb, now())`,
    [
      randomUUID(),
      playbookId,
      id,
      USER,
      JSON.stringify({ version: 1, stages: STAGES }),
    ]
  );
  // Prepare's own check passed before the invoice went out.
  await q(
    `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evidence, created_at)
     values ($1, $2, $3, 'invoice-amount-matches', 1, 'pass', 'judge', '{}'::jsonb, now())`,
    [randomUUID(), id, USER]
  );
  return id;
}

const sessionOf = async (id: string) =>
  (
    await q<{
      current_stage: string | null;
      status: string;
      stage_history: Array<{ stageKey: string; fromStage: string | null }>;
      metadata: Record<string, unknown>;
    }>(
      `select current_stage, status, stage_history, metadata from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!;

/** The agent moves the step, as `synap_update_session currentStage` does. */
const agentMoves = (sessionId: string, from: string, to: string) =>
  updateFocusSession({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    currentStage: to,
    expectedStage: from,
  });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
});

const postPayment = (sessionId: string) =>
  evaluateSession({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    evidence: {
      "payment-reference": { passed: true, detail: "Bank line of 12 December" },
    },
  });

const close = (sessionId: string) =>
  completeFocusSession({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    terminalStatus: "closed",
  } as Parameters<typeof completeFocusSession>[0]);

describe("one proof of payment answers both payment checks", () => {
  it("paid on time: one post grades both, Paid opens, and the run closes as done without entering Chase", async () => {
    const id = await runAt({ stage: "due" });

    const graded = await postPayment(id);
    if (graded.status !== "evaluated") throw new Error(graded.status);
    expect(
      graded.results
        .filter((r) => r.status === "recorded" && r.verdict === "pass")
        .map((r) => r.key)
        .sort()
    ).toEqual(["late-payment-matched", "payment-matched"]);

    await agentMoves(id, "due", "paid");
    const paid = await sessionOf(id);
    expect(paid.current_stage).toBe("paid");
    expect(paid.status).toBe("active");

    const closed = await close(id);
    expect(closed).not.toMatchObject({ status: "refused" });
    const after = await sessionOf(id);
    expect(after.status).toBe("closed");
    expect(after.stage_history.map((m) => m.stageKey)).not.toContain("chase");
  });

  it("no proof: Paid sends the run to Chase, and the close names both checks", async () => {
    const id = await runAt({ stage: "due" });

    await agentMoves(id, "due", "paid");
    expect((await sessionOf(id)).current_stage).toBe("chase");
    await agentMoves(id, "chase", "paid");
    const still = await sessionOf(id);
    expect([still.current_stage, still.status]).not.toEqual(["paid", "active"]);

    const refused = await close(id);
    const said = JSON.stringify(refused);
    expect(said).toContain("NOT_DONE");
    expect(said).toContain("payment-matched");
    expect(said).toContain("late-payment-matched");
    expect((await sessionOf(id)).status).not.toBe("closed");
  });

  it("no proof, from Prepare: the jump to Paid goes over a step a person opens, and is refused", async () => {
    const id = await runAt({ stage: "prepare" });
    await agentMoves(id, "prepare", "paid");
    expect((await sessionOf(id)).current_stage).toBe("prepare");
  });

  it("no proof, from Send: skipping Awaiting payment does not open Paid", async () => {
    const id = await runAt({ stage: "send" });
    await agentMoves(id, "send", "paid");
    const at = await sessionOf(id);
    expect([at.current_stage, at.status]).not.toEqual(["paid", "active"]);
  });
});
