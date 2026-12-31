/**
 * A RUN THAT NAMES NO GOAL, through the real run door on PGlite: filed by
 * itself into the ONE open goal whose own check names its playbook, told and
 * undoable; with none, several or a goal out of the person's reach, filed in
 * none. The reads, the access floors, the receipt and its Undo are real.
 * Stubbed: the executor, governance (allows), the skill preflight, recall,
 * notifications, realtime.
 */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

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
vi.mock("../services/focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));

/** Runs between the read of the goals and the start that uses it. */
const meanwhile = vi.hoisted(() => ({
  act: null as null | (() => Promise<unknown>),
}));
vi.mock(
  "../services/tracks/goals-naming-playbook.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../services/tracks/goals-naming-playbook.js")
      >();
    return {
      ...actual,
      goalsNamingPlaybook: async (
        input: Parameters<typeof actual.goalsNamingPlaybook>[0]
      ) => {
        const found = await actual.goalsNamingPlaybook(input);
        await meanwhile.act?.();
        meanwhile.act = null;
        return found;
      },
    };
  }
);
vi.mock("../services/playbooks/executors/registry.js", () => ({
  resolveExecutor: (ref: string) => ({
    ref,
    run: async () => ({ status: "running" }),
  }),
}));
vi.mock("../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => true,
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
vi.mock("../services/playbooks/playbook-skill-preflight.js", () => ({
  findUnenabledPlaybookSkills: async () => [],
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../__tests__/pglite-ddl.js";
import { runWithGrant } from "@synap/database";
import { runPlaybook } from "../services/playbooks/run-playbook.js";
import { revertProposalCreations } from "../services/proposals/revert-creations.js";
import type { Context } from "../types/context.js";
import { playbooksRouter } from "./playbooks.js";
import { planProposalRevert } from "./proposals/revert.js";
import { tracksRouter } from "./tracks.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const SOMEONE = "22222222-2222-4222-8222-222222222222";
const HOME = randomUUID();
const ELSEWHERE = randomUUID();
const THEIRS = randomUUID();
const PLAYBOOK = randomUUID();
const TEMPLATE = randomUUID();
const PERSON_KIND = randomUUID();
const ADA = randomUUID();
const BOB = randomUUID();

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

const ctx = {
  authenticated: true,
  userId: PERSON,
  workspaceId: HOME,
} as unknown as Context;
const run = (over: Record<string, unknown> = {}) =>
  playbooksRouter
    .createCaller(ctx)
    .run({ playbookId: PLAYBOOK, workspaceId: HOME, ...over } as never);

async function project(
  workspaceId: string,
  owner = PERSON,
  about?: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at) values ($1, $2, $3, 'Launch', 'active', now(), now())`,
    [id, owner, workspaceId]
  );
  if (about)
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, workspace_id, created_at) values ($1, 'project', $2, 'entity', $3, 'targets', $4, $5, now())`,
      [randomUUID(), id, about, owner, workspaceId]
    );
  return id;
}

async function goal(
  projectId: string,
  over: { name?: string; status?: string; template?: string | null } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5::jsonb, '1', $6, $7::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      id,
      projectId,
      PERSON,
      over.name ?? "Ten interviews",
      JSON.stringify(
        over.template === null ? {} : { playbookId: over.template ?? TEMPLATE }
      ),
      over.status ?? "active",
      JSON.stringify([
        { key: "held", statement: "Ten were held", check: { kind: "human" } },
        { key: "other", statement: "Another", check: { kind: "human" } },
      ]),
    ]
  );
  return id;
}

const sessionRow = async (id: string) =>
  (
    await q<{
      track_id: string | null;
      project_id: string | null;
      criteria: Array<{ key: string; fromGoal?: string }>;
    }>(
      `select track_id, project_id, criteria from focus_sessions where id = $1`,
      [id]
    )
  )[0]!;

async function undo(proposalId: string) {
  const [row] = await q<Record<string, unknown>>(
    `select status, target_type as "targetType", target_id as "targetId", proposal_type as "proposalType", data from proposals where id = $1`,
    [proposalId]
  );
  const plan = planProposalRevert(row as never);
  if (plan.kind !== "delete-creations")
    throw new Error(`not undoable: ${JSON.stringify(plan)}`);
  const out = await revertProposalCreations({
    proposal: {
      id: proposalId,
      workspaceId: null,
      sessionId: null,
      data: row!.data,
    } as never,
    plan,
    userId: PERSON,
  });
  await q(`update proposals set status = 'reverted' where id = $1`, [
    proposalId,
  ]);
  return out;
}

const filingOf = (answer: unknown) =>
  (answer as { goalFiling?: Record<string, unknown> }).goalFiling;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(
    `create unique index on channel_members (channel_id, member_id)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Ana', 'human'), ($2, 'b@x.test', 'Ben', 'human')`,
    [PERSON, SOMEONE]
  );
  for (const [id, owner] of [
    [HOME, PERSON],
    [ELSEWHERE, PERSON],
    [THEIRS, SOMEONE],
  ] as const) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      id.slice(0, 6),
      owner,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, owner]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, is_active) values ($1, 'person', 'Person', 'system', true)`,
    [PERSON_KIND]
  );
  for (const [id, name] of [
    [ADA, "Ada"],
    [BOB, "Bob"],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1, $2, $3, 'person', $4, $5, '{}'::jsonb)`,
      [id, PERSON, HOME, PERSON_KIND, name]
    );
  for (const [id, name, scope, metadata] of [
    [PLAYBOOK, "Run an interview", "session", {}],
    [
      TEMPLATE,
      "Interview goal",
      "project",
      { goal: { movedBy: { held: ["Run an interview"] } } },
    ],
  ] as const)
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, input_strategy, channel_spec, requires, metadata, created_at, updated_at)
       values ($1, $2, $3, null, 'active', $4, 'is-agent', 'Do it', 1, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{"kind":"none"}'::jsonb, '{}'::jsonb, '[]'::jsonb, $5::jsonb, now(), now())`,
      [id, name, PERSON, scope, JSON.stringify(metadata)]
    );
});

beforeEach(async () => {
  await h.client!.exec(
    `delete from focus_sessions; delete from playbook_runs; delete from proposals; delete from project_tracks; delete from projects; delete from links;`
  );
});

describe("a run that names no goal", () => {
  it("one goal's check names its playbook: filed there with that check, said, undone in one act", async () => {
    // In a project of ANOTHER space than the run's.
    const projectId = await project(ELSEWHERE);
    const trackId = await goal(projectId);

    const answer = await run();

    expect(filingOf(answer)).toMatchObject({
      status: "filed",
      goal: { trackId, name: "Ten interviews", criterionKeys: ["held"] },
    });
    expect(answer.message).toContain('"Ten interviews"');
    const sessionId = answer.session!.id;
    const row = await sessionRow(sessionId);
    expect(row).toMatchObject({ track_id: trackId, project_id: projectId });
    expect(row.criteria.map((c) => [c.key, c.fromGoal])).toEqual([
      ["held", trackId],
    ]);

    const receiptId = filingOf(answer)!.receiptId as string;
    const [receipt] = await q<{ reviewed_by: string | null }>(
      `select reviewed_by from proposals where id = $1`,
      [receiptId]
    );
    // The rule decided it, never the person.
    expect(receipt!.reviewed_by).toBeNull();
    const caller = tracksRouter.createCaller(ctx);
    expect(await caller.ofSession({ sessionId })).toMatchObject({
      status: "filed",
      goal: { trackId },
      receiptId,
    });

    expect((await undo(receiptId)).skipped).toEqual([]);
    expect(await sessionRow(sessionId)).toMatchObject({
      track_id: null,
      project_id: null,
    });
    // Undone is an answer: not offered again.
    expect(await caller.ofSession({ sessionId })).toEqual({ status: "none" });
  });

  it("two goals do: filed in none, both named, and the person's choice is kept", async () => {
    const first = await goal(await project(HOME), { name: "First" });
    const second = await goal(await project(HOME), { name: "Second" });

    const answer = await run();

    const filing = filingOf(answer) as {
      status: string;
      goals: Array<{ trackId: string }>;
    };
    expect(filing.status).toBe("choose");
    expect(filing.goals.map((g) => g.trackId).sort()).toEqual(
      [first, second].sort()
    );
    expect(await sessionRow(answer.session!.id)).toMatchObject({
      track_id: null,
      project_id: null,
    });
    expect(await q(`select id from proposals`)).toEqual([]);
    expect(
      await tracksRouter
        .createCaller(ctx)
        .ofSession({ sessionId: answer.session!.id })
    ).toMatchObject({ status: "choose" });
  });

  it("no goal does: as before, and nothing is said", async () => {
    await goal(await project(HOME), { template: null });
    const answer = await run();
    expect(filingOf(answer)).toBeUndefined();
    expect(answer.message).toBe("Playbook run started");
    expect((await sessionRow(answer.session!.id)).track_id).toBeNull();
  });

  it("a goal the person cannot see is neither used nor hinted at", async () => {
    const hidden = await goal(await project(THEIRS, SOMEONE), {
      name: "Hidden",
    });
    const alone = await run();
    expect(filingOf(alone)).toBeUndefined();
    expect(JSON.stringify(alone)).not.toContain("Hidden");

    // Beside one of theirs, it does not turn "one" into "several".
    const mine = await goal(await project(HOME), { name: "Mine" });
    const answer = await run();
    expect(filingOf(answer)).toMatchObject({
      status: "filed",
      goal: { trackId: mine },
    });
    expect(JSON.stringify(answer)).not.toContain(hidden);
  });

  it("a goal the person may only read is not used", async () => {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
      [randomUUID(), THEIRS, PERSON]
    );
    await goal(await project(THEIRS, SOMEONE));
    const answer = await run();
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [THEIRS, PERSON]
    );
    expect(filingOf(answer)).toBeUndefined();
  });

  it.each(["proposed", "paused", "completed", "archived"])(
    "a goal that is %s takes no work by itself",
    async (status) => {
      await goal(await project(HOME), { status });
      expect(filingOf(await run())).toBeUndefined();
    }
  );

  it.each(["agreed", "ready"])("a goal that is %s does", async (status) => {
    const trackId = await goal(await project(HOME), { status });
    expect(filingOf(await run())).toMatchObject({
      status: "filed",
      goal: { trackId },
    });
  });

  it("a goal about another record is not used", async () => {
    await goal(await project(HOME, PERSON, BOB), { name: "About Bob" });
    const answer = await run({ subjectId: ADA });
    expect(filingOf(answer)).toBeUndefined();
  });

  it("a named project keeps the choice inside it", async () => {
    await goal(await project(HOME), { name: "Outside" });
    const inside = await project(HOME);
    const trackId = await goal(inside, { name: "Inside" });
    const answer = await run({ projectId: inside });
    expect(filingOf(answer)).toMatchObject({
      status: "filed",
      goal: { trackId },
    });
    // Undo gives back the project the person named.
    await undo(filingOf(answer)!.receiptId as string);
    expect(await sessionRow(answer.session!.id)).toMatchObject({
      track_id: null,
      project_id: inside,
    });
  });

  it("a run nobody pressed (an automation) follows the same rule", async () => {
    const trackId = await goal(await project(HOME));
    const started = await runPlaybook({
      playbookId: PLAYBOOK,
      workspaceId: HOME,
      userId: PERSON,
      onMissingRequired: "owe",
      idempotentBySubject: true,
      subjectId: ADA,
    });
    expect(filingOf(started)).toMatchObject({
      status: "filed",
      goal: { trackId },
    });
  });

  it("a goal the caller named is used as before, with no receipt", async () => {
    const trackId = await goal(await project(HOME));
    const answer = await run({ trackId });
    expect(filingOf(answer)).toBeUndefined();
    expect((await sessionRow(answer.session!.id)).track_id).toBe(trackId);
    expect(await q(`select id from proposals`)).toEqual([]);
  });
});

describe("a run started with a key that reaches less than the person", () => {
  // Such a key runs what lives in its space, never a pod-wide playbook.
  beforeAll(async () => {
    await q(`update playbooks set workspace_id = $1`, [HOME]);
  });
  afterAll(async () => {
    await q(`update playbooks set workspace_id = null`);
  });
  /** The same person, their key limited to HOME, and to what is in `projects`. */
  const withKey = <T>(fn: () => Promise<T>, projects: string[] = []) =>
    runWithGrant(
      {
        clientId: null,
        scopes: [
          { permissions: ["*"], workspaceIds: [HOME] },
          ...(projects.length > 0
            ? [{ permissions: ["*"], projectIds: projects }]
            : []),
        ],
      },
      fn
    );

  it("two goals fit the person and the key sees one: filed in none, no name, no number", async () => {
    const near = await project(HOME);
    await goal(near, { name: "Near" });
    await goal(await project(ELSEWHERE), { name: "Far" });

    const answer = await withKey(() => run(), [near]);

    expect(filingOf(answer)).toEqual({
      status: "choose",
      goals: [],
      unnamed: true,
    });
    expect((await sessionRow(answer.session!.id)).track_id).toBeNull();
    expect(answer.message).toMatch(/More than one goal/);
    expect(JSON.stringify(answer)).not.toMatch(/Near|Far|"Launch"/);
    // The person, on the session's page, sees both.
    const theirs = await tracksRouter
      .createCaller(ctx)
      .ofSession({ sessionId: answer.session!.id });
    expect(
      (theirs as { goals: Array<{ name: string }> }).goals
        .map((g) => g.name)
        .sort()
    ).toEqual(["Far", "Near"]);
  });

  it("the key sees every goal that fits: they are named", async () => {
    const [near, beside] = [await project(HOME), await project(HOME)];
    await goal(near, { name: "Near" });
    await goal(beside, { name: "Beside" });
    const filing = filingOf(await withKey(() => run(), [near, beside]));
    expect(filing).toMatchObject({ status: "choose" });
    expect(filing).not.toHaveProperty("unnamed");
    expect(
      (filing as { goals: Array<{ name: string }> }).goals
        .map((g) => g.name)
        .sort()
    ).toEqual(["Beside", "Near"]);
  });

  it("one goal fits and the key sees it: filed", async () => {
    const near = await project(HOME);
    const trackId = await goal(near, { name: "Near" });
    expect(filingOf(await withKey(() => run(), [near]))).toMatchObject({
      status: "filed",
      goal: { trackId },
    });
  });

  it("the one goal is out of the key's reach: not used, not hinted at", async () => {
    await goal(await project(ELSEWHERE), { name: "Far" });
    const answer = await withKey(() => run());
    expect(filingOf(answer)).toBeUndefined();
    expect(answer.message).toBe("Playbook run started");
  });
});

describe("what the Undo changes, said before it", () => {
  const caller = () => tracksRouter.createCaller(ctx);

  /** A run filed by the pod, with a pass on the check that names it. */
  async function filedWithPass() {
    const projectId = await project(HOME);
    const trackId = await goal(projectId);
    const answer = await run();
    const sessionId = answer.session!.id;
    const [row] = await q<{ criteria: Array<Record<string, unknown>> }>(
      `select criteria from project_tracks where id = $1`,
      [trackId]
    );
    const held = row!.criteria[0]!;
    await q(
      `insert into session_evaluations (id, session_id, user_id, criterion_key, criterion, verdict, evaluator_kind, evaluator_id, attempt, created_at)
       values ($1, $2, $3, 'held', $4::jsonb, 'pass', 'human', $5, 1, now() - interval '1 minute')`,
      [
        randomUUID(),
        sessionId,
        PERSON,
        JSON.stringify({ statement: held.statement, check: held.check }),
        PERSON,
      ]
    );
    return {
      projectId,
      trackId,
      sessionId,
      receiptId: filingOf(answer)!.receiptId as string,
    };
  }
  const mark = async (trackId: string) =>
    (await caller().get({ id: trackId })).criteria.find(
      (c: { key: string }) => c.key === "held"
    )!.mark;

  it("a pass nobody accepted: the check opens again", async () => {
    const { trackId, sessionId, receiptId } = await filedWithPass();
    // The person is the goal's judge: their pass on the run meets it.
    expect(await mark(trackId)).toBe("met");
    expect(await caller().ofSession({ sessionId })).toMatchObject({
      undo: { reopens: ["Ten were held"], staysMet: [], goalEnded: false },
    });
    await undo(receiptId);
    expect(await mark(trackId)).toBe("not_started");
  });

  it("an accepted one stays met, without its run", async () => {
    const { trackId, sessionId, receiptId } = await filedWithPass();
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
      [
        trackId,
        JSON.stringify({
          decision: "accepted",
          by: PERSON,
          at: new Date().toISOString(),
        }),
      ]
    );
    expect(await caller().ofSession({ sessionId })).toMatchObject({
      undo: { reopens: [], staysMet: ["Ten were held"] },
    });
    await undo(receiptId);
    expect(await mark(trackId)).toBe("met");
  });

  it("the sub-sessions it opened leave with it, and the edges this filing made", async () => {
    const { projectId, trackId, sessionId, receiptId } = await filedWithPass();
    const child = async (status: string, track: string | null) => {
      const id = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, goal, status, project_id, track_id, created_at, updated_at) values ($1, $2, $3, 'Part', $4, $5, $6, now(), now())`,
        [id, PERSON, HOME, status, projectId, track]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, created_at) values ($1, 'session', $2, 'session', $3, 'spawned_from', $4, now()), ($5, 'session', $2, 'project', $6, 'targets', $4, now())`,
        [randomUUID(), id, sessionId, PERSON, randomUUID(), projectId]
      );
      return id;
    };
    const open = await child("active", trackId);
    const ended = await child("closed", trackId);
    const other = await goal(projectId, { name: "Other", template: null });
    const moved = await child("active", other);
    const edges = async (id: string) =>
      (
        await q(
          `select id from links where from_id = $1 and to_id = $2 and link_type = 'targets'`,
          [id, projectId]
        )
      ).length;
    expect(await edges(sessionId)).toBe(1);
    expect(await caller().ofSession({ sessionId })).toMatchObject({
      undo: { subSessions: 2 },
    });

    await undo(receiptId);

    for (const id of [sessionId, open, ended]) {
      expect(await sessionRow(id)).toMatchObject({
        track_id: null,
        project_id: null,
      });
      expect(await edges(id)).toBe(0);
    }
    expect(await sessionRow(moved)).toMatchObject({
      track_id: other,
      project_id: projectId,
    });
    expect(await edges(moved)).toBe(1);
  });

  it.each([
    ["its stage", `track_stage = 'later'`],
    ["its project", `project_id = gen_random_uuid()`],
  ])(
    "%s changed since: it stays, and what it brought stays with it",
    async (_what, change) => {
      const { projectId, trackId, sessionId, receiptId } =
        await filedWithPass();
      const child = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, workspace_id, goal, status, project_id, track_id, created_at, updated_at) values ($1, $2, $3, 'Part', 'active', $4, $5, now(), now())`,
        [child, PERSON, HOME, projectId, trackId]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, created_at) values ($1, 'session', $2, 'session', $3, 'spawned_from', $4, now())`,
        [randomUUID(), child, sessionId, PERSON]
      );
      // Parent and sub-session moved together: it still follows its parent.
      await q(`update focus_sessions set ${change} where id = $1`, [sessionId]);
      const { project_id: now } = await sessionRow(sessionId);
      await q(`update focus_sessions set project_id = $2 where id = $1`, [
        child,
        now,
      ]);

      const out = await undo(receiptId);

      expect(out.skipped.map((s) => s.reason)).toEqual(["edited_since"]);
      for (const id of [sessionId, child])
        expect(await sessionRow(id)).toMatchObject({
          track_id: trackId,
          project_id: now,
        });
      expect(
        await q(
          `select id from links where from_id = $1 and to_id = $2 and link_type = 'targets'`,
          [sessionId, projectId]
        )
      ).toHaveLength(1);
    }
  );

  it("a goal that has ended keeps it: refused, with the reason", async () => {
    const { trackId, sessionId, receiptId } = await filedWithPass();
    await q(`update project_tracks set status = 'completed' where id = $1`, [
      trackId,
    ]);
    expect(await caller().ofSession({ sessionId })).toMatchObject({
      undo: { goalEnded: true },
    });
    await expect(undo(receiptId)).rejects.toThrow(/stays there/);
    expect((await sessionRow(sessionId)).track_id).toBe(trackId);
  });
});

it("the one goal ends while the run starts: said so, and the run goes on", async () => {
  const trackId = await goal(await project(HOME));
  meanwhile.act = () =>
    q(`update project_tracks set status = 'completed' where id = $1`, [
      trackId,
    ]);
  const answer = await run();
  expect(filingOf(answer)).toMatchObject({
    status: "closed",
    goal: { trackId },
  });
  expect(answer.message).toMatch(/ended while this was starting/);
  expect((await sessionRow(answer.session!.id)).track_id).toBeNull();
});
