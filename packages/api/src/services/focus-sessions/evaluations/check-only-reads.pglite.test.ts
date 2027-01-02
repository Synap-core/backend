/**
 * A CHECK ONLY MEASURES. Whatever a stored criterion names, a verb that may
 * change something is not run when the criterion is graded: the criterion is
 * unmeasured, with the reason. A verb that reads is run and its `passed` is the
 * verdict. Whoever declared the check: the session, its playbook, its goal.
 *
 * Through each real door that grades again: a person's answer that names the
 * criterion (`recheckAnsweredTarget`), Evaluate (tRPC `focusSessions.evaluate`)
 * and a gated step (`advanceSessionStage`), with the REAL `evaluateSession`,
 * the REAL run door (`executeCapability`) and the REAL capability gate, on one
 * PGlite. The verbs are approved.
 * Stubbed: the provider call (recorded), event fan-out, the subject-status
 * writers (the session has no subject).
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
    /** The verbs the provider was asked to run. */
    ran: [] as string[],
    /** What the reading verb does while it runs. */
    inside: null as null | (() => Promise<void>),
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // One connection: a read on the module's db inside an open transaction
        // would wait for it for ever.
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
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock(
  "../../capabilities/execute-provider-verb.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    executeProviderVerb: async (
      _spec: unknown,
      _parameters: unknown,
      opts: { verb: string }
    ) => {
      h.ran.push(opts.verb);
      await h.inside?.();
      return { passed: true, detail: "All in order" };
    },
  })
);
vi.mock("../../../utils/ai-feedback-events.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitAiDecision: async () => undefined,
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", () => ({
  logRequested: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../stage-subject-status.js", () => ({
  writeStageSubjectStatus: async () => ({ status: "skipped" }),
  writeGatePassStatuses: async () => ({ entered: { status: "skipped" } }),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  runWithCallingKey,
  runWithDelegatedTurnAgent,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import type {
  HubHono,
  HubVariables,
} from "../../../routers/hub-protocol/rest/_shared.js";
import { sessionEvaluationHandlers } from "../../../routers/mcp/handlers/session-evaluation.js";
import { createPendingProposal } from "../../../utils/permission-check.js";
import {
  COUNT_WITHHELD,
  gradesForReader,
} from "../../tracks/goal-count-reader.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";
import { recheckAnsweredTarget } from "../../../notifications/session-unblock-reactor.js";
import { executeCapability } from "../../capabilities/execute-capability.js";
import { runAsCheck } from "../../capabilities/check-scope.js";
import { enqueueBoxRun } from "../../box-runs/box-runs.js";
import { queueRecipeRun } from "../../host-jobs/hosted-verbs.js";
import { advanceSessionStage } from "../advance-stage.js";
import { listSessionEvaluations, recordSessionEvaluation } from "./record.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();

const WRITES = "acme_add_item";
const READS = "acme_read_list";
const PAID = "acme_web_search";

/** Built-in verbs that read, and answer through another verb or a computer. */
const THROUGH_ANOTHER = [
  "web.search",
  "web.read",
  "library.search",
  "computer.run_recipe",
];

const MEASURE = {
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "entities.list",
      params: { profileSlug: "note" },
      threshold: 2,
      comparator: "gte",
    },
  },
};

/** The average of a number no record holds yet. */
const NOTHING_TO_COUNT = {
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "entities.aggregate",
      params: { profileSlug: "reading", field: "score", fn: "avg" },
      threshold: 1,
      comparator: "gte",
    },
  },
};

const STAGES = [
  { key: "work", name: "Work" },
  { key: "review", name: "Review", gate: { kind: "check" } },
];

const criterion = (capability: string, over: Record<string, unknown> = {}) => ({
  key: "in-order",
  statement: "The list is in order",
  check: { kind: "capability", capability, params: { list: "a" } },
  ...over,
});

async function session(
  criteria: unknown[],
  playbookId: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, current_stage, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Tidy the list', 'Tidy the list', 'active', 'agent', $3, $4,
             '[]'::jsonb, $5::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
    [id, USER, playbookId, playbookId ? "work" : null, JSON.stringify(criteria)]
  );
  return id;
}

/** A playbook's run is at "work"; it moves into the check-gated "review". */
async function throughGate(criteria: Array<Record<string, unknown>>) {
  const staged = criteria.map((c) => ({ ...c, stageKey: "work" }));
  const playbookId = randomUUID();
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
     values ($1, null, $2, 'Tidy', 'Tidy it', 'is-agent',
             $3::jsonb, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
    [playbookId, USER, JSON.stringify(STAGES), JSON.stringify(staged)]
  );
  const id = await session(staged, playbookId);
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
  await advanceSessionStage({
    session: {
      id,
      currentStage: "work",
      workspaceId: null,
      projectId: null,
      channelId: null,
      playbookId,
      subjectEntityId: null,
    },
    toStage: "review",
    userId: USER,
    agentUserId: null,
    stageWrite: "door",
  });
  return id;
}

const caller = focusSessionsRouter.createCaller({
  authenticated: true,
  userId: USER,
} as never);

async function evaluated(criteria: Array<Record<string, unknown>>) {
  const id = await session(criteria);
  await caller.evaluate({ sessionId: id });
  return id;
}

async function answered(criteria: Array<Record<string, unknown>>) {
  const id = await session(criteria);
  const rechecked = await recheckAnsweredTarget({
    subjectId: id,
    data: {
      sessionId: id,
      value: "yes",
      unblocksTarget: { criterion: "in-order" },
      answeredAt: new Date().toISOString(),
    },
  });
  expect(rechecked).toBe(true);
  return id;
}

const grades = async (sessionId: string) =>
  (
    await q<{ verdict: string; rationale: string | null }>(
      `select verdict, rationale from session_evaluations where session_id = $1`,
      [sessionId]
    )
  ).rows;

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.status;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  // A person reads pod-wide rows through their seat.
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'owner')`,
    [USER]
  );
  for (const [name, method, intent] of [
    [WRITES, "POST", null],
    [READS, "GET", null],
    [PAID, "GET", "search_web"],
  ]) {
    await q(
      `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, provider_spec, intent, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, 'declarative', 'pod', 'active', true, 'sync', $3::jsonb, $4, now(), now())`,
      [
        USER,
        name,
        JSON.stringify({ method, url: "https://acme.test/list" }),
        intent,
      ]
    );
  }
  for (const name of ["measure.check", ...THROUGH_ANOTHER]) {
    await q(
      `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, 'builtin', 'pod', 'active', true, 'sync', now(), now())`,
      [USER, name]
    );
  }
  // Two notes of the owner's.
  const note = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, origin, is_active)
     values ($1, 'note', 'Note', 'kind', 'system', 'pod', 'core', true)`,
    [note]
  );
  // A kind with a number field, and no record.
  const [reading, score] = [randomUUID(), randomUUID()];
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, origin, is_active)
     values ($1, 'reading', 'Reading', 'kind', 'system', 'pod', 'core', true)`,
    [reading]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, 'score', 'number', '{}'::jsonb)`,
    [score]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
    [reading, score]
  );
  for (const title of ["One", "Two"]) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties, created_at, updated_at)
       values (gen_random_uuid(), $1, null, 'note', $2, $3, '{}'::jsonb, now(), now())`,
      [USER, note, title]
    );
  }
}, 120_000);

beforeEach(() => {
  h.ran.length = 0;
  h.inside = null;
});

describe("the person's own run of the same verbs", () => {
  it("both run: only a check is held to reading", async () => {
    for (const verbId of [WRITES, READS]) {
      const res = await executeCapability({
        verbId,
        parameters: { list: "a" },
        workspaceId: null,
        userId: USER,
        observability: "mirror",
      });
      expect(res.kind).toBe("run");
    }
    expect(h.ran).toEqual([WRITES, READS]);
  });
});

describe.each([
  { door: "a person's answer that names it", grade: answered },
  { door: "Evaluate", grade: evaluated },
  { door: "a gated step", grade: throughGate },
])("graded again by $door", ({ grade }) => {
  it("a verb that may change something is not run: unmeasured, with the reason", async () => {
    const id = await grade([criterion(WRITES)]);
    expect(h.ran).toEqual([]);
    const rows = await grades(id);
    expect(rows.map((r) => r.verdict)).toEqual(["unmeasured"]);
    expect(rows[0]!.rationale).toContain(WRITES);
    expect(rows[0]!.rationale).toContain("may only read");
  });

  it("a verb that reads is run, and its answer is the verdict", async () => {
    const id = await grade([criterion(READS)]);
    expect(h.ran).toEqual([READS]);
    expect(await grades(id)).toEqual([
      { verdict: "pass", rationale: "All in order" },
    ]);
  });

  it("a measure a person declared counts what its owner reads", async () => {
    const id = await grade([criterion("measure.check", MEASURE)]);
    const { rows } = await q<{ verdict: string; value: number | null }>(
      `select verdict, (evidence->'result'->>'value')::int as value
         from session_evaluations where session_id = $1`,
      [id]
    );
    expect(rows).toEqual([{ verdict: "pass", value: 2 }]);
  });
});

it.each([
  { door: "Evaluate", grade: evaluated },
  { door: "a gated step", grade: throughGate },
])(
  "$door: a measure with nothing to count is unmeasured, and the next criterion is graded",
  async ({ grade }) => {
    const id = await grade([
      criterion("measure.check", NOTHING_TO_COUNT),
      criterion(READS, { key: "read" }),
    ]);
    const { rows } = await q<{ key: string; verdict: string; why: string }>(
      `select criterion_key as key, verdict, rationale as why
         from session_evaluations where session_id = $1`,
      [id]
    );
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey["in-order"]?.verdict).toBe("unmeasured");
    expect(byKey["in-order"]?.why).toContain("No reading yet");
    expect(byKey.read?.verdict).toBe("pass");
  }
);

describe("what a check runs is one verb that answers it", () => {
  const verdictOf = async (capability: string) =>
    (await grades(await evaluated([criterion(capability)])))[0]!;

  it.each(THROUGH_ANOTHER)("%s is no check: unmeasured", async (verb) => {
    const grade = await verdictOf(verb);
    expect(grade.verdict).toBe("unmeasured");
    expect(grade.rationale).toContain("answers no yes or no");
    expect(h.ran).toEqual([]);
  });

  const verb = async (over: {
    kind?: string;
    mode?: string;
    spec?: unknown;
    metadata?: unknown;
  }) => {
    const name = `acme_${randomUUID().slice(0, 8)}`;
    await q(
      `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, provider_spec, metadata, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, $3, 'pod', 'active', true, $4, $5::jsonb, $6::jsonb, now(), now())`,
      [
        USER,
        name,
        over.kind ?? "declarative",
        over.mode ?? "sync",
        JSON.stringify(
          over.spec ?? { method: "GET", url: "https://acme.test" }
        ),
        JSON.stringify(over.metadata ?? {}),
      ]
    );
    return name;
  };

  it("nor is a verb that may be paid per call", async () => {
    for (const name of [
      PAID,
      await verb({ metadata: { metering: { unit: "call" } } }),
    ]) {
      const grade = await verdictOf(name);
      expect(grade.verdict).toBe("unmeasured");
      expect(grade.rationale).toContain("paid per call");
    }
    expect(h.ran).toEqual([]);
  });

  it("nor is one that runs on a computer", async () => {
    const box = await verb({
      kind: "code",
      mode: "box",
      metadata: { readOnly: true },
    });
    expect((await verdictOf(box)).rationale).toContain("on a computer");
    expect((await q(`select id from box_runs`)).rows).toEqual([]);
  });

  it("nothing of its answer is written back", async () => {
    const note = (
      await q<{ id: string }>(`select id from entities where title = 'One'`)
    ).rows[0]!.id;
    const name = await verb({
      metadata: {
        writeBack: {
          entityParam: "noteId",
          kind: "note",
          properties: { said: "detail" },
        },
      },
    });
    const id = await evaluated([
      criterion(name, {
        check: {
          kind: "capability",
          capability: name,
          params: { noteId: note },
        },
      }),
    ]);
    expect((await grades(id)).map((g) => g.verdict)).toEqual(["pass"]);
    expect(
      (await q(`select properties from entities where id = $1`, [note])).rows
    ).toEqual([{ properties: {} }]);
  });

  it("a verb started while it runs is not run, and nothing is filed", async () => {
    const seen: string[] = [];
    h.inside = async () => {
      const inner = await executeCapability({
        verbId: WRITES,
        workspaceId: null,
        userId: USER,
        observability: "mirror",
      });
      seen.push(inner.kind);
      await createPendingProposal({
        userId: USER,
        targetType: "capability",
        targetId: randomUUID(),
        proposalType: "capability.run",
        data: {},
      } as never).catch((err: Error) => seen.push(err.message));
    };
    expect((await verdictOf(READS)).verdict).toBe("pass");
    expect(seen[0]).toBe("error");
    expect(seen[1]).toContain("only reads");
    expect(h.ran).toEqual([READS]);
    expect((await q(`select id from proposals`)).rows).toEqual([]);
  });
});

describe("a job handed to a computer", () => {
  const box = () =>
    enqueueBoxRun({ skillId: randomUUID(), userId: USER } as never);
  const recipe = () =>
    queueRecipeRun({
      userId: USER,
      workspaceId: null,
      capabilityKey: "acme",
      recipe: "list",
      values: {},
      computer: null,
    } as never);

  it.each([
    { what: "a box script", job: box },
    { what: "a recipe", job: recipe },
  ])("$what: none from a check; outside, its own rules", async ({ job }) => {
    await expect(runAsCheck(job as () => Promise<unknown>)).rejects.toThrow(
      "only reads"
    );
    expect(await job()).toMatchObject({ ok: false });
  });

  it("a recipe run by the person meets the recipe's own rules", async () => {
    const res = await executeCapability({
      verbId: "computer.run_recipe",
      parameters: { capability: "acme", recipe: "list" },
      workspaceId: null,
      userId: USER,
      observability: "mirror",
    });
    expect(JSON.stringify(res)).not.toContain("as a check");
  });
});

describe("a required check that is not run", () => {
  const byAgent = focusSessionsRouter.createCaller({
    authenticated: true,
    userId: USER,
    agentUserId: randomUUID(),
  } as never);
  const pass = { criterionKey: "in-order", verdict: "pass" as const };

  it.each([WRITES, "computer.run_recipe"])(
    "%s: the person's pass lets the gated step go on, an agent's is refused",
    async (verbId) => {
      const sessionId = await throughGate([criterion(verbId)]);
      expect(await statusOf(sessionId)).toBe("paused");
      expect((await grades(sessionId))[0]!.rationale).toContain(
        "A person can judge it"
      );

      await expect(byAgent.grade({ sessionId, ...pass })).rejects.toThrow(
        "Only the person"
      );
      expect(
        await recordSessionEvaluation({
          sessionId,
          userId: USER,
          agentUserId: randomUUID(),
          evaluatorKind: "human",
          ...pass,
        })
      ).toMatchObject({ status: "refused" });
      expect(await statusOf(sessionId)).toBe("paused");

      await caller.grade({ sessionId, ...pass });
      expect(await statusOf(sessionId)).toBe("active");
    }
  );
});

describe("the agent that declared a check that is not run", () => {
  it("cannot pass it: the person does", async () => {
    const agentUserId = randomUUID();
    const sessionId = await throughGate([criterion(WRITES)]);
    const trpc = focusSessionsRouter.createCaller({
      authenticated: true,
      userId: USER,
      agentUserId,
    } as never);
    const answer = { expectedLabel: "in-order", text: "pass" };

    await expect(
      trpc.grade({ sessionId, criterionKey: "in-order", verdict: "pass" })
    ).rejects.toThrow("Only the person");
    await expect(
      trpc.answerOutput({ sessionId, ...answer } as never)
    ).rejects.toThrow("Only the person");

    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", USER);
      c.set("agentUserId", agentUserId);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerFocusSessionsRoutes(app);
    const post = (path: string, body: unknown) =>
      app.request(`/focus-sessions/${sessionId}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post("/outputs/answer", answer)).status).toBe(403);
    const evidence = { "in-order": { passed: true } };
    expect((await post("/evaluations", { evidence })).status).toBe(200);

    await sessionEvaluationHandlers.synap_evaluate_session!({
      toolName: "synap_evaluate_session",
      args: { sessionId, evidence },
      userId: USER,
      apiKeyScopes: ["mcp.read", "mcp.write"],
      agentUserId,
    } as never);

    expect(
      (await grades(sessionId)).filter((g) => g.verdict === "pass")
    ).toEqual([]);
    expect(await statusOf(sessionId)).toBe("paused");
  });
});

describe("who reads a measure's number", () => {
  const AGENT = randomUUID();
  const FULL: KeyGrant = { scopes: [{ permissions: ["*"] }], clientId: null };
  const NARROW: KeyGrant = {
    scopes: [{ permissions: ["session.*"] }],
    clientId: null,
  };
  const underKey = async <T>(grant: KeyGrant, fn: () => Promise<T>) => {
    const id = randomUUID();
    await q(
      `insert into api_keys (id, user_id, is_active) values ($1, $2, true)`,
      [id, AGENT]
    );
    return runWithCallingKey(id, () => runWithGrant(grant, fn));
  };
  const overMcp = async (sessionId: string) => {
    const reply = await sessionEvaluationHandlers.synap_evaluate_session!({
      toolName: "synap_evaluate_session",
      args: { sessionId },
      userId: USER,
      apiKeyScopes: ["mcp.read", "mcp.write"],
      agentUserId: AGENT,
    } as never);
    return JSON.stringify(reply);
  };
  const overHub = async (sessionId: string) => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", USER);
      c.set("agentUserId", AGENT);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerFocusSessionsRoutes(app);
    const res = await app.request(`/focus-sessions/${sessionId}/evaluations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    return JSON.stringify(await res.json());
  };

  it.each([
    { door: "MCP", read: overMcp },
    { door: "Hub REST", read: overHub },
  ])(
    "$door: a key that reads all its person reads; another reads met or not",
    async ({ read }) => {
      const id = await evaluated([criterion("measure.check", MEASURE)]);
      const whole = await underKey(FULL, () => read(id));
      expect(whole).toContain("counted 2");
      const narrow = await underKey(NARROW, () => read(id));
      expect(narrow).not.toContain("counted 2");
      expect(narrow).toContain(COUNT_WITHHELD);
      expect(narrow).toContain("pass");
    }
  );
});

describe("a turn of the pod's own AI", () => {
  it("reads met or not met, never a measure's number", async () => {
    const id = await evaluated([criterion("measure.check", MEASURE)]);
    const [grade] = await runWithGrant(
      { scopes: [{ permissions: ["*"] }], clientId: null },
      () =>
        runWithDelegatedTurnAgent(
          { operatorUserId: USER, agentUserId: randomUUID() },
          async () =>
            gradesForReader(
              await listSessionEvaluations({ sessionId: id, userId: USER }),
              [criterion("measure.check", MEASURE)],
              USER
            )
        )
    );
    expect(grade).toMatchObject({
      verdict: "pass",
      rationale: COUNT_WITHHELD,
      evidence: { detail: COUNT_WITHHELD },
    });
  });
});

describe("whoever declared it", () => {
  it("a goal's copy is held to the same rule", async () => {
    const id = await evaluated([
      criterion(WRITES, {
        fromGoal: randomUUID(),
        about: "method",
        required: false,
      }),
    ]);
    expect(h.ran).toEqual([]);
    expect((await grades(id)).map((g) => g.verdict)).toEqual(["unmeasured"]);
  });

  it("a playbook's check that is unmeasured holds its gated step; a met one lets it on", async () => {
    expect(await statusOf(await throughGate([criterion(WRITES)]))).toBe(
      "paused"
    );
    expect(await statusOf(await throughGate([criterion(READS)]))).toBe(
      "active"
    );
  });
});
