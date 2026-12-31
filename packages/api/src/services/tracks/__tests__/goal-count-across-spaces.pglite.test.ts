/**
 * A GOAL'S COUNTED CHECK counts the project across spaces, never the space
 * the run happens to sit in (2026-12-25): the project's home is space A, its
 * invoices live in B and C.
 *
 * Real, on PGlite (rows read back): `evaluateSession`, `runMeasureCheck`, the
 * `lifecycle.board` procedure, the lens and the access floor, the declared
 * lifecycle, `recordSessionEvaluation`, `recountGoalChecks`.
 * Stubbed: `executeCapability` (its own suites prove it) hands the arguments
 * and the run's space to the real verb and turns a throw into its `error`
 * outcome, as it does; the notification door (captured); the event log's echo
 * of a decision (`EventRepository`); the outbox's delivery, played by
 * `deliver` below: the owed fact's row, then the REAL reactions job
 * (`handleReactions`) with the real built-in rule and words.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    notices: [] as Array<Record<string, unknown>>,
    /** The database is away: every board read fails. */
    readsFail: false,
    /** Runs once, while the next board is read. */
    whileCounting: null as null | (() => Promise<unknown>),
    /** The fact cannot be owed. */
    oweFails: false,
    /** The jobs queued, as pg-boss was handed them. */
    sent: [] as Array<{
      queue: string;
      data: unknown;
      options: { id?: string; startAfter?: number };
    }>,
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
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // The acceptance door's echo in the event log: its own suites.
  EventRepository: class {
    async append() {}
  },
}));
vi.mock("../../capabilities/execute-capability.js", () => ({
  executeCapability: async (o: {
    parameters: Record<string, unknown>;
    userId: string;
    workspaceId: string | null;
  }) => {
    const { runMeasureCheck } =
      await import("../../capabilities/measure-check-read.js");
    try {
      const result = await runMeasureCheck(o.parameters, o);
      return { kind: "run", skillId: "s", result, ackState: "acked" };
    } catch (err) {
      return { kind: "error", message: (err as Error).message };
    }
  },
}));
vi.mock("../../lifecycle/board.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../lifecycle/board.js")>();
  return {
    ...real,
    readBoard: async (...args: Parameters<typeof real.readBoard>) => {
      if (h.readsFail) throw new Error("connection terminated");
      const meanwhile = h.whileCounting;
      h.whileCounting = null;
      await meanwhile?.();
      return real.readBoard(...args);
    },
  };
});
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async (n: Record<string, unknown>) => {
      h.notices.push(n);
      return { id: randomUUID() };
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const real = await importOriginal<typeof import("@synap/events")>();
  return {
    ...real,
    getBoss: () => ({
      send: async (
        queue: string,
        data: unknown,
        options: { id?: string; startAfter?: number }
      ) => {
        h.sent.push({ queue, data, options });
        return options.id;
      },
    }),
    dispatchOwed: async () => 0,
    oweEvent: async (...args: Parameters<typeof real.oweEvent>) => {
      if (h.oweFails) throw new Error("the outbox is away");
      return real.oweEvent(...args);
    },
  };
});

import {
  ProposalStatus,
  buildStoredConstraints,
  db,
  eq,
  grantOfScope,
  proposals,
  runWithGrant,
  transitionProposal,
} from "@synap/database";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { todayInTimeZone } from "@synap-core/types/time";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { lifecycleRouter } from "../../../routers/lifecycle.js";
import { evaluateSession } from "../../focus-sessions/evaluations/evaluate.js";
import { recountGoalChecks } from "../goal-recount.js";
import {
  recheckGoal,
  recheckGoalCounts,
  resetGoalRecheckForTests,
} from "../goal-recheck.js";
import {
  countUngradedChecks,
  resetGoalFirstCountForTests,
} from "../goal-first-count.js";
import { readRecounted } from "../goal-recount-mark.js";
import { sweepGoalLoops } from "../goal-loop.js";
import { loadTrackGoalFacts } from "../goal-content.js";
import {
  COUNT_ON_GOAL,
  COUNT_WITHHELD,
  gradesForReader,
  withoutCountedNumbers,
} from "../goal-count-reader.js";
import {
  criterionAttempts,
  listSessionEvaluations,
} from "../../focus-sessions/evaluations/record.js";
import {
  acceptGoalCriterion,
  getTrack,
  reopenTrack,
} from "../tracks-service.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import {
  GOAL_COUNT_DELAY_SECONDS,
  GOAL_COUNT_QUEUE,
} from "@synap/jobs/workers/goal-count-worker.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  notifyReactionEffect,
  registerReactionNotice,
} from "../../reactions/notify-effect.js";
import { GOALS_REACTION_NOTICES } from "../../reactions/areas/goals.js";
import {
  REACTION_AREA_EFFECTS,
  REACTION_AREA_NOTICES,
} from "../../reactions/areas/index.js";

/** Reads A and B. */
const OWNER = "11111111-1111-4111-8111-111111111111";
/** Reads A, B and C. */
const WIDE = "22222222-2222-4222-8222-222222222222";
const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()] as const;
const INVOICE = randomUUID();
const CONTRACT = randomUUID();
/** A role, worn by a pod-wide contract. */
const PAYER = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function kind(id: string, slug: string, scope: "pod" | "workspace") {
  const def = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, $2, 'string', $3::jsonb)`,
    [
      def,
      `${slug}Status`,
      JSON.stringify(
        buildStoredConstraints({
          enumOptions: [
            { key: "sent", category: "open" },
            { key: "overdue", category: "active" },
            { key: "paid", category: "done" },
          ],
        })
      ),
    ]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope, workspace_id) values ($1, $2, $2, 'kind', $3, $4)`,
    [id, slug, scope, scope === "pod" ? null : B]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [id, def]
  );
}

/** A record filed in the project. */
async function record(
  projectId: string,
  space: string | null,
  status: string,
  o: { profileId?: string; slug?: string } = {}
): Promise<string> {
  const id = randomUUID();
  // The person who may read it in its space: C's is not OWNER's.
  const by = space === C ? WIDE : OWNER;
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'Record', $6, '{}'::jsonb, now(), now())`,
    [id, by, space, o.slug ?? "invoice", o.profileId ?? INVOICE, status]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
    [randomUUID(), by, space, id, projectId]
  );
  return id;
}

type Check = ReturnType<typeof atLeastPaid>;
const measure = (
  key: string,
  statement: string,
  params: Record<string, unknown>,
  threshold: number,
  comparator: string
) => ({
  key,
  statement,
  check: {
    kind: "capability",
    capability: "measure.check",
    params: { op: "lifecycle.board", params, threshold, comparator },
  },
});
const atLeastPaid = (trackId: string | null, n: number, slug = "invoice") =>
  measure(
    "paid",
    `${n} invoices are paid`,
    {
      profileSlug: slug,
      column: "paid",
      windowDays: 365,
      ...(trackId ? { trackId } : {}),
    },
    n,
    "gte"
  );
const noneOverdue = (trackId: string): Check =>
  measure(
    "overdue",
    "No invoice is overdue",
    { profileSlug: "invoice", column: "overdue", trackId },
    0,
    "lte"
  ) as Check;

/** A project whose home is A, a goal in it, and a run of `userId` in A. */
async function work(
  checksOf: (trackId: string) => unknown[],
  o: {
    userId?: string;
    /** Whose goal it is, when not the run's. */
    goalOwner?: string;
    status?: string;
    runStatus?: string;
  } = {}
) {
  const [projectId, trackId, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  const userId = o.userId ?? OWNER;
  const goalOwner = o.goalOwner ?? userId;
  const checks = JSON.stringify(checksOf(trackId));
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, $3, 'Rivemont', 'active', now(), now())`,
    [projectId, goalOwner, A]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Get paid on time', '{}'::jsonb, '1', $4, $5::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [trackId, projectId, goalOwner, o.status ?? "active", checks]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'work', $7::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [sessionId, userId, A, projectId, trackId, o.runStatus ?? "active", checks]
  );
  return { projectId, trackId, sessionId, userId };
}

interface Grade {
  criterion_key: string;
  verdict: string;
  rationale: string | null;
  evidence: { result?: { value: number; scope?: string }; recount?: boolean };
}
const gradesOf = async (sessionId: string) =>
  (
    await q<Grade>(
      `select criterion_key, verdict, rationale, evidence from session_evaluations where session_id = $1 order by created_at`,
      [sessionId]
    )
  ).rows;

async function evaluate(w: { sessionId: string; userId: string }) {
  await evaluateSession({ sessionId: w.sessionId, userId: w.userId });
  return Object.fromEntries(
    (await gradesOf(w.sessionId)).map((g) => [g.criterion_key, g])
  );
}

/** A grade as the pod recorded it while a check counted the run's space. */
async function oldGrade(
  w: { sessionId: string; userId: string },
  check: Check,
  verdict: "pass" | "fail",
  minutesAgo: number
) {
  const { threshold, comparator, op } = check.check.params;
  await q(
    `insert into session_evaluations (id, session_id, user_id, workspace_id, criterion_key, criterion, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
     values (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, 1, $6, 'capability', 'measure.check', $7::jsonb, $8)`,
    [
      w.sessionId,
      w.userId,
      A,
      check.key,
      JSON.stringify({ statement: check.statement, check: check.check }),
      verdict,
      JSON.stringify({
        detail: "counted 0",
        result: { value: 0, threshold, comparator, op },
      }),
      new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    ]
  );
}

/** Every fact owed and not yet delivered, as the outbox does it. */
async function deliver(type = "track.update.completed"): Promise<string[]> {
  const { rows } = await q<{ id: string }>(
    `insert into events (id, timestamp, type, subject_type, subject_id, user_id, workspace_id, data)
     select o.id, date_trunc('milliseconds', o.created_at), o.type, o.payload->>'subjectType', o.payload->>'subjectId', o.user_id, o.workspace_id, o.payload->'data'
     from event_outbox o
     where o.type = $1 and not exists (select 1 from events e where e.id = o.id)
     returning id`,
    [type]
  );
  for (const { id } of rows) await handleReactions({ eventId: id });
  return rows.map((r) => r.id);
}

/** One hourly tick, and what it owed delivered. */
async function sweep() {
  const out = await recountGoalChecks();
  await deliver();
  return out;
}

beforeAll(async () => {
  registerReactionEffect(notifyReactionEffect);
  for (const n of GOALS_REACTION_NOTICES)
    registerReactionNotice(n.type, n.build);
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Wide', 'human')`,
    [OWNER, WIDE]
  );
  for (const [id, name, owner] of [
    [A, "Strategy", OWNER],
    [B, "Money", OWNER],
    [C, "Clients", WIDE],
  ] as const) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      name,
      owner,
    ]);
  }
  for (const [ws, user] of [
    [A, OWNER],
    [B, OWNER],
    [A, WIDE],
    [B, WIDE],
    [C, WIDE],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, user]
    );
  }
  await kind(INVOICE, "invoice", "workspace");
  await kind(CONTRACT, "contract", "pod");
  await kind(PAYER, "payer", "workspace");
  await q(`update profiles set profile_kind = 'role' where id = $1`, [PAYER]);
}, 180_000);

beforeEach(async () => {
  h.notices = [];
  h.readsFail = false;
  h.whileCounting = null;
  h.oweFails = false;
  h.sent = [];
  resetGoalRecheckForTests();
  resetGoalFirstCountForTests();
  // Each case's goals are its own: the recount reads every goal of the pod.
  await q(`delete from session_evaluations`);
  // Without its grades an earlier case's run would be counted for the first time.
  await q(`update focus_sessions set criteria = '[]'::jsonb`);
  // Nor does it hear what an earlier case owed and did not deliver.
  await q(`delete from event_outbox`);
});

describe("a goal somebody else reopens", () => {
  it("tells its person, once, by whom; a goal they reopen themselves tells nobody", async () => {
    const told = () => h.notices.filter((n) => n.type === "track.recounted");
    const reopen = async (by: string) => {
      const w = await work((t) => [noneOverdue(t), atLeastPaid(t, 1)], {
        status: "archived",
      });
      await q(
        `insert into track_participants (id, track_id, principal_kind, principal_id, role, decided_by) values (gen_random_uuid(), $1, 'person', $2, 'judge', $3)`,
        [w.trackId, WIDE, OWNER]
      );
      const res = await reopenTrack({
        trackId: w.trackId,
        actor: { userId: by },
      });
      if (res.status !== "started") throw new Error(`got ${res.status}`);
      expect(res.track.userId).toBe(OWNER);
      expect(await deliver("track.create.completed")).toHaveLength(1);
      return res.track.id;
    };
    const id = await reopen(WIDE);
    expect(told()).toEqual([
      expect.objectContaining({
        userId: OWNER,
        sourceId: id,
        data: expect.objectContaining({ headline: "reopened by Wide" }),
      }),
    ]);
    h.notices = [];
    await reopen(OWNER);
    expect(told()).toEqual([]);
  });
});

describe("a goal's check counts the project, whatever space the run is in", () => {
  it("at least N, and none left: the records of B count for a run in A", async () => {
    const w = await work((t) => [atLeastPaid(t, 2), noneOverdue(t)]);
    await record(w.projectId, B, "paid");
    await record(w.projectId, B, "paid");
    await record(w.projectId, B, "overdue");
    const g = await evaluate(w);
    expect(g.paid).toMatchObject({
      verdict: "pass",
      evidence: { result: { value: 2, scope: "project" } },
    });
    expect(g.overdue).toMatchObject({
      verdict: "fail",
      evidence: { result: { value: 1, scope: "project" } },
    });
  });

  it("another project's records in the same space do not count", async () => {
    const other = await work(() => []);
    const w = await work((t) => [atLeastPaid(t, 1), noneOverdue(t)]);
    await record(other.projectId, B, "paid");
    await record(other.projectId, B, "overdue");
    await record(w.projectId, B, "sent");
    const g = await evaluate(w);
    expect(g.paid!.verdict).toBe("fail");
    expect(g.overdue!.verdict).toBe("pass");
  });

  it("several spaces add up for a reader of all of them", async () => {
    const w = await work((t) => [atLeastPaid(t, 3), noneOverdue(t)], {
      userId: WIDE,
    });
    await record(w.projectId, B, "paid");
    await record(w.projectId, B, "paid");
    await record(w.projectId, C, "paid");
    const g = await evaluate(w);
    expect(g.paid).toMatchObject({
      verdict: "pass",
      evidence: { result: { value: 3 } },
    });
    expect(g.overdue!.verdict).toBe("pass");
  });

  it("a pod-wide kind, in no space at all, counts too", async () => {
    const w = await work((t) => [atLeastPaid(t, 1, "contract")]);
    await record(w.projectId, null, "paid", {
      profileId: CONTRACT,
      slug: "contract",
    });
    expect((await evaluate(w)).paid!.verdict).toBe("pass");
  });

  it("a check that names no goal still counts the run's space", async () => {
    const w = await work(() => [atLeastPaid(null, 1)]);
    await record(w.projectId, B, "paid");
    const g = (await evaluate(w)).paid!;
    expect(g.verdict).toBe("fail");
    expect(g.evidence.result!.scope).toBeUndefined();
  });

  it("the board of a goal shows what its check counts; an explicit project filter in a space stays both", async () => {
    const w = await work(() => []);
    await record(w.projectId, B, "paid");
    const board = async (lens: Record<string, string>) =>
      (
        await lifecycleRouter
          .createCaller({
            authenticated: true,
            userId: OWNER,
            workspaceId: null,
          } as never)
          .board({ profileSlug: "invoice", workspaceId: A, ...lens })
      ).total;
    expect(await board({ trackId: w.trackId })).toBe(1);
    expect(await board({ projectId: w.projectId })).toBe(0);
  });
});

describe("none left of nothing is not met", () => {
  const nothing =
    /Nothing to count yet: this goal's project holds no invoice\. File each one/;

  it("an empty project: not measured, and it says what to do; one record that is done: met; one open: not met", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    // Of the job, but filed in another project.
    const other = await work(() => []);
    await record(other.projectId, B, "overdue");
    const empty = (await evaluate(w)).overdue!;
    expect(empty.verdict).toBe("unmeasured");
    expect(empty.rationale).toMatch(nothing);

    const done = await work((t) => [noneOverdue(t)]);
    await record(done.projectId, B, "paid");
    expect((await evaluate(done)).overdue!.verdict).toBe("pass");

    const open = await work((t) => [noneOverdue(t)]);
    await record(open.projectId, B, "overdue");
    expect((await evaluate(open)).overdue!.verdict).toBe("fail");
  });

  it("filed later: the hour counts it, and nobody is told of a check that was never met", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await evaluate(w);
    await recheckGoalCounts();
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "unmeasured",
    ]);
    const id = await record(w.projectId, B, "overdue");
    await recheckGoalCounts();
    await q(`update entities set status = 'paid' where id = $1`, [id]);
    await recheckGoalCounts();
    await deliver();
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "unmeasured",
      "fail",
      "pass",
    ]);
    expect(h.notices).toEqual([]);
  });

  it("work finished long ago is something: one paid 60 days ago and nothing else, met", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    const id = await record(w.projectId, B, "paid");
    await q(
      `update entities set created_at = now() - interval '60 days', updated_at = now() - interval '60 days' where id = $1`,
      [id]
    );
    expect((await evaluate(w)).overdue!.verdict).toBe("pass");
  });

  it("a person's yes, then a new session on the empty project: the goal still reads met", async () => {
    const w = await work((t) => [noneOverdue(t)], { runStatus: "closed" });
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
      [
        w.trackId,
        JSON.stringify({
          decision: "accepted",
          by: OWNER,
          at: new Date(Date.now() - 30 * 60_000).toISOString(),
        }),
      ]
    );
    const next = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
       select $2, user_id, workspace_id, project_id, track_id, 'active', goal, criteria, expected_outputs, metadata, now(), now() from focus_sessions where id = $1`,
      [w.sessionId, next]
    );
    const again = await evaluate({ ...w, sessionId: next });
    expect(again.overdue!.verdict).toBe("unmeasured");
    const { rows } = await q(
      `select id, user_id as "userId", criteria, work_kind as "workKind" from project_tracks where id = $1`,
      [w.trackId]
    );
    const facts = await loadTrackGoalFacts(rows as never, OWNER);
    expect(facts.get(w.trackId)!.criteria[0]!.mark).toBe("met");
  });

  it("one that already reads as met stays met, and nobody is told", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    const id = await record(w.projectId, B, "paid");
    await evaluate(w);
    await q(`delete from relations where source_entity_id = $1`, [id]);
    await recheckGoalCounts();
    await deliver();
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "pass",
    ]);
    expect(h.notices).toEqual([]);
  });

  it("'at least one' of an empty project is still a plain no, and a check that names no goal is as it was", async () => {
    const w = await work((t) => [atLeastPaid(t, 1)]);
    const paid = (await evaluate(w)).paid!;
    expect(paid.verdict).toBe("fail");
    const { trackId: _goal, ...params } = noneOverdue("x").check.params.params;
    const free = await work(() => [
      measure("overdue", "No invoice is overdue", params, 0, "lte"),
    ]);
    expect((await evaluate(free)).overdue!.verdict).not.toBe("fail");
    expect((await evaluate(free)).overdue!.rationale ?? "").not.toMatch(
      nothing
    );
  });
});

describe("records of the goal's job that are not filed in its project", () => {
  const noneOpen = (trackId: string) =>
    measure(
      "open",
      "No invoice of this project is still open",
      { profileSlug: "invoice", trackId },
      0,
      "lte"
    ) as Check;
  const notFiled =
    /^The check could not run \(error\): Cannot be counted yet: not every invoice of this job is filed in this goal's project\. File what is missing/;

  /**
   * A goal in a project of its own, inside the project of the client; the
   * contract, its job, is filed above only. One of the job's invoices, paid, is
   * filed in the goal's project.
   */
  async function jobGoal(
    checksOf: (trackId: string) => unknown[],
    job: object | null = { kind: "contract", along: ["invoice"] },
    /** Where the job itself is: in no space, all may read it. */
    jobSpace: string | null = null
  ) {
    const above = await work(() => []);
    const w = await work(checksOf);
    const link = (from: string, type: string, toType: string, to: string) =>
      q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'project', $2, $3, $4, $5)`,
        [randomUUID(), from, toType, to, type]
      );
    const contract = () =>
      record(above.projectId, jobSpace, "sent", {
        profileId: CONTRACT,
        slug: "contract",
      });
    const contractId = await contract();
    await link(w.projectId, "serves", "project", above.projectId);
    await link(w.projectId, "targets", "entity", contractId);
    if (job)
      await q(`update project_tracks set metadata = $2::jsonb where id = $1`, [
        w.trackId,
        JSON.stringify({ job }),
      ]);
    const invoice = async (
      status: string,
      projectId: string,
      o: { of?: string; space?: string } = {}
    ) => {
      const id = await record(projectId, o.space ?? B, status);
      await q(
        `update entities set properties = jsonb_build_object('invoice-contract', $2::text) where id = $1`,
        [id, o.of ?? contractId]
      );
      return id;
    };
    const file = (id: string) =>
      q(
        `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
        [randomUUID(), OWNER, B, id, w.projectId]
      );
    await invoice("paid", w.projectId);
    return { ...w, above: above.projectId, contract, invoice, file };
  }
  const recheck = async () => {
    const out = await recheckGoalCounts();
    await deliver();
    return out;
  };
  const only = async (w: { sessionId: string; userId: string }) =>
    Object.values(await evaluate(w))[0]!;

  it("one open above: cannot be counted yet, and no number in the words; filed: not met; paid: met", async () => {
    const w = await jobGoal((t) => [noneOpen(t)]);
    const left = await w.invoice("sent", w.above);
    const grade = await only(w);
    expect(grade.verdict).toBe("unmeasured");
    expect(grade.rationale).toMatch(notFiled);
    expect(grade.rationale).not.toMatch(/\d/);
    await w.file(left);
    await recheck();
    await q(`update entities set status = 'paid' where id = $1`, [left]);
    await recheck();
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "unmeasured",
      "fail",
      "pass",
    ]);
  });

  it("in no doubt: a paid one outside, one of another job, one put in a sister project, a job of another kind", async () => {
    const w = await jobGoal((t) => [noneOpen(t)]);
    await w.invoice("paid", w.above);
    await w.invoice("sent", w.above, { of: await w.contract() });
    const sister = await work(() => []);
    await w.invoice("sent", sister.projectId);
    expect((await only(w)).verdict).toBe("pass");

    const client = await jobGoal((t) => [noneOpen(t)], {
      kind: "client",
      along: ["invoice"],
    });
    await client.invoice("sent", client.above);
    expect((await only(client)).verdict).toBe("pass");
  });

  it.each([
    ["five asked, two with the one outside: a plain no", 5, "fail"],
    ["two asked, and the one outside makes two", 2, "unmeasured"],
    ["one asked, and there: met whatever is missing", 1, "pass"],
  ] as const)("a total. %s", async (_name, n, verdict) => {
    const w = await jobGoal((t) => [atLeastPaid(t, n)]);
    await w.invoice("paid", w.above);
    expect((await only(w)).verdict).toBe(verdict);
  });

  it("a NUMBER of the job's records: one left outside refuses 'the total is at most'; 'at least' that holds stands", async () => {
    // The invoice kind declares a number field for this case.
    await q(
      `insert into property_defs (id, slug, value_type, constraints)
       select $1, 'amount', 'number', '{}'::jsonb
       where not exists (select 1 from property_defs where slug = 'amount')`,
      [randomUUID()]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id)
       select $1, id from property_defs where slug = 'amount'
       on conflict do nothing`,
      [INVOICE]
    );
    const spent = (trackId: string, n: number, comparator: string) => ({
      key: "spent",
      statement: `The job's invoices add up to ${comparator} ${n}`,
      check: {
        kind: "capability",
        capability: "measure.check",
        params: {
          op: "entities.aggregate",
          params: {
            profileSlug: "invoice",
            field: "amount",
            fn: "sum",
            trackId,
          },
          threshold: n,
          comparator,
        },
      },
    });
    const amounts = (projectId: string, amount: number) =>
      q(
        `update entities set properties = properties || jsonb_build_object('amount', $2::numeric)
         where id in (select source_entity_id from relations where target_entity_id = $1)`,
        [projectId, amount]
      );
    const atMost = await jobGoal((t) => [spent(t, 500, "lte")]);
    await amounts(atMost.projectId, 100);
    // CONTROL: nothing of the job outside, 100 is at most 500.
    expect((await only(atMost)).verdict).toBe("pass");
    await q(`delete from session_evaluations`);
    const left = await atMost.invoice("sent", atMost.above);
    await q(
      `update entities set properties = properties || '{"amount": 450}'::jsonb where id = $1`,
      [left]
    );
    const grade = await only(atMost);
    expect(grade.verdict).toBe("unmeasured");
    expect(grade.rationale).toMatch(notFiled);

    const atLeast = await jobGoal((t) => [spent(t, 50, "gte")]);
    await amounts(atLeast.projectId, 100);
    await atLeast.invoice("sent", atLeast.above);
    expect((await only(atLeast)).verdict).toBe("pass");
  });

  it("one the owner may not read: said without what it is, and only when it could change the answer", async () => {
    const w = await jobGoal((t) => [noneOpen(t)]);
    const theirs = await w.invoice("sent", w.above, { space: C });
    const grade = await only(w);
    expect(grade.verdict).toBe("unmeasured");
    expect(grade.rationale).toMatch(/Not all of it can be seen/);
    expect(grade.rationale).not.toMatch(/invoice|sent|\d/);
    await q(`update entities set status = 'paid' where id = $1`, [theirs]);
    await recheck();
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "unmeasured",
      "pass",
    ]);
  });

  it("a job the owner may not see: never met by none left, and nothing is said of it; what more records cannot undo stands", async () => {
    const job = { kind: "contract", along: ["invoice"] };
    const none = await jobGoal((t) => [noneOpen(t)], job, C);
    const grade = await only(none);
    expect(grade.verdict).toBe("unmeasured");
    expect(grade.rationale).toMatch(/Not all of it can be seen/);
    expect(grade.rationale).not.toMatch(/contract|invoice/);
    for (const [n, verdict] of [
      [1, "pass"],
      [5, "unmeasured"],
    ] as const) {
      const w = await jobGoal((t) => [atLeastPaid(t, n)], job, C);
      expect((await only(w)).verdict).toBe(verdict);
    }
    // A kind that does not go along with the job is in no doubt.
    const other = await jobGoal(
      (t) => [noneOpen(t)],
      { kind: "contract", along: ["payer"] },
      C
    );
    expect((await only(other)).verdict).toBe("pass");
  });

  it("a filing that waits for a yes, though the goal knows no job: said so; refused: counted", async () => {
    const w = await jobGoal((t) => [noneOpen(t)], null);
    const asked = await w.invoice("sent", w.above);
    const proposal = randomUUID();
    await q(
      `insert into proposals (id, created_by, target_type, target_id, proposal_type, status, data, workspace_id) values ($1, $2, 'project', $3, 'file_entities', 'pending', $4::jsonb, $5)`,
      [
        proposal,
        OWNER,
        w.projectId,
        JSON.stringify({
          data: { projectId: w.projectId, entityIds: [asked] },
        }),
        B,
      ]
    );
    const grade = await only(w);
    expect(grade.verdict).toBe("unmeasured");
    expect(grade.rationale).toMatch(
      /\(kind: invoice\) waits for a yes to its filing/
    );
    await q(`update proposals set status = 'rejected' where id = $1`, [
      proposal,
    ]);
    await recheck();
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "unmeasured",
      "pass",
    ]);
  });

  it("met, then one is added and not filed: it falls, told once; a person's yes stays", async () => {
    const w = await jobGoal((t) => [noneOpen(t)]);
    const kept = await jobGoal((t) => [noneOpen(t)]);
    for (const g of [w, kept]) expect((await only(g)).verdict).toBe("pass");
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
      [
        kept.trackId,
        JSON.stringify({
          decision: "accepted",
          by: OWNER,
          at: new Date().toISOString(),
        }),
      ]
    );
    for (const g of [w, kept]) await g.invoice("sent", g.above);
    for (const _ of [1, 2]) {
      await recheck();
      expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
        "pass",
        "unmeasured",
      ]);
      expect((await gradesOf(kept.sessionId)).map((g) => g.verdict)).toEqual([
        "pass",
      ]);
      expect(h.notices.map((n) => n.sourceId)).toEqual([w.trackId]);
    }
  });

  it("met long ago with no period: one more outside does not make it fall by time", async () => {
    const w = await jobGoal((t) => {
      const c = atLeastPaid(t, 1);
      const { windowDays: _asked, ...params } = c.check.params.params;
      return [
        { ...c, check: { ...c.check, params: { ...c.check.params, params } } },
      ];
    });
    expect((await only(w)).verdict).toBe("pass");
    const back = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString();
    await q(`update project_tracks set created_at = $2 where id = $1`, [
      w.trackId,
      back(60),
    ]);
    await q(
      `update entities set created_at = $2 where id in (select source_entity_id from relations where target_entity_id = $1)`,
      [w.projectId, back(41)]
    );
    await q(
      `update session_evaluations set created_at = $2 where session_id = $1`,
      [w.sessionId, back(40)]
    );
    await w.invoice("paid", w.above);
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(h.notices).toEqual([]);
  });
});

describe("records the reader may not read are not counted, and never read as none", () => {
  it("'none left' is not measured; 'at least' holds when met, and is not measured when short", async () => {
    const w = await work((t) => [
      noneOverdue(t),
      atLeastPaid(t, 1),
      { ...atLeastPaid(t, 3), key: "two" },
    ]);
    await record(w.projectId, B, "paid");
    await record(w.projectId, C, "paid");
    await record(w.projectId, C, "overdue");
    const g = await evaluate(w);
    expect(g.overdue!.verdict).toBe("unmeasured");
    expect(g.overdue!.rationale).toContain("may not read");
    expect(g.overdue!.evidence.result).toBeUndefined();
    expect(g.paid).toMatchObject({
      verdict: "pass",
      evidence: { result: { value: 1 } },
    });
    expect(g.two!.verdict).toBe("unmeasured");
  });
});

describe("goals graded while a check counted one space are counted again, once", () => {
  it("a wrong 'met' becomes not met: the old grade stays, the owner is told, the next tick does nothing", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    // A zone where it is another day than in UTC now, whatever the hour.
    const farZone =
      new Date().getUTCHours() < 12 ? "Etc/GMT+12" : "Pacific/Kiritimati";
    await q(`update users set timezone = $2 where id = $1`, [OWNER, farZone]);
    expect(await sweep()).toEqual({ recounted: 1, corrected: 1 });
    await q(`update users set timezone = null where id = $1`, [OWNER]);
    const grades = await gradesOf(w.sessionId);
    expect(grades.map((g) => g.verdict)).toEqual(["pass", "fail"]);
    const day = todayInTimeZone(farZone);
    const said = `Measured again on ${day} across the whole project: counted 1; the bar is at most 0. Before, in one space only: 0.`;
    expect(grades[1]!.rationale).toBe(said);
    const told = h.notices.filter((n) => n.type === "track.recounted");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ userId: OWNER, sourceId: w.trackId });
    expect((told[0]!.data as { lines: string }).lines).toBe(
      `“No invoice is overdue”: ${said}`
    );
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(await gradesOf(w.sessionId)).toHaveLength(2);
  });

  it("a check whose wrong fails were all spent passes now, and the card an older pod filed for it closes", async () => {
    const w = await work((t) => [atLeastPaid(t, 1)]);
    await record(w.projectId, B, "paid");
    await oldGrade(w, atLeastPaid(w.trackId, 1), "fail", 60);
    await oldGrade(w, atLeastPaid(w.trackId, 1), "fail", 30);
    // Spent: the agent cannot check it again, and no card is filed (472bad3b).
    await evaluateSession({ sessionId: w.sessionId, userId: OWNER });
    expect(await gradesOf(w.sessionId)).toHaveLength(2);
    const slots = async () =>
      (
        await q<{ expected_outputs: Array<{ retiredAt?: string }> }>(
          `select expected_outputs from focus_sessions where id = $1`,
          [w.sessionId]
        )
      ).rows[0]!.expected_outputs;
    expect(await slots()).toEqual([]);
    // Before that rule the pod filed one, and it is still on the session.
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        w.sessionId,
        JSON.stringify([
          {
            kind: CRITERION_SLOT_KIND,
            label: "Check: 1 invoices are paid",
            criterionKey: "paid",
            status: "pending",
            owner: "human",
            blockedReason: "decision",
            why: "Checked 2 times and still not passing.",
          },
        ]),
      ]
    );
    h.notices = [];
    expect(await sweep()).toEqual({ recounted: 1, corrected: 0 });
    expect((await gradesOf(w.sessionId)).at(-1)!.verdict).toBe("pass");
    expect((await slots())[0]!.retiredAt).toBeTruthy();
    expect(h.notices.filter((n) => n.type === "track.recounted")).toEqual([]);
  });

  it("a goal already reached is told once, with both numbers: not reopened, its grades untouched", async () => {
    const reached = { status: "completed", runStatus: "closed" };
    const w = await work((t) => [noneOverdue(t)], reached);
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    // CONTROL: one reached rightly is not told, and not counted every hour.
    const right = await work((t) => [noneOverdue(t)], reached);
    await oldGrade(right, noneOverdue(right.trackId), "pass", 60);
    expect(await sweep()).toEqual({ recounted: 2, corrected: 1 });
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "pass",
    ]);
    const { rows } = await q<{ status: string }>(
      `select status from project_tracks where id = $1`,
      [w.trackId]
    );
    expect(rows[0]!.status).toBe("completed");
    const told = h.notices.filter((n) => n.type === "track.recounted");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ userId: OWNER, sourceId: w.trackId });
    const data = told[0]!.data as { next: string; lines: string };
    expect(data.next).toContain("stays reached");
    expect(data.lines).toContain("counted 1;");
    expect(data.lines).toContain("Before, in one space only: 0.");
  });

  it.each([
    ["open", {}],
    ["reached", { status: "completed", runStatus: "closed" }],
  ] as const)(
    "a read that FAILS is no answer (%s goal): nothing recorded, nobody told, counted at the next tick",
    async (_name, state) => {
      const w = await work((t) => [noneOverdue(t)], state);
      await record(w.projectId, B, "overdue");
      await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
      h.readsFail = true;
      expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
      expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
        "pass",
      ]);
      expect(h.notices).toEqual([]);
      h.readsFail = false;
      expect(await sweep()).toEqual({ recounted: 1, corrected: 1 });
      expect(h.notices).toHaveLength(1);
    }
  );

  it("records out of the owner's reach ARE an answer: not measured, told, and not counted again", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, C, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    expect(await sweep()).toEqual({ recounted: 1, corrected: 1 });
    const last = (await gradesOf(w.sessionId)).at(-1)!;
    expect(last.verdict).toBe("unmeasured");
    expect(last.rationale).toContain("not measured");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
  });

  it("the mark and the notice are one write: when it fails, both wait for the next tick", async () => {
    const w = await work((t) => [noneOverdue(t)], {
      status: "completed",
      runStatus: "closed",
    });
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    const marked = async () =>
      (
        await q<{ metadata: { recounted?: unknown } }>(
          `select metadata from project_tracks where id = $1`,
          [w.trackId]
        )
      ).rows[0]!.metadata.recounted;
    h.oweFails = true;
    await sweep();
    expect(await marked()).toBeUndefined();
    expect(h.notices).toEqual([]);
    h.oweFails = false;
    await sweep();
    expect(await marked()).toBeDefined();
    expect(h.notices).toHaveLength(1);
    await sweep();
    expect(h.notices).toHaveLength(1);
  });

  it("the notice goes to the goal's owner seat, and says the goal's status as it is when sent", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    await q(
      `insert into track_participants (id, track_id, principal_kind, principal_id, role)
       values (gen_random_uuid(), $1, 'person', $2, 'owner')`,
      [w.trackId, WIDE]
    );
    await recountGoalChecks();
    // Closed between the count and the notice.
    await q(`update project_tracks set status = 'completed' where id = $1`, [
      w.trackId,
    ]);
    await deliver();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatchObject({ userId: WIDE });
    expect((h.notices[0]!.data as { next: string }).next).toContain(
      "stays reached"
    );
  });

  it("open goal: when the notice cannot be owed the grade stands, and the next tick tells", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    h.oweFails = true;
    expect(await sweep()).toEqual({ recounted: 1, corrected: 0 });
    expect(await verdictsOf(w)).toEqual(["pass", "fail"]);
    expect(h.notices).toEqual([]);
    h.oweFails = false;
    expect(await sweep()).toEqual({ recounted: 0, corrected: 1 });
    expect(h.notices).toHaveLength(1);
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(h.notices).toHaveLength(1);
  });

  it("a person's grade is left alone", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    await q(
      `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
       values (gen_random_uuid(), $1, $2, 'overdue', 2, 'pass', 'human', $2, '{}'::jsonb, now())`,
      [w.sessionId, OWNER]
    );
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(await gradesOf(w.sessionId)).toHaveLength(2);
  });
});

describe("the number is only for who may read everything it counted", () => {
  /** The goal's criteria as `userId` reads them on its page. */
  const seenBy = async (trackId: string, userId: string) => {
    const { rows } = await q(
      `select id, user_id as "userId", criteria, work_kind as "workKind" from project_tracks where id = $1`,
      [trackId]
    );
    const facts = (await loadTrackGoalFacts(rows as never, userId)).get(
      trackId
    )!;
    return Object.fromEntries(facts.criteria.map((c) => [c.key, c]));
  };
  const gradesFor = async (
    w: { sessionId: string; userId: string },
    criteria: Check[],
    userId: string
  ) => gradesForReader(await listSessionEvaluations(w), criteria, userId);

  it("the goal's own owner, who cannot read all of it, reads met or not met and no number", async () => {
    const w = await work((t) => [atLeastPaid(t, 3), noneOverdue(t)], {
      userId: WIDE,
      goalOwner: OWNER,
    });
    await record(w.projectId, B, "paid");
    await record(w.projectId, B, "paid");
    await record(w.projectId, C, "paid");
    await record(w.projectId, C, "overdue");
    // Counted with the rights of the run's owner.
    expect((await evaluate(w)).paid!.evidence.result!.value).toBe(3);

    const owner = await seenBy(w.trackId, OWNER);
    const wide = await seenBy(w.trackId, WIDE);
    expect(owner.paid!.mark).toBe("met");
    expect(owner.overdue!.mark).toBe(wide.overdue!.mark);
    expect(owner.paid).toMatchObject({
      currentValue: COUNT_WITHHELD,
      claim: { note: COUNT_WITHHELD, evidence: null },
    });
    expect(owner.overdue!.currentValue).toBe(COUNT_WITHHELD);
    // CONTROL: who reads every record loses nothing.
    expect(wide.paid!.currentValue).toContain("counted 3");
    expect(wide.paid!.claim!.evidence).toMatchObject({ result: { value: 3 } });
    expect(wide.overdue!.currentValue).toContain("counted 1");
  });

  it("a run's grades: the same rule, verdict kept, and only the kind out of reach", async () => {
    const checks = (t: string) => [
      atLeastPaid(t, 1),
      { ...atLeastPaid(t, 1, "contract"), key: "contracts" },
    ];
    const w = await work(checks, { userId: WIDE });
    await record(w.projectId, C, "paid");
    await record(w.projectId, B, "paid", {
      profileId: CONTRACT,
      slug: "contract",
    });
    await evaluate(w);
    const read = async (userId: string) =>
      Object.fromEntries(
        (await gradesFor(w, checks(w.trackId), userId)).map((g) => [
          g.criterionKey,
          g,
        ])
      );
    const owner = await read(OWNER);
    expect(owner.paid).toMatchObject({
      verdict: "pass",
      rationale: COUNT_WITHHELD,
      evidence: { detail: COUNT_WITHHELD },
    });
    expect(JSON.stringify(owner.paid!.evidence)).not.toContain("value");
    expect(owner.contracts!.rationale).toContain("counted 1");
    expect((await read(WIDE)).paid!.rationale).toContain("counted 1");
  });

  it("a hidden record outside what was counted hides nothing; without one status, any does", async () => {
    const checks = (t: string) => [
      atLeastPaid(t, 2),
      noneOverdue(t),
      {
        ...measure(
          "live",
          "Something is open",
          { profileSlug: "invoice", trackId: t },
          0,
          "gte"
        ),
      } as Check,
    ];
    const w = await work(checks, { userId: WIDE, goalOwner: OWNER });
    await record(w.projectId, B, "paid");
    await record(w.projectId, B, "paid");
    // A draft of somebody else, in a space OWNER does not read.
    await record(w.projectId, C, "sent");
    await evaluate(w);
    const owner = await seenBy(w.trackId, OWNER);
    expect(owner.paid!.currentValue).toContain("counted 2");
    expect(owner.paid!.claim!.evidence).toMatchObject({ result: { value: 2 } });
    expect(owner.overdue!.currentValue).toContain("counted 0");
    expect(owner.live!.currentValue).toBe(COUNT_WITHHELD);

    // OWNER's own run: a hidden draft does not leave them unmeasured.
    const own = await work(checks);
    await record(own.projectId, B, "paid");
    await record(own.projectId, B, "paid");
    await record(own.projectId, C, "sent");
    const g = await evaluate(own);
    expect([g.paid!.verdict, g.overdue!.verdict]).toEqual(["pass", "pass"]);
  });

  it("who counted it reads their own number, though a hidden one would count for others; a key with a grant does not", async () => {
    const w = await work((t) => [atLeastPaid(t, 1)]);
    await record(w.projectId, B, "paid");
    await record(w.projectId, C, "paid");
    await evaluate(w);
    const paid = async () => (await seenBy(w.trackId, OWNER)).paid!;
    expect((await paid()).currentValue).toContain("counted 1");
    const [grade] = await gradesFor(w, [atLeastPaid(w.trackId, 1)], OWNER);
    expect(grade!.rationale).toContain("counted 1");
    const [keyed] = await runWithGrant(
      grantOfScope({
        permissions: ["session.read"],
        workspaceIds: [A],
      } as never),
      () => gradesFor(w, [atLeastPaid(w.trackId, 1)], OWNER)
    );
    expect(keyed!.rationale).toBe(COUNT_WITHHELD);
  });

  it("an old grade whose check is not known any more is withheld", async () => {
    const w = await work((t) => [atLeastPaid(t, 1)], {
      userId: WIDE,
      goalOwner: OWNER,
    });
    await oldGrade(w, atLeastPaid(w.trackId, 1), "pass", 60);
    await q(
      `update session_evaluations set criterion = null, rationale = 'counted 9' where session_id = $1`,
      [w.sessionId]
    );
    const changed = {
      key: "paid",
      statement: "They are paid",
      check: { kind: "human" },
    } as never;
    const [grade] = await gradesFor(w, [changed], OWNER);
    expect(grade!.rationale).toBe(COUNT_WITHHELD);
    // Another count today, of a kind OWNER reads in full: not what it counted.
    await record(w.projectId, C, "paid");
    const [other] = await gradesFor(
      w,
      [atLeastPaid(w.trackId, 1, "contract")],
      OWNER
    );
    expect(other!.rationale).toBe(COUNT_WITHHELD);
    // CONTROL: whose run it is still reads it.
    const [own] = await gradesFor(
      w,
      [atLeastPaid(w.trackId, 1, "contract")],
      WIDE
    );
    expect(own!.rationale).toBe("counted 9");
    const [report] = withoutCountedNumbers(await listSessionEvaluations(w), [
      changed,
    ]);
    expect(report!.rationale).toBe(COUNT_ON_GOAL);
  });

  it("a goal marked by the first version is told its statement, without the number", () => {
    expect(
      readRecounted({
        recounted: {
          at: "2026-12-25T00:00:00.000Z",
          reached: true,
          lines: [
            {
              text: "“No invoice is overdue”: Measured again: counted 2.",
              kept: false,
            },
            {
              text: "You accepted “2 are paid”. Counted again: 1, not 2.",
              kept: true,
            },
          ],
        },
      })!.lines
    ).toEqual([
      {
        statement: "No invoice is overdue",
        counted: "It does not pass.",
        profileSlug: "",
      },
      {
        statement: "2 are paid",
        counted: "It does not pass.",
        profileSlug: "",
        keptBy: "",
      },
    ]);
  });

  it("a stored report never holds the number", () => {
    const rows = [
      { criterionKey: "paid", evaluatorKind: "capability", rationale: "3" },
      { criterionKey: "other", evaluatorKind: "judge", rationale: "Good." },
    ];
    expect(
      withoutCountedNumbers(rows, [atLeastPaid(randomUUID(), 1)]).map(
        (r) => r.rationale
      )
    ).toEqual([COUNT_ON_GOAL, "Good."]);
  });

  it("the recount's notice follows it", async () => {
    const w = await work((t) => [noneOverdue(t)], {
      userId: WIDE,
      goalOwner: OWNER,
    });
    await record(w.projectId, C, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    await sweep();
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatchObject({ userId: OWNER });
    const { lines } = h.notices[0]!.data as { lines: string };
    expect(lines).toBe(
      `“No invoice is overdue”: It does not pass. ${COUNT_WITHHELD}`
    );
  });

  it("a role is read by its facet: one stamped in a space out of reach is unread", async () => {
    const check = (t: string) => atLeastPaid(t, 1, "payer");
    const w = await work((t) => [check(t)], { userId: WIDE });
    await record(w.projectId, B, "sent");
    await q(
      `insert into entity_facets (id, entity_id, profile_id, workspace_id, status, properties, created_at, updated_at)
       select gen_random_uuid(), r.source_entity_id, $1, $2, 'paid', '{}'::jsonb, now(), now()
       from relations r where r.target_entity_id = $3`,
      [PAYER, C, w.projectId]
    );
    await evaluate(w);
    const [owner] = await gradesFor(w, [check(w.trackId)], OWNER);
    const [wide] = await gradesFor(w, [check(w.trackId)], WIDE);
    expect(wide!.rationale).toContain("counted 1");
    expect(owner!.rationale).toBe(COUNT_WITHHELD);
  });
});

describe("the recount runs by itself, and is not held up", () => {
  it("the list the pod registers at start holds the goal's notice", () => {
    expect(REACTION_AREA_NOTICES.map((n) => n.type)).toContain(
      "track.recounted"
    );
  });

  it("the hourly sweep of the goals counts them again", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    expect((await sweepGoalLoops()).failed).toBe(0);
    expect((await gradesOf(w.sessionId)).map((g) => g.verdict)).toEqual([
      "pass",
      "fail",
    ]);
  });

  it("a check whose stored settings can no longer be read is answered once, never due for good", async () => {
    const broken = (t: string) => {
      const c = noneOverdue(t);
      return {
        ...c,
        check: {
          ...c.check,
          params: {
            ...c.check.params,
            params: { ...c.check.params.params, gone: "x" },
          },
        },
      };
    };
    const w = await work((t) => [broken(t)]);
    await oldGrade(w, broken(w.trackId), "pass", 60);
    expect(await sweep()).toEqual({ recounted: 1, corrected: 1 });
    const last = (await gradesOf(w.sessionId)).at(-1)!;
    expect(last.verdict).toBe("unmeasured");
    expect(last.rationale).toContain("settings cannot be read");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
  });
});

describe("an open goal's counts are measured again, and only a change is written", () => {
  /** One hourly tick of the re-check, and what it owed delivered. */
  async function recheck(limit?: number) {
    const out = await recheckGoalCounts(limit);
    await deliver();
    return out;
  }
  const verdicts = async (w: { sessionId: string }) =>
    (await gradesOf(w.sessionId)).map((g) => g.verdict);

  it("met, then overdue: back to not met though a person accepted it; told once; paid: met again, not told", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    const invoice = await record(w.projectId, B, "sent");
    await evaluate(w);
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
      [
        w.trackId,
        JSON.stringify({
          decision: "accepted",
          by: OWNER,
          at: new Date().toISOString(),
        }),
      ]
    );
    const mark = () => markOf(w);
    expect(await mark()).toBe("met");
    // Nothing changed: nothing written, nobody told.
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass"]);

    await q(`update entities set status = 'overdue' where id = $1`, [invoice]);
    expect(await recheck()).toEqual({ checked: 1, changed: 1, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass", "fail"]);
    expect(await mark()).not.toBe("met");
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatchObject({
      type: "track.recounted",
      userId: OWNER,
      sourceId: w.trackId,
      data: {
        headline: "a check is no longer met",
        lines: "“No invoice is overdue”: now 1; the bar is at most 0.",
      },
    });
    // One more is overdue: the same answer, no second word.
    const other = await record(w.projectId, B, "overdue");
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(h.notices).toHaveLength(1);

    await q(`update entities set status = 'paid' where id in ($1, $2)`, [
      invoice,
      other,
    ]);
    expect(await recheck()).toEqual({ checked: 1, changed: 1, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass", "fail", "pass"]);
    expect(h.notices).toHaveLength(1);
  });

  /** How the goal reads the check. */
  async function markOf(w: { trackId: string }) {
    const { rows } = await q(
      `select id, user_id as "userId", criteria, work_kind as "workKind" from project_tracks where id = $1`,
      [w.trackId]
    );
    const facts = await loadTrackGoalFacts(rows as never, OWNER);
    return facts.get(w.trackId)!.criteria[0]!.mark;
  }
  const decided = (w: { trackId: string }, decision: string) =>
    q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
      [
        w.trackId,
        JSON.stringify({ decision, by: OWNER, at: new Date().toISOString() }),
      ]
    );

  it("accepted, and it cannot be counted any more: the yes stands, nobody told", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "sent");
    await evaluate(w);
    await decided(w, "accepted");
    await record(w.projectId, C, "overdue");
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass"]);
    expect(h.notices).toEqual([]);
  });

  it("accepted on their own word, when it could not be counted: a count below the bar later takes nothing back", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, C, "overdue");
    await evaluate(w);
    expect(await verdicts(w)).toEqual(["unmeasured"]);
    await decided(w, "accepted");
    // Now it can be counted, and one is overdue.
    await q(`delete from relations where target_entity_id = $1`, [w.projectId]);
    await record(w.projectId, B, "overdue");
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["unmeasured"]);
    expect(await markOf(w)).toBe("met");
    expect(h.notices).toEqual([]);
  });

  it("accepted against the count, which then passes once and falls: the yes stands, nobody told", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    const invoice = await record(w.projectId, B, "overdue");
    await evaluate(w);
    await decided(w, "accepted");
    const move = (status: string) =>
      q(`update entities set status = $2 where id = $1`, [invoice, status]);
    await move("paid");
    expect((await recheck()).changed).toBe(1);
    await move("overdue");
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["fail", "pass"]);
    expect(await markOf(w)).toBe("met");
    expect(h.notices).toEqual([]);
  });

  it("a goal reached while its check is counted: no grade, nobody told", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "sent");
    await evaluate(w);
    await record(w.projectId, B, "overdue");
    h.whileCounting = () =>
      q(`update project_tracks set status = 'completed' where id = $1`, [
        w.trackId,
      ]);
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass"]);
    expect(h.notices).toEqual([]);
  });

  it.each(["changes_asked", "rejected"])(
    "%s: never met by the count alone",
    async (decision) => {
      const w = await work((t) => [noneOverdue(t)]);
      const invoice = await record(w.projectId, B, "overdue");
      await evaluate(w);
      await decided(w, decision);
      await q(`update entities set status = 'paid' where id = $1`, [invoice]);
      expect(await recheck()).toEqual({ checked: 0, changed: 0, failed: 0 });
      expect(await verdicts(w)).toEqual(["fail"]);
    }
  );

  it("one goal, a check that turned and one that was counted wrongly: one notice says both", async () => {
    const w = await work((t) => [noneOverdue(t), atLeastPaid(t, 1)]);
    await record(w.projectId, B, "sent");
    await evaluateSession({
      sessionId: w.sessionId,
      userId: OWNER,
      criterionKeys: ["overdue"],
    });
    await oldGrade(w, atLeastPaid(w.trackId, 1), "pass", 60);
    await record(w.projectId, B, "overdue");
    expect((await sweepGoalLoops()).failed).toBe(0);
    await deliver();
    expect(h.notices).toHaveLength(1);
    const data = h.notices[0]!.data as { lines: string; headline: string };
    expect(data.lines).toContain("“No invoice is overdue”: now 1;");
    expect(data.lines).toContain("“1 invoices are paid”: Measured again");
    expect(data.headline).toBe("a check was wrongly counted as met");
  });

  it("a read that fails leaves the grade and says so: never a 0", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "overdue");
    await evaluate(w);
    h.readsFail = true;
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 1 });
    expect(await verdicts(w)).toEqual(["fail"]);
    expect(h.notices).toEqual([]);
  });

  it("no date in it, every try spent, its runs closed: counted all the same, and met once the money is in", async () => {
    const paid = (t: string) => atLeastPaid(t, 1);
    const w = await work((t) => [paid(t)]);
    const second = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
       select $2::uuid, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, now(), now() from focus_sessions where id = $1::uuid`,
      [w.sessionId, second]
    );
    const invoice = await record(w.projectId, B, "sent");
    // Both runs count before the owner approved the move to "paid".
    for (const sessionId of [w.sessionId, second]) {
      for (const _ of [1, 2, 3])
        await evaluateSession({ sessionId, userId: OWNER });
      expect(await verdicts({ sessionId })).toEqual(["fail", "fail"]);
    }
    await q(`update focus_sessions set status = 'closed' where track_id = $1`, [
      w.trackId,
    ]);
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });

    await q(`update entities set status = 'paid' where id = $1`, [invoice]);
    expect(await recheck()).toEqual({ checked: 1, changed: 1, failed: 0 });
    const { rows } = await q(
      `select id, user_id as "userId", criteria, work_kind as "workKind" from project_tracks where id = $1`,
      [w.trackId]
    );
    const facts = await loadTrackGoalFacts(rows as never, OWNER);
    expect(facts.get(w.trackId)!.criteria[0]!.mark).toBe("met");
    // The grade is all it writes: no run is opened again, nobody is told.
    const runs = await q<{ status: string }>(
      `select status from focus_sessions where track_id = $1`,
      [w.trackId]
    );
    expect(runs.rows.map((r) => r.status)).toEqual(["closed", "closed"]);
    expect(h.notices.filter((n) => n.type === "track.recounted")).toEqual([]);
    expect(await recheck()).toEqual({ checked: 1, changed: 0, failed: 0 });
  });

  describe("a person approves what a run of the goal proposed", () => {
    beforeAll(() => {
      for (const e of REACTION_AREA_EFFECTS)
        if (e.key === "count_goal") registerReactionEffect(e);
    });

    /**
     * A person approves, through the one door of a proposal's status: it owes
     * the fact. Delivered twice; the jobs it queued.
     */
    async function approve(sessionId: string | null) {
      const proposal = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, session_id)
         values ($1, $2, 'entity', $3, 'update', '{}'::jsonb, 'pending', $4)`,
        [proposal, B, randomUUID(), sessionId]
      );
      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        where: eq(proposals.id, proposal),
        set: { reviewedBy: OWNER },
      });
      const before = h.sent.length;
      const facts = await deliver("proposal.approved.completed");
      expect(facts).toHaveLength(1);
      await handleReactions({ eventId: facts[0]! });
      return h.sent.slice(before).filter((s) => s.queue === GOAL_COUNT_QUEUE);
    }
    /**
     * What the job does with its goal. When it runs, and which of several does,
     * is the worker's own (`goal-count-worker.pglite.test.ts`, @synap/jobs).
     */
    async function runJob(job: { data: unknown }) {
      const out = await recheckGoal((job.data as { trackId: string }).trackId);
      await deliver();
      return out;
    }

    it("the goal is counted shortly after: met though the run spent its tries and closed, no try spent, nobody told", async () => {
      const w = await work((t) => [atLeastPaid(t, 1)]);
      const other = await work((t) => [atLeastPaid(t, 1)]);
      const invoice = await record(w.projectId, B, "sent");
      const theirs = await record(other.projectId, B, "sent");
      for (const _ of [1, 2, 3]) await evaluateSession(w);
      await evaluateSession(other);
      expect(await verdicts(w)).toEqual(["fail", "fail"]);
      await q(`update focus_sessions set status = 'closed' where id = $1`, [
        w.sessionId,
      ]);

      const jobs = await approve(w.sessionId);
      expect(jobs[0]).toMatchObject({
        data: { trackId: w.trackId },
        options: { startAfter: GOAL_COUNT_DELAY_SECONDS },
      });
      // A second delivery is the same job.
      expect(new Set(jobs.map((j) => j.options.id)).size).toBe(1);

      // The approved move is applied before the job runs; another goal's too,
      // which this approval is not about.
      await q(`update entities set status = 'paid' where id in ($1, $2)`, [
        invoice,
        theirs,
      ]);
      await runJob(jobs[0]!);
      expect(await verdicts(w)).toEqual(["fail", "fail", "pass"]);
      expect(await markOf(w)).toBe("met");
      expect(await verdicts(other)).toEqual(["fail"]);
      expect(h.notices).toEqual([]);
    });

    it("approvals in a row are a job each: the last one sees them all", async () => {
      const w = await work((t) => [atLeastPaid(t, 1)]);
      await evaluateSession(w);
      const [first] = await approve(w.sessionId);
      const [last] = await approve(w.sessionId);
      expect(first!.data).toEqual(last!.data);
      expect(first!.options.id).not.toBe(last!.options.id);
    });

    it("a count that cannot be read is said to have failed, and writes nothing", async () => {
      const w = await work((t) => [atLeastPaid(t, 1)]);
      await record(w.projectId, B, "sent");
      await evaluateSession(w);
      const [job] = await approve(w.sessionId);
      h.readsFail = true;
      expect(await runJob(job!)).toMatchObject({ changed: 0, failed: 1 });
      expect(await verdicts(w)).toEqual(["fail"]);
    });

    it("nothing for no session, a goal that is over, or one that counts nothing", async () => {
      const over = await work((t) => [atLeastPaid(t, 1)], {
        status: "completed",
      });
      const judged = await work(() => [
        { key: "tone", statement: "It reads well", check: { kind: "judge" } },
      ]);
      const noGoal = await work((t) => [atLeastPaid(t, 1)]);
      await q(`update focus_sessions set track_id = null where id = $1`, [
        noGoal.sessionId,
      ]);
      for (const sessionId of [
        null,
        over.sessionId,
        judged.sessionId,
        noGoal.sessionId,
      ])
        expect(await approve(sessionId)).toEqual([]);
      // The same approval in a goal that is open and counts does queue one.
      const open = await work((t) => [atLeastPaid(t, 1)]);
      expect((await approve(open.sessionId)).length).toBeGreaterThan(0);
    });
  });

  it("counted by an approval while the hourly round counts it: one new grade and one notice, both ways", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    const invoice = await record(w.projectId, B, "sent");
    await evaluate(w);
    const both = () => {
      h.whileCounting = () => recheckGoal(w.trackId);
      return recheck();
    };
    await q(`update entities set status = 'overdue' where id = $1`, [invoice]);
    expect(await both()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass", "fail"]);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatchObject({
      data: { lines: "“No invoice is overdue”: now 1; the bar is at most 0." },
    });
    await q(`update entities set status = 'paid' where id = $1`, [invoice]);
    expect(await both()).toEqual({ checked: 1, changed: 0, failed: 0 });
    expect(await verdicts(w)).toEqual(["pass", "fail", "pass"]);
    expect(h.notices).toHaveLength(1);
  });

  it("a newer count on a run whose check names no goal does not hold the next ones back", async () => {
    const w = await work((t) => [atLeastPaid(t, 1)]);
    const invoice = await record(w.projectId, B, "sent");
    await evaluate(w);
    const plain = atLeastPaid(null, 1);
    const run = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'active', 'work', $6::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
      [run, OWNER, A, w.projectId, w.trackId, JSON.stringify([plain])]
    );
    await oldGrade({ sessionId: run, userId: OWNER }, plain, "fail", 0);
    await q(`update entities set status = 'paid' where id = $1`, [invoice]);
    expect(await recheck()).toEqual({ checked: 1, changed: 1, failed: 0 });
    expect(await verdicts(w)).toEqual(["fail", "pass"]);
  });

  it("a capped tick goes on where the last one stopped", async () => {
    const goals = [
      await work((t) => [noneOverdue(t)]),
      await work((t) => [noneOverdue(t)]),
    ];
    for (const w of goals) {
      await record(w.projectId, B, "sent");
      await evaluate(w);
      await record(w.projectId, B, "overdue");
    }
    expect((await recheck(1)).changed).toBe(1);
    expect((await recheck(1)).changed).toBe(1);
    for (const w of goals) expect(await verdicts(w)).toEqual(["pass", "fail"]);
  });

  it("left alone: a goal that ended, a check a person graded, one the goal asks otherwise today", async () => {
    const ended = await work((t) => [noneOverdue(t)]);
    const graded = await work((t) => [noneOverdue(t)]);
    const changed = await work((t) => [noneOverdue(t)]);
    for (const w of [ended, graded, changed]) {
      await record(w.projectId, B, "sent");
      await evaluate(w);
      await record(w.projectId, B, "overdue");
    }
    await q(`update project_tracks set status = 'completed' where id = $1`, [
      ended.trackId,
    ]);
    await q(
      `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
       values (gen_random_uuid(), $1, $2, 'overdue', 2, 'pass', 'human', $2, '{}'::jsonb, now())`,
      [graded.sessionId, OWNER]
    );
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,statement}', '"Nothing is late"') where id = $1`,
      [changed.trackId]
    );
    expect(await recheck()).toEqual({ checked: 0, changed: 0, failed: 0 });
  });

  it("the hourly sweep of the goals does it", async () => {
    const w = await work((t) => [noneOverdue(t)]);
    await record(w.projectId, B, "sent");
    await evaluate(w);
    await record(w.projectId, B, "overdue");
    expect((await sweepGoalLoops()).failed).toBe(0);
    expect(await verdicts(w)).toEqual(["pass", "fail"]);
  });
});

const verdictsOf = async (w: { sessionId: string }) =>
  (await gradesOf(w.sessionId)).map((g) => g.verdict);

describe("a check a run carries and nobody graded is counted by the pod", () => {
  const paid = (t: string) => atLeastPaid(t, 1);
  const hour = async () => {
    expect((await sweepGoalLoops()).failed).toBe(0);
    await deliver();
  };
  async function markOf(w: { trackId: string }) {
    const { rows } = await q(
      `select id, user_id as "userId", criteria, work_kind as "workKind" from project_tracks where id = $1`,
      [w.trackId]
    );
    const facts = await loadTrackGoalFacts(rows as never, OWNER);
    return facts.get(w.trackId)!.criteria[0]!.mark;
  }
  const statusOf = async (w: { sessionId: string }) =>
    (
      await q<{ status: string }>(
        `select status from focus_sessions where id = $1`,
        [w.sessionId]
      )
    ).rows[0]!.status;

  it.each(["paused", "stale", "closed", "cancelled"])(
    "a %s run that never graded it: nothing while the count finds nothing; met within the hour once it is done",
    async (runStatus) => {
      const w = await work((t) => [paid(t)], { runStatus });
      const invoice = await record(w.projectId, B, "sent");
      const before = await markOf(w);
      await hour();
      await hour();
      expect(await verdictsOf(w)).toEqual([]);
      expect(await markOf(w)).toBe(before);
      expect(h.notices).toEqual([]);

      // The owner's yes, on the record itself.
      await q(`update entities set status = 'paid' where id = $1`, [invoice]);
      await hour();
      expect(await verdictsOf(w)).toEqual(["pass"]);
      expect(await markOf(w)).toBe("met");
      expect(await statusOf(w)).toBe(runStatus);
      await hour();
      expect(await verdictsOf(w)).toEqual(["pass"]);
      expect(h.notices.filter((n) => n.type === "track.recounted")).toEqual([]);
    }
  );

  describe("only what was finished since the goal began", () => {
    const two = (t: string, days?: number) => {
      const c = atLeastPaid(t, 2);
      const { windowDays: _asked, ...params } = c.check.params.params;
      return {
        ...c,
        check: {
          ...c.check,
          params: {
            ...c.check.params,
            params: days ? { ...params, windowDays: days } : params,
          },
        },
      } as Check;
    };
    const ago = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString();
    /** A goal begun 50 days ago, its run closed without a grade. */
    async function goal(days?: number) {
      const w = await work((t) => [two(t, days)], { runStatus: "closed" });
      await q(`update project_tracks set created_at = $2 where id = $1`, [
        w.trackId,
        ago(50),
      ]);
      return w;
    }
    /** Paid, by its logged move; the thing itself is older and edited today. */
    async function paidOn(w: { projectId: string }, days: number) {
      const id = await record(w.projectId, B, "paid");
      await q(`update entities set created_at = $2 where id = $1`, [
        id,
        ago(300),
      ]);
      await movedOn(id, days);
      return id;
    }
    const movedOn = (id: string, days: number) =>
      q(
        `insert into subject_entered_status (subject_type, subject_id, role_key, to_status, event_id, entered_at, move_event_id, move_occurred_at, move_recorded_at)
         values ('entity', $1, '', '', $2, $3, $2, $3, $3)
         on conflict (subject_type, subject_id, role_key, to_status) do update set move_event_id = excluded.move_event_id, move_occurred_at = excluded.move_occurred_at, move_recorded_at = excluded.move_recorded_at`,
        [id, randomUUID(), ago(days)]
      );

    it("two paid by hand since, one of them 40 days ago: met, and it stays so; one moved back: it falls, told once", async () => {
      const w = await goal();
      const first = await paidOn(w, 40);
      await paidOn(w, 1);
      // From before the goal: it never fills an empty place.
      await paidOn(w, 60);
      const told = () => h.notices.filter((n) => n.type === "track.recounted");
      for (const _ of [1, 2, 3]) {
        await hour();
        expect(await verdictsOf(w)).toEqual(["pass"]);
        expect(told()).toEqual([]);
      }
      await q(`update entities set status = 'sent' where id = $1`, [first]);
      for (const _ of [1, 2]) {
        await hour();
        expect(await verdictsOf(w)).toEqual(["pass", "fail"]);
        expect(told()).toHaveLength(1);
      }
    });

    it("two before it, or one before and one after: nothing", async () => {
      const before = await goal(365);
      await paidOn(before, 60);
      await paidOn(before, 51);
      const both = await goal(365);
      await paidOn(both, 51);
      await paidOn(both, 49);
      await hour();
      expect(await verdictsOf(before)).toEqual([]);
      expect(await verdictsOf(both)).toEqual([]);
    });

    it("paid before it, reopened and paid again since: counts by its last move", async () => {
      const w = await goal(365);
      await paidOn(w, 10);
      const again = await paidOn(w, 60);
      await hour();
      expect(await verdictsOf(w)).toEqual([]);
      await movedOn(again, 2);
      await hour();
      expect(await verdictsOf(w)).toEqual(["pass"]);
    });

    it("a check that names its own window stays inside it too", async () => {
      const w = await goal(7);
      await paidOn(w, 20);
      await paidOn(w, 1);
      await hour();
      expect(await verdictsOf(w)).toEqual([]);
    });
  });

  /** A later run of the goal, closed, carrying `checks` as its criteria. */
  async function laterRun(
    w: { trackId: string; projectId: string },
    checks: unknown[]
  ) {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'closed', 'work', $6::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
      [id, OWNER, A, w.projectId, w.trackId, JSON.stringify(checks)]
    );
    return { sessionId: id };
  }

  it("a goal's bar raised after a grade: a new run that closes ungraded is counted against the new bar; against the same bar it is not", async () => {
    const raised = await work((t) => [atLeastPaid(t, 1)], {
      runStatus: "closed",
    });
    const same = await work((t) => [atLeastPaid(t, 1)], {
      runStatus: "closed",
    });
    await oldGrade(raised, atLeastPaid(raised.trackId, 1), "pass", 60);
    await oldGrade(same, atLeastPaid(same.trackId, 1), "pass", 60);
    await record(raised.projectId, B, "paid");
    await record(raised.projectId, B, "paid");
    await record(same.projectId, B, "paid");
    await record(same.projectId, B, "paid");
    const bar = atLeastPaid(raised.trackId, 2);
    await q(`update project_tracks set criteria = $2::jsonb where id = $1`, [
      raised.trackId,
      JSON.stringify([bar]),
    ]);
    const next = await laterRun(raised, [bar]);
    const again = await laterRun(same, [atLeastPaid(same.trackId, 1)]);
    await hour();
    expect(await verdictsOf(next)).toEqual(["pass"]);
    expect(await verdictsOf(again)).toEqual([]);
  });

  it("an approval's count makes the first count of a run that closed ungraded", async () => {
    const w = await work((t) => [paid(t)], { runStatus: "closed" });
    await record(w.projectId, B, "paid");
    const out = await recheckGoal(w.trackId);
    expect(out.failed).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass"]);
    await recheckGoal(w.trackId);
    expect(await verdictsOf(w)).toEqual(["pass"]);
  });

  it("it spends no try, and from then on the re-check has it", async () => {
    const w = await work((t) => [paid(t)], { runStatus: "paused" });
    const invoice = await record(w.projectId, B, "paid");
    await hour();
    const { rows } = await q(
      `select evaluator_kind as "evaluatorKind", verdict, evidence from session_evaluations where session_id = $1`,
      [w.sessionId]
    );
    expect(criterionAttempts(rows as never).attempts).toBe(0);
    await q(`update entities set status = 'sent' where id = $1`, [invoice]);
    await hour();
    expect(await verdictsOf(w)).toEqual(["pass", "fail"]);
    expect(h.notices.filter((n) => n.type === "track.recounted")).toHaveLength(
      1
    );
  });

  it("a judge's or a person's check is never touched", async () => {
    const w = await work(() => [
      { key: "judged", statement: "It reads well", check: { kind: "judge" } },
      {
        key: "asked",
        statement: "The owner likes it",
        check: { kind: "human" },
      },
    ]);
    await record(w.projectId, B, "paid");
    await hour();
    expect(await verdictsOf(w)).toEqual([]);
  });

  it("an active run grades itself: left alone, also beside an older paused one, until it stops", async () => {
    const w = await work((t) => [paid(t)]);
    await record(w.projectId, B, "paid");
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
       select gen_random_uuid(), user_id, workspace_id, project_id, track_id, 'paused', goal, criteria, expected_outputs, metadata, now() - interval '1 day', now() from focus_sessions where id = $1::uuid`,
      [w.sessionId]
    );
    const grades = async () =>
      (
        await q<{ session_id: string }>(
          `select e.session_id from session_evaluations e join focus_sessions s on s.id = e.session_id where s.track_id = $1`,
          [w.trackId]
        )
      ).rows.map((r) => r.session_id);
    await hour();
    expect(await grades()).toEqual([]);
    await q(`update focus_sessions set status = 'stale' where id = $1`, [
      w.sessionId,
    ]);
    await hour();
    expect(await grades()).toEqual([w.sessionId]);
  });

  it("a check that nothing at all would pass is left to the run", async () => {
    const zero = (t: string, comparator: string) => {
      const c = noneOverdue(t);
      return {
        ...c,
        key: `zero-${comparator}`,
        check: { ...c.check, params: { ...c.check.params, comparator } },
      } as Check;
    };
    const w = await work(
      (t) => [
        noneOverdue(t),
        zero(t, "eq"),
        zero(t, "gte"),
        { ...paid(t), key: "paid" },
      ],
      { runStatus: "paused" }
    );
    await hour();
    expect(await verdictsOf(w)).toEqual([]);
    await record(w.projectId, B, "paid");
    await hour();
    expect((await gradesOf(w.sessionId)).map((g) => g.criterion_key)).toEqual([
      "paid",
    ]);
  });

  it("left alone: graded by anybody on another run, decided on the goal, a planned run, a goal that ended, one asked otherwise today", async () => {
    const all: Array<{ sessionId: string }> = [];
    const goal = async (o: Parameters<typeof work>[1] = {}) => {
      const w = await work((t) => [paid(t)], { runStatus: "paused", ...o });
      await record(w.projectId, B, "paid");
      all.push(w);
      return w;
    };
    const graded = await goal();
    const other = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
       select $2::uuid, user_id, workspace_id, project_id, track_id, 'closed', goal, criteria, expected_outputs, metadata, now() - interval '1 day', now() from focus_sessions where id = $1::uuid`,
      [graded.sessionId, other]
    );
    await q(
      `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
       values (gen_random_uuid(), $1, $2, 'paid', 1, 'fail', 'human', $2, '{}'::jsonb, now())`,
      [other, OWNER]
    );
    const decided = await goal();
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
      [
        decided.trackId,
        JSON.stringify({
          decision: "changes_asked",
          by: OWNER,
          at: new Date().toISOString(),
        }),
      ]
    );
    await goal({ runStatus: "forming" });
    await goal({ status: "completed" });
    const changed = await goal();
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,statement}', '"Somebody paid"') where id = $1`,
      [changed.trackId]
    );
    await hour();
    for (const w of all) expect(await verdictsOf(w)).toEqual([]);
  });

  it("graded by the run while the pod counts: one grade, the run's", async () => {
    const w = await work((t) => [paid(t)], { runStatus: "paused" });
    await record(w.projectId, B, "paid");
    h.whileCounting = () =>
      q(
        `insert into session_evaluations (id, session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
         values (gen_random_uuid(), $1, $2, 'paid', 1, 'pass', 'capability', 'measure.check', $3::jsonb, now())`,
        [
          w.sessionId,
          OWNER,
          JSON.stringify({ result: { value: 1, scope: "project" } }),
        ]
      );
    expect(await countUngradedChecks()).toEqual({
      checked: 1,
      met: 0,
      failed: 0,
    });
    expect(await verdictsOf(w)).toEqual(["pass"]);
  });
});

describe("time alone never makes a met check fall", () => {
  /** "2 invoices are paid", with no period of its own unless `days`. */
  const twoPaid = (t: string, days?: number) => {
    const c = atLeastPaid(t, 2);
    const { windowDays: _asked, ...params } = c.check.params.params;
    return {
      ...c,
      check: {
        ...c.check,
        params: {
          ...c.check.params,
          params: days ? { ...params, windowDays: days } : params,
        },
      },
    } as Check;
  };
  const daysBack = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString();
  /** Two paid 5 days before the check was met, `metDaysAgo` days ago. */
  async function metGoal(
    metDaysAgo: number,
    o: { days?: number; oneSpace?: boolean; status?: string } = {}
  ) {
    const w = await work(
      (t) => [twoPaid(t, o.days)],
      o.status ? { status: o.status, runStatus: "closed" } : {}
    );
    const paid = [
      await record(w.projectId, B, "paid"),
      await record(w.projectId, B, "paid"),
    ];
    await q(`update entities set created_at = $3 where id in ($1, $2)`, [
      ...paid,
      daysBack(metDaysAgo + 5),
    ]);
    const check = twoPaid(w.trackId, o.days);
    await q(
      `insert into session_evaluations (id, session_id, user_id, workspace_id, criterion_key, criterion, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
       values (gen_random_uuid(), $1, $2, $3, 'paid', $4::jsonb, 1, 'pass', 'capability', 'measure.check', $5::jsonb, $6)`,
      [
        w.sessionId,
        OWNER,
        A,
        JSON.stringify({ statement: check.statement, check: check.check }),
        JSON.stringify({
          result: {
            value: 2,
            threshold: 2,
            comparator: "gte",
            op: "lifecycle.board",
            ...(o.oneSpace ? {} : { scope: "project" }),
          },
        }),
        daysBack(metDaysAgo),
      ]
    );
    return { ...w, paid };
  }
  const hour = async () => {
    const out = await sweepGoalLoops();
    await deliver();
    return out.failed;
  };
  const told = () => h.notices.filter((n) => n.type === "track.recounted");
  /** Two hours more change nothing: a pass the sweep wrote moves no window. */
  async function staysSo(w: { sessionId: string }) {
    const [grades, notices] = [await verdictsOf(w), told().length];
    expect(await hour()).toBe(0);
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(grades);
    expect(told()).toHaveLength(notices);
  }

  it.each([60, 400])(
    "met %i days ago, nothing changed: no grade, nobody told",
    async (days) => {
      const w = await metGoal(days);
      expect(await hour()).toBe(0);
      expect(await verdictsOf(w)).toEqual(["pass"]);
      expect(told()).toEqual([]);
      await staysSo(w);
    }
  );

  it("met 60 days ago by an older pod's count: counted again, still met, nobody told", async () => {
    const w = await metGoal(60, { oneSpace: true });
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass", "pass"]);
    expect(told()).toEqual([]);
    await staysSo(w);
  });

  it("a run graded it not met only because the 30 days were over: met again, nobody told", async () => {
    const w = await metGoal(60);
    await q(
      `insert into session_evaluations (id, session_id, user_id, workspace_id, criterion_key, criterion, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
       select gen_random_uuid(), session_id, user_id, workspace_id, criterion_key, criterion, 2, 'fail', evaluator_kind, evaluator_id, evidence, $2 from session_evaluations where session_id = $1`,
      [w.sessionId, daysBack(1)]
    );
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass", "fail", "pass"]);
    expect(told()).toEqual([]);
    await staysSo(w);
  });

  it("a paid one the run's owner may not read does not turn it into 'not measured' by time", async () => {
    const w = await metGoal(60);
    await record(w.projectId, C, "paid");
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(told()).toEqual([]);
    await staysSo(w);
  });

  it("'at most' is never counted over a longer time", async () => {
    const atMost = (t: string) => {
      const c = twoPaid(t);
      return {
        ...c,
        check: {
          ...c.check,
          params: { ...c.check.params, threshold: 1, comparator: "lte" },
        },
      } as Check;
    };
    const w = await work((t) => [atMost(t)]);
    await record(w.projectId, B, "sent");
    await evaluate(w);
    expect(await verdictsOf(w)).toEqual(["pass"]);
    await q(
      `update session_evaluations set created_at = $2 where session_id = $1`,
      [w.sessionId, daysBack(60)]
    );
    const older = await record(w.projectId, B, "paid");
    await q(`update entities set created_at = $2 where id = $1`, [
      older,
      daysBack(50),
    ]);
    await record(w.projectId, B, "paid");
    await record(w.projectId, B, "paid");
    expect(await hour()).toBe(0);
    expect((told()[0]!.data as { lines: string }).lines).toContain("now 2;");
  });

  it("a goal reached 60 days ago by an older pod's count: nobody told", async () => {
    const w = await metGoal(60, { oneSpace: true, status: "completed" });
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(told()).toEqual([]);
    await staysSo(w);
  });

  it.each([
    [3, "moved back"],
    [40, "moved back"],
    [3, "deleted"],
    [40, "deleted"],
  ] as const)(
    "%i days after, one is %s: it falls, told once with what still stands; paid again: met again",
    async (days, how) => {
      const w = await metGoal(days);
      // From before the goal's window: it never fills the empty place.
      const old = await record(w.projectId, B, "paid");
      await q(`update entities set created_at = $2 where id = $1`, [
        old,
        daysBack(days + 200),
      ]);
      const lost = w.paid[0]!;
      await q(
        how === "deleted"
          ? `update entities set deleted_at = now() where id = $1`
          : `update entities set status = 'sent' where id = $1`,
        [lost]
      );
      expect(await hour()).toBe(0);
      expect(await verdictsOf(w)).toEqual(["pass", "fail"]);
      expect(told()).toHaveLength(1);
      expect((told()[0]!.data as { lines: string }).lines).toContain("now 1;");
      expect(await hour()).toBe(0);
      expect(told()).toHaveLength(1);

      await q(
        `update entities set status = 'paid', deleted_at = null where id = $1`,
        [lost]
      );
      expect(await hour()).toBe(0);
      expect(await verdictsOf(w)).toEqual(["pass", "fail", "pass"]);
      expect(told()).toHaveLength(1);
      await staysSo(w);
    }
  );

  it("a check that names its own period falls with it", async () => {
    const w = await metGoal(10, { days: 7 });
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass", "fail"]);
    expect(told()).toHaveLength(1);
  });

  it("a goal already reached is left alone, however long ago", async () => {
    const w = await metGoal(400, { status: "completed" });
    expect(await hour()).toBe(0);
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(told()).toEqual([]);
  });
});

describe("what a person decided on the goal is not changed by the recount", () => {
  /** The goal asks it in other words than the run did: a pass is a claim. */
  async function goalWith(
    checkOf: (trackId: string) => Check,
    grade: "pass" | "fail",
    asked: Record<string, unknown> = { statement: "Nobody owes us" }
  ) {
    const w = await work((t) => [checkOf(t)]);
    await q(
      `update project_tracks set criteria = jsonb_build_array(criteria->0 || $2::jsonb) where id = $1`,
      [w.trackId, JSON.stringify(asked)]
    );
    await oldGrade(w, checkOf(w.trackId), grade, 60);
    return w;
  }
  /** THE door a person decides through. */
  const decide = (
    w: { trackId: string },
    criterionKey: string,
    decision: "accepted" | "changes_asked" | "rejected",
    note?: string
  ) =>
    acceptGoalCriterion({
      trackId: w.trackId,
      criterionKey,
      decision,
      ...(note ? { note } : {}),
      actor: { userId: OWNER },
    });
  async function markOf(w: { trackId: string }) {
    const track = await getTrack(w.trackId, { userId: OWNER });
    const facts = await loadTrackGoalFacts([track!], OWNER);
    return facts.get(w.trackId)!.criteria[0]!.mark;
  }
  const told = () => h.notices.filter((n) => n.type === "track.recounted");
  const wordsOf = (n: Record<string, unknown>) =>
    n.data as { lines: string; next: string };

  it("accepted on a count that read as met, and it fails: stays accepted, the owner told once that their yes stands", async () => {
    const w = await goalWith(noneOverdue, "pass");
    await record(w.projectId, B, "overdue");
    await decide(w, "overdue", "accepted");
    expect(await markOf(w)).toBe("met");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 1 });
    expect(await markOf(w)).toBe("met");
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatchObject({ userId: OWNER, sourceId: w.trackId });
    const day = todayInTimeZone("UTC");
    expect(wordsOf(told()[0]!)).toMatchObject({
      lines: `You accepted “No invoice is overdue”. Counted again on ${day}: 1, not 0. It stays as you decided.`,
      next: "Open the goal to change it.",
    });
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(told()).toHaveLength(1);
  });

  it("the notice of a yes says no number to an owner who may not read all of it, nor 'you' when another person decided", async () => {
    const w = await goalWith(noneOverdue, "pass");
    await record(w.projectId, B, "overdue");
    await decide(w, "overdue", "accepted");
    // The run is WIDE's: it counts C too, which the owner may not read.
    await q(`update focus_sessions set user_id = $2 where id = $1`, [
      w.sessionId,
      WIDE,
    ]);
    await record(w.projectId, C, "overdue");
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance,by}', to_jsonb($2::text)) where id = $1`,
      [w.trackId, WIDE]
    );
    expect(await sweep()).toEqual({ recounted: 0, corrected: 1 });
    expect(wordsOf(told()[0]!).lines).toBe(
      `“No invoice is overdue” was accepted. It does not pass. ${COUNT_WITHHELD} It stays as they decided.`
    );
  });

  it("the number told is the one the yes stood on, and a yes given anew is looked at anew", async () => {
    const w = await goalWith((t) => atLeastPaid(t, 1), "fail", {
      statement: "Somebody paid",
    });
    // Read as met with 4 when it was accepted, with 9 later.
    const passed = (value: number, at: string) =>
      q(
        `insert into session_evaluations (id, session_id, user_id, workspace_id, criterion_key, criterion, attempt, verdict, evaluator_kind, evaluator_id, evidence, created_at)
         values (gen_random_uuid(), $1, $2, $3, 'paid', $4::jsonb, 2, 'pass', 'capability', 'measure.check', $5::jsonb, $6)`,
        [
          w.sessionId,
          OWNER,
          A,
          JSON.stringify(atLeastPaid(w.trackId, 1)),
          JSON.stringify({
            result: { value, threshold: 1, comparator: "gte" },
          }),
          at,
        ]
      );
    await passed(4, new Date(Date.now() - 30 * 60_000).toISOString());
    await decide(w, "paid", "accepted");
    await passed(9, new Date(Date.now() + 1_000).toISOString());
    expect(await sweep()).toEqual({ recounted: 0, corrected: 1 });
    expect(wordsOf(told()[0]!).lines).toContain(": 0, not 4.");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance,at}', to_jsonb($2::text)) where id = $1`,
      [w.trackId, new Date(Date.now() + 60_000).toISOString()]
    );
    expect(await sweep()).toEqual({ recounted: 0, corrected: 1 });
    expect(wordsOf(told()[1]!).lines).toContain(": 0, not 9.");
  });

  it("accepted, and it cannot be counted: stays accepted, nobody told", async () => {
    const w = await goalWith(noneOverdue, "pass");
    await record(w.projectId, C, "overdue");
    await decide(w, "overdue", "accepted");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(await markOf(w)).toBe("met");
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(told()).toEqual([]);
  });

  it("accepted against the count: stays accepted, nobody told", async () => {
    const w = await goalWith(noneOverdue, "fail", {
      checkKind: "decided_outside",
    });
    await record(w.projectId, B, "overdue");
    await decide(w, "overdue", "accepted", "The accountant's letter.");
    expect(await markOf(w)).toBe("met");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(await markOf(w)).toBe("met");
    expect(await verdictsOf(w)).toEqual(["fail"]);
    expect(told()).toEqual([]);
  });

  it.each(["changes_asked", "rejected"] as const)(
    "%s, and the count passes: not met by itself",
    async (decision) => {
      const w = await goalWith((t) => atLeastPaid(t, 1), "fail");
      await record(w.projectId, B, "paid");
      await decide(w, "paid", decision, "Show me the bank line.");
      const before = await markOf(w);
      expect(["met", "claimed"]).not.toContain(before);
      expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
      expect(await markOf(w)).toBe(before);
      expect(await verdictsOf(w)).toEqual(["fail"]);
      expect(told()).toEqual([]);
    }
  );

  it("one goal, a check accepted and one nobody decided: one notice says both", async () => {
    const w = await work((t) => [noneOverdue(t), atLeastPaid(t, 1)]);
    await q(
      `update project_tracks set criteria = jsonb_set(criteria, '{0,statement}', '"Nobody owes us"') where id = $1`,
      [w.trackId]
    );
    await record(w.projectId, B, "overdue");
    await oldGrade(w, noneOverdue(w.trackId), "pass", 60);
    await oldGrade(w, atLeastPaid(w.trackId, 1), "pass", 60);
    await decide(w, "overdue", "accepted");
    expect(await sweep()).toEqual({ recounted: 1, corrected: 1 });
    expect(told()).toHaveLength(1);
    const { lines, next } = wordsOf(told()[0]!);
    expect(lines).toContain("It stays as you decided.");
    expect(lines).toContain("“1 invoices are paid”: Measured again");
    expect(next).toBe(
      "The goal is still open, and so is each check nobody had decided."
    );
  });

  it("decided checks take no place: with as many as a tick holds, the next one is still counted", async () => {
    // A tick of 3 here, 100 on a pod.
    for (const decision of ["accepted", "changes_asked"] as const) {
      for (let i = 0; i < 4; i++) {
        const w = await goalWith(noneOverdue, "pass");
        await record(w.projectId, C, "overdue");
        await decide(w, "overdue", decision, "Not yet.");
      }
    }
    // Last in the listing's order.
    const last = await goalWith(noneOverdue, "pass");
    await record(last.projectId, B, "overdue");
    const LAST = "ffffffff-ffff-4fff-bfff-" + last.trackId.slice(-12);
    await q(
      `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
       select $2::uuid, project_id, user_id, name, definition_snapshot, method_version, status, replace(criteria::text, $1::text, $2::text)::jsonb, params, stage_history, metadata, created_at, updated_at from project_tracks where id = $1::uuid`,
      [last.trackId, LAST]
    );
    await q(
      `update focus_sessions set track_id = $2::uuid, criteria = replace(criteria::text, $1::text, $2::text)::jsonb where id = $3::uuid`,
      [last.trackId, LAST, last.sessionId]
    );
    expect(await recountGoalChecks(3)).toEqual({ recounted: 1, corrected: 1 });
    expect(await verdictsOf(last)).toEqual(["pass", "fail"]);
    // Delivered here, or the next case would hear it.
    await deliver();
    expect(told()).toHaveLength(1);
  });

  it("decided between the count and the write: the grade is refused, and the next tick tells", async () => {
    const w = await goalWith(noneOverdue, "pass");
    await record(w.projectId, B, "overdue");
    let decided = "";
    h.whileCounting = async () => {
      decided = (await decide(w, "overdue", "accepted")).status;
    };
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    // Not the count that failed: the person had decided by then.
    expect(decided).toBe("updated");
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(await markOf(w)).toBe("met");
    expect(await sweep()).toEqual({ recounted: 0, corrected: 1 });
    expect(await verdictsOf(w)).toEqual(["pass"]);
    expect(told()).toHaveLength(1);
  });

  it("CONTROL, nobody decided: the claim falls and the owner is told", async () => {
    const w = await goalWith(noneOverdue, "pass");
    await record(w.projectId, B, "overdue");
    expect(await markOf(w)).toBe("claimed");
    expect(await sweep()).toEqual({ recounted: 1, corrected: 1 });
    expect(["met", "claimed"]).not.toContain(await markOf(w));
    expect(await verdictsOf(w)).toEqual(["pass", "fail"]);
    expect(wordsOf(told()[0]!).next).toBe(
      "The goal is still open, and so is the check."
    );
  });
});
