/**
 * A RUN THAT NAMES NO GOAL, through the real run door on PGlite: filed by
 * itself into the ONE open goal whose own check names its playbook, told and
 * undoable; with none, several or a goal out of the person's reach, filed in
 * none. The reads, the access floors, the receipt and its Undo are real.
 * Stubbed: the executor, governance (allows), the skill preflight, recall,
 * notifications, realtime.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
}));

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

  it("a closed goal, or one about another record, is not used", async () => {
    await goal(await project(HOME), { status: "closed" });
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
