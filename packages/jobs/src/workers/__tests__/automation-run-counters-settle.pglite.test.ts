/**
 * Every way an automation run ends settles its rule's counters ONCE, and the
 * breakers see every failure (lane 6bd2af5c, 2026-11-30).
 *
 * Before: `run_count` / `success_count` / `failure_count` were written only by
 * the executor's ordinary finish. A run that THREW, one the REAPER failed, and
 * one refused because its owner LEFT the space moved no counter, so a rule
 * whose runs always crash or hang was never turned off and never announced
 * (live: rule e18b618b, ~26 runs, counters 0). And a `blocked_by_policy` run
 * (a workflow guard: "nothing to move") counted as a failure and fed the
 * never-worked breaker (live: rule 3640f738 turned off by ten guard blocks).
 *
 * Driven on PGlite through the REAL `handleAutomationExecute`, the REAL
 * `handleAutomationRunReaper` and the REAL parent re-settle; this file imports
 * nothing the fix added, so it runs unchanged against the code before it (the
 * negative control). The table itself is pinned in
 * `automation-run-settle-door.test.ts`.
 *
 * A run the reaper fails before the executor ever picked it up (a queue
 * backlog: the reaper's sentence, no definition snapshot, no step row) is
 * counted, but no breaker sees it; one that had started, and one that threw
 * before the snapshot stamp, is a fault like any other. Fixtures that
 * model a run the executor walked pass `started`.
 *
 * Stubbed (seams with their own suites): the command step's transport, session
 * open/close, narration. The stubs can run another writer (the reaper) at the
 * moment the executor holds a live run, to prove a run is counted once.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** What the command step throws; null = it succeeds. */
  stepError: null as unknown,
  /** Runs inside the command step, before it returns (another writer). */
  duringStep: null as null | (() => Promise<void>),
  /** Runs when the executor opens the run's session (another writer). */
  onSessionOpen: null as null | (() => Promise<void>),
  /** Runs when the executor checks the owner is still in the space. */
  beforeAccess: null as null | (() => Promise<void>),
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
        automations: actual.automations as never,
        automationRuns: actual.automationRuns as never,
      },
    }),
    openRunSession: async () => {
      if (h.onSessionOpen) await h.onSessionOpen();
      return { sessionId: randomUUID(), reused: false };
    },
    automationOwnerHasSpaceAccess: async (...args: unknown[]) => {
      if (h.beforeAccess) await h.beforeAccess();
      return (
        actual.automationOwnerHasSpaceAccess as (
          ...a: unknown[]
        ) => Promise<boolean>
      )(...args);
    },
  };
});
vi.mock("../../utils/post-run-summary.js", () => ({
  postRunSummary: async () => undefined,
  resolveRunChannel: async () => null,
}));
vi.mock("../../utils/session-close.js", () => ({
  closeSessionViaDoor: async () => null,
}));
vi.mock("../steps/command-skill-capability.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    executeCommandStep: async () => {
      if (h.duringStep) await h.duringStep();
      if (h.stepError) throw h.stepError;
      return { ok: true };
    },
  };
});

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { AUTOMATION_OWNER_LEFT_SPACE } from "@synap/database";
import { handleAutomationExecute } from "../automation-executor.js";
import { handleAutomationRunReaper } from "../automation-run-reaper.js";
import { WorkflowGuardBlockedError } from "../steps/control-flow.js";
import { resettleAutomationRunFromChildren } from "../../utils/automation-parent-settle.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const WS = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const LEFT = "44444444-4444-4444-8444-444444444444";

const SINGLE_COMMAND = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    { id: "cmd", type: "command", data: { label: "c", commandId: "x" } },
  ],
  edges: [{ id: "e1", source: "t", target: "cmd" }],
};

/** a ⇄ b: the executor cannot order it and THROWS before any step. */
const CYCLIC = {
  nodes: [
    { id: "t", type: "trigger", data: {} },
    { id: "a", type: "command", data: { label: "a", commandId: "x" } },
    { id: "b", type: "command", data: { label: "b", commandId: "x" } },
  ],
  edges: [
    { id: "e1", source: "t", target: "a" },
    { id: "e2", source: "a", target: "b" },
    { id: "e3", source: "b", target: "a" },
  ],
};

/** A slot the agent handed to the person and nobody has closed. */
const OWED = [
  {
    label: "Stripe key",
    kind: "credential",
    owner: "human",
    owedSince: "2026-09-01T00:00:00.000Z",
  },
];

async function automation(
  opts: {
    owner?: string;
    flow?: unknown;
    counts?: { run: number; success: number; failure: number };
  } = {}
): Promise<string> {
  const id = randomUUID();
  const c = opts.counts ?? { run: 0, success: 0, failure: 0 };
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version)
     values ($1, $2, $3, $4, 'cron', '{}'::jsonb, $5::jsonb, 'active', $6, $7, $8, 1)`,
    [
      id,
      WS,
      opts.owner ?? MEMBER,
      `rule-${id}`,
      JSON.stringify(opts.flow ?? SINGLE_COMMAND),
      c.success,
      c.failure,
      c.run,
    ]
  );
  return id;
}

/**
 * A run row. `started`: the executor picked it up (it stamps the definition
 * snapshot, then writes a step row per node), as every run the executor
 * walked carries; without it the row is a run still waiting in the queue.
 */
async function run(
  automationId: string,
  opts: { status?: string; minutesAgo?: number; started?: boolean } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, triggered_by, trigger_payload, status, ai_dispatch_count, started_at, definition_snapshot)
     values ($1, $2, $3, 'system', '{}'::jsonb, $4, 0, now() - ($5::int * interval '1 minute'), $6::jsonb)`,
    [
      id,
      automationId,
      WS,
      opts.status ?? "running",
      opts.minutesAgo ?? 0,
      opts.started
        ? JSON.stringify({ version: 1, flowDefinition: SINGLE_COMMAND })
        : null,
    ]
  );
  if (opts.started) {
    await q(
      `insert into automation_step_runs (id, run_id, node_id, status, started_at)
       values ($1, $2, 'cmd', 'running', now() - ($3::int * interval '1 minute'))`,
      [randomUUID(), id, opts.minutesAgo ?? 0]
    );
  }
  return id;
}

const execute = (automationId: string, runId: string) =>
  handleAutomationExecute({
    data: {
      runId,
      automationId,
      workspaceId: WS,
      automationContext: {
        automationRunId: runId,
        automationId,
        chainDepth: 0,
      },
    } as never,
  });

const runStatus = async (id: string) =>
  (
    await q<{ status: string }>(
      "select status from automation_runs where id = $1",
      [id]
    )
  ).rows[0]!.status;

const rule = async (id: string) =>
  (
    await q<{
      status: string;
      error_message: string | null;
      run_count: number;
      success_count: number;
      failure_count: number;
      last_run_at: Date | null;
    }>(
      "select status, error_message, run_count, success_count, failure_count, last_run_at from automations where id = $1",
      [id]
    )
  ).rows[0]!;

const counters = async (id: string) => {
  const r = await rule(id);
  return {
    run: r.run_count,
    success: r.success_count,
    failure: r.failure_count,
  };
};

const guardBlock = () =>
  new WorkflowGuardBlockedError({
    reason: "No one session recorded this PR: nothing to move",
  });

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  h.stepError = null;
  h.duringStep = null;
  h.onSessionOpen = null;
  h.beforeAccess = null;
  await h.client!.exec(
    "delete from automations; delete from automation_runs; delete from automation_step_runs; delete from users; delete from workspace_members; delete from focus_sessions; delete from playbook_runs;"
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'm@x.test', 'human'), ($2, 'l@x.test', 'human')`,
    [MEMBER, LEFT]
  );
  // MEMBER is in the space; LEFT was removed from it (no row).
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, MEMBER]
  );
});

describe("the executor's ordinary finish", () => {
  it("CONTROL: a completed run is one run and one success", async () => {
    const a = await automation();
    const r = await run(a);
    await execute(a, r);
    expect(await runStatus(r)).toBe("completed");
    expect(await counters(a)).toEqual({ run: 1, success: 1, failure: 0 });
  });

  it("CONTROL: a run whose step failed is one run and one failure", async () => {
    h.stepError = new Error("boom");
    const a = await automation();
    const r = await run(a);
    await execute(a, r);
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("a guard block ('nothing to move') is a run, never a failure, and ten of them leave the rule on", async () => {
    h.stepError = guardBlock();
    const a = await automation();
    for (let i = 0; i < 10; i++) {
      const r = await run(a);
      await execute(a, r);
      expect(await runStatus(r)).toBe("blocked_by_policy");
    }
    expect(await counters(a)).toEqual({ run: 10, success: 0, failure: 0 });
    expect((await rule(a)).status).toBe("active");
  });
});

describe("a run that throws (a cycle, a setup-window error)", () => {
  it("is one run and one failure", async () => {
    const a = await automation({ flow: CYCLIC });
    const r = await run(a);
    await expect(execute(a, r)).rejects.toThrow(/cycle/);
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("a run that throws BEFORE the snapshot stamp (an unparseable precondition) is a fault: ten turn the rule off", async () => {
    // No snapshot and no step row, like a run reaped in the queue, but it is
    // the rule breaking: only the reaper's own sentence marks "never started".
    const a = await automation({
      flow: { ...SINGLE_COMMAND, precondition: "not a comparison" },
    });
    for (let i = 0; i < 10; i++) {
      const r = await run(a);
      await expect(execute(a, r)).rejects.toThrow(/could not be parsed/);
      expect(await runStatus(r)).toBe("failed");
    }
    const row = await rule(a);
    expect(row.failure_count).toBe(10);
    expect(row.status).toBe("error");
    expect(row.error_message).toMatch(/10 failed runs and no successes/);
  });

  it("a rule that HAS worked is turned off after ten pre-snapshot throws in a row", async () => {
    const a = await automation({
      flow: { ...SINGLE_COMMAND, precondition: "not a comparison" },
      counts: { run: 1, success: 1, failure: 0 },
    });
    await run(a, { status: "completed", minutesAgo: 600, started: true });
    for (let i = 0; i < 10; i++) {
      await expect(execute(a, await run(a))).rejects.toThrow(
        /could not be parsed/
      );
    }
    const row = await rule(a);
    expect(row.status).toBe("error");
    expect(row.error_message).toMatch(/in a row \(it had worked before\)/);
  });

  it("ten of them turn a rule that never worked off (the never-worked breaker sees them)", async () => {
    const a = await automation({ flow: CYCLIC });
    for (let i = 0; i < 10; i++) {
      const r = await run(a);
      await expect(execute(a, r)).rejects.toThrow(/cycle/);
    }
    const row = await rule(a);
    expect(row.status).toBe("error");
    expect(row.error_message).toMatch(/10 failed runs and no successes/);
    // The whole space reads it: it points at the run, which says why.
    expect(row.error_message).toMatch(/Open its last run to see why/);
    expect(row.error_message).not.toMatch(/cycle/);
  });
});

describe("a run the reaper fails (worker died or hung)", () => {
  it("is one run and one failure, and stamps when it ended", async () => {
    const a = await automation();
    const r = await run(a, { minutesAgo: 60 });
    await handleAutomationRunReaper();
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
    expect((await rule(a)).last_run_at).not.toBeNull();
  });

  it("CONTROL: a fresh run is not reaped and moves no counter", async () => {
    const a = await automation();
    const r = await run(a, { minutesAgo: 1 });
    await handleAutomationRunReaper();
    expect(await runStatus(r)).toBe("running");
    expect(await counters(a)).toEqual({ run: 0, success: 0, failure: 0 });
  });

  it("ten reaped runs that had started turn a rule that never worked off", async () => {
    const a = await automation();
    for (let i = 0; i < 10; i++) {
      await run(a, { minutesAgo: 60, started: true });
    }
    await handleAutomationRunReaper();
    const row = await rule(a);
    expect(row.failure_count).toBe(10);
    expect(row.status).toBe("error");
    expect(row.error_message).toMatch(/Open its last run to see why/);
  });

  it("a rule that HAS worked is turned off after ten reaped runs in a row that had started (the worked-then-broke breaker)", async () => {
    const a = await automation({
      counts: { run: 1, success: 1, failure: 0 },
    });
    await run(a, { status: "completed", minutesAgo: 600, started: true });
    for (let i = 0; i < 10; i++) {
      await run(a, { minutesAgo: 60, started: true });
    }
    await handleAutomationRunReaper();
    const row = await rule(a);
    expect(row.failure_count).toBe(10);
    expect(row.status).toBe("error");
    expect(row.error_message).toMatch(/in a row \(it had worked before\)/);
  });
});

describe("a queue backlog: runs the reaper fails before they ever started", () => {
  // A burst of events queues more runs than the worker gets through in the
  // stale window. The reaper fails the ones still waiting (no snapshot, no
  // step row): they count as failures, but they are not the rule breaking,
  // so no breaker sees them.
  it("ten never-started runs are counted, and a rule that never worked stays on", async () => {
    const a = await automation();
    for (let i = 0; i < 10; i++) await run(a, { minutesAgo: 60 });
    await handleAutomationRunReaper();
    const row = await rule(a);
    expect(row.failure_count).toBe(10);
    expect(row.run_count).toBe(10);
    expect(row.status).toBe("active");
  });

  it("a rule that HAS worked stays on through ten never-started runs and the real failure after them", async () => {
    const a = await automation({
      counts: { run: 1, success: 1, failure: 0 },
    });
    await run(a, { status: "completed", minutesAgo: 600, started: true });
    for (let i = 0; i < 10; i++) await run(a, { minutesAgo: 60 });
    await handleAutomationRunReaper();
    expect((await rule(a)).status).toBe("active");

    // The next run that DOES run and fails: one fault, not eleven.
    h.stepError = new Error("boom");
    const r = await run(a);
    await execute(a, r);
    const row = await rule(a);
    expect(row.failure_count).toBe(11);
    expect(row.status).toBe("active");
  });

  it("CONTROL: a reaped run that had started is the tenth fault, past a never-started one", async () => {
    const a = await automation({
      counts: { run: 10, success: 1, failure: 9 },
    });
    await run(a, { status: "completed", minutesAgo: 600, started: true });
    for (let i = 0; i < 9; i++) {
      await run(a, { status: "failed", minutesAgo: 120, started: true });
    }
    await run(a, { minutesAgo: 60 }); // never started
    await run(a, { minutesAgo: 59, started: true }); // the tenth fault
    await handleAutomationRunReaper();
    const row = await rule(a);
    expect(row.status).toBe("error");
    expect(row.error_message).toMatch(/in a row \(it had worked before\)/);
  });
});

describe("a run the reaper failed while the executor held it is counted once", () => {
  it("the executor's finish does not count a run the reaper failed mid-walk", async () => {
    const a = await automation();
    const r = await run(a, { minutesAgo: 60 });
    h.duringStep = () => handleAutomationRunReaper();
    await execute(a, r);
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("the executor's throw path does not count a run the reaper failed first", async () => {
    const a = await automation();
    const r = await run(a, { minutesAgo: 60 });
    h.onSessionOpen = async () => {
      await handleAutomationRunReaper();
      throw new Error("session store down");
    };
    await expect(execute(a, r)).rejects.toThrow(/session store down/);
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("a flow with no nodes does not overwrite or recount a run the reaper failed", async () => {
    const a = await automation({ flow: { nodes: [], edges: [] } });
    const r = await run(a, { minutesAgo: 60 });
    // An empty flow opens no session (decision d475fb8c R9), so the reaper
    // takes the window after the live-run guard, at the space-access check.
    h.beforeAccess = () => handleAutomationRunReaper();
    await execute(a, r);
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("an owner-left refusal does not overwrite or recount a run the reaper failed", async () => {
    const a = await automation({ owner: LEFT });
    const r = await run(a, { minutesAgo: 60 });
    h.beforeAccess = () => handleAutomationRunReaper();
    await execute(a, r);
    expect(await runStatus(r)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
    // The refusal still pauses the rule: its owner is gone either way.
    expect((await rule(a)).status).toBe("paused");
  });
});

describe("a run parked waiting on the person", () => {
  it("moves no counter while it waits, and is counted once when it finishes", async () => {
    const a = await automation();
    const r = await run(a, { minutesAgo: 60 });
    await q(
      `insert into focus_sessions (id, user_id, goal, status, metadata, expected_outputs, started_at, updated_at)
       values ($1, $2, 'g', 'active', $3::jsonb, $4::jsonb, now(), now())`,
      [
        randomUUID(),
        MEMBER,
        JSON.stringify({ automationRunId: r }),
        JSON.stringify(OWED),
      ]
    );
    await handleAutomationRunReaper();
    expect(await runStatus(r)).toBe("waiting_on_you");
    expect(await counters(a)).toEqual({ run: 0, success: 0, failure: 0 });

    await execute(a, r);
    expect(await runStatus(r)).toBe("completed");
    expect(await counters(a)).toEqual({ run: 1, success: 1, failure: 0 });
  });
});

describe("a run refused because its owner left the space", () => {
  it("is one run, neither a success nor a failure; the rule is paused, not broken", async () => {
    const a = await automation({ owner: LEFT });
    const r = await run(a);
    await execute(a, r);
    expect(await runStatus(r)).toBe("blocked_by_policy");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 0 });
    const row = await rule(a);
    expect(row.status).toBe("paused");
    expect(row.error_message).toBe(AUTOMATION_OWNER_LEFT_SPACE);
  });
});

describe("a parent re-settled from a failed child playbook run", () => {
  async function failedChildOf(
    parentRunId: string,
    stopReason: string | null = null
  ) {
    const session = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status, metadata, started_at, updated_at)
       values ($1, $2, 'g', 'closed', $3::jsonb, now(), now())`,
      [session, MEMBER, JSON.stringify({ automationRunId: parentRunId })]
    );
    await q(
      `insert into playbook_runs (id, session_id, status, error, stop_reason, started_at)
       values ($1, $2, 'failed', 'child broke', $3, now())`,
      [randomUUID(), session, stopReason]
    );
  }

  it("a blocked parent (counted a run, not a failure) gains the failure", async () => {
    const a = await automation({
      counts: { run: 1, success: 0, failure: 0 },
    });
    const parent = await run(a, { status: "blocked_by_policy" });
    await failedChildOf(parent);
    const out = await resettleAutomationRunFromChildren(parent);
    expect(out.kind).toBe("settled");
    expect(await runStatus(parent)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("CONTROL: a completed parent moves its success to a failure, the run count unchanged", async () => {
    const a = await automation({
      counts: { run: 1, success: 1, failure: 0 },
    });
    const parent = await run(a, { status: "completed" });
    await failedChildOf(parent);
    await resettleAutomationRunFromChildren(parent);
    expect(await counters(a)).toEqual({ run: 1, success: 0, failure: 1 });
  });

  it("a parent whose children only stopped at their budget is counted a failure and turns nothing off", async () => {
    // Nine faults in a row after a success: one more fault would turn the
    // rule off. The budget stop is counted, but it is not that tenth fault.
    const a = await automation({
      counts: { run: 11, success: 2, failure: 9 },
    });
    await run(a, { status: "completed", minutesAgo: 600, started: true });
    for (let i = 0; i < 9; i++) {
      await run(a, { status: "failed", minutesAgo: 300, started: true });
    }
    const parent = await run(a, {
      status: "completed",
      minutesAgo: 1,
      started: true,
    });
    await failedChildOf(parent, "budget");
    const out = await resettleAutomationRunFromChildren(parent);
    expect(out.kind).toBe("settled");
    expect(await runStatus(parent)).toBe("failed");
    expect(await counters(a)).toEqual({ run: 11, success: 1, failure: 10 });
    expect((await rule(a)).status).toBe("active");
  });
});
