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
    emitSideEffects: async () => undefined,
    dispatchOwed: async () => 0,
    oweAndDispatch: async () => null,
    oweEvent: async (...args: Parameters<typeof real.oweEvent>) => {
      if (h.oweFails) throw new Error("the outbox is away");
      return real.oweEvent(...args);
    },
  };
});

import { buildStoredConstraints } from "@synap/database";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { todayInTimeZone } from "@synap-core/types/time";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { lifecycleRouter } from "../../../routers/lifecycle.js";
import { evaluateSession } from "../../focus-sessions/evaluations/evaluate.js";
import { recountGoalChecks } from "../goal-recount.js";
import { loadTrackGoalFacts } from "../goal-content.js";
import { acceptGoalCriterion, getTrack } from "../tracks-service.js";
import { handleReactions } from "@synap/jobs/workers/reactions.js";
import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  notifyReactionEffect,
  registerReactionNotice,
} from "../../reactions/notify-effect.js";
import { GOALS_REACTION_NOTICES } from "../../reactions/areas/goals.js";

/** Reads A and B. */
const OWNER = "11111111-1111-4111-8111-111111111111";
/** Reads A, B and C. */
const WIDE = "22222222-2222-4222-8222-222222222222";
const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()] as const;
const INVOICE = randomUUID();
const CONTRACT = randomUUID();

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
) {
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
  o: { userId?: string; status?: string; runStatus?: string } = {}
) {
  const [projectId, trackId, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  const userId = o.userId ?? OWNER;
  const checks = JSON.stringify(checksOf(trackId));
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, $3, 'Rivemont', 'active', now(), now())`,
    [projectId, userId, A]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Get paid on time', '{}'::jsonb, '1', $4, $5::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [trackId, projectId, userId, o.status ?? "active", checks]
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
async function deliver() {
  const { rows } = await q<{ id: string }>(
    `insert into events (id, timestamp, type, subject_type, subject_id, user_id, workspace_id, data)
     select o.id, o.created_at, o.type, o.payload->>'subjectType', o.payload->>'subjectId', o.user_id, o.workspace_id, o.payload->'data'
     from event_outbox o
     where o.type = 'track.update.completed' and not exists (select 1 from events e where e.id = o.id)
     returning id`
  );
  for (const { id } of rows) await handleReactions({ eventId: id });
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
}, 180_000);

beforeEach(async () => {
  h.notices = [];
  h.readsFail = false;
  h.whileCounting = null;
  h.oweFails = false;
  // Each case's goals are its own: the recount reads every goal of the pod.
  await q(`delete from session_evaluations`);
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

describe("records the reader may not read are not counted, and never read as none", () => {
  it("'none left' is not measured; 'at least' holds when met, and is not measured when short", async () => {
    const w = await work((t) => [
      noneOverdue(t),
      atLeastPaid(t, 1),
      { ...atLeastPaid(t, 2), key: "two" },
    ]);
    await record(w.projectId, B, "paid");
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

const verdictsOf = async (w: { sessionId: string }) =>
  (await gradesOf(w.sessionId)).map((g) => g.verdict);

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
    decision: "accepted" | "changes_asked",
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

  it("sent back, and the count passes: not met by itself", async () => {
    const w = await goalWith((t) => atLeastPaid(t, 1), "fail");
    await record(w.projectId, B, "paid");
    await decide(w, "paid", "changes_asked", "Show me the bank line.");
    const before = await markOf(w);
    expect(["met", "claimed"]).not.toContain(before);
    expect(await sweep()).toEqual({ recounted: 0, corrected: 0 });
    expect(await markOf(w)).toBe(before);
    expect(await verdictsOf(w)).toEqual(["fail"]);
    expect(told()).toEqual([]);
  });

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
