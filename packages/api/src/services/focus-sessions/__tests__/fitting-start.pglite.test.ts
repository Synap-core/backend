/**
 * A run starts at the step its record has reached (`fitting-start.ts`), on
 * PGlite through the REAL doors: the direct start, the run funnel, the status
 * door and its log, the session update, the grading and the close.
 *
 * What happened (practice round, 25 Dec 2026): "Bill a client" on three
 * invoices sent weeks ago asked the owner to approve sending each of them
 * again: six approvals for two payments.
 *
 * Each test rules one thing out:
 *  - a sent or overdue invoice started at Prepare, or its Send asked again, or
 *    the close still owing what Prepare and Send declare;
 *  - THE HOLE THIS COULD OPEN: a status an agent, an app or the system set, or
 *    one nobody can vouch for, taking a run past a step a person approves;
 *  - a start past a gate the status does not speak for;
 *  - a new or finished record started further on.
 *
 * Harness: `create-session.birth-stage-status.pglite.test.ts`.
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
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
// The start's own gate is not under test; every other subject (the stage
// move's `entity.transition`) reaches the REAL gate.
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
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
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

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { createFocusSession } from "../create-session.js";
import { completeFocusSession } from "../complete-session.js";
import { UNNAMED_AI_WRITE } from "../../entities/entity-fact.js";
import { fittingStage } from "../fitting-start.js";
import { updateFocusSession } from "../update-session.js";
import { evaluateSession } from "../evaluations/evaluate.js";
import { moveStatus } from "../../lifecycle/move-status.js";
import { instantiateSessionRow } from "../../playbooks/playbook-lifecycle.js";
import { loadStartStanding } from "../../playbooks/playbook-method.js";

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
  role?: true;
  options: Array<{ key: string; label: string; category: string }>;
  stages: Step[];
  outputs?: unknown[];
}
const judged = (key: string) => ({
  key,
  statement: key,
  check: { kind: "judge" },
});
const evidence = (key: string, evidenceKey: string) => ({
  key,
  statement: key,
  check: { kind: "evidence", evidenceKey },
});
const opt = (key: string, category: string) => ({
  key,
  label: key[0]!.toUpperCase() + key.slice(1),
  category,
});
const SENT_OUTPUT = { kind: "document", label: "Invoice sent to the client" };

/** "Bill a client" (synap-app `workspace-templates/src/finance.yaml`). */
const INVOICE: Kind = {
  slug: "invoice",
  options: [
    opt("draft", "open"),
    opt("sent", "active"),
    opt("paid", "done"),
    opt("overdue", "active"),
  ],
  outputs: [SENT_OUTPUT],
  stages: [
    {
      key: "prepare",
      name: "Prepare",
      subjectStatus: "draft",
      criteria: [judged("invoice-fields-set")],
    },
    {
      key: "send",
      name: "Send",
      onApproved: "sent",
      gate: { kind: "human" },
      expectedOutputs: [SENT_OUTPUT],
    },
    {
      key: "due",
      name: "Awaiting payment",
      indefinite: true,
      criteria: [evidence("payment-matched", "payment-reference")],
    },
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
      criteria: [evidence("late-payment-matched", "payment-reference")],
    },
  ],
};

/** "Newsletter issue", its first steps. */
const NEWSLETTER: Kind = {
  slug: "newsletter",
  options: [
    opt("idea", "open"),
    opt("drafting", "active"),
    opt("editing", "active"),
    opt("sent", "done"),
  ],
  stages: [
    {
      key: "idea",
      name: "Idea",
      subjectStatus: "idea",
      criteria: [judged("issue-has-angle")],
    },
    {
      key: "drafting",
      name: "Drafting",
      subjectStatus: "drafting",
      criteria: [judged("draft-complete")],
    },
    { key: "editing", name: "Editing", subjectStatus: "editing" },
  ],
};

/** "Qualify a lead": a ROLE; qualified is what its last step reaches. */
const LEAD: Kind = {
  slug: "lead",
  role: true,
  options: [
    opt("new", "open"),
    opt("researching", "active"),
    opt("qualified", "active"),
    opt("dropped", "lost"),
  ],
  stages: [
    { key: "research", name: "Research", subjectStatus: "researching" },
    { key: "score", name: "Score", criteria: [judged("lead-scored")] },
    { key: "decide", name: "Decide" },
    { key: "pursue", name: "Pursue", onApproved: "qualified" },
  ],
};

/** "Produce Content": the step after Scheduled is opened by a person. */
const POST: Kind = {
  slug: "post",
  options: [
    opt("idea", "open"),
    opt("scheduled", "active"),
    opt("published", "done"),
  ],
  stages: [
    { key: "draft", name: "Draft", subjectStatus: "idea" },
    { key: "schedule", name: "Schedule", onApproved: "scheduled" },
    {
      key: "publish",
      name: "Publish",
      onApproved: "published",
      gate: { kind: "human" },
    },
  ],
};

const KINDS = [INVOICE, NEWSLETTER, LEAD, POST];
const ids = new Map(
  KINDS.map((k) => [
    k.slug,
    { profile: randomUUID(), def: randomUUID(), playbook: randomUUID() },
  ])
);
const PERSON = randomUUID();
const AS_PERSON = { kind: "human" as const, userId: USER };
const AS_AGENT = {
  kind: "agent" as const,
  userId: USER,
  agentUserId: AGENT,
};

type Writer =
  | "human"
  | "ai_agent"
  | "app"
  | "unnamed_ai"
  /** As seen on a pod: no agent, no app, only the automatic receipt. */
  | "key_receipt"
  /** An import whose proposal a person approved. */
  | "approved_import"
  | "system"
  | null;

/** One row of the pod's event log about a record, as its door stamps it. */
const wrote = async (
  id: string,
  by: Exclude<Writer, null>,
  type = "entity.create.completed",
  at = "2026-12-01T09:00:00Z",
  /** The record's status as this write left it: the row carries the record. */
  status: string | null = "sent"
) => {
  const proposalId =
    by === "key_receipt" || by === "approved_import" ? randomUUID() : null;
  if (proposalId) {
    const approved = by === "approved_import";
    await q(
      `insert into proposals (id, status, reviewed_by, target_type, target_id, data, created_at, updated_at)
       values ($1, $2, $3, 'entity', $4, '{"actsWithAccountOf":null}'::jsonb, now(), now())`,
      [
        proposalId,
        approved ? "approved" : "auto_approved",
        approved ? USER : null,
        id,
      ]
    );
  }
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, source, user_id, is_agent, agent_user_id, app_id, proposal_id)
     values ($1, $2, $3, $4, 'entity', $5::jsonb, $6, $7, $8, $9, $10, $11)`,
    [
      randomUUID(),
      at,
      type,
      id,
      JSON.stringify({
        id,
        status,
        ...(by === "unnamed_ai" ? { [UNNAMED_AI_WRITE]: true } : {}),
      }),
      by === "system" ? "system" : "api",
      USER,
      by === "ai_agent" ? true : null,
      by === "ai_agent" ? AGENT : null,
      by === "app" ? "app_crm" : null,
      proposalId,
    ]
  );
};

/**
 * A record at `status`; `by` = who created it (null: nobody recorded it).
 * `created_by_kind` is stamped as the pod does: `human` for an app's key and
 * for an AI key that names no agent too.
 */
async function seed(
  kind: Kind,
  status: string,
  by: Writer,
  createdAt = "2026-12-01T09:00:00Z"
): Promise<string> {
  const kindOf =
    by === null || by === "ai_agent" || by === "system" ? by : "human";
  const id = randomUUID();
  const { profile } = ids.get(kind.slug)!;
  const category = kind.options.find((o) => o.key === status)!.category;
  const own = !kind.role;
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_by_kind, created_at, updated_at)
     values ($1, $2, $3, $4, 'The record', null, $5, $6, $7::jsonb, $8, $9, now())`,
    [
      id,
      USER,
      own ? kind.slug : "person",
      own ? profile : PERSON,
      own ? status : null,
      own ? category : null,
      JSON.stringify(own ? { [`${kind.slug}-status`]: status } : {}),
      kindOf,
      createdAt,
    ]
  );
  if (!own) {
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, properties, created_by_kind, created_at, updated_at)
       values ($1, $2, $3, $4, null, $5, $6, $7::jsonb, $8, $9, now())`,
      [
        randomUUID(),
        id,
        profile,
        USER,
        status,
        category,
        JSON.stringify({ [`${kind.slug}-status`]: status }),
        kindOf,
        createdAt,
      ]
    );
  }
  if (by) await wrote(id, by, "entity.create.completed", createdAt, status);
  return id;
}

const move = (
  id: string,
  kind: Kind,
  to: string,
  actor: Parameters<typeof moveStatus>[0]["actor"]
) =>
  moveStatus({
    entityId: id,
    property: `${kind.slug}-status`,
    to,
    actor,
  } as Parameters<typeof moveStatus>[0]);

async function start(kind: Kind, record: string, agent = true) {
  const res = await createFocusSession({
    userId: USER,
    ...(agent ? { agentUserId: AGENT } : {}),
    goal: `Work on it ${randomUUID()}`,
    templateId: ids.get(kind.slug)!.playbook,
    subjectEntityId: record,
    matchTemplate: false,
    forceCreate: true,
  });
  expect(res.status).toBe("created");
  return res as Extract<typeof res, { status: "created" }>;
}

const requiredOf = (session: { criteria: unknown }) =>
  (session.criteria as Array<{ key: string; required?: boolean }>)
    .filter((c) => c.required !== false)
    .map((c) => c.key)
    .sort();

const agentMoves = (sessionId: string, from: string, to: string) =>
  updateFocusSession({
    sessionId,
    userId: USER,
    agentUserId: AGENT,
    currentStage: to,
    expectedStage: from,
  });

/** The steps the stage runner was started for. */
const stepsRun = async (sessionId: string) =>
  (
    await q<{ stage_key: string }>(
      `select stage_key from session_stage_runs where session_id = $1`,
      [sessionId]
    )
  ).rows.map((r) => r.stage_key);

const pending = async (targets: string[]) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from proposals where status = 'pending' and target_id = any($1)`,
      [targets]
    )
  ).rows[0]!.n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The edges a run writes name this index in their ON CONFLICT.
  await h.client!.exec(linksUniqueEdgeDdl());
  // The pod's own list of what it applied, as the baseline declares it.
  const baseline = migration("0000_baseline_schema.sql");
  const at = baseline.indexOf("_migrations tracking table");
  expect(at).toBeGreaterThan(0);
  await h.client!.exec(
    baseline.slice(baseline.indexOf("\n", at), baseline.indexOf("\n-- ───", at))
  );
  await q(
    `insert into _migrations (filename, applied_at)
     values ('0324_lifecycle_transition_outbox.sql', '2026-10-12T05:00:00Z')`
  );
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  // A pod-wide row is read by a person with a seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
     values ($1, 'person', 'Person', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
    [PERSON]
  );
  for (const kind of KINDS) {
    const { profile, def, playbook } = ids.get(kind.slug)!;
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
       values ($1, $2, $2, $3, 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
      [profile, kind.slug, kind.role ? "role" : "kind"]
    );
    await q(
      `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
       values ($1, $2, 'enum', $3::jsonb, now(), now())`,
      [
        def,
        `${kind.slug}-status`,
        JSON.stringify({ enumOptions: kind.options }),
      ]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
       values ($1, $2, true)`,
      [profile, def]
    );
    await q(
      `insert into playbooks
         (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, subject_profile, version, status, created_at, updated_at)
       values ($1, null, $2, $3, 'Do it', 'is-agent',
               $4::jsonb, '[]'::jsonb, $5::jsonb, '[]'::jsonb, $6::jsonb, 1, 'active', now(), now())`,
      [
        playbook,
        USER,
        `Process ${kind.slug}`,
        JSON.stringify(kind.stages),
        JSON.stringify(kind.outputs ?? []),
        JSON.stringify({ profileSlug: kind.slug }),
      ]
    );
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
});

describe("a run starts where its record stands, on a person's word", () => {
  it("the practice round: three invoices sent long ago, two payments, TWO approvals", async () => {
    const records = [
      await seed(INVOICE, "overdue", "human"),
      await seed(INVOICE, "overdue", "human"),
      await seed(INVOICE, "sent", "human"),
    ];
    const runs = [];
    for (const r of records) runs.push(await start(INVOICE, r));
    expect(runs.map((r) => r.session.currentStage)).toEqual([
      "chase",
      "chase",
      "due",
    ]);
    // Neither filling the invoice in nor sending it is owed again.
    expect(requiredOf(runs[0]!.session)).toEqual(["late-payment-matched"]);
    expect(requiredOf(runs[2]!.session)).toEqual([
      "late-payment-matched",
      "payment-matched",
    ]);

    for (const run of runs.slice(0, 2)) {
      const id = run.session.id;
      await evaluateSession({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        evidence: { "payment-reference": { passed: true, detail: "Bank" } },
      });
      expect((await agentMoves(id, "chase", "paid")).status).toBe("updated");
      await completeFocusSession({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        terminalStatus: "closed",
      } as Parameters<typeof completeFocusSession>[0]);
      const { rows } = await q<{ status: string }>(
        `select status from focus_sessions where id = $1`,
        [id]
      );
      expect(rows[0]!.status).toBe("closed");
    }
    // Everything that waits for the owner: the two payments, no Send.
    expect(await pending([...records, ...runs.map((r) => r.session.id)])).toBe(
      2
    );
  });

  it("says so: in the reply, and in what the run is told at its kickoff", async () => {
    const run = await start(INVOICE, await seed(INVOICE, "sent", "human"));
    const { say } = run.subjectMove as { say: string };
    expect(say).toContain('Started at "Awaiting payment"');
    expect(say).toContain("already Sent");
    expect(say).toContain("1 December 2026");
    expect(say).toContain("Prepare, Send");
    expect(await loadStartStanding(run.session.id, () => undefined)).toBe(say);
  });

  it("an import a person approved is theirs", async () => {
    const id = await seed(INVOICE, "sent", "approved_import");
    expect((await start(INVOICE, id)).session.currentStage).toBe("due");
  });

  it("a person's own move counts, whoever created the record", async () => {
    const id = await seed(INVOICE, "draft", "ai_agent");
    await move(id, INVOICE, "sent", AS_PERSON);
    expect((await start(INVOICE, id)).session.currentStage).toBe("due");
  });

  it("a person starting by hand gets the same start, and so does the run funnel", async () => {
    const byHand = await start(
      INVOICE,
      await seed(INVOICE, "sent", "human"),
      false
    );
    expect(byHand.session.currentStage).toBe("due");

    const session = await instantiateSessionRow({
      playbookId: ids.get("invoice")!.playbook,
      userId: USER,
      workspaceId: null,
      subjectId: await seed(INVOICE, "sent", "human"),
    } as unknown as Parameters<typeof instantiateSessionRow>[0]);
    expect(session?.currentStage).toBe("due");
  });

  it("a session bound by its subject is born there too: no step behind is ever started", async () => {
    const res = await createFocusSession({
      userId: USER,
      agentUserId: AGENT,
      goal: `Follow this invoice ${randomUUID()}`,
      subjectEntityId: await seed(INVOICE, "sent", "human"),
      matchTemplate: false,
      forceCreate: true,
      bindOnFacts: true,
    });
    if (res.status !== "created") throw new Error(res.status);
    expect(res.session.playbookId).toBe(ids.get("invoice")!.playbook);
    expect(res.session.currentStage).toBe("due");
    expect(res.binding).toContain('Started at "Awaiting payment"');
    expect(requiredOf(res.session)).toEqual([
      "late-payment-matched",
      "payment-matched",
    ]);
    expect(await stepsRun(res.session.id)).not.toContain("prepare");
  });

  it("what only a step behind declares is neither owed nor on the run", async () => {
    const run = await start(INVOICE, await seed(INVOICE, "sent", "human"));
    expect(
      (run.session.expectedOutputs as Array<{ label: string }>).map(
        (o) => o.label
      )
    ).not.toContain(SENT_OUTPUT.label);
    expect(await stepsRun(run.session.id)).not.toContain("prepare");
  });

  it("a newsletter in Drafting starts there", async () => {
    const run = await start(
      NEWSLETTER,
      await seed(NEWSLETTER, "drafting", "human")
    );
    expect(run.session.currentStage).toBe("drafting");
    expect(requiredOf(run.session)).toEqual(["draft-complete"]);
  });

  it("a lead already qualified starts at the step that reaches it (a role)", async () => {
    const lead = await seed(LEAD, "researching", "human");
    await moveStatus({
      entityId: lead,
      role: "lead",
      property: "lead-status",
      to: "qualified",
      actor: AS_PERSON,
    } as Parameters<typeof moveStatus>[0]);
    const run = await start(LEAD, lead);
    expect(run.session.currentStage).toBe("pursue");
    expect(requiredOf(run.session)).toEqual([]);
  });
});

describe("nobody but a person takes a run past a step", () => {
  it("an agent marks its invoice sent, then starts: Prepare, and Send is still asked", async () => {
    const id = await seed(INVOICE, "draft", "human");
    const moved = await move(id, INVOICE, "sent", AS_AGENT);
    // The move itself is an open one: nobody is asked. That is the hole.
    expect(moved.status).toBe("moved");
    const run = await start(INVOICE, id);
    expect(run.session.currentStage).toBe("prepare");
    expect(requiredOf(run.session)).toContain("invoice-fields-set");
    expect((await agentMoves(run.session.id, "prepare", "due")).status).toBe(
      "denied"
    );
  });

  it("an agent's move after a person's takes the person's word away", async () => {
    const id = await seed(INVOICE, "draft", "human");
    await move(id, INVOICE, "sent", AS_PERSON);
    await move(id, INVOICE, "overdue", AS_AGENT);
    expect((await start(INVOICE, id)).session.currentStage).toBe("prepare");
  });

  it.each([
    ["an agent created it", "ai_agent", "2026-12-01T09:00:00Z"],
    ["a sync created it", "system", "2026-12-01T09:00:00Z"],
    ["an app created it", "app", "2026-12-01T09:00:00Z"],
    ["an AI key that names no agent", "unnamed_ai", "2026-12-01T09:00:00Z"],
    [
      "a key, with its automatic receipt",
      "key_receipt",
      "2026-12-01T09:00:00Z",
    ],
    ["nobody is recorded", null, "2026-12-01T09:00:00Z"],
    // Moved before moves were logged? Nothing can say.
    ["it is older than the log of moves", "human", "2026-10-01T09:00:00Z"],
  ] as const)("%s: the first step", async (_why, by, createdAt) => {
    const id = await seed(INVOICE, "sent", by, createdAt);
    expect((await start(INVOICE, id)).session.currentStage).toBe("prepare");
  });

  it("an agent's later note does not take the person's word away; its write of the status does", async () => {
    const UPDATED = "entity.update.completed";
    const id = await seed(INVOICE, "sent", "human");
    await wrote(id, "ai_agent", UPDATED, "2026-12-02T09:00:00Z");
    expect((await start(INVOICE, id)).session.currentStage).toBe("due");

    // Created as a draft by the person, set to sent by an agent's plain write.
    const other = await seed(INVOICE, "draft", "human");
    await q(`update entities set status = 'sent' where id = $1`, [other]);
    await wrote(other, "ai_agent", UPDATED, "2026-12-02T09:00:00Z");
    expect((await start(INVOICE, other)).session.currentStage).toBe("prepare");
  });

  /**
   * The kind had no lifecycle yet: an agent (or an automation, which leaves no
   * row) wrote the field, declaring the lifecycle filled the status from it,
   * and a person then only renamed the invoice.
   */
  it.each([
    ["created with no status, an agent wrote the field", null, true, null],
    ["created as a draft, an agent wrote the field", "draft", true, "draft"],
    ["created with no status, no row says who wrote it", null, false, null],
  ] as const)(
    "a person's later rename vouches for nothing: %s",
    async (_why, born, agentRow, agentSays) => {
      const UPDATED = "entity.update.completed";
      const id = await seed(INVOICE, "sent", null);
      await wrote(id, "human", undefined, undefined, born);
      if (agentRow)
        await wrote(id, "ai_agent", UPDATED, "2026-12-02T09:00:00Z", agentSays);
      await wrote(id, "human", UPDATED, "2026-12-03T09:00:00Z", "sent");
      expect((await start(INVOICE, id)).session.currentStage).toBe("prepare");
    }
  );

  it("a status no row explains is nobody's", async () => {
    const id = await seed(INVOICE, "draft", "human");
    await q(`update entities set status = 'sent' where id = $1`, [id]);
    expect((await start(INVOICE, id)).session.currentStage).toBe("prepare");
  });

  it("an older agent create, with its unnamed row beside: the agent's", async () => {
    const id = await seed(INVOICE, "sent", "human");
    await wrote(
      id,
      "ai_agent",
      "entity.create.completed",
      "2026-12-01T09:00:01Z"
    );
    expect((await start(INVOICE, id)).session.currentStage).toBe("prepare");
  });

  it("a role with no logged move: nothing says who set it", async () => {
    const run = await start(LEAD, await seed(LEAD, "qualified", "human"));
    expect(run.session.currentStage).toBe("research");
  });

  it("never past a gate the status does not speak for: a scheduled post starts at Schedule", async () => {
    const run = await start(POST, await seed(POST, "scheduled", "human"));
    expect(run.session.currentStage).toBe("schedule");
  });
});

describe("what starts as before", () => {
  it("a new record at the first step, a paid one too, and it says it is finished", async () => {
    const fresh = await start(INVOICE, await seed(INVOICE, "draft", "human"));
    expect(fresh.session.currentStage).toBe("prepare");
    const paid = await start(INVOICE, await seed(INVOICE, "paid", "human"));
    expect(paid.session.currentStage).toBe("prepare");
    expect(paid.subjectMove).toMatchObject({ reason: "subject_finished" });
  });

  it("a step that is itself an end is never among those behind", () => {
    const fit = fittingStage(
      INVOICE.stages as never,
      "overdue",
      (s) => s === "paid"
    );
    expect(fit?.behind.map((s) => s.key)).toEqual(["prepare", "send", "due"]);
  });
});
