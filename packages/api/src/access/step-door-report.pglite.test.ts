/**
 * THE DOOR REPORT at the automation steps' seam, on PGlite: the REAL
 * `executeOutputStep` and, for the run record, the real executor, through the
 * jobs slot filled as apps/api fills it, with the real approval gate and the
 * real write. The counts are read back from the `health_snapshots` row the
 * report writes. Stubbed: the queue, event delivery, the run's session and its
 * narration.
 *
 * "Nothing changed" is never "nothing ran": each such case has beside it the
 * same step counted.
 *
 * NOT COVERED: the boot that fills the slot (tripwire
 * `jobs-ioc-slots-are-filled-at-boot`), and production Postgres.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Every statement the code under test sent (not the test's own). */
    queries: [] as string[],
    /** The write floor, which here only the verdict reads, throws. */
    readerThrows: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, {
          schema,
          logger: {
            logQuery: (sql: string) => {
              state.queries.push(sql);
            },
          },
        });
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { randomUUID: uuid } = await import("node:crypto");
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    openRunSession: async () => ({ sessionId: uuid(), reused: false }),
  };
});
vi.mock("../utils/workspace-write-access.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../utils/workspace-write-access.js")>();
  return {
    ...actual,
    assertWorkspaceWrite: async (
      ...args: Parameters<typeof actual.assertWorkspaceWrite>
    ) => {
      if (h.readerThrows) throw new Error("the reader failed");
      return actual.assertWorkspaceWrite(...args);
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: async () => undefined,
  dispatchOwed: async (owed: unknown[]) => owed.length,
  getBoss: () => ({ send: async () => "job-1" }),
}));
vi.mock("@synap/jobs/utils/post-run-summary.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("@synap/jobs/utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));
vi.mock("@synap/jobs/utils/realtime-broadcast.js", () => ({
  broadcastNotification: async () => undefined,
}));

import {
  registerDoorReporter,
  resetDoorReporterForTests,
} from "@synap/jobs/utils/door-reporter.js";
import {
  executeOutputStep,
  handleAutomationExecute,
} from "@synap/jobs/workers/automation-executor.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { OUTPUT_STEP_DOORS } from "../services/automations/validate-flow.js";
import {
  DOOR_REPORT_KEY,
  doorReport,
  forgetDoorReportSetting,
} from "./door-report.js";
import { reportStepDoor } from "./step-door-report.js";

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const OWNER = randomUUID();
const VIEWER = randomUUID();
const AGENT = randomUUID(); // works for OWNER
const SPACE = randomUUID();
const KIND = randomUUID();
const THING = randomUUID();
const AUTOMATION = randomUUID();

const DOOR = "automation step|output:entity_update";

interface Run {
  outputType?: string;
  config?: Record<string, unknown>;
  owner?: string;
  agent?: string;
  asksFirst?: boolean;
  payload?: Record<string, unknown>;
}

const step = async ({
  outputType = "entity_update",
  config = { entityId: THING, title: "After" },
  owner = OWNER,
  agent,
  asksFirst,
  payload = {},
}: Run = {}) => {
  const runId = randomUUID();
  return executeOutputStep(
    { outputType, config },
    {
      trigger: { payload, subject: null },
      steps: {},
      automation: { id: AUTOMATION, state: {} },
    } as never,
    SPACE,
    {
      automationRunId: runId,
      automationId: AUTOMATION,
      chainDepth: 0,
      rootRunId: runId,
      chainAutomationIds: [],
      actorAgentUserId: agent ?? null,
      asksFirstWrites: asksFirst,
    },
    owner,
    owner,
    { nodeId: "node-1", stepRunId: randomUUID() }
  );
};

async function turn(on: boolean) {
  await q(`delete from pod_settings`);
  await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
    JSON.stringify(on ? {} : { doorReport: { enabled: false } }),
  ]);
  forgetDoorReportSetting();
}

/** What was counted since the last look, read back from its stored row. */
async function counted(): Promise<Record<string, number>> {
  await doorReport.flushNow();
  const rows = await q<{ detail: { breakdown: Record<string, number> } }>(
    `select detail from health_snapshots where metric_key = $1`,
    [DOOR_REPORT_KEY]
  );
  await q(`delete from health_snapshots`);
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0]?.detail.breakdown ?? {};
}

const title = async () =>
  (
    await q<{ title: string }>(`select title from entities where id = $1`, [
      THING,
    ])
  )[0]!.title;

const thrownBy = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values
       ($1, 'o@x.test', 'human', null), ($2, 'v@x.test', 'human', null), ($3, 'a@x.test', 'agent', $1)`,
    [OWNER, VIEWER, AGENT]
  );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'space', '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [SPACE, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, scope) values ($1, 'thing', 'Thing', 'kind', true, 'system')`,
    [KIND]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties)
     values ($1, $2, $3, 'thing', $4, 'Before', '{}'::jsonb)`,
    [THING, OWNER, SPACE, KIND]
  );
}, 180_000);

beforeEach(async () => {
  registerDoorReporter(reportStepDoor);
  await q(`delete from proposals`);
  await q(`update entities set title = 'Before' where id = $1`, [THING]);
  await turn(true);
  await counted();
});

afterAll(() => {
  resetDoorReporterForTests();
  doorReport.stop();
});

describe("a ruled step is counted once, beside what it did", () => {
  it("went through", async () => {
    expect(await step()).toEqual({ status: "updated", entityId: THING });
    expect(await title()).toBe("After");
    expect(await counted()).toEqual({
      [`${DOOR}|go ahead|may_act|person|went through`]: 1,
    });
  });

  it("became a request: the automation asks first, and so does the verdict", async () => {
    expect(await step({ asksFirst: true })).toMatchObject({
      status: "proposed",
    });
    expect(await title()).toBe("Before");
    expect(await counted()).toEqual({
      [`${DOOR}|ask|automation_asks_first|person|became a request`]: 1,
    });
  });

  it("refused: read from the kind of error, not its sentence", async () => {
    const error = await thrownBy(step({ owner: VIEWER }));
    expect(error?.name).toBe("PolicyBlockedError");
    expect(await counted()).toEqual({
      [`${DOOR}|refuse|may_not_act|person|refused`]: 1,
    });
  });

  it("failed: an error with no code is no refusal", async () => {
    await thrownBy(step({ config: { entityId: randomUUID(), title: "x" } }));
    expect(await counted()).toEqual({
      [`${DOOR}|unknown|target_missing|person|failed`]: 1,
    });
  });

  it("the agent whose ladder judges the run is the caller", async () => {
    await step({ agent: AGENT }).catch(() => undefined);
    const [key, ...others] = Object.keys(await counted());
    expect(others).toEqual([]);
    expect(key).toContain(`${DOOR}|unknown|gate_decides|agent|`);
  });

  it("the record is the one its template or its picked reference names", async () => {
    await step({
      config: { entityId: "{{trigger.payload.id}}", title: "After" },
      payload: { id: THING },
    });
    await step({
      config: {
        entityId: { mode: "bound", refKind: "entity", value: [{ id: THING }] },
        title: "Later",
      },
    });
    expect(await counted()).toEqual({
      [`${DOOR}|go ahead|may_act|person|went through`]: 2,
    });
  });
});

describe("nothing changes for the run", () => {
  /** One run through the real executor: what it recorded, without its own ids. */
  async function record(metadata: Record<string, unknown>) {
    const runId = randomUUID();
    await q(`delete from automations`);
    await q(`update entities set title = 'Before' where id = $1`, [THING]);
    const flow = {
      nodes: [
        {
          id: "t",
          type: "trigger",
          data: { triggerType: "manual", label: "t", config: {} },
        },
        {
          id: "x",
          type: "output",
          data: {
            label: "x",
            outputType: "entity_update",
            config: { entityId: THING, title: "After" },
          },
        },
      ],
      edges: [{ id: "e", source: "t", target: "x" }],
    };
    await q(
      `insert into automations (id, name, workspace_id, created_by, status, trigger_type, trigger_config, flow_definition, state, metadata)
       values ($1, 'rule', $2, $3, 'active', 'manual', '{}'::jsonb, $4::jsonb, '{}'::jsonb, $5::jsonb)`,
      [AUTOMATION, SPACE, OWNER, JSON.stringify(flow), JSON.stringify(metadata)]
    );
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
       values ($1, $2, $3, 'system', '{}'::jsonb, 'running', 0, now())`,
      [runId, AUTOMATION, SPACE]
    );
    await handleAutomationExecute({
      data: {
        runId,
        automationId: AUTOMATION,
        workspaceId: SPACE,
        automationContext: {
          automationRunId: runId,
          automationId: AUTOMATION,
          chainDepth: 0,
          rootRunId: runId,
          chainAutomationIds: [],
        },
      } as never,
    });
    const runs = await q(
      `select status, error_message, steps_completed, steps_failed from automation_runs where id = $1`,
      [runId]
    );
    const steps = await q<{ output: { status?: string } }>(
      `select node_id, status, resolved_inputs, output, error_message
         from automation_step_runs where run_id = $1 order by node_id`,
      [runId]
    );
    const filed = await q<{ id: string }>(`select id from proposals`);
    await q(`delete from proposals`);
    let text = JSON.stringify({ runs, steps, title: await title() });
    for (const id of [runId, ...filed.map((p) => p.id)])
      text = text.replaceAll(id, "<id>");
    return { text, did: steps.at(-1)?.output.status, filed: filed.length };
  }

  const asksFirst = { governance: { forceProposeWrites: true } };
  it.each<[string, Record<string, unknown>, string, number]>([
    ["a write", {}, "updated", 0],
    ["a request", asksFirst, "proposed", 1],
  ])(
    "the record of %s is the same with reporting on and off",
    async (_name, metadata, did, filed) => {
      const on = await record(metadata);
      expect(Object.values(await counted())).toEqual([1]);
      await turn(false);
      const off = await record(metadata);
      expect(await counted()).toEqual({});
      expect(off).toEqual(on);
      // Not vacuous: the step ran, and did this.
      expect([on.did, on.filed]).toEqual([did, filed]);
    }
  );

  it("its error is the step's own, reporting on or off", async () => {
    const on = await thrownBy(step({ owner: VIEWER }));
    await turn(false);
    const off = await thrownBy(step({ owner: VIEWER }));
    expect([on?.name, on?.message]).toEqual([off?.name, off?.message]);
    expect(on?.message).toContain("entity_update denied");
  });

  it("a reader that throws is counted, and the step writes as before", async () => {
    h.readerThrows = true;
    try {
      expect(await step()).toEqual({ status: "updated", entityId: THING });
    } finally {
      h.readerThrows = false;
    }
    expect(await title()).toBe("After");
    expect(await counted()).toEqual({
      [`${DOOR}|unknown|reader_failed|person|went through`]: 1,
    });
  });

  it("an id neither can read is the step's own error", async () => {
    const config = { entityId: [THING], title: "x" };
    const on = await thrownBy(step({ config }));
    expect(on?.name).toBe("UnresolvableReferenceError");
    expect(await counted()).toEqual({
      [`${DOOR}|unknown|reader_failed|person|failed`]: 1,
    });
    await turn(false);
    expect((await thrownBy(step({ config })))?.message).toBe(on?.message);
  });

  it("with the slot unfilled the step just runs", async () => {
    resetDoorReporterForTests();
    expect(await step()).toEqual({ status: "updated", entityId: THING });
    expect(await counted()).toEqual({});
  });
});

it("a step with no rule reads nothing for the report", async () => {
  expect(OUTPUT_STEP_DOORS).not.toHaveProperty("set_state");
  const readsOf = async (run: Run) => {
    h.queries.length = 0;
    await step(run);
    return [...h.queries];
  };
  const bare = { outputType: "set_state", config: { cursor: 1 } };
  const on = await readsOf(bare);
  // Its own write, nothing else.
  expect(on).toHaveLength(1);
  resetDoorReporterForTests();
  expect(await readsOf(bare)).toEqual(on);
  expect(await counted()).toEqual({});
  // Control: a rule is read for.
  registerDoorReporter(reportStepDoor);
  forgetDoorReportSetting();
  expect((await readsOf({})).join()).toContain("pod_settings");
});
