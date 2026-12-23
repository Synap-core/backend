/** THROWAWAY PROOF (lane M1): the catalog's Landing page walked on v1.2.13. */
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
  };
});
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
// The session's own gate is not under test; every other subject (the stage
// moves' `entity.transition`) reaches the REAL gate.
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

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { db as pgDb, setSessionStatus } from "@synap/database";
import { updateFocusSession } from "../update-session.js";
import { advanceSessionStage } from "../advance-stage.js";
import { writeGatePassStatuses, writeStageReachedStatus } from "../stage-subject-status.js";
// @ts-ignore the catalog, at the lane's ref
import { WORKSPACE_TEMPLATES } from "../../../../../../../synap-app/packages/workspace-templates/src/templates.js";
import {
  planStageWorkStep,
  stageMetAdvanceInput,
} from "../advance-if-stage-met.js";
import { gradeCriterionAsOwner } from "../evaluations/evaluate.js";
import { loadSessionNudges } from "../session-nudges.js";
import { collectPlaybookCriteria } from "@synap/playbooks";
import {
  satisfyClaimsByEvidence,
  satisfyOutputsByRef,
} from "../satisfy-expected-output.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  BUILT_IN_REACTIONS,
  LANE_ROLLUP_REACTION_ID,
  MAX_REACTION_DEPTH,
  OUTCOME_MET_REACTION_ID,
  STAGE_MET_REACTION_ID,
  nextCause,
} from "@synap/jobs/utils/reactions.js";
import { advanceStageReactionEffect } from "../../reactions/advance-stage-effect.js";
import { rollUpReactionEffect } from "../../reactions/roll-up-effect.js";

// apps/api fills the effect's slot at boot; here, once.
registerReactionEffect(advanceStageReactionEffect);

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const catalog = WORKSPACE_TEMPLATES as any;
const builder = catalog["builder-workspace"];
const software = builder.profiles.find((p: any) => p.slug === "devplane_app");
const USER = randomUUID();
const AGENT = randomUUID();
const POST = randomUUID();
const STATUS_DEF = randomUUID();

const spec = (extra: Record<string, unknown> = {}) => ({
  kind: "document",
  label: "Spec",
  status: "pending",
  claimedDone: true,
  ref: { url: "https://example.com/spec" },
  ...extra,
});

/** Build owes a Spec; Review is ungated; Publish is a person's gate. */
const STAGES = [
  {
    key: "build",
    name: "Build",
    expectedOutputs: [{ kind: "document", label: "Spec" }],
  },
  {
    key: "review",
    name: "Review",
    subjectStatus: "Scripted",
    expectedOutputs: [{ kind: "document", label: "Notes" }],
  },
  { key: "publish", name: "Publish", gate: { kind: "human" } },
];

async function seedPost(status: string) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_at, updated_at)
     values ($1, $2, 'devplane_app', $3, 'A page', null, $4, 'active', $5::jsonb, now(), now())`,
    [id, USER, POST, status, JSON.stringify({ appStatus: status })]
  );
  return id;
}

/** A live session standing at `stage`, its run frozen on `stages`. */
async function runAt(input: {
  stage: string;
  outputs?: unknown[];
  criteria?: unknown[];
  stages?: readonly unknown[];
  subject?: string | null;
  status?: string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  const stages = input.stages ?? STAGES;
  const subjectProfile = { profileSlug: "devplane_app" };
  const playbookId = randomUUID();
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, subject_profile, version, status, created_at, updated_at)
     values ($1, null, $2, 'Ship it', 'Ship', 'is-agent',
             $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb, 1, 'active', now(), now())`,
    [playbookId, USER, JSON.stringify(stages), JSON.stringify(subjectProfile)]
  );
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, subject_entity_id, current_stage, expected_outputs, criteria, metadata, stages, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Ship the thing', 'Ship the thing', $3, 'playbook', $4, $5, $6,
             $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, '{}', now(), now(), now())`,
    [
      id,
      USER,
      input.status ?? "active",
      playbookId,
      input.subject ?? null,
      input.stage,
      JSON.stringify(input.outputs ?? []),
      JSON.stringify(input.criteria ?? []),
      JSON.stringify(input.metadata ?? {}),
      JSON.stringify(stages),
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
      JSON.stringify({ version: 1, stages, subjectProfile }),
    ]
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

const statusOf = async (id: string) =>
  (
    await q<{ status: string | null }>(
      `select status from entities where id = $1`,
      [id]
    )
  ).rows[0]?.status;

/** The subject's moves: to, the session it names, the rule that caused it. */
const movesOf = async (id: string) =>
  (
    await q<{ to: string; sid: string | null; rid: string | null }>(
      `select transition->>'to' as "to", transition->>'sessionId' as sid,
              transition->'cause'->>'reactionId' as rid
         from lifecycle_transition_outbox
        where coalesce(transition->>'subjectId', transition->>'entityId') = $1
        order by created_at`,
      [id]
    )
  ).rows;

/** The rule's log rows for a session (the audit line). */
const logOf = async (sessionId: string) =>
  (
    await q<{
      type: string;
      data: { code: string; reason: string; source: string; to: string };
    }>(
      `select type, data from events
        where subject_type = 'reaction' and subject_id = $1 and session_id = $2
        order by "timestamp"`,
      [STAGE_MET_REACTION_ID, sessionId]
    )
  ).rows;

/** The reactor, on every slot move the doors owed for `sessionId`. */
async function react(sessionId: string) {
  const rows = (
    await q<{ id: string }>(
      `select transition->>'transitionId' as id
         from lifecycle_transition_outbox
        where transition->>'subjectType' = 'slot'
          and transition->>'sessionId' = $1
        order by created_at`,
      [sessionId]
    )
  ).rows;
  for (const r of rows) await handleReactions({ transitionId: r.id });
}

/** Deliver every claimed slot by its own evidence, then run the reactor. */
async function deliver(sessionId: string) {
  await satisfyClaimsByEvidence({ sessionId, userId: USER });
  await react(sessionId);
}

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
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
     values ($1, 'devplane_app', 'Software', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
    [POST]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
     values ($1, 'appStatus', 'string', $2::jsonb, now(), now())`,
    [
      STATUS_DEF,
      JSON.stringify({
        enumOptions: software.lifecycle.options,
        enum: software.lifecycle.options.map((o: { key: string }) => o.key),
      }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
     values ($1, $2, true)`,
    [POST, STATUS_DEF]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
});

const load = async (id: string) =>
  (
    await q<any>(
      `select id, current_stage as "currentStage", workspace_id as "workspaceId", project_id as "projectId", channel_id as "channelId", playbook_id as "playbookId", subject_entity_id as "subjectEntityId", status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!;
const enter = async (id: string, toStage: string) =>
  advanceSessionStage({ session: await load(id), toStage, userId: USER, agentUserId: AGENT, stageWrite: "door" });

describe.each(["Build a website"])("%s moves one piece of software from Idea to Live", (name) => {
  const pb = builder.playbooks.find((p: any) => p.name === name);
  it("the path, the two gates, and Live only as a proposal", async () => {
    const stages = pb.stages;
    const page = await seedPost("planning");
    const id = await runAt({ stage: stages[0].key, stages, subject: page });
    const seen: string[] = [];
    let gates = 0;
    for (const s of stages.slice(1)) {
      const before = await statusOf(page);
      const r = await enter(id, s.key);
      expect(r.changed, s.key).toBe(true);
      if (s.gate) {
        gates++;
        // Held: the software does not move before the person's yes.
        expect(r.paused, s.key).toBe(true);
        expect(await statusOf(page), s.key).toBe(before);
        const w = await writeGatePassStatuses({ session: await load(id), gatedStage: s.key, userId: USER });
        console.log("PROOF gate", name, s.key, JSON.stringify(w));
        await q(`update focus_sessions set status = 'active' where id = $1`, [id]);
      }
      seen.push(`${s.key}:${await statusOf(page)}`);
    }
    console.log("PROOF walk", name, seen.join(" > "));
    expect(gates).toBe(2);
    expect(await statusOf(page)).toBe("building");
    const live = await writeStageReachedStatus({
      session: await load(id),
      stageKey: stages[stages.length - 1].key,
      signal: "gate_passed",
      approver: { kind: "agent", userId: USER, agentUserId: AGENT },
    } as never);
    console.log("PROOF live by agent", name, JSON.stringify(live));
    expect(await statusOf(page)).toBe("building");
    const byPerson = await writeStageReachedStatus({
      session: await load(id),
      stageKey: stages[stages.length - 1].key,
      signal: "gate_passed",
      approver: { kind: "person", userId: USER },
    } as never);
    console.log("PROOF live by person", name, JSON.stringify(byPerson));
    expect(await statusOf(page)).toBe("active");
  });
});

describe("the page moves one playbook at a time", () => {
  const run = async (name: string, page: string) => {
    const stages = builder.playbooks.find((p: any) => p.name === name).stages;
    const id = await runAt({ stage: stages[0].key, stages, subject: page });
    const { writeBirthStageSubjectStatus } = await import("../stage-subject-status.js");
    await writeBirthStageSubjectStatus({ session: await load(id), stage: stages[0], toStage: stages[0].key, userId: USER, agentUserId: AGENT } as never);
    const seen = [`${stages[0].key}:${await statusOf(page)}`];
    for (const s of stages.slice(1)) {
      const before = await statusOf(page);
      if (s.gate?.kind === "check") { seen.push("check gate, not walked"); break; }
      const r = await enter(id, s.key);
      if (s.gate) {
        expect(r.paused, `${name} ${s.key}`).toBe(true);
        expect(await statusOf(page)).toBe(before);
        await writeGatePassStatuses({ session: await load(id), gatedStage: s.key, userId: USER });
        await q(`update focus_sessions set status = 'active' where id = $1`, [id]);
      }
      seen.push(`${s.key}:${await statusOf(page)}`);
    }
    console.log("PROOF page", name, seen.join(" > "));
    return { id, last: stages.at(-1).key };
  };
  it("each yes of the person moves the page; Live only once a person confirms", async () => {
    const page = await seedPost("planning");
    await run("Agree the page's promise", page);
    expect(await statusOf(page)).toBe("planning");
    const { id, last } = await run("Create the page", page);
    expect(await statusOf(page)).toBe("building");
    await writeStageReachedStatus({ session: await load(id), stageKey: last, signal: "gate_passed", approver: { kind: "agent", userId: USER, agentUserId: AGENT } } as never);
    expect(await statusOf(page)).toBe("building");
    await writeStageReachedStatus({ session: await load(id), stageKey: last, signal: "gate_passed", approver: { kind: "person", userId: USER } } as never);
    expect(await statusOf(page)).toBe("active");
    await run("Improve a live page", page);
    expect(await statusOf(page)).toBe("active");
  });

  it("an app: Design keeps the approved design at Design; Build and launch goes on from there", async () => {
    const app = await seedPost("planning");
    await run("Design an app", app);
    expect(await statusOf(app)).toBe("design");
    const { id, last } = await run("Build and launch an app", app);
    expect(await statusOf(app)).toBe("building");
    await writeStageReachedStatus({ session: await load(id), stageKey: last, signal: "gate_passed", approver: { kind: "person", userId: USER } } as never);
    expect(await statusOf(app)).toBe("active");
  });

  it("an open run of Build an app keeps the steps it started with when the playbook changes", async () => {
    const stages = builder.playbooks.find((p: any) => p.name === "Build an app (App Factory)").stages;
    const app = await seedPost("planning");
    const id = await runAt({ stage: "research", stages, subject: app });
    await q(`update playbooks set stages = '[]'::jsonb where id = (select playbook_id from focus_sessions where id = $1)`, [id]);
    const { loadSessionProcess } = await import("@synap/jobs/utils/session-process.js");
    const proc = await loadSessionProcess({ sessionId: id, playbookId: (await load(id)).playbookId });
    expect(proc?.stages.map((x: any) => x.key)).toEqual(stages.map((x: any) => x.key));
  });

  it("a delivered step does not move the page before the person's yes", async () => {
    const stages = builder.playbooks.find((p: any) => p.name === "Create the page").stages;
    const page = await seedPost("planning");
    const id = await runAt({ stage: "words", stages, subject: page, outputs: [spec({ key: "page-words", label: stages[0].expectedOutputs[0].label })] });
    await deliver(id);
    expect((await sessionOf(id)).current_stage).toBe("words");
    expect(await statusOf(page)).toBe("planning");
  });
});
