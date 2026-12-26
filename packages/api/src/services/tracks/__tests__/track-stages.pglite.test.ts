/**
 * TRACK STAGES on PGlite (0274, wave A1) — the REAL tracks service, the REAL
 * `createFocusSession`, the REAL `focus_session/create` + `track/*` executors,
 * the REAL gate core with the track adapter's measurement. Rows are read back
 * from PGlite (reachability, not shape).
 *
 *   M1 a session records the track stage it was filed at (default / explicit /
 *      refused / re-validated at approval);
 *   M2 `startStageSession` — idempotent, governed (an agent proposes), and the
 *      advance result's `offer`;
 *   M3 dedup includes track + stage;
 *   M4 track params (start, update, replay) and the owed slot for a missing
 *      required method param;
 *   M5 stage history (birth seed, append, re-entry);
 *   M6 the track check gate over the sessions filed at the stage being left.
 *
 * Stubbed, only at infrastructure seams: `checkPermissionOrPropose` (proposes
 * for an agent, grants a human), the stage-gate proposal insert, `createLinks`,
 * `emitSideEffects`, the EventRepository append, `ensureSessionChannel`,
 * realtime, `resolveSessionProjectPlacement` (echoes the pin), the blocked-slot
 * guidance read.
 *
 * NOT covered: the tRPC / Hub / MCP wrappers (typecheck only); visibility for
 * a workspace-scoped project (covered by tracks.pglite.test.ts' registry).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { installEventProjections } from "@synap/database/testing/event-projections";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const M0317 = readFileSync(
  fileURLToPath(
    new URL(
      "../../../../../database/migrations/0317_project_tracks_live_name_unique.sql",
      import.meta.url
    )
  ),
  "utf8"
);

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  permCalls: [] as Array<Record<string, unknown>>,
  emits: [] as Array<Record<string, unknown>>,
  notifications: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, {
    schema: {
      focusSessions: actual.focusSessions as never,
      projectTracks: actual.projectTracks as never,
      playbooks: actual.playbooks as never,
      projects: actual.projects as never,
    },
  });
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    EventRepository: class {
      async append() {}
    },
    recordSessionSpawn: async () => ({
      linked: true,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async (
      _db: unknown,
      input: { explicitProjectId?: string | null }
    ) => ({ projectId: input.explicitProjectId ?? null }),
  };
});

vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.permCalls.push(opts);
    if (opts.agentUserId) {
      return {
        granted: false,
        proposalId: randomUUID(),
        proposalType: `${opts.subjectType}.${opts.action}`,
        summary: "",
        reasoning: "",
        reviewPath: "/open/x",
        reviewUrl: "https://pod/open/x",
      };
    }
    return { granted: true };
  },
  proposedMessageFor: (_t: string, fallback: string) => fallback,
}));

vi.mock("../../../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: async () => ({
    proposal: { id: randomUUID(), status: "pending" },
  }),
}));
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async (input: Record<string, unknown>) => {
      h.notifications.push(input);
      return randomUUID();
    },
  },
}));
vi.mock("../../links/links-service.js", () => ({
  createLinks: async () => [],
}));
vi.mock("@synap/events", () => ({
  // The goal's facts are OWED and delivered (durable-events E2, FULL):
  // `oweAndDispatch` is the door they reach, recorded as the emit was.
  oweAndDispatch: async (p: Record<string, unknown>) => {
    h.emits.push(p);
    return null;
  },
  emitSideEffects: async (p: Record<string, unknown>) => {
    h.emits.push(p);
  },
  // A slot born with an ask owes its record; this suite reads none.
  oweEvent: async () => ({ id: "owed" }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../focus-sessions/ensure-session-channel.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ensureSessionChannel: async () => null,
}));
// Pass-through spy: the adoption probe reads the database package's own
// handle, not this suite's PGlite, so the step door's choice is asserted at
// the seam (the arguments it hands createFocusSession).
vi.mock("../../focus-sessions/create-session.js", async (orig) => {
  const m =
    await orig<typeof import("../../focus-sessions/create-session.js")>();
  return { ...m, createFocusSession: vi.fn(m.createFocusSession) };
});
vi.mock("../../../utils/domain-event-bridge.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../focus-sessions/block-guidelines.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  guidanceForBlockedSlots: async () => undefined,
}));

import type { PgTable } from "drizzle-orm/pg-core";
import {
  pgliteRecordRuleDdl,
  pgliteSchemaDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  channelMembers,
  channels,
  chatTurns,
  events,
  focusSessions,
  messages,
  playbooks,
  projects,
  lifecycleTransitionOutbox,
  proposals,
  workspaces,
  workspaceMembers,
  apiKeys,
  users,
  links,
  sessionEvaluations,
  podMembers,
  projectMembers,
  runWithClientKey,
  trackParticipants,
} from "@synap/database";
import {
  addTrackStage,
  advanceTrackStage,
  applyTrackParams,
  setTrackDirection,
  getTrack,
  loadTrackView,
  loadWrittenTrackView,
  setTrackParams,
  startStageSession,
  setTrackStatus,
  startTrack,
} from "../tracks-service.js";
import { createFocusSession } from "../../focus-sessions/create-session.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { registerTrackExecutors } from "../../../routers/proposals/executors/track.js";
import { registerFocusSessionExecutors } from "../../../routers/proposals/executors/focus-session.js";
import type { ProposalExecutorArgs } from "../../../routers/proposals/execution-registry.js";
import { PARAM_SLOT_KIND } from "@synap-core/types/focus-sessions";

const USER = "user-1";
const AGENT = "agent-1";
const PROJECT = randomUUID();
const GATE_PROJECT = randomUUID();
const STAGE_PROJECT = randomUUID();
const METHOD = randomUUID();
const CHECK_METHOD = randomUUID();

const METHOD_PARAMS = [
  { name: "audience", label: "Audience", type: "text", required: true },
  { name: "budget", type: "number" },
];
const STAGES = [
  {
    key: "discover",
    name: "Discover",
    category: "planned",
    goal: "Interview five customers",
    suggestedTasks: ["List prospects"],
    expectedOutputs: [{ kind: "document", label: "Interview notes" }],
    indefinite: false,
  },
  { key: "build", name: "Build", category: "started", goal: "Build the MVP" },
  { key: "ship", name: "Ship", category: "completed" },
];
const CHECK_STAGES = [
  { key: "draft", name: "Draft", category: "planned", goal: "Draft it" },
  {
    key: "audit",
    name: "Audit",
    category: "completed",
    gate: { kind: "check" },
  },
];

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const human = { userId: USER };
const agent = { userId: USER, agentUserId: AGENT, isHubProtocol: true };

async function execute(
  key: string,
  data: Record<string, unknown>,
  opts: { targetId: string; projectId: string; targetType: string }
) {
  const proposalId = randomUUID();
  await q(
    `insert into proposals (id, status, target_type, target_id, proposal_type, data) values ($1, 'pending', $2, $3, 'create', $4::jsonb)`,
    [proposalId, opts.targetType, opts.targetId, JSON.stringify({ data })]
  );
  const executor = proposalExecRegistry.resolveExact(key);
  if (!executor) throw new Error(`no executor ${key}`);
  return executor.execute({
    proposal: {
      id: proposalId,
      targetType: opts.targetType,
      targetId: opts.targetId,
      proposalType: "create",
      workspaceId: null,
      sessionId: null,
      projectId: opts.projectId,
      subjectUserId: USER,
      correlationId: null,
      agentUserId: AGENT,
      data: { data },
    },
    payload: null,
    userId: USER,
    input: { proposalId },
    ctx: {},
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

async function sessionRow(id: string) {
  const [row] = (
    await q<{
      track_id: string | null;
      track_stage: string | null;
      goal: string;
      expected_outputs: Array<Record<string, unknown>>;
      status: string;
    }>(
      `select track_id, track_stage, goal, expected_outputs, status from focus_sessions where id = $1`,
      [id]
    )
  ).rows;
  return row!;
}

let trackId: string;
/** A fresh track for M2/M5 (M1/M3 file sessions at every stage of `trackId`). */
let stageTrack: string;
let stageSession: string;

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      focusSessions,
      proposals,
      users,
      workspaces,
      workspaceMembers,
      apiKeys,
      links,
      playbooks,
      projects,
      // A goal's status flip owes its transition here (status-flow W1).
      lifecycleTransitionOutbox,
      sessionEvaluations,
      podMembers,
      projectMembers,
      // Who is on a goal (0348): `startTrack` seeds the owner row.
      trackParticipants,
      // The waiting-on collector reads owed slots through the needs-you lens
      // (a session's agent activity).
      chatTurns,
      messages,
      events,
      // A member's run on a team goal is read through the room roster
      // (`sessionReadableWhere` with `roster`).
      channels,
      channelMembers,
    ] as unknown as PgTable[])
  );
  // The requests its doors list are asked for the records they name.
  await h.client!.exec(pgliteRecordRuleDdl());
  // The needs-you clock reads the agent clock's projection (0550): its
  // table and triggers, from the migrations, as on a pod.
  await installEventProjections((s) => h.client!.exec(s));
  // A KNOWN principal (Sites W2 S2): an id with no `users` row is an unknown
  // principal and reads no pod-level row (pod-wide globals, pod-visible
  // workspaces) — `podReaderWhere`. Nor does a person with no seat, so this
  // fixture's people are pod members.
  await h.client!.exec(
    `insert into users (id, email) values ('${USER}', '${USER}@example.test')`
  );
  await h.client!.exec(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), '${USER}', 'member')`
  );
  // The REAL 0272 + 0274 shape — defaults are what the repo relies on.
  await h.client!.exec(`
    create table project_tracks (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references projects(id) on delete cascade,
      user_id text not null,
      playbook_id uuid references playbooks(id) on delete set null,
      name text not null,
      definition_snapshot jsonb not null default '{}'::jsonb,
      method_version text not null default '1',
      current_stage text,
      status text not null default 'active',
      params jsonb not null default '{}'::jsonb,
      stage_history jsonb not null default '[]'::jsonb,
      direction text,
      kpi jsonb,
      verdict text,
      verdict_reason text,
      verdict_by text,
      verdict_at timestamptz,
      -- 0345 — what a goal holds.
      end_state text,
      criteria jsonb,
      drop_conditions jsonb,
      work_kind text,
      uncertainty text,
      kind_confirmed_by text,
      kind_confirmed_at timestamptz,
      -- 0350 — the goal's loop (W4).
      loop jsonb,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  `);
  // The live-name unique index (0317) — the REAL migration.
  await h.client!.exec(M0317);
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values
      ($1, $2, null, 'Launch', 'active'), ($3, $2, null, 'Gated', 'active'),
      ($4, $2, null, 'Staged', 'active')`,
    [PROJECT, USER, GATE_PROJECT, STAGE_PROJECT]
  );
  for (const [id, name, stages] of [
    [METHOD, "Business model", STAGES],
    [CHECK_METHOD, "Audited", CHECK_STAGES],
  ] as const) {
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, version, executor, status, scope, metadata, created_at, updated_at)
       values ($1, null, $2, $3, 'Do it', $4::jsonb, '{"kind":"none"}', '{}', '[]', $5::jsonb, '[]', 1, 'is-agent', 'active', 'project', '{}', now(), now())`,
      [id, USER, name, JSON.stringify(METHOD_PARAMS), JSON.stringify(stages)]
    );
  }
  registerTrackExecutors();
  registerFocusSessionExecutors();
}, 120_000);

beforeEach(() => {
  h.permCalls.length = 0;
  h.emits.length = 0;
  h.notifications.length = 0;
});

describe("M4 params + M5 history at birth", () => {
  it("refuses a mistyped param and an undeclared key before anything is written", async () => {
    await expect(
      startTrack({
        projectId: PROJECT,
        playbookId: METHOD,
        params: { budget: "lots" },
        actor: human,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      startTrack({
        projectId: PROJECT,
        playbookId: METHOD,
        params: { colour: "red" },
        actor: human,
      })
    ).rejects.toThrow(/Unknown param "colour"/);
    const { rows } = await q(`select id from project_tracks`);
    expect(rows).toHaveLength(0);
  });

  it("an agent start carries params on the proposal; the replay stores them", async () => {
    const res = await startTrack({
      projectId: GATE_PROJECT,
      playbookId: CHECK_METHOD,
      params: { budget: "12" },
      actor: agent,
    });
    expect(res.status).toBe("proposed");
    const data = h.permCalls[0]!.data as Record<string, unknown>;
    expect(data.params).toEqual({ budget: 12 });
    await execute("track/create", data, {
      targetId: data.id as string,
      projectId: GATE_PROJECT,
      targetType: "track",
    });
    const [row] = (
      await q<{ params: unknown }>(
        `select params from project_tracks where id = $1`,
        [data.id]
      )
    ).rows;
    expect(row!.params).toEqual({ budget: 12 });
  });

  it("stores coerced answers and seeds the stage history with the first stage", async () => {
    const res = await startTrack({
      projectId: PROJECT,
      playbookId: METHOD,
      params: { budget: "500" },
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected proposal");
    trackId = res.track.id;
    expect(res.track.params).toEqual({ budget: 500 });
    const view = await loadTrackView(res.track, human);
    expect(view.stageHistory).toEqual([
      expect.objectContaining({
        stageKey: "discover",
        fromStage: null,
        actor: USER,
      }),
    ]);
    // Full stage projection (what the snapshot pins) + counted sessions.
    expect(view.stages[0]).toMatchObject({
      key: "discover",
      goal: "Interview five customers",
      suggestedTasks: ["List prospects"],
      expectedOutputs: [{ kind: "document", label: "Interview notes" }],
      indefinite: false,
      sessionCount: 0,
    });
    expect(view.params).toEqual({ budget: 500 });
    // The onboarding form reads the PINNED declaration, not the live method.
    expect(view.declaredParams).toEqual(METHOD_PARAMS);
    await q(`update playbooks set params = '[]'::jsonb where id = $1`, [
      METHOD,
    ]);
    const after = await loadTrackView(res.track, human);
    expect(after.declaredParams).toEqual(METHOD_PARAMS);
    await q(`update playbooks set params = $2::jsonb where id = $1`, [
      METHOD,
      JSON.stringify(METHOD_PARAMS),
    ]);
  });
});

describe("M1 stage stamping + M3 dedup by stage", () => {
  it("defaults to the track's current stage, accepts a pinned stage, refuses an unknown one", async () => {
    const a = await createFocusSession({
      userId: USER,
      trackId,
      goal: "Sketch the pitch",
    });
    if (a.status === "proposed") throw new Error("unexpected proposal");
    expect((await sessionRow(a.session.id)).track_stage).toBe("discover");

    const b = await createFocusSession({
      userId: USER,
      trackId,
      trackStage: "ship",
      goal: "Plan the launch post",
    });
    if (b.status === "proposed") throw new Error("unexpected proposal");
    expect((await sessionRow(b.session.id)).track_stage).toBe("ship");

    await expect(
      createFocusSession({
        userId: USER,
        trackId,
        trackStage: "nope",
        goal: "Anything",
      })
    ).rejects.toThrow(/"nope" is not a stage/);
    await expect(
      createFocusSession({ userId: USER, trackStage: "ship", goal: "x" })
    ).rejects.toThrow(/needs trackId/);
  });

  it("the same goal at two stages is two sessions; at one stage it dedups", async () => {
    const goal = "Review the numbers";
    const first = await createFocusSession({ userId: USER, trackId, goal });
    const again = await createFocusSession({ userId: USER, trackId, goal });
    expect(first.status).toBe("created");
    expect(again.status).toBe("deduped");
    const other = await createFocusSession({
      userId: USER,
      trackId,
      trackStage: "build",
      goal,
    });
    expect(other.status).toBe("created");
    if (other.status === "proposed") throw new Error("unexpected");
    // The other stage's twin is surfaced, never merged.
    expect(
      (other as { candidates?: Array<{ score: number }> }).candidates?.[0]
        ?.score
    ).toBe(1);
  });

  it("the approval replay re-validates the stage: a stage the track does not pin is dropped and reported", async () => {
    const sessionId = randomUUID();
    const out = await execute(
      "focus_session/create",
      { id: sessionId, goal: "Tampered", trackId, trackStage: "bogus" },
      { targetId: sessionId, projectId: PROJECT, targetType: "focus_session" }
    );
    const row = await sessionRow(sessionId);
    expect(row.track_id).toBe(trackId);
    expect(row.track_stage).toBeNull();
    expect(JSON.stringify(out), JSON.stringify(out)).toMatch(
      /Goal step \\"bogus\\" was not applied/
    );
  });
});

describe("plan.md — a run is never filed into a goal that ended", () => {
  it("the approval replay leaves a goal CLOSED since the proposal out, and says why", async () => {
    const res = await startTrack({
      projectId: PROJECT,
      name: "Closed before approval",
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected proposal");
    const closed = res.track.id;
    await setTrackStatus({
      trackId: closed,
      status: "completed",
      verdict: "met",
      actor: human,
    });
    const sessionId = randomUUID();
    const out = await execute(
      "focus_session/create",
      { id: sessionId, goal: "Late run", trackId: closed },
      { targetId: sessionId, projectId: PROJECT, targetType: "focus_session" }
    );
    // Rules out the old filter (`ne archived` only): a CLOSED goal passed it.
    expect((await sessionRow(sessionId)).track_id).toBeNull();
    expect(JSON.stringify(out)).toMatch(/is closed and takes no new work/);
  });
});

describe("the param error sentence is ONE wording on every door", () => {
  it("the approval replay reports a mistyped track param with the same sentence the create door refuses with", async () => {
    await expect(
      createFocusSession({
        userId: USER,
        trackId,
        goal: "Typed answers",
        templateId: null,
        params: { budget: "lots" },
      })
    ).rejects.toThrow('"budget" must be a number — got "lots".');
    const sessionId = randomUUID();
    const out = await execute(
      "focus_session/create",
      {
        id: sessionId,
        goal: "Mistyped",
        trackId,
        trackParams: { budget: "lots" },
      },
      { targetId: sessionId, projectId: PROJECT, targetType: "focus_session" }
    );
    expect(JSON.stringify(out)).toContain(
      'Track params were not applied: \\"budget\\" must be a number — got \\"lots\\".'
    );
  });
});

describe("M2 startStageSession + offer", () => {
  beforeAll(async () => {
    // A FRESH track: M1/M3 above filed sessions at every stage of `trackId`.
    const res = await startTrack({
      projectId: STAGE_PROJECT,
      playbookId: METHOD,
      params: { budget: 500 },
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected proposal");
    stageTrack = res.track.id;
  });

  it("an AGENT proposes focus_session/create carrying the stage and the track's params; approval mints the owed param slot", async () => {
    const res = await startStageSession({ trackId: stageTrack, actor: agent });
    expect(res.status).toBe("proposed");
    const call = h.permCalls.find((c) => c.subjectType === "focus_session")!;
    const data = call.data as Record<string, unknown>;
    expect(data).toMatchObject({
      goal: "Interview five customers",
      trackId: stageTrack,
      trackStage: "discover",
      trackParams: { budget: 500 },
    });
    await execute("focus_session/create", data, {
      targetId: data.id as string,
      projectId: STAGE_PROJECT,
      targetType: "focus_session",
    });
    const row = await sessionRow(data.id as string);
    expect(row.track_stage).toBe("discover");
    expect(
      row.expected_outputs.find((o) => o.kind === PARAM_SLOT_KIND)
    ).toMatchObject({ label: "Answer: Audience", owner: "human" });
    stageSession = data.id as string;
  });

  it("the value answered ON THE GOAL retires that owed slot (decision a93a7086 Q4, finding 08c8dd19)", async () => {
    const done = await setTrackParams({
      trackId: stageTrack,
      params: { audience: "founders" },
      actor: human,
    });
    if (done.status === "proposed") throw new Error("unexpected proposal");
    const slot = (await sessionRow(stageSession)).expected_outputs.find(
      (o) => o.kind === PARAM_SLOT_KIND
    );
    expect(slot).toMatchObject({
      paramName: "audience",
      retiredReason: "param_supplied",
    });
    expect(typeof slot!.retiredAt).toBe("string");
    // The session itself is still open work: only the question left.
    expect((await sessionRow(stageSession)).status).not.toBe("closed");
    // Cleared again: the later starts on this goal still owe `audience`.
    const cleared = await setTrackParams({
      trackId: stageTrack,
      params: { audience: null },
      actor: human,
    });
    if (cleared.status === "proposed") throw new Error("unexpected proposal");
    expect(cleared.track.params).toEqual({ budget: 500 });
  });

  it("is IDEMPOTENT: the open session filed at the stage comes back as `existing`", async () => {
    const again = await startStageSession({
      trackId: stageTrack,
      actor: human,
    });
    expect(again.status).toBe("existing");
    expect(h.permCalls).toHaveLength(0);
  });

  it("RACE: the check is re-run under the stage lock inside the insert — a different goal at an occupied stage is not a second open session", async () => {
    // What a racing second start sees once it holds the lock: the first
    // start's open session at (user, track, stage), with a DIFFERENT goal
    // (so the goal-keyed twin dedup would not catch it). PGlite is one
    // connection, so true concurrency is not reproducible here; this pins the
    // re-check that the lock serializes.
    const res = await createFocusSession({
      userId: USER,
      trackId: stageTrack,
      trackStage: "discover",
      goal: "A completely different goal",
      templateId: null,
      oneOpenPerStage: true,
    });
    expect(res.status).toBe("deduped");
    if (res.status === "proposed") return;
    expect((await sessionRow(res.session.id)).track_stage).toBe("discover");
  });

  it("a human start uses the stage goal, copies its outputs and owes the missing required param", async () => {
    const res = await startStageSession({
      trackId: stageTrack,
      stageKey: "build",
      actor: human,
    });
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    const row = await sessionRow(res.session.id);
    expect(row).toMatchObject({ track_stage: "build", goal: "Build the MVP" });
    expect(row.expected_outputs.map((o) => o.kind)).toContain(PARAM_SLOT_KIND);
  });

  it("advancing OFFERS the entered stage's session and never starts one", async () => {
    const before = (await q(`select id from focus_sessions`)).rows.length;
    const moved = await advanceTrackStage({
      trackId: stageTrack,
      toStage: "ship",
      actor: human,
    });
    if (moved.status === "proposed") throw new Error("unexpected");
    expect(moved.offer).toEqual({
      stageKey: "ship",
      name: "Ship",
      goal: null,
      suggestedTasks: [],
    });
    expect((await q(`select id from focus_sessions`)).rows.length).toBe(before);
    // An open session already filed at the entered stage ⇒ nothing to offer.
    const back = await advanceTrackStage({
      trackId: stageTrack,
      toStage: "build",
      actor: human,
    });
    if (back.status === "proposed") throw new Error("unexpected");
    expect(back.offer).toBeNull();
  });
});

describe("M5 stage history", () => {
  it("appends every entered stage, re-entries included, in the stage writer's UPDATE", async () => {
    const track = (await getTrack(stageTrack, human))!;
    const keys = (track.stageHistory as Array<{ stageKey: string }>).map(
      (e) => e.stageKey
    );
    expect(keys).toEqual(["discover", "ship", "build"]);
    await advanceTrackStage({
      trackId: stageTrack,
      toStage: "ship",
      actor: human,
    });
    const after = (await getTrack(stageTrack, human))!;
    const history = after.stageHistory as Array<{
      stageKey: string;
      fromStage: string | null;
    }>;
    expect(history.map((e) => e.stageKey)).toEqual([
      "discover",
      "ship",
      "build",
      "ship",
    ]);
    expect(history[3]!.fromStage).toBe("build");
  });

  it("an APPROVED agent advance records the proposing agent as the history actor", async () => {
    const res = await advanceTrackStage({
      trackId: stageTrack,
      toStage: "build",
      actor: agent,
    });
    expect(res.status).toBe("proposed");
    const data = h.permCalls.at(-1)!.data as Record<string, unknown>;
    await execute("track/update", data, {
      targetId: stageTrack,
      projectId: STAGE_PROJECT,
      targetType: "track",
    });
    const history = (await getTrack(stageTrack, human))!.stageHistory as Array<{
      stageKey: string;
      actor: string;
    }>;
    expect(history.at(-1)).toMatchObject({ stageKey: "build", actor: AGENT });
    // Back to where M5 left it, so the counts below read the same stage.
    await advanceTrackStage({
      trackId: stageTrack,
      toStage: "ship",
      actor: human,
    });
  });

  it("a failed stage-count read after a write returns the view WITHOUT counts, never a 500 and never 0", async () => {
    const track = (await getTrack(stageTrack, human))!;
    // A project id Postgres cannot parse makes the count query throw.
    const broken = { ...track, projectId: "not-a-uuid" };
    await expect(loadTrackView(broken, human)).rejects.toThrow();
    const view = await loadWrittenTrackView(broken, human);
    expect(view.id).toBe(stageTrack);
    expect(view.stages.length).toBeGreaterThan(0);
    for (const s of view.stages) expect("sessionCount" in s).toBe(false);
  });

  it("counts sessions per stage on the track view", async () => {
    const view = await loadTrackView(
      (await getTrack(stageTrack, human))!,
      human
    );
    const counts = Object.fromEntries(
      view.stages.map((s) => [s.key, s.sessionCount])
    );
    // One human session at build, and one at discover: the agent-started one,
    // born open (decision 6207d8da, `born-open.ts`), so the project path's
    // default lens lists it and its stage counts it.
    expect(counts).toEqual({ discover: 1, build: 1, ship: 0 });
  });

  it("counts the PROJECT PATH's set: my session counts; another member's session and an undecided agent draft are not listed there, so not counted", async () => {
    await q(
      `insert into focus_sessions (id, user_id, goal, status, origin, project_id, track_id, track_stage, criteria, expected_outputs, agent_ids, metadata) values
        ($1, 'user-2', 'Theirs', 'active', 'user', $3, $4, 'discover', '[]'::jsonb, '[]'::jsonb, '{}', '{}'::jsonb),
        ($2, $5, 'Agent draft', 'active', 'agent', $3, $4, 'discover', '[]'::jsonb, '[]'::jsonb, '{}', '{}'::jsonb),
        ($6, $5, 'Mine', 'active', 'human', $3, $4, 'discover', '[]'::jsonb, '[]'::jsonb, '{}', '{}'::jsonb)`,
      [
        randomUUID(),
        randomUUID(),
        STAGE_PROJECT,
        stageTrack,
        USER,
        randomUUID(),
      ]
    );
    const view = await loadTrackView(
      (await getTrack(stageTrack, human))!,
      human
    );
    // Mine, plus the born-open agent session above; not theirs, and not the
    // raw row with no triage receipt (an agent's draft).
    expect(view.stages.find((s) => s.key === "discover")!.sessionCount).toBe(2);
  });
});

describe("a goal param answers the same-named playbook param", () => {
  it("retires the followed playbook's card and its run reads the goal's value", async () => {
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, null, 'Launch', 'active')`,
      [project, USER]
    );
    const started = await startTrack({
      projectId: project,
      playbookId: METHOD,
      params: { budget: 500 },
      actor: human,
    });
    if (started.status === "proposed") throw new Error("unexpected proposal");
    // A session on the goal that follows a playbook declaring its own
    // `audience`: the follow owed the person that card.
    const sessionId = randomUUID();
    const card = {
      kind: PARAM_SLOT_KIND,
      key: "answer-audience",
      label: "Answer: Audience",
      owner: "human",
      blockedReason: "decision",
      owedSince: "2026-12-01T00:00:00.000Z",
      paramName: "audience",
    };
    await q(
      `insert into focus_sessions (id, user_id, goal, status, project_id, track_id, criteria, expected_outputs, agent_ids, metadata)
       values ($1, $2, 'Write the launch post', 'active', $3, $4, '[]'::jsonb, $5::jsonb, '{}', $6::jsonb)`,
      [
        sessionId,
        USER,
        project,
        started.track.id,
        JSON.stringify([card]),
        JSON.stringify({ params: { tone: "plain" } }),
      ]
    );

    const done = await setTrackParams({
      trackId: started.track.id,
      params: { audience: "founders" },
      actor: human,
    });
    if (done.status === "proposed") throw new Error("unexpected proposal");

    const [row] = (
      await q<{
        expected_outputs: Array<Record<string, unknown>>;
        metadata: Record<string, unknown>;
      }>(
        `select expected_outputs, metadata from focus_sessions where id = $1`,
        [sessionId]
      )
    ).rows;
    expect(row!.expected_outputs[0]).toMatchObject({
      paramName: "audience",
      retiredReason: "param_supplied",
    });
    // What the run reads (`metadata.params`): the goal's value, its own kept.
    expect(row!.metadata.params).toEqual({
      tone: "plain",
      audience: "founders",
    });
  });
});

describe("M4 params update", () => {
  it("a human merges answers; an agent proposes track/update and the replay applies it", async () => {
    const done = await setTrackParams({
      trackId,
      params: { audience: "founders" },
      actor: human,
    });
    if (done.status === "proposed") throw new Error("unexpected");
    expect(done.track.params).toEqual({ budget: 500, audience: "founders" });

    const res = await setTrackParams({
      trackId,
      params: { budget: null, audience: "indie devs" },
      actor: agent,
    });
    expect(res.status).toBe("proposed");
    const data = h.permCalls.at(-1)!.data as Record<string, unknown>;
    expect(data.params).toEqual({ budget: null, audience: "indie devs" });
    await execute("track/update", data, {
      targetId: trackId,
      projectId: PROJECT,
      targetType: "track",
    });
    expect((await getTrack(trackId, human))!.params).toEqual({
      audience: "indie devs",
    });
  });
});

describe("M4 params write is a SQL merge, not a whole-bag overwrite", () => {
  it("a write from a STALE read keeps the answer another writer landed in between", async () => {
    const stale = (await getTrack(trackId, human))!;
    // Another writer answers `audience` after `stale` was read…
    await applyTrackParams(stale, { audience: "agencies" }, USER);
    // …then this writer, still holding `stale`, answers `budget` only.
    await applyTrackParams(stale, { budget: "900" }, USER);
    expect((await getTrack(trackId, human))!.params).toEqual({
      audience: "agencies",
      budget: 900,
    });
    // A null clears exactly that key.
    await applyTrackParams(stale, { budget: null }, USER);
    expect((await getTrack(trackId, human))!.params).toEqual({
      audience: "agencies",
    });
  });
});

describe("M6 the track check gate measures the sessions filed at the stage being left", () => {
  let gated: string;

  async function newGatedTrack() {
    await q(
      `update project_tracks set status = 'archived' where project_id = $1`,
      [GATE_PROJECT]
    );
    const res = await startTrack({
      projectId: GATE_PROJECT,
      playbookId: CHECK_METHOD,
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected");
    gated = res.track.id;
  }

  async function fileClosed(
    criteria: unknown[] = [],
    expectedOutputs: unknown[] = []
  ) {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status, project_id, track_id, track_stage, criteria, expected_outputs, agent_ids, metadata)
       values ($1, $2, 'Drafted', 'closed', $3, $4, 'draft', $5::jsonb, $6::jsonb, '{}', '{}'::jsonb)`,
      [
        id,
        USER,
        GATE_PROJECT,
        gated,
        JSON.stringify(criteria),
        JSON.stringify(expectedOutputs),
      ]
    );
    return id;
  }

  async function advanceGated() {
    const r = await advanceTrackStage({
      trackId: gated,
      toStage: "audit",
      actor: human,
    });
    if (r.status === "proposed") throw new Error("unexpected");
    return r;
  }

  // ── OUTCOMES (2026-10-05): the gate reads the ONE projection. Each row
  // rules out the old criteria-only rule or a looser outcome rule. ──
  it("HOLDS on a closed session whose required DELIVERABLE was never delivered, naming its key (rival: criteria-only passes it)", async () => {
    await newGatedTrack();
    await fileClosed([], [{ kind: "document", label: "Final draft" }]);
    const r = await advanceGated();
    expect(r.check).toMatchObject({ passed: false, failing: ["final-draft"] });
    expect(r.track.status).toBe("paused");
  });

  it("PASSES once that deliverable is delivered (status done)", async () => {
    await newGatedTrack();
    await fileClosed(
      [],
      [
        {
          kind: "document",
          label: "Final draft",
          key: "final-draft",
          status: "done",
        },
      ]
    );
    const r = await advanceGated();
    expect(r).toMatchObject({ paused: false, check: { passed: true } });
  });

  it("a param slot is an INPUT, not an outcome: it never holds the gate (rival: every slot is owed)", async () => {
    await newGatedTrack();
    await fileClosed(
      [],
      [
        {
          kind: PARAM_SLOT_KIND,
          label: "Audience",
          owner: "human",
          paramName: "audience",
        },
      ]
    );
    const r = await advanceGated();
    expect(r).toMatchObject({ paused: false, check: { passed: true } });
  });

  it("an OPTIONAL criterion that failed does not hold (required outcomes only)", async () => {
    await newGatedTrack();
    const id = await fileClosed([{ ...CRITERION, required: false }]);
    await q(
      `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evidence, created_at)
       values (gen_random_uuid(), $1, $2, 'reviewed', 1, 'fail', 'human', '{}'::jsonb, now())`,
      [id, USER]
    );
    const r = await advanceGated();
    expect(r).toMatchObject({ paused: false, check: { passed: true } });
  });

  const CRITERION = {
    key: "reviewed",
    statement: "A peer reviewed it",
    check: { kind: "human" },
  };

  it("HOLDS with a readable reason when no session at the stage is closed", async () => {
    await newGatedTrack();
    const r = await advanceTrackStage({
      trackId: gated,
      toStage: "audit",
      actor: human,
    });
    if (r.status === "proposed") throw new Error("unexpected");
    expect(r).toMatchObject({ paused: true, check: { passed: false } });
    expect(r.check!.reason).toMatch(/No session was filed at stage "draft"/);
  });

  it("HOLDS on a closed session whose criteria do not pass, naming the criterion", async () => {
    await newGatedTrack();
    await fileClosed([CRITERION]);
    const r = await advanceTrackStage({
      trackId: gated,
      toStage: "audit",
      actor: human,
    });
    if (r.status === "proposed") throw new Error("unexpected");
    expect(r.check).toMatchObject({ passed: false, failing: ["reviewed"] });
    expect(r.track.status).toBe("paused");
  });

  it("never names another member's session: the reason is a COUNT, in the result and in the stored metadata", async () => {
    await newGatedTrack();
    // User B shares the project; B's session holds the gate. User A advances.
    const SECRET = "B private: salary negotiation with Dana";
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, project_id, track_id, track_stage, criteria, expected_outputs, agent_ids, metadata)
       values ($1, 'user-2', $2, $3, 'closed', $4, $5, 'draft', $6::jsonb, '[]'::jsonb, '{}', '{}'::jsonb)`,
      [
        randomUUID(),
        SECRET,
        `${SECRET} (goal)`,
        GATE_PROJECT,
        gated,
        JSON.stringify([CRITERION]),
      ]
    );
    const r = await advanceTrackStage({
      trackId: gated,
      toStage: "audit",
      actor: human,
    });
    if (r.status === "proposed") throw new Error("unexpected");
    // B's session is still COUNTED: it holds the gate for A.
    expect(r.check).toMatchObject({ passed: false, failing: ["reviewed"] });
    expect(r.check!.reason).toBe(
      '1 session at stage "draft" closed without meeting its required outcomes.'
    );
    const [row] = (
      await q<{ metadata: unknown }>(
        `select metadata from project_tracks where id = $1`,
        [gated]
      )
    ).rows;
    const stored = JSON.stringify(row!.metadata);
    expect(stored).toContain("closed without meeting");
    expect(stored).not.toContain("salary");
    expect(JSON.stringify(r)).not.toContain("salary");
  });

  it("PASSES once every closed session there passes its criteria", async () => {
    await newGatedTrack();
    const id = await fileClosed([CRITERION]);
    await q(
      `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evidence, created_at)
       values (gen_random_uuid(), $1, $2, 'reviewed', 1, 'pass', 'human', '{}'::jsonb, now())`,
      [id, USER]
    );
    await fileClosed([]); // no criteria: passes on being closed
    const r = await advanceTrackStage({
      trackId: gated,
      toStage: "audit",
      actor: human,
    });
    if (r.status === "proposed") throw new Error("unexpected");
    expect(r).toMatchObject({ paused: false, check: { passed: true } });
    expect(r.track.status).toBe("active");
  });
});

describe("0302 direction + KPI", () => {
  let dirTrack: string;
  beforeAll(async () => {
    const res = await startTrack({
      projectId: STAGE_PROJECT,
      playbookId: CHECK_METHOD,
      direction: "  Become the reference for indie founders  ",
      kpi: { label: "Qualified leads per month", target: 10 },
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected");
    dirTrack = res.track.id;
  });

  it("start stores the direction (trimmed) and a WHOLE KPI; the view returns both", async () => {
    const view = await loadTrackView((await getTrack(dirTrack, human))!, human);
    expect(view.direction).toBe("Become the reference for indie founders");
    expect(view.kpi).toEqual({
      label: "Qualified leads per month",
      target: 10,
    });
  });

  it("refuses a half KPI at start, before anything is filed", async () => {
    const fresh = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, null, 'Fresh', 'active')`,
      [fresh, USER]
    );
    await expect(
      startTrack({
        projectId: fresh,
        playbookId: METHOD,
        kpi: { current: 3 },
        actor: agent,
      })
    ).rejects.toThrow(/label and a target/);
    expect(h.permCalls).toHaveLength(0);
  });

  it("stating `current` merges onto the KPI and stamps when + by whom (never a caller-sent stamp)", async () => {
    await expect(
      setTrackDirection({
        trackId: dirTrack,
        kpi: { current: 4, updatedAt: "2020-01-01T00:00:00Z" },
        actor: human,
      })
    ).rejects.toThrow(/Invalid kpi/);
    const res = await setTrackDirection({
      trackId: dirTrack,
      kpi: { current: 4 },
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected");
    const [row] = (
      await q<{ kpi: Record<string, unknown> }>(
        `select kpi from project_tracks where id = $1`,
        [dirTrack]
      )
    ).rows;
    expect(row!.kpi).toMatchObject({
      label: "Qualified leads per month",
      target: 10,
      current: 4,
      updatedBy: USER,
    });
    expect(typeof row!.kpi.updatedAt).toBe("string");
    expect(h.notifications).toHaveLength(0);
  });

  it("a write from a STALE read keeps the value another writer stated in between (SQL merge)", async () => {
    const stale = (await getTrack(dirTrack, human))!;
    const { applyTrackDirection } = await import("../tracks-service.js");
    const project = { id: STAGE_PROJECT, workspaceId: null, userId: USER };
    await applyTrackDirection(
      stale,
      project,
      { kpi: { current: 5 } },
      {
        userId: USER,
        statedBy: USER,
      }
    );
    await applyTrackDirection(
      stale,
      project,
      { kpi: { target: 12 } },
      {
        userId: USER,
        statedBy: USER,
      }
    );
    const view = await loadTrackView((await getTrack(dirTrack, human))!, human);
    expect(view.kpi).toMatchObject({ current: 5, target: 12 });
  });

  it("an AGENT proposes track/update; the replay stamps the proposing agent and NUDGES on the crossing only", async () => {
    const res = await setTrackDirection({
      trackId: dirTrack,
      kpi: { current: 12 },
      actor: agent,
    });
    expect(res.status).toBe("proposed");
    const data = h.permCalls.at(-1)!.data as Record<string, unknown>;
    expect(data).toMatchObject({ id: dirTrack, kpi: { current: 12 } });
    expect(h.notifications).toHaveLength(0); // proposing nudges nobody
    await execute("track/update", data, {
      targetId: dirTrack,
      projectId: STAGE_PROJECT,
      targetType: "track",
    });
    const view = await loadTrackView((await getTrack(dirTrack, human))!, human);
    expect(view.kpi).toMatchObject({ current: 12, updatedBy: AGENT });
    // Completion stays manual: the track is still active…
    expect(view.status).toBe("active");
    // …and the person got ONE nudge, addressed at the track.
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]).toMatchObject({
      type: "track.kpi_reached",
      userId: USER,
      sourceType: "track",
      sourceId: dirTrack,
      // THE fraction, unitless ⇒ no dangling space in the body.
      data: expect.objectContaining({ kpiValue: "12 / 12" }),
    });
    // Re-stating a reached value is not a crossing.
    await setTrackDirection({
      trackId: dirTrack,
      kpi: { current: 13 },
      actor: human,
    });
    expect(h.notifications).toHaveLength(1);
  });

  it("direction null clears it; kpi null clears it; nothing to change is refused", async () => {
    await setTrackDirection({
      trackId: dirTrack,
      direction: null,
      kpi: null,
      actor: human,
    });
    const view = await loadTrackView((await getTrack(dirTrack, human))!, human);
    expect(view).toMatchObject({ direction: null, kpi: null });
    await expect(
      setTrackDirection({ trackId: dirTrack, actor: human })
    ).rejects.toThrow(/Nothing to change/);
  });
});

describe("0302 emergent stages", () => {
  let emTrack: string;
  beforeAll(async () => {
    await q(
      `update project_tracks set status = 'archived' where project_id = $1 and playbook_id = $2`,
      [GATE_PROJECT, CHECK_METHOD]
    );
    const res = await startTrack({
      projectId: GATE_PROJECT,
      playbookId: CHECK_METHOD,
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected");
    emTrack = res.track.id;
  });

  it("appends a stage (derived key, goal, addedAt/addedBy) WITHOUT entering it; advance then enters it and the history records it", async () => {
    const res = await addTrackStage({
      trackId: emTrack,
      stage: { name: "Partner outreach", goal: "Talk to three partners" },
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected");
    expect(res.stageKey).toBe("partner-outreach");
    const view = await loadTrackView(res.track, human);
    expect(view.stages.map((s) => s.key)).toEqual([
      "draft",
      "audit",
      "partner-outreach",
    ]);
    expect(view.stages[2]).toMatchObject({
      name: "Partner outreach",
      goal: "Talk to three partners",
      position: "not_started",
    });
    expect(typeof view.stages[2]!.addedAt).toBe("string");
    expect(view.currentStage).toBe("draft");

    const moved = await advanceTrackStage({
      trackId: emTrack,
      toStage: "partner-outreach",
      actor: human,
    });
    if (moved.status === "proposed") throw new Error("unexpected");
    expect(moved.track.currentStage).toBe("partner-outreach");
    expect(
      (moved.track.stageHistory as Array<{ stageKey: string }>).map(
        (e) => e.stageKey
      )
    ).toEqual(["draft", "partner-outreach"]);
  });

  it("a second stage of the same name gets -2; an explicit taken key is refused", async () => {
    const res = await addTrackStage({
      trackId: emTrack,
      stage: { name: "Partner outreach" },
      actor: human,
    });
    if (res.status === "proposed") throw new Error("unexpected");
    expect(res.stageKey).toBe("partner-outreach-2");
    await expect(
      addTrackStage({
        trackId: emTrack,
        stage: { name: "Again", key: "audit" },
        actor: human,
      })
    ).rejects.toThrow(/A step with that key already exists/);
  });

  it("a STALE append (the list moved since it was read) is a CONFLICT, never a duplicate", async () => {
    const stale = (await getTrack(emTrack, human))!;
    const { applyTrackStageAdd } = await import("../tracks-service.js");
    await applyTrackStageAdd(
      stale,
      { name: "One", key: "one" },
      {
        userId: USER,
        addedBy: USER,
      }
    );
    await expect(
      applyTrackStageAdd(
        stale,
        { name: "Two", key: "two" },
        {
          userId: USER,
          addedBy: USER,
        }
      )
    ).rejects.toThrow(/changed while this was being decided/);
  });

  it("an AGENT proposes; the replay appends with the proposing agent as addedBy", async () => {
    const res = await addTrackStage({
      trackId: emTrack,
      stage: { name: "Retro" },
      actor: agent,
    });
    expect(res.status).toBe("proposed");
    const data = h.permCalls.at(-1)!.data as Record<string, unknown>;
    expect(data.addStage).toMatchObject({ name: "Retro", key: "retro" });
    await execute("track/update", data, {
      targetId: emTrack,
      projectId: GATE_PROJECT,
      targetType: "track",
    });
    const [row] = (
      await q<{
        definition_snapshot: { stages: Array<Record<string, unknown>> };
      }>(`select definition_snapshot from project_tracks where id = $1`, [
        emTrack,
      ])
    ).rows;
    expect(row!.definition_snapshot.stages.at(-1)).toMatchObject({
      key: "retro",
      addedBy: AGENT,
      category: "started",
    });
  });

  it("a closed (completed) track takes no new stage", async () => {
    await q(`update project_tracks set status = 'completed' where id = $1`, [
      emTrack,
    ]);
    // The track lifecycle's word ("Closed"), and the way back: a new version.
    await expect(
      addTrackStage({ trackId: emTrack, stage: { name: "Late" }, actor: human })
    ).rejects.toThrow(/is closed — reopen it as a new version/);
  });
});

describe("a step session belongs to the CLIENT that started it", () => {
  let clientTrack = "";
  const sessionMeta = async (id: string) =>
    (
      await q<{ metadata: Record<string, unknown> | null }>(
        `select metadata from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0]!.metadata ?? {};

  beforeAll(async () => {
    // The same method again under ANOTHER name (0317): a second, fresh track.
    const res = await startTrack({
      projectId: STAGE_PROJECT,
      playbookId: METHOD,
      name: "Second run",
      params: { budget: 500 },
      actor: human,
    });
    if (res.status !== "started") throw new Error(`unexpected ${res.status}`);
    clientTrack = res.track.id;
  });

  it("a start inside a key-auth request is stamped with that client's key (as start_session is)", async () => {
    // KEY scope: a conversation-scoped key also probes for an auto-opened
    // session to adopt (`findClientSession`, the database package's own
    // handle, not this suite's PGlite) — the stamp is the same either way.
    const CLIENT = "key:k-1";
    const res = await runWithClientKey(CLIENT, () =>
      startStageSession({ trackId: clientTrack, actor: human })
    );
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    expect((await sessionMeta(res.session.id)).clientKey).toBe(CLIENT);
  });

  it("never adopts the session the client's earlier writes auto-opened", async () => {
    const spy = vi.mocked(createFocusSession);
    spy.mockClear();
    const res = await runWithClientKey("key:k-1|conv:c-1", () =>
      startStageSession({
        trackId: clientTrack,
        stageKey: "ship",
        actor: human,
      })
    );
    expect(res.status).toBe("created");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({
      clientKey: "key:k-1|conv:c-1",
      adoptAutoOpened: false,
    });
  });

  it("a human start with no client binds none", async () => {
    const res = await startStageSession({
      trackId: clientTrack,
      stageKey: "build",
      actor: human,
    });
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    expect((await sessionMeta(res.session.id)).clientKey ?? null).toBeNull();
  });
});
