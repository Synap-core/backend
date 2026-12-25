/**
 * A step that FINISHES its record needs the proof of the steps the move skips
 * (25 Dec 2026, trial of the Money template), on PGlite through the REAL
 * doors: the agent's session update and its floor (`gate-bypass-floor.ts`),
 * the status door, the check gate with its `onFail`, the grading door, the
 * close door, and the REAL governance of the record's own status.
 *
 * What happened: a check gate reads only the step LEFT. "Bill a client" asks
 * for the payment in "Awaiting payment", which has no gate, so an agent going
 * from "Send" straight to "Paid" opened Paid with no proof of payment.
 *
 * Each test rules one thing out:
 *  - Paid reached, by the run's step or the invoice's own status, over a
 *    skipped step whose required check did not pass;
 *  - the rule blocking what must stay free: a jump to a step that finishes
 *    nothing, a process that moves no status, a step that ends in `lost`, a
 *    run following a record already finished, a person by hand;
 *  - an invoice paid on time that cannot close because Chase was not run (one
 *    proof under `payment-reference` answers both payment checks).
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
import { moveStatus } from "../../lifecycle/move-status.js";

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

type Step = Record<string, unknown> & { key: string };
interface Kind {
  slug: string;
  options: Array<{ key: string; category: string }>;
  stages: Step[];
  criteria: Array<Record<string, unknown> & { key: string }>;
}
const evidence = (key: string, stageKey: string, evidenceKey: string) => ({
  key,
  statement: key,
  stageKey,
  check: { kind: "evidence", evidenceKey },
});
const judged = (key: string, stageKey: string) => ({
  key,
  statement: key,
  stageKey,
  check: { kind: "judge" },
});

/** "Bill a client" (synap-app `workspace-templates/src/finance.yaml`). */
const INVOICE: Kind = {
  slug: "invoice",
  options: [
    { key: "draft", category: "open" },
    { key: "sent", category: "active" },
    { key: "paid", category: "done" },
    { key: "overdue", category: "active" },
    { key: "void", category: "lost" },
  ],
  stages: [
    { key: "prepare", name: "Prepare", subjectStatus: "draft" },
    {
      key: "send",
      name: "Send",
      onApproved: "sent",
      gate: { kind: "human" },
      onFail: { toStage: "prepare" },
    },
    { key: "due", name: "Awaiting payment", indefinite: true },
    {
      key: "paid",
      name: "Paid",
      subjectStatus: "paid",
      gate: { kind: "check" },
      onFail: { toStage: "chase" },
    },
    {
      key: "chase",
      name: "Chase",
      subjectStatus: "overdue",
      indefinite: true,
    },
  ],
  criteria: [
    evidence("payment-matched", "due", "payment-reference"),
    evidence("late-payment-matched", "chase", "payment-reference"),
  ],
};

/** "Newsletter issue": a PERSON opens Sent. */
const NEWSLETTER: Kind = {
  slug: "newsletter",
  options: [
    { key: "Idea", category: "open" },
    { key: "Drafting", category: "active" },
    { key: "Editing", category: "active" },
    { key: "Scheduled", category: "active" },
    { key: "Sent", category: "done" },
  ],
  stages: [
    { key: "idea", name: "Idea", subjectStatus: "Idea" },
    { key: "drafting", name: "Drafting", subjectStatus: "Drafting" },
    { key: "editing", name: "Editing", subjectStatus: "Editing" },
    { key: "scheduled", name: "Scheduled", onApproved: "Scheduled" },
    {
      key: "sent",
      name: "Sent",
      subjectStatus: "Sent",
      gate: { kind: "human" },
      onFail: { toStage: "editing" },
    },
  ],
  criteria: [
    judged("draft-complete", "drafting"),
    evidence("send-date-set", "scheduled", "send-date"),
    {
      key: "send-approved",
      statement: "A person approved the final issue.",
      stageKey: "scheduled",
      check: { kind: "human" },
    },
  ],
};

/** "Deliver a deliverable": the step skipped before Accepted has a gate. */
const DELIVERABLE: Kind = {
  slug: "deliverable",
  options: [
    { key: "in-progress", category: "active" },
    { key: "in-review", category: "active" },
    { key: "delivered", category: "active" },
    { key: "accepted", category: "done" },
  ],
  stages: [
    { key: "produce", name: "Produce", subjectStatus: "in-progress" },
    {
      key: "review",
      name: "Review",
      subjectStatus: "in-review",
      gate: { kind: "check" },
      onFail: { toStage: "produce" },
    },
    {
      key: "send",
      name: "Send",
      onApproved: "delivered",
      gate: { kind: "human" },
      onFail: { toStage: "produce" },
    },
    {
      key: "accepted",
      name: "Accepted",
      subjectStatus: "accepted",
      gate: { kind: "human" },
      onFail: { toStage: "produce" },
    },
  ],
  criteria: [evidence("send-date-recorded", "send", "delivered-date")],
};

/** "Unfold a thought": its steps move no status. */
const THOUGHT: Kind = {
  slug: "thought",
  options: [
    { key: "raw", category: "open" },
    { key: "done", category: "done" },
  ],
  stages: [
    { key: "read", name: "Read" },
    { key: "unfold", name: "Unfold" },
    { key: "connect", name: "Connect" },
    { key: "transmit", name: "Transmit" },
  ],
  criteria: [
    judged("unfolded", "unfold"),
    evidence("connected", "connect", "links"),
  ],
};

/** A lead dropped before the work in between was done. */
const LEAD: Kind = {
  slug: "lead",
  options: [
    { key: "new", category: "open" },
    { key: "qualified", category: "active" },
    { key: "dropped", category: "lost" },
  ],
  stages: [
    { key: "research", name: "Research", subjectStatus: "new" },
    { key: "score", name: "Score", subjectStatus: "qualified" },
    { key: "drop", name: "Drop", subjectStatus: "dropped" },
  ],
  criteria: [judged("scored", "score")],
};

const KINDS = [INVOICE, NEWSLETTER, DELIVERABLE, THOUGHT, LEAD];
const profileOf = new Map(KINDS.map((k) => [k.slug, randomUUID()]));

/** A live run of `kind`'s process at `stage`, about one record at `status`. */
async function runAt(
  kind: Kind,
  stage: string,
  status: string
): Promise<{ id: string; record: string }> {
  const record = randomUUID();
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_at, updated_at)
     values ($1, $2, $3, $4, 'The record', null, $5, $6, $7::jsonb, now(), now())`,
    [
      record,
      USER,
      kind.slug,
      profileOf.get(kind.slug),
      status,
      kind.options.find((o) => o.key === status)?.category,
      JSON.stringify({ [`${kind.slug}-status`]: status }),
    ]
  );
  const playbookId = randomUUID();
  const subjectProfile = { profileSlug: kind.slug };
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, subject_profile, version, status, created_at, updated_at)
     values ($1, null, $2, 'Process', 'Do it', 'is-agent',
             $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb, 1, 'active', now(), now())`,
    [
      playbookId,
      USER,
      JSON.stringify(kind.stages),
      JSON.stringify(subjectProfile),
    ]
  );
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, subject_entity_id, current_stage, expected_outputs, criteria, metadata, stages, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Run', 'Do it', 'active', 'playbook', $3, $4, $5,
             '[]'::jsonb, $6::jsonb, '{}'::jsonb, $7::jsonb, '{}', now(), now(), now())`,
    [
      id,
      USER,
      playbookId,
      record,
      stage,
      JSON.stringify(kind.criteria),
      JSON.stringify(kind.stages),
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
      JSON.stringify({ version: 1, stages: kind.stages, subjectProfile }),
    ]
  );
  return { id, record };
}

/** Where the run and its record stand, and the changes waiting for a person. */
async function standing(run: { id: string; record: string }) {
  const [session] = (
    await q<{ current_stage: string; status: string }>(
      `select current_stage, status from focus_sessions where id = $1`,
      [run.id]
    )
  ).rows;
  const [record] = (
    await q<{ status: string }>(`select status from entities where id = $1`, [
      run.record,
    ])
  ).rows;
  const { rows: waiting } = await q<{ proposal_type: string }>(
    `select proposal_type from proposals where target_id = $1 and status = 'pending'`,
    [run.record]
  );
  return {
    step: session!.current_stage,
    run: session!.status,
    record: record!.status,
    waiting: waiting.length,
  };
}

/** The agent moves the step, as `synap_update_session currentStage` does. */
const agentMoves = (run: { id: string }, from: string, to: string) =>
  updateFocusSession({
    sessionId: run.id,
    userId: USER,
    agentUserId: AGENT,
    currentStage: to,
    expectedStage: from,
  });

const post = (run: { id: string }, key: string, passed: boolean) =>
  evaluateSession({
    sessionId: run.id,
    userId: USER,
    agentUserId: AGENT,
    evidence: { [key]: { passed, detail: "Bank line of 12 December" } },
  });

const close = (run: { id: string }) =>
  completeFocusSession({
    sessionId: run.id,
    userId: USER,
    agentUserId: AGENT,
    terminalStatus: "closed",
  } as Parameters<typeof completeFocusSession>[0]);

const moveInvoice = (
  run: { record: string },
  actor: Parameters<typeof moveStatus>[0]["actor"]
) =>
  moveStatus({
    entityId: run.record,
    property: "invoice-status",
    to: "paid",
    actor,
    reason: "It was paid",
  } as Parameters<typeof moveStatus>[0]);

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
  for (const kind of KINDS) {
    const def = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
       values ($1, $2, $2, 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
      [profileOf.get(kind.slug), kind.slug]
    );
    await q(
      `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
       values ($1, $2, 'enum', $3::jsonb, now(), now())`,
      [
        def,
        `${kind.slug}-status`,
        JSON.stringify({
          enumOptions: kind.options.map((o) => ({ ...o, label: o.key })),
        }),
      ]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
       values ($1, $2, true)`,
      [profileOf.get(kind.slug), def]
    );
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
});

describe("a step that finishes its record needs the proof of the steps skipped", () => {
  it("Send → Paid without proof is refused, and names the check of the skipped step", async () => {
    const run = await runAt(INVOICE, "send", "sent");
    const res = await agentMoves(run, "send", "paid");
    expect(await standing(run)).toEqual({
      step: "send",
      run: "active",
      record: "sent",
      waiting: 0,
    });
    expect(res.status).toBe("denied");
    const said = JSON.stringify(res);
    expect(said).toContain("Awaiting payment");
    expect(said).toContain("payment-matched");
    expect(said).toContain("payment-reference");
    // Chase comes after Paid: it was not skipped.
    expect(said).not.toContain("late-payment-matched");
  });

  it("the invoice's own status is refused the same way, for an agent", async () => {
    const run = await runAt(INVOICE, "send", "sent");
    const res = await moveInvoice(run, {
      kind: "agent",
      userId: USER,
      agentUserId: AGENT,
    });
    expect(res.status).toBe("refused");
    expect(JSON.stringify(res)).toContain("payment-matched");
    expect(await standing(run)).toMatchObject({ step: "send", record: "sent" });
  });

  it("a person by hand is never held, by either door", async () => {
    const byStep = await runAt(INVOICE, "send", "sent");
    const moved = await updateFocusSession({
      sessionId: byStep.id,
      userId: USER,
      currentStage: "paid",
    });
    expect(moved.status).toBe("updated");
    expect((await standing(byStep)).step).toBe("paid");

    const byStatus = await runAt(INVOICE, "send", "sent");
    await moveInvoice(byStatus, { kind: "human", userId: USER });
    expect((await standing(byStatus)).record).toBe("paid");
  });

  it("with the proof posted, Send → Paid opens", async () => {
    const run = await runAt(INVOICE, "send", "sent");
    await post(run, "payment-reference", true);
    await agentMoves(run, "send", "paid");
    expect(await standing(run)).toMatchObject({ step: "paid", run: "active" });
  });

  it("a FAILED proof does not count as one", async () => {
    const run = await runAt(INVOICE, "send", "sent");
    await post(run, "payment-reference", false);
    const res = await agentMoves(run, "send", "paid");
    expect(res.status).toBe("denied");
    expect((await standing(run)).step).toBe("send");
  });

  it("a run following an invoice already paid is let through: it finishes nothing", async () => {
    const run = await runAt(INVOICE, "send", "paid");
    const res = await agentMoves(run, "send", "paid");
    expect(res.status).toBe("updated");
    expect((await standing(run)).step).toBe("paid");
  });

  it("newsletter: Editing → Sent asks for Scheduled's checks before it asks the person", async () => {
    const run = await runAt(NEWSLETTER, "editing", "Editing");
    const res = await agentMoves(run, "editing", "sent");
    expect(res.status).toBe("denied");
    expect(JSON.stringify(res)).toContain("send-date-set");
    expect(await standing(run)).toMatchObject({
      step: "editing",
      record: "Editing",
    });
  });

  it("deliverable: Review → Accepted is refused, over the step a person opens", async () => {
    const run = await runAt(DELIVERABLE, "review", "in-review");
    const res = await agentMoves(run, "review", "accepted");
    expect(res.status).toBe("denied");
    expect((await standing(run)).step).toBe("review");
  });
});

describe("every other jump stays free", () => {
  it("a thought skips to its last step: the process moves no status", async () => {
    const run = await runAt(THOUGHT, "read", "raw");
    const res = await agentMoves(run, "read", "transmit");
    expect(res.status).toBe("updated");
    expect((await standing(run)).step).toBe("transmit");
  });

  it("a newsletter skips Drafting: Editing finishes nothing", async () => {
    const run = await runAt(NEWSLETTER, "idea", "Idea");
    const res = await agentMoves(run, "idea", "editing");
    expect(res.status).toBe("updated");
  });

  it("a lead is dropped without being scored: lost is not finished work", async () => {
    const run = await runAt(LEAD, "research", "new");
    const res = await agentMoves(run, "research", "drop");
    expect(res.status).not.toBe("denied");
  });
});

describe("one proof of payment answers both payment checks", () => {
  it("paid on time: one post grades both, Paid opens, and the run closes without Chase", async () => {
    const run = await runAt(INVOICE, "due", "sent");
    const graded = await post(run, "payment-reference", true);
    if (graded.status !== "evaluated") throw new Error(graded.status);
    expect(
      graded.results
        .filter((r) => r.status === "recorded" && r.verdict === "pass")
        .map((r) => r.key)
        .sort()
    ).toEqual(["late-payment-matched", "payment-matched"]);

    await agentMoves(run, "due", "paid");
    // The invoice itself waits for the person: an agent never finishes it alone.
    expect(await standing(run)).toEqual({
      step: "paid",
      run: "active",
      record: "sent",
      waiting: 1,
    });

    await close(run);
    expect((await standing(run)).run).toBe("closed");
  });

  it("nothing posted: the run waits at Awaiting payment, and the close names both checks", async () => {
    const run = await runAt(INVOICE, "due", "sent");
    const res = await agentMoves(run, "due", "paid");
    expect(res.status).toBe("denied");
    expect(await standing(run)).toMatchObject({ step: "due", record: "sent" });

    // The close door throws its refusal, with what is still open on it.
    const refusal = await close(run).then(
      () => null,
      (err: unknown) => err
    );
    expect(refusal).toMatchObject({ code: "NOT_DONE" });
    expect(
      (
        refusal as { notDone: { criteria: Array<{ key: string }> } }
      ).notDone.criteria
        .map((c) => c.key)
        .sort()
    ).toEqual(["late-payment-matched", "payment-matched"]);
    expect((await standing(run)).run).toBe("active");
  });

  it("posted as not paid: the run goes to Chase; the late proof then opens Paid", async () => {
    const run = await runAt(INVOICE, "due", "sent");
    await post(run, "payment-reference", false);
    await agentMoves(run, "due", "paid");
    expect((await standing(run)).step).toBe("chase");

    await post(run, "payment-reference", true);
    await agentMoves(run, "chase", "paid");
    expect(await standing(run)).toMatchObject({ step: "paid", run: "active" });
  });
});
