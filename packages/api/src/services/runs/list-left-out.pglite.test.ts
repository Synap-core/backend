/**
 * A rule that lists records looks in its own space. When it finds none, the run
 * says it had nothing to work on, and tells the rule's owner, nobody else, how
 * many more they may read were not looked at (finding d84fe7b7).
 *
 * Real: the executor (`handleAutomationExecute`), the list step and its count,
 * and the one door for a run's content (`readRunContent`), on PGlite. Stubbed:
 * the session a run opens and its room, the summary it posts, and the gate in
 * front of the tool.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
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
        state.db = drizzle(client, { schema });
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
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // The session a run opens, and its room, are not this suite's subject.
  openRunSession: async () => ({ sessionId: randomUUID(), reused: false }),
}));
vi.mock("@synap/jobs/utils/post-run-summary.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveRunChannel: async () => null,
  postRunSummary: async () => undefined,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));

import { handleAutomationExecute } from "@synap/jobs/workers/automation-executor.js";
import { registerCapabilityExecutor } from "@synap/jobs/workers/capability-dispatch.js";
import { isFirstSuccessAfterFailure } from "@synap/jobs/utils/post-run-summary.js";
import { registerSessionCloser } from "@synap/jobs/utils/session-close.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { AccessContext } from "../../access/index.js";
import { BUILTIN_VERBS } from "../capabilities/builtin-verbs.js";
import { notListedWords, readRunContent } from "./run-content.js";

const [ME, COLLEAGUE, STRANGER] = [randomUUID(), randomUUID(), randomUUID()];
/** The rule's space, one more of its owner's, and one that is not theirs. */
const [WORK, CLIENTS, THEIRS] = [randomUUID(), randomUUID(), randomUUID()];
const [COMPANY, CLIENT] = [randomUUID(), randomUUID()];

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const company = (space: string | null, owner = ME, title = "Dupin") =>
  q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1,$2,$3,'company',$4,$5,'{}'::jsonb)`,
    [randomUUID(), owner, space, COMPANY, title]
  );

/** The rule: list the companies, and for each one of them do something. */
async function fire(
  scope?: "pod",
  tool?: Record<string, string>,
  readScope?: "pod"
) {
  const [rule, run] = [randomUUID(), randomUUID()];
  const flow = {
    nodes: [
      { id: "t", type: "trigger", data: {} },
      tool
        ? {
            id: "list",
            type: "capability",
            data: { verbId: "entity.query", inputMapping: tool },
          }
        : {
            id: "list",
            type: "query",
            data: {
              profileSlug: "company",
              limit: 50,
              ...(scope ? { scope } : {}),
            },
          },
      {
        id: "each",
        type: "loop",
        data: {
          iteratorExpression: "steps.list.output.entities",
          itemVariable: "item",
        },
      },
      {
        id: "body",
        type: "transform",
        data: { expression: "{{loop.item.title}}" },
      },
    ],
    edges: [
      { id: "e1", source: "t", target: "list" },
      { id: "e2", source: "list", target: "each" },
      { id: "e3", source: "each", target: "body" },
    ],
  };
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, metadata, status, success_count, failure_count, run_count, version)
     values ($1,$2,$3,'Daily client briefing','manual',$5::jsonb,$4::jsonb,'{}'::jsonb,'active',0,0,0,1)`,
    [
      rule,
      WORK,
      ME,
      JSON.stringify(flow),
      JSON.stringify(readScope ? { readScope } : {}),
    ]
  );
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
     values ($1,$2,$3,'cron','{"type":"cron"}'::jsonb,'running',0,now())`,
    [run, rule, WORK]
  );
  await handleAutomationExecute({
    data: {
      runId: run,
      automationId: rule,
      workspaceId: WORK,
      automationContext: {
        automationRunId: run,
        automationId: rule,
        chainDepth: 0,
      },
    } as never,
  });
  return run;
}

/** The run as `who` reads it. */
async function read(who: string, runId: string) {
  const { run, steps } = (await readRunContent(
    AccessContext.operator({ userId: who }),
    runId
  ))!;
  const list = steps.find((s) => s.nodeId === "list")!;
  return {
    status: run.status,
    reason: run.errorMessage,
    count: (list.output as { count?: number }).count,
    notListed: list.resolvedInputs?.notListed,
    all: JSON.stringify({ run, steps }),
  };
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  registerSessionCloser((async () => undefined) as never);
  // The router's gate is not this suite's subject: the tool itself is real.
  registerCapabilityExecutor(async (input) => ({
    kind: "run",
    skillId: "tool",
    result: await BUILTIN_VERBS[input.verbId!]!(input.parameters ?? {}, {
      userId: input.userId,
      workspaceId: input.workspaceId,
    } as never),
  }));
  for (const u of [ME, COLLEAGUE, STRANGER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@x.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
  }
  for (const [id, owner] of [
    [WORK, ME],
    [CLIENTS, ME],
    [THEIRS, STRANGER],
  ] as const)
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'A space',$2,'{"workspaceVisibility":"private"}'::jsonb)`,
      [id, owner]
    );
  for (const [space, user] of [
    [WORK, ME],
    [CLIENTS, ME],
    [WORK, COLLEAGUE],
    [THEIRS, STRANGER],
  ] as const)
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), space, user]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active) values ($1,'company','Company','system','kind','pod',true), ($2,'client','Client','shared','role','pod',true)`,
    [COMPANY, CLIENT]
  );
  // Never counted for anybody here: a stranger's, in their space and in none.
  await company(THEIRS, STRANGER, "Not yours");
  await company(null, STRANGER, "Not yours");
}, 180_000);

describe("a list that leaves records out", () => {
  it("nothing there and nothing left out: it had nothing to work on, and no more is said", async () => {
    const mine = await read(ME, await fire("pod"));
    expect(mine.status).toBe("skipped");
    expect(mine.reason).toBe("nothing_to_work_on");
    expect(mine.notListed).toBeUndefined();
  });

  it("the owner is told how many more they may read; a colleague is not", async () => {
    await company(CLIENTS);
    await company(CLIENTS);
    for (const scope of ["pod", undefined] as const) {
      const run = await fire(scope);
      const mine = await read(ME, run);
      expect(mine.count).toBe(0);
      expect(mine.reason).toBe("nothing_to_work_on");
      expect(mine.notListed).toBe(notListedWords(2));
      expect(mine.all).not.toMatch(/Dupin|Not yours|__notListed/);

      const theirs = await read(COLLEAGUE, run);
      expect(theirs.reason).toBe("nothing_to_work_on");
      expect(theirs.all).not.toMatch(/notListed|does not look/);
    }
  });

  it("a list with something in it works through it, and still says what it left out", async () => {
    await company(WORK, ME, "Here");
    const run = await fire();
    const mine = await read(ME, run);
    expect(mine.status).toBe("completed");
    expect(mine.count).toBe(1);
    expect(mine.notListed).toBe(notListedWords(2));
    // With scope "pod" the step does not look in its own space either.
    expect((await read(ME, await fire("pod"))).notListed).toBe(
      notListedWords(3)
    );
    expect((await read(COLLEAGUE, run)).all).not.toMatch(/notListed/);
  });

  // How a rule lists the records that wear a role.
  it("the same with the tool that lists records, by a role", async () => {
    const tool = { profileSlug: "client", scope: "pod", limit: "100" };
    const before = await read(ME, await fire(undefined, tool));
    expect(before.reason).toBe("nothing_to_work_on");
    expect(before.notListed).toBeUndefined();

    // One wears the role on the whole pod, one in the clients' space alone.
    for (const roleIn of [null, CLIENTS]) {
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1,$2,$3,'company',$4,'Dupin','{}'::jsonb)`,
        [id, ME, CLIENTS, COMPANY]
      );
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, created_at, updated_at) values ($1,$2,$3,$4,$5,'{}'::jsonb,now(),now())`,
        [randomUUID(), id, CLIENT, ME, roleIn]
      );
    }
    const run = await fire(undefined, tool);
    const mine = await read(ME, run);
    expect(mine.status).toBe("skipped");
    expect(mine.reason).toBe("nothing_to_work_on");
    expect(mine.count).toBe(0);
    expect(mine.notListed).toBe(notListedWords(2));
    expect((await read(COLLEAGUE, run)).all).not.toMatch(
      /notListed|does not look|Dupin/
    );

    // It looks in its own space whatever the rule reads: the count says so.
    const here = { profileSlug: "client", limit: "100" };
    const [ordinary, pod] = [
      await read(ME, await fire(undefined, here)),
      await read(ME, await fire(undefined, here, "pod")),
    ];
    expect(ordinary.notListed).toBe(notListedWords(2));
    expect(pod.notListed).toBe(ordinary.notListed);

    // A space named in the step was chosen: nothing is said.
    const chosen = await read(
      ME,
      await fire(undefined, { profileSlug: "client", workspaceId: CLIENTS })
    );
    expect(chosen.count).toBe(2);
    expect(chosen.notListed).toBeUndefined();
  });
});

// `changes` mode tells the first success after a failure. An empty day between
// them is now a skip, and must not swallow it.
describe("back to green, with empty days between", () => {
  it.each([
    [["failed", "skipped", "skipped"], true],
    [["failed"], true],
    [["failed", "completed", "skipped"], false],
    [["skipped"], false],
    [[], false],
  ])("after %j: told %s", async (before, told) => {
    const rule = randomUUID();
    const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n));
    const add = async (status: string, n: number) => {
      const id = randomUUID();
      await q(
        `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at)
         values ($1,$2,$3,'cron','{}'::jsonb,$4,0,$5)`,
        [id, rule, WORK, status, day(n)]
      );
      return id;
    };
    for (const [n, status] of before.entries()) await add(status, n);
    const id = await add("completed", before.length);
    expect(
      await isFirstSuccessAfterFailure({
        id,
        automationId: rule,
        startedAt: day(before.length),
      } as never)
    ).toBe(told);
  });
});
