/**
 * A STEP THAT IS A PLAYBOOK (runner engine slice 4, spec 7111934d §3.2): the
 * child run that works it, and what its close does to the parent.
 *
 * Driven through the REAL doors on PGlite: `playbooksRouter.run` (the parent's
 * birth), `advanceSessionStage` (entering the step), the stage runner,
 * `runPlaybook` (the child, pinned), `setSessionStatus` (the parent's hold),
 * the spawn and `blocked_by` edges, the room post door, the slot door
 * (`satisfyStageSlotsFromChild`) and `settleStageChild` (the reactor's body).
 * Stubbed: the executor registry, the IS turn door (recorded), and the
 * run-choice suite's governance and side-effect stubs.
 *
 * Asserted (each rules out a rule the others would pass):
 *   - the child follows the PINNED version after the used playbook changed:
 *     its stages, slots and prompt are version 1's, its snapshot says 1;
 *   - the child is stamped `stageOf`, the person's run (not an agent draft),
 *     the parent pauses on it, its step row waits on it, the parent is
 *     `blocked_by` it;
 *   - the child closes delivered: the parent step's slot is done with the
 *     child's pointer, the row is done, the parent resumes and moves into the
 *     next (ungated) step;
 *   - the next step is gated: no advance, the room says so;
 *   - a cancelled child: nothing advances, the parent stays paused; with the
 *     step's `onFail`, the run goes back there and stops waiting;
 *   - a replayed close settles nothing twice.
 */
import { closedNotDoneReport } from "../__tests__/closed-not-done-report.js";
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

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  dispatched: [] as Array<{ ref: string }>,
  turns: [] as Array<Record<string, unknown>>,
}));

vi.mock("../services/focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const mocked = { ...actual, getDb: async () => db };
  Object.defineProperty(mocked, "db", { get: () => db, enumerable: true });
  return mocked;
});
vi.mock("../services/playbooks/executors/registry.js", () => ({
  resolveExecutor: (ref: string) => ({
    ref,
    run: async () => {
      h.dispatched.push({ ref });
      return { status: "running" };
    },
  }),
}));
vi.mock("../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.turns.push(p);
    return true;
  },
}));
vi.mock("../services/focus-sessions/notify-needs-you.js", () => ({
  notifySessionNeedsYou: async () => undefined,
}));
vi.mock("../services/focus-sessions/session-recall.js", () => ({
  enqueueSessionRecall: async () => undefined,
}));
vi.mock("../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: async () => undefined,
}));
vi.mock("../services/playbooks/playbook-skill-preflight.js", () => ({
  findUnenabledPlaybookSkills: async () => [],
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ allowed: true }),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import { PgTable as PgTableClass } from "drizzle-orm/pg-core";
import * as database from "@synap/database";
import { playbooksRouter } from "./playbooks.js";
import type { Context } from "../types/context.js";
import { advanceSessionStage } from "../services/focus-sessions/advance-stage.js";
import {
  settleStageChild,
  settleStageChildWaitEffect,
} from "../services/playbooks/stage-child.js";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { MAX_AUTOMATION_CHAIN_DEPTH } from "@synap-core/types/automations";

const USER = randomUUID();
const WS = randomUUID();
const CHILD = randomUUID();
const PARENT = randomUUID();
const PARENT_GATED = randomUUID();
const PARENT_ON_FAIL = randomUUID();
/** An agent on a computer (its own door key: `pull`), as claude-web is. */
const PULL_AGENT = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const asPerson = () =>
  playbooksRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: WS,
  } as unknown as Context);

const FINAL_CUT = { kind: "document", label: "Final cut" };
/** The used playbook, version 1 (kept) and version 2 (live). */
const V1 = {
  goalTemplate: "Render the rough cut (v1)",
  stages: [{ key: "rough", name: "Rough", category: "started" }],
  expectedOutputs: [FINAL_CUT],
};
const V2 = {
  goalTemplate: "Render the graded cut (v2)",
  stages: [{ key: "grade", name: "Grade", category: "started" }],
  expectedOutputs: [FINAL_CUT],
};
const renderStep = (extra: Record<string, unknown> = {}) => ({
  key: "render",
  name: "Render",
  category: "started",
  uses: { playbookId: CHILD, version: 1 },
  expectedOutputs: [FINAL_CUT],
  ...extra,
});
const STAGES = [
  { key: "brief", name: "Brief", category: "started" },
  renderStep(),
  { key: "publish", name: "Publish", category: "completed" },
];

async function insertPlaybook(
  id: string,
  name: string,
  def: { goalTemplate: string; stages: unknown; expectedOutputs: unknown },
  version = 1
) {
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, executor, status, metadata, params, input_strategy, channel_spec, expected_outputs, stages, criteria, requires, version)
     values ($1, $2, $3, $4, $5, 'is-agent', 'active', '{}'::jsonb, '[]'::jsonb, '{"kind":"none"}'::jsonb, '{}'::jsonb, $6::jsonb, $7::jsonb, '[]'::jsonb, '[]'::jsonb, $8)`,
    [
      id,
      WS,
      USER,
      name,
      def.goalTemplate,
      JSON.stringify(def.expectedOutputs),
      JSON.stringify(def.stages),
      version,
    ]
  );
}

async function startParent(playbookId: string) {
  const out = await asPerson().run({ playbookId });
  const sessionId = out.session!.id;
  const s = await q<Record<string, unknown>>(
    `select id, current_stage as "currentStage", workspace_id as "workspaceId", project_id as "projectId", channel_id as "channelId", playbook_id as "playbookId", subject_entity_id as "subjectEntityId" from focus_sessions where id = $1`,
    [sessionId]
  );
  const entered = await advanceSessionStage({
    session: s.rows[0] as never,
    toStage: "render",
    userId: USER,
    stageWrite: "door",
  });
  return {
    sessionId,
    channelId: out.session!.channelId as string,
    entered,
  };
}

const session = (id: string) =>
  q<{
    status: string;
    current_stage: string | null;
    expected_outputs: Array<Record<string, unknown>>;
    metadata: Record<string, unknown>;
    origin: string | null;
    user_id: string;
    playbook_id: string;
  }>(
    `select status, current_stage, expected_outputs, metadata, origin, user_id, playbook_id from focus_sessions where id = $1`,
    [id]
  ).then((r) => r.rows[0]!);

const stepRow = (sessionId: string, stageKey: string) =>
  q<{ id: string; status: string; child_session_id: string | null }>(
    `select id, status, child_session_id from session_stage_runs where session_id = $1 and stage_key = $2 order by started_at desc limit 1`,
    [sessionId, stageKey]
  ).then((r) => r.rows[0]!);

const systemLines = (channelId: string) =>
  q<{ content: string }>(
    `select content from messages where channel_id = $1 and role = 'system' order by "timestamp"`,
    [channelId]
  ).then((r) => r.rows.map((m) => m.content));

/** The child ends: its "Final cut" slot done (when delivered), then its status. */
async function endChild(
  childId: string,
  status: "closed" | "cancelled",
  deliver = true,
  closedNotDone = false
) {
  const s = await session(childId);
  const outputs = s.expected_outputs.map((o) =>
    deliver && o.label === "Final cut"
      ? { ...o, status: "done", ref: { url: "https://example.test/cut.mp4" } }
      : o
  );
  await q(
    `update focus_sessions set status = $2, expected_outputs = $3::jsonb, closed_at = now(), verification_report = $4::jsonb where id = $1`,
    [
      childId,
      status,
      JSON.stringify(outputs),
      JSON.stringify(closedNotDone ? closedNotDoneReport() : null),
    ]
  );
}

beforeAll(async () => {
  const seen = new Set<string>();
  for (const t of Object.values(database)) {
    if (!is(t, PgTableClass)) continue;
    const name = getTableConfig(t as PgTable).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  expect(seen.has("playbook_versions")).toBe(true);
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );
  // The real column default (0495): the hand-built DDL emits none, and the
  // link door's deletes keep released history by reading `state`.
  await h.client!.exec(
    `alter table links alter column state set default 'active'`
  );
  await h.client!.exec(
    `create unique index on channel_members (channel_id, member_id)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type) values ($1, 'w@x.test', 'Claude (Web)', 'agent', 'claude-web')`,
    [PULL_AGENT]
  );
  await q(
    `insert into api_keys (id, user_id, key_type, linked_user_id) values ($1, $2, 'hub_inbound', $3)`,
    [randomUUID(), PULL_AGENT, USER]
  );
  await q(`insert into workspaces (id, name) values ($1, 'Studio')`, [WS]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [WS, USER]
  );
  await q(
    `insert into agents (id, name, agent_slug, active, owner_type) values ($1, 'Meta', 'meta', true, 'system')`,
    [randomUUID()]
  );
  // The used playbook is at version 2; version 1 is kept.
  await insertPlaybook(CHILD, "Render a cut", V2, 2);
  for (const [version, def] of [
    [1, V1],
    [2, V2],
  ] as const) {
    await q(
      `insert into playbook_versions (playbook_id, version, definition, created_at) values ($1, $2, $3::jsonb, now())`,
      [CHILD, version, JSON.stringify({ ...def, name: "Render a cut" })]
    );
  }
  await insertPlaybook(PARENT, "Make a video", {
    goalTemplate: "Make the video",
    stages: STAGES,
    expectedOutputs: [],
  });
  await insertPlaybook(PARENT_GATED, "Make a reviewed video", {
    goalTemplate: "Make the video",
    stages: [
      STAGES[0],
      renderStep(),
      { ...STAGES[2], gate: { kind: "human" } },
    ],
    expectedOutputs: [],
  });
  await insertPlaybook(PARENT_ON_FAIL, "Make a video, retry the brief", {
    goalTemplate: "Make the video",
    stages: [
      STAGES[0],
      renderStep({ onFail: { toStage: "brief" } }),
      STAGES[2],
    ],
    expectedOutputs: [],
  });
});

beforeEach(async () => {
  h.dispatched.length = 0;
  h.turns.length = 0;
  await h.client!.exec(
    "delete from focus_sessions; delete from playbook_runs; delete from channels; delete from messages; delete from links; delete from proposals; delete from session_stage_runs; delete from lifecycle_transition_outbox;"
  );
});

afterAll(async () => {
  await h.client?.close();
});

describe("entering a step that is a playbook", () => {
  it("starts the child at the pinned version, stamped, the person's; the parent waits on it", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun?.childSessionId;
    expect(childId).toBeTruthy();

    const child = await session(childId!);
    // Version 1's definition, though the playbook is at version 2 now.
    expect(child.playbook_id).toBe(CHILD);
    expect(child.current_stage).toBe("rough");
    expect(child.metadata.prompt).toBe("Render the rough cut (v1)");
    const [run] = (
      await q<{ definition_snapshot: { version: number; stages: unknown } }>(
        `select definition_snapshot from playbook_runs where session_id = $1`,
        [childId]
      )
    ).rows;
    expect(run!.definition_snapshot.version).toBe(1);
    expect(run!.definition_snapshot.stages).toEqual(V1.stages);

    const step = await stepRow(sessionId, "render");
    expect(child.metadata.stageOf).toEqual({
      sessionId,
      stageKey: "render",
      stageRunId: step.id,
    });
    // The person's run, never an agent draft.
    expect(child.user_id).toBe(USER);
    expect(child.origin).not.toBe("agent");

    expect(step).toMatchObject({
      status: "waiting_child",
      child_session_id: childId,
    });
    // The step settles on the child's END through one Wait (W5a).
    expect(await settleWaitsOf(sessionId)).toMatchObject([
      {
        subject_part: `stage_run:${step.id}`,
        until_ref: `focus_session:${childId}`,
        until_to: "ended",
        then: {
          kind: "settle_stage_child",
          params: { childSessionId: childId },
        },
        state: "waiting",
        user_id: USER,
      },
    ]);
    expect((await session(sessionId)).status).toBe("paused");
    // The hold waits on the child closing (the hold-resume worker's form).
    const moves = (
      await q<{ transition: Record<string, unknown> }>(
        `select transition from lifecycle_transition_outbox`
      )
    ).rows.map((r) => JSON.stringify(r.transition));
    expect(
      moves.filter(
        (m) =>
          m.includes(sessionId) &&
          m.includes(`"moves":"focus_session:${childId}"`)
      )
    ).toHaveLength(1);
  });
});

/** The settle Waits a parent's steps bound (W5a), oldest first. */
async function settleWaitsOf(parentId: string) {
  return (
    await q<{
      id: string;
      subject_part: string;
      until_ref: string;
      until_to: string | null;
      then: Record<string, unknown>;
      state: string;
      user_id: string;
      outcome_code: string | null;
    }>(
      `select id, subject_part, until_ref, until_to, "then", state, user_id, outcome_code
         from waits where origin = 'stage_child' and subject_id = $1
        order by created_at`,
      [parentId]
    )
  ).rows;
}

/** The child's own move, recorded on the transition log (the Wait reads it). */
async function moveChild(childId: string, to: string) {
  const { status } = await session(childId);
  await database.setSessionStatus(database.db, {
    sessionId: childId,
    from: status as never,
    to: to as never,
    actor: { kind: "human", userId: USER },
  });
}

describe("the child's end settles the step through its Wait (W5a)", () => {
  beforeAll(() => {
    registerWaitEffect("settle_stage_child", settleStageChildWaitEffect);
  });
  afterAll(() => {
    registerWaitEffect("settle_stage_child", null);
  });

  it("delivered twice at once and once more later, the step settles once: the run moves on, one Wait fires", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    const [wait] = await settleWaitsOf(sessionId);
    await moveChild(childId, "closed");
    await endChild(childId, "closed");
    const job = { waitId: wait!.id, eventId: null, why: "event" as const };
    const outcomes = await Promise.all([evaluateWait(job), evaluateWait(job)]);
    expect(outcomes.filter((o) => o === "fired")).toHaveLength(1);
    expect(await evaluateWait(job)).toBe("ended");
    const parent = await session(sessionId);
    expect(parent.current_stage).toBe("publish");
    expect((await stepRow(sessionId, "render")).status).toBe("done");
    expect(await settleWaitsOf(sessionId)).toMatchObject([
      { state: "fired", outcome_code: "met" },
    ]);
  });

  it("a pause of the child is not its end: the Wait keeps waiting; its cancel then settles the step", async () => {
    const { sessionId, entered } = await startParent(PARENT_ON_FAIL);
    const childId = entered.stageRun!.childSessionId!;
    const [wait] = await settleWaitsOf(sessionId);
    const job = { waitId: wait!.id, eventId: null, why: "event" as const };
    await moveChild(childId, "paused");
    expect(await evaluateWait(job)).toBe("waiting");
    expect((await stepRow(sessionId, "render")).status).toBe("waiting_child");
    await moveChild(childId, "cancelled");
    expect(await evaluateWait(job)).toBe("fired");
    expect((await stepRow(sessionId, "render")).status).toBe("cancelled");
  });

  it("a step settled meanwhile (another path) ends the Wait superseded, settled_already", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    const [wait] = await settleWaitsOf(sessionId);
    await moveChild(childId, "closed");
    await endChild(childId, "closed");
    await settleStageChild(childId);
    expect(
      await evaluateWait({ waitId: wait!.id, eventId: null, why: "event" })
    ).toBe("superseded");
    expect(await settleWaitsOf(sessionId)).toMatchObject([
      { state: "superseded", outcome_code: "settled_already" },
    ]);
  });
  it("a fault while settling is judged again, never ends the Wait: the step settles once it passes (review of #2004)", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    const [wait] = await settleWaitsOf(sessionId);
    await moveChild(childId, "closed");
    await endChild(childId, "closed");
    // The retry's own job (the tick is the backstop).
    (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
      send: async () => "job",
    };
    const job = { waitId: wait!.id, eventId: null, why: "event" as const };
    const blip = vi
      .spyOn(database.db.query.focusSessions, "findFirst")
      .mockRejectedValueOnce(new Error("Connection terminated unexpectedly"));
    expect(await evaluateWait(job)).toBe("deferred");
    blip.mockRestore();
    expect(await settleWaitsOf(sessionId)).toMatchObject([
      { state: "waiting" },
    ]);
    expect((await stepRow(sessionId, "render")).status).toBe("waiting_child");
    // Past its retry delay: the settle passes, the step settles once.
    expect(await evaluateWait(job, new Date(Date.now() + 301_000))).toBe(
      "fired"
    );
    expect((await stepRow(sessionId, "render")).status).toBe("done");
    expect((await session(sessionId)).current_stage).toBe("publish");
    delete (globalThis as Record<string, unknown>).__synap_pg_boss__;
  });

  it("a child closed at the chain's depth cap still settles its step (the settle is no rule's reaction: review of #2004)", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    const [wait] = await settleWaitsOf(sessionId);
    const cause = {
      by: "reaction" as const,
      reactionId: "r",
      transitionId: `t-deep-${childId}`,
      chainId: `deep-${childId}`,
      depth: MAX_AUTOMATION_CHAIN_DEPTH,
    };
    const { status } = await session(childId);
    await database.setSessionStatus(database.db, {
      sessionId: childId,
      from: status as never,
      to: "closed",
      actor: { kind: "system", userId: USER },
      cause,
    });
    await endChild(childId, "closed");
    expect(
      await evaluateWait({
        waitId: wait!.id,
        eventId: null,
        cause,
        why: "event",
      })
    ).toBe("fired");
    expect((await stepRow(sessionId, "render")).status).toBe("done");
    expect((await session(sessionId)).current_stage).toBe("publish");
  });

  it("a child that ended with no Wait (between the deploy and the backfill): the backfill binds one, judged at once, and the step settles (review of #2004)", async () => {
    const { sessionId, entered } = await startParent(PARENT_ON_FAIL);
    const childId = entered.stageRun!.childSessionId!;
    // Started before the deploy: no Wait was bound for it.
    await q(
      `delete from waits where origin = 'stage_child' and subject_id = $1`,
      [sessionId]
    );
    await moveChild(childId, "cancelled");
    const counts = await database.backfillStageChildWaits(database.db);
    const [wait] = await settleWaitsOf(sessionId);
    expect(wait).toMatchObject({ state: "waiting" });
    expect(counts.endedWaitIds).toContain(wait!.id);
    expect(
      await evaluateWait({ waitId: wait!.id, eventId: null, why: "birth" })
    ).toBe("fired");
    expect((await stepRow(sessionId, "render")).status).toBe("cancelled");
    // Settled: a second backfill finds nothing still waited on.
    expect(
      (await database.backfillStageChildWaits(database.db)).endedWaitIds
    ).not.toContain(wait!.id);
  });
});

describe("the child closes", () => {
  it("delivered: the step's slot gets the child's output, the run resumes and moves on", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "closed");
    const out = await settleStageChild(childId);
    expect(out).toMatchObject({
      status: "advanced",
      satisfied: ["Final cut"],
      toStage: "publish",
    });
    const parent = await session(sessionId);
    expect(parent.current_stage).toBe("publish");
    expect(parent.status).toBe("active");
    expect(
      parent.expected_outputs.find((o) => o.label === "Final cut")
    ).toMatchObject({
      status: "done",
      ref: { url: "https://example.test/cut.mp4" },
    });
    expect((await stepRow(sessionId, "render")).status).toBe("done");

    // A replayed close settles nothing twice.
    expect(await settleStageChild(childId)).toEqual({
      status: "settled_already",
    });
  });

  it("delivered, the next step gated: no advance, the run is told", async () => {
    const { sessionId, channelId, entered } = await startParent(PARENT_GATED);
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "closed");
    const out = await settleStageChild(childId);
    expect(out).toMatchObject({ status: "told", satisfied: ["Final cut"] });
    expect((await session(sessionId)).current_stage).toBe("render");
    expect((await systemLines(channelId)).at(-1)).toContain(
      "the next step, Publish, is gated"
    );
    // The run's Synap AI gets ONE turn, answering that room line: the turn
    // door needs the line's id, without it no turn starts.
    const told = await q<{ id: string }>(
      `select id from messages where channel_id = $1 and role = 'system' and content like '%the next step, Publish, is gated%'`,
      [channelId]
    );
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0]).toMatchObject({
      channelId,
      focusSessionId: sessionId,
      userMessageId: told.rows[0]!.id,
    });
  });

  it("closed without the output: no advance, the run is told what is missing", async () => {
    const { sessionId, channelId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "closed", false);
    const out = await settleStageChild(childId);
    expect(out).toMatchObject({ status: "told", satisfied: [] });
    expect((await session(sessionId)).current_stage).toBe("render");
    expect((await systemLines(channelId)).at(-1)).toContain(
      "it did not deliver Final cut"
    );
  });

  it("closed with required work open: not delivered, the step ends failed and names the child", async () => {
    const { sessionId, channelId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "closed", true, true);
    const out = await settleStageChild(childId);
    expect(out).toMatchObject({ status: "dropped", satisfied: [] });
    const parent = await session(sessionId);
    expect(parent.current_stage).toBe("render");
    expect(parent.status).toBe("paused");
    expect((await stepRow(sessionId, "render")).status).toBe("failed");
    expect((await systemLines(channelId)).at(-1)).toContain(
      `closed with required work open (child session ${childId})`
    );
  });

  it("cancelled: nothing advances, the run keeps waiting", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "cancelled", false);
    const out = await settleStageChild(childId);
    expect(out).toMatchObject({ status: "dropped" });
    const parent = await session(sessionId);
    expect(parent.current_stage).toBe("render");
    expect(parent.status).toBe("paused");
    expect((await stepRow(sessionId, "render")).status).toBe("cancelled");
    // A Synap AI run is told with one turn (the control of the test below).
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0]).toMatchObject({ agentType: "meta" });
  });

  /**
   * Finding dd19a067 (28 Nov 2026, 13:47): step children of runs HELD by a
   * claude-web agent (pull, cannot be woken) were cancelled; each parent got a
   * "meta" Synap AI turn because only `runOn` was read, the turn broke 5 s
   * later and its failure ended the agent's run. The holder is read: the run
   * is told in its room, and no turn starts in its agent's place.
   */
  it("cancelled on a run its pull agent holds: the room is told, no Synap AI turn starts", async () => {
    const { sessionId, channelId, entered } = await startParent(PARENT);
    await q(
      `update playbook_runs set holder = $2::jsonb where session_id = $1`,
      [
        sessionId,
        JSON.stringify({
          kind: "agent",
          id: PULL_AGENT,
          assignedAt: "2026-11-28T13:00:00.000Z",
          claimedAt: "2026-11-28T13:00:00.000Z",
        }),
      ]
    );
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "cancelled", false);
    expect(await settleStageChild(childId)).toMatchObject({
      status: "dropped",
    });
    expect(h.turns).toHaveLength(0);
    expect(
      (await systemLines(channelId)).some((l) =>
        l.includes("was cancelled without delivering")
      )
    ).toBe(true);
    const [run] = (
      await q<{ status: string }>(
        `select status from playbook_runs where session_id = $1`,
        [sessionId]
      )
    ).rows;
    expect(run!.status).not.toBe("failed");
  });

  /**
   * Review of backend#1401: the holder wins over `runOn`. Hand-offs rewrite
   * `holder` and never `runOn` (`run-blocked-ask.ts` hands a run to Synap AI
   * by setting holder synap_ai + executor is-agent), so a run whose `runOn`
   * still names the agent it started with is Synap AI's once handed to it,
   * and is owed its turn. An agent not named yet (holder agent, id null) is
   * nobody: the room is told, no turn starts.
   */
  it("cancelled on a run handed to Synap AI (runOn still names its first agent): Synap AI gets its turn", async () => {
    const { sessionId, entered } = await startParent(PARENT);
    await q(
      `update playbook_runs set run_on = $2::jsonb, holder = $3::jsonb where session_id = $1`,
      [
        sessionId,
        JSON.stringify({
          executor: "external-agent",
          agentUserId: PULL_AGENT,
          via: "named",
          passedOver: null,
        }),
        JSON.stringify({
          kind: "synap_ai",
          id: null,
          assignedAt: "2026-11-28T13:00:00.000Z",
          claimedAt: null,
        }),
      ]
    );
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "cancelled", false);
    await settleStageChild(childId);
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0]).toMatchObject({ agentType: "meta" });
  });

  it("cancelled on a run waiting for an agent not named yet (holder agent, id null): no Synap AI turn", async () => {
    const { sessionId, channelId, entered } = await startParent(PARENT);
    await q(
      `update playbook_runs set holder = $2::jsonb where session_id = $1`,
      [
        sessionId,
        JSON.stringify({
          kind: "agent",
          id: null,
          assignedAt: "2026-11-28T13:00:00.000Z",
          claimedAt: null,
        }),
      ]
    );
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "cancelled", false);
    await settleStageChild(childId);
    expect(h.turns).toHaveLength(0);
    expect(
      (await systemLines(channelId)).some((l) =>
        l.includes("was cancelled without delivering")
      )
    ).toBe(true);
  });

  it("cancelled, the step declares onFail: the run goes back there and stops waiting", async () => {
    const { sessionId, entered } = await startParent(PARENT_ON_FAIL);
    const childId = entered.stageRun!.childSessionId!;
    await endChild(childId, "cancelled", false);
    // The spawn's `blocked_by` edge (written through the pg client, which
    // this suite does not reach: seeded as the spawn writes it).
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_at) values ($1, $2, 'session', $3, 'session', $4, 'blocked_by', '{}'::jsonb, now())`,
      [randomUUID(), WS, sessionId, childId]
    );
    const out = await settleStageChild(childId);
    expect(out).toMatchObject({ status: "on_fail", toStage: "brief" });
    const parent = await session(sessionId);
    expect(parent.current_stage).toBe("brief");
    expect(parent.status).toBe("active");
    // It stops holding: released, the row kept as history (L5).
    const blocked = await q(
      `select state, release_reason from links where from_id = $1 and to_id = $2 and link_type = 'blocked_by'`,
      [sessionId, childId]
    );
    expect(blocked.rows).toEqual([
      { state: "released", release_reason: "The step's run was cancelled" },
    ]);
  });
});
