/**
 * A SESSION BORN INTO ITS FIRST STAGE MOVES ITS SUBJECT (finding e100ddf6).
 *
 * `createFocusSession` seeds `current_stage` from the playbook's first stage,
 * but only an ADVANCE wrote a stage's `subjectStatus` onto the subject. Live:
 * session c90c0292 started from a playbook whose first stage "fix" names
 * "fixing", on finding bfae3b84 — the finding stayed "open"; advancing to the
 * next stage did move it.
 *
 * Through the REAL start door (`createFocusSession`), the REAL process loader
 * (`loadSessionProcess`, the run's frozen snapshot) and the REAL status door
 * (`moveStatus` behind `writeStageSubjectStatus`), on one PGlite. Each row
 * rules something out:
 *  - an UNGATED first stage naming a status moves the subject at birth, and
 *    the start reply says so (`subjectMove`) — the defect itself;
 *  - a GATED first stage moves nothing and reports nothing (the advance's
 *    rule: a stage held by its gate is not agreed yet);
 *  - a first stage that names no status moves nothing and adds nothing;
 *  - a subject write that FAILS is reported on the reply and the session is
 *    still created (never swallowed, never a failed start).
 *
 * A BIRTH NEVER GOES BACKWARDS (founder, 25 Dec 2026, replacing the proposed
 * reopen of finding 2d84febb): a session started on a subject already done, or
 * lost, writes nothing and proposes nothing, whoever starts it; the reply says
 * it is finished, and the session keeps the sentence for a run the pod works
 * itself. A birth on an OPEN subject still writes.
 *
 * Harness: as process-follows-kind-lifecycle.pglite.test.ts (the session's own
 * `focus_session` gate stubbed so the start is granted; every entity move
 * reaches the REAL gate).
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

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { createFocusSession } from "../create-session.js";
import {
  writeStageReachedStatus,
  writeStageSubjectStatus,
} from "../stage-subject-status.js";
import {
  loadBoundPlaybookMethod,
  STANDING_LEAD,
  loadStartStanding,
  renderPlaybookMethod,
} from "../../playbooks/playbook-method.js";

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
const FINDING = randomUUID();
const STATUS_DEF = randomUUID();
const PHASE_DEF = randomUUID();

const CATEGORY: Record<string, string> = {
  open: "open",
  fixing: "active",
  fixed: "done",
  dropped: "lost",
};

async function seedFinding(status = "open"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_at, updated_at)
     values ($1, $2, 'finding', $3, 'A finding', null, $4, $5, $6::jsonb, now(), now())`,
    [id, USER, FINDING, status, CATEGORY[status], JSON.stringify({ status })]
  );
  return id;
}

async function seedPlaybook(
  stages: unknown[],
  subjectProfile: Record<string, unknown> = { profileSlug: "finding" }
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, subject_profile, version, status, created_at, updated_at)
     values ($1, null, $2, 'Fix a finding', 'Fix it', 'is-agent',
             $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb, 1, 'active', now(), now())`,
    [id, USER, JSON.stringify(stages), JSON.stringify(subjectProfile)]
  );
  return id;
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string | null }>(
      `select status from entities where id = $1`,
      [id]
    )
  ).rows[0]?.status;

async function startOn(
  subjectEntityId: string,
  templateId: string,
  opts: { agentUserId?: string } = {}
) {
  const res = await createFocusSession({
    userId: USER,
    ...(opts.agentUserId ? { agentUserId: opts.agentUserId } : {}),
    goal: `Fix the finding ${randomUUID()}`,
    templateId,
    subjectEntityId,
    matchTemplate: false,
    forceCreate: true,
  });
  expect(res.status).toBe("created");
  return res as Extract<typeof res, { status: "created" }>;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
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
     values ($1, 'finding', 'Finding', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
    [FINDING]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
     values ($1, 'status', 'enum', $2::jsonb, now(), now()),
            ($3, 'phase', 'enum', $4::jsonb, now(), now())`,
    [
      STATUS_DEF,
      JSON.stringify({
        enumOptions: [
          { key: "open", label: "Open", category: "open" },
          { key: "fixing", label: "Fixing", category: "active" },
          { key: "fixed", label: "Fixed", category: "done" },
          { key: "dropped", label: "Dropped", category: "lost" },
        ],
      }),
      PHASE_DEF,
      JSON.stringify({
        enumOptions: [
          { key: "open", label: "Open" },
          { key: "fixing", label: "Fixing" },
        ],
      }),
    ]
  );
  // finding declares `status` as its lifecycle; `phase` is a plain field.
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
     values ($1, $2, true), ($1, $3, false)`,
    [FINDING, STATUS_DEF, PHASE_DEF]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from governance_rules where target_pattern = '@reversible';"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
});

describe("a session born into its first stage moves its subject", () => {
  it("an ungated first stage naming a status moves the subject, and the start reply says so", async () => {
    const finding = await seedFinding();
    const playbook = await seedPlaybook([
      { key: "fix", name: "Fix", subjectStatus: "fixing" },
      { key: "merged", name: "Merged", subjectStatus: "fixed" },
    ]);
    const res = await startOn(finding, playbook);
    expect(res.session.currentStage).toBe("fix");
    expect(await statusOf(finding)).toBe("fixing");
    expect(res.subjectMove).toMatchObject({
      status: "written",
      property: "status",
      value: "fixing",
      via: "status_door",
    });
  });

  it("a GATED first stage moves nothing and reports nothing", async () => {
    const finding = await seedFinding();
    const playbook = await seedPlaybook([
      {
        key: "fix",
        name: "Fix",
        subjectStatus: "fixing",
        gate: { kind: "human" },
      },
    ]);
    const res = await startOn(finding, playbook);
    expect(res.session.currentStage).toBe("fix");
    expect(await statusOf(finding)).toBe("open");
    expect(res.subjectMove).toBeUndefined();
  });

  it("a first stage that names no status moves nothing and adds nothing", async () => {
    const finding = await seedFinding();
    const playbook = await seedPlaybook([
      { key: "notes", name: "Notes" },
      { key: "fix", name: "Fix", subjectStatus: "fixing" },
    ]);
    const res = await startOn(finding, playbook);
    expect(res.session.currentStage).toBe("notes");
    expect(await statusOf(finding)).toBe("open");
    expect(res.subjectMove).toBeUndefined();
  });

  it("a subject write that fails is reported, and the session is still created", async () => {
    const finding = await seedFinding();
    // A second status ladder beside the declared lifecycle: the status door
    // refuses it (NOT_THE_LIFECYCLE).
    const playbook = await seedPlaybook(
      [{ key: "fix", name: "Fix", subjectStatus: "fixing" }],
      { profileSlug: "finding", statusProperty: "phase" }
    );
    const res = await startOn(finding, playbook);
    expect(res.session.id).toBeTruthy();
    expect(res.subjectMove).toMatchObject({ status: "failed" });
    expect(
      (res.subjectMove as { reason?: string } | undefined)?.reason
    ).toContain('This process moves "phase"');
    expect(await statusOf(finding)).toBe("open");
  });
});

describe("a playbook started on a record of another kind", () => {
  // The task's lifecycle is on the same field, with the same words: nothing but
  // its kind keeps the playbook's steps from moving it.
  const stages = [
    { key: "fix", name: "Fix", subjectStatus: "fixing", onApproved: "fixed" },
    { key: "merged", name: "Merged", subjectStatus: "fixed" },
  ];
  const seedOther = async (slug: string, parent: string | null) => {
    const profile = randomUUID();
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, parent_profile_id, is_active, ui_hints, created_at, updated_at)
       values ($1, $2, $2, 'kind', 'system', 'pod', null, $3, true, '{}'::jsonb, now(), now())`,
      [profile, slug, parent]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
      [profile, STATUS_DEF]
    );
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, type, profile_id, title, workspace_id, status, status_category, properties, created_at, updated_at)
       values ($1, $2, $3, $4, 'Another', null, 'open', 'open', '{"status":"open"}'::jsonb, now(), now())`,
      [id, USER, slug, profile]
    );
    return id;
  };

  it("starts, says its steps do not move it, and no step does", async () => {
    const task = await seedOther("task", null);
    const playbook = await seedPlaybook(stages);
    const res = await startOn(task, playbook, { agentUserId: AGENT });
    expect(res.session.subjectEntityId).toBe(task);
    expect(res.session.currentStage).toBe("fix");
    expect(res.subjectMove).toMatchObject({
      status: "skipped",
      reason: "not_its_kind",
    });
    expect((res.subjectMove as { say: string }).say).toMatch(
      /it is of kind "task", the playbook works on "finding".+do not move its status/
    );
    expect(await statusOf(task)).toBe("open");

    const session = {
      id: res.session.id,
      playbookId: playbook,
      subjectEntityId: task,
      workspaceId: null,
    };
    const before = await proposalsOn();
    for (const move of [
      await writeStageSubjectStatus({
        session,
        toStage: "merged",
        userId: USER,
      }),
      await writeStageReachedStatus({
        session,
        stageKey: "fix",
        signal: "output_approved",
        approver: { kind: "person", userId: USER },
      }),
    ])
      expect(move).toMatchObject({ reason: "not_its_kind" });
    expect(await statusOf(task)).toBe("open");
    expect(await proposalsOn()).toBe(before);
    // Nor does the task's own status move the run (`process-sync` follows the
    // process's property, and there is none on it).
    expect(
      await loadSessionProcess({
        sessionId: res.session.id,
        playbookId: playbook,
      })
    ).toMatchObject({ statusProperty: null, offKind: { is: "task" } });
  });

  it("says it at the start when a later step would have moved it", async () => {
    const task = await seedOther("chore", null);
    const res = await startOn(
      task,
      await seedPlaybook([
        { key: "notes", name: "Notes" },
        { key: "fix", name: "Fix", subjectStatus: "fixing" },
      ])
    );
    expect(res.subjectMove).toMatchObject({ reason: "not_its_kind" });
    const silent = await startOn(
      task,
      await seedPlaybook([{ key: "notes", name: "Notes" }])
    );
    expect(silent.subjectMove).toBeUndefined();
  });

  it("CONTROL: a kind that extends the playbook's is moved", async () => {
    const child = await seedOther("bug-finding", FINDING);
    const res = await startOn(child, await seedPlaybook(stages));
    expect(res.subjectMove).toMatchObject({ status: "written" });
    expect(await statusOf(child)).toBe("fixing");
  });
});

const proposalsOn = async () =>
  (await q<{ id: string }>(`select id from proposals`)).rows.length;

describe("a session birth never reopens a done or lost subject", () => {
  const fixStages = [
    { key: "fix", name: "Fix", subjectStatus: "fixing" },
    { key: "merged", name: "Merged", subjectStatus: "fixed" },
  ];

  for (const settled of ["fixed", "dropped"])
    for (const [who, opts] of [
      ["an agent", { agentUserId: AGENT }],
      ["a person", {}],
    ] as const)
      it(`${who}'s start on a subject in "${settled}" moves and proposes nothing, and says so`, async () => {
        const finding = await seedFinding(settled);
        const playbook = await seedPlaybook(fixStages);
        const before = await proposalsOn();
        const res = await startOn(finding, playbook, opts);
        expect(res.session.currentStage).toBe("fix");
        expect(await statusOf(finding)).toBe(settled);
        expect(await proposalsOn()).toBe(before);
        expect(res.subjectMove).toMatchObject({
          status: "skipped",
          reason: "subject_finished",
          now: settled,
        });
        const { say } = res.subjectMove as { say: string };
        expect(say).toContain("needs the person's word");
        // What the kickoff of a run the pod works itself renders.
        expect(await loadStartStanding(res.session.id, () => undefined)).toBe(
          say
        );
        // And the packet of an agent that picks the run up.
        const method = await loadBoundPlaybookMethod({
          playbookId: playbook,
          stageKey: "fix",
          stages: fixStages,
          userId: USER,
          sessionId: res.session.id,
        });
        expect(method).toMatchObject({ status: "ok" });
        expect((method as { text: string }).text).toContain(
          `${STANDING_LEAD} ${say}`
        );
      });

  it("an agent's start on an OPEN subject still writes the first stage's status, and keeps no sentence", async () => {
    const finding = await seedFinding("open");
    const playbook = await seedPlaybook(fixStages);
    const res = await startOn(finding, playbook, { agentUserId: AGENT });
    expect(await statusOf(finding)).toBe("fixing");
    expect(res.subjectMove).toMatchObject({
      status: "written",
      value: "fixing",
      via: "status_door",
    });
    expect(await loadStartStanding(res.session.id, () => undefined)).toBeNull();
  });
});

describe("the kickoff says where the subject stood", () => {
  it("after the stage, and adds nothing when there is nothing to say", () => {
    const stage = { key: "fix", name: "Fix" } as never;
    const without = renderPlaybookMethod({ stage });
    expect(renderPlaybookMethod({ stage, standing: null })).toBe(without);
    expect(renderPlaybookMethod({ stage, standing: "It is paid." })).toBe(
      `${without}\n\n${STANDING_LEAD} It is paid.`
    );
  });
});
