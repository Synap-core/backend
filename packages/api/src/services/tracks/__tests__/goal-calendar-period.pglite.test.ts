/**
 * A GOAL'S CHECK OVER A CALENDAR PERIOD, AND "N IN A ROW".
 *
 *  - `period: "month"` counts from the first instant of the month in the
 *    goal OWNER's zone (`users.timezone`), never the server's UTC: on 1
 *    January in Tokyo, December's records are not this month's;
 *  - a check met in an earlier period is not taken back when the next one
 *    begins, and nobody is told: the new period starts at 0;
 *  - `reduce: "min"` over `lifecycle.throughput`'s weeks: 3, 3, 2 with
 *    "at least 3" is unmet (every week must reach it); the running week is
 *    left out; the measure's filters narrow the throughput too;
 *  - a goal template's `period: { param }` takes the person's choice at the
 *    start.
 *
 * Real, on PGlite (rows read back): `runMeasureCheck`, the aggregate door and
 * the throughput read (the transition log, bucketed in SQL in the owner's
 * zone), `evaluateSession`, the pod's first count and the hourly re-check
 * (`countUngradedChecks`, `recheckGoal`), the goal's start from its template
 * (`goalContentFromTemplate`). Stubbed, as in `goal-number-field`:
 * `executeCapability` hands the arguments to the real verb; the notification
 * door; the event log's echo. The clock is faked for `Date` only.
 *
 *   OWNER lives in Asia/Tokyo (UTC+9, no DST) and reads space A, where a
 *   project, its goal and the practice logs live.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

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
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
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
vi.mock("../../../notifications/NotificationService.js", () => ({
  NotificationService: {
    create: async () => ({ id: randomUUID() }),
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const real = await importOriginal<typeof import("@synap/events")>();
  return {
    ...real,
    getBoss: () => ({
      send: async (_q: string, _d: unknown, o: { id?: string }) => o.id,
    }),
    dispatchOwed: async () => 0,
  };
});

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { runMeasureCheck } from "../../capabilities/measure-check-read.js";
import {
  countUngradedChecks,
  resetGoalFirstCountForTests,
} from "../goal-first-count.js";
import { recheckGoal } from "../goal-recheck.js";
import { goalContentFromTemplate } from "../goal-template.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const TOKYO = "Asia/Tokyo";
const A = randomUUID();
const LOG = randomUUID();
const POST = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function field(slug: string, valueType: string, constraints = {}) {
  const def = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, $2, $3, $4::jsonb)`,
    [def, slug, valueType, JSON.stringify(constraints)]
  );
  return def;
}

/** A practice log made at `at`, filed in the project. */
async function log(
  projectId: string,
  at: string,
  o: { practice?: string; minutes?: number } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
     values ($1, $2, $3, 'practice-log', $4, 'Log', 'done', $5::jsonb, $6, $6)`,
    [
      id,
      OWNER,
      A,
      LOG,
      JSON.stringify({
        practice: o.practice ?? "Run",
        ...(o.minutes === undefined ? {} : { minutes: o.minutes }),
      }),
      at,
    ]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
    [randomUUID(), OWNER, A, id, projectId]
  );
  return id;
}

/** The log moved into done at `at`: the one status door's event. */
async function finished(entityId: string, at: string) {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
     values (gen_random_uuid(), $1, 'entity.transition.completed', $2, 'entity', $3::jsonb, $4)`,
    [
      at,
      entityId,
      JSON.stringify({ to: "done", category: "done", role: null }),
      OWNER,
    ]
  );
}

/** A project in A, a goal begun in November, and a closed run of OWNER. */
async function work(checksOf: (trackId: string) => unknown[]) {
  const [projectId, trackId, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  const checks = JSON.stringify(checksOf(trackId));
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, $3, 'Keep fit', 'active', now(), now())`,
    [projectId, OWNER, A]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Train', '{}'::jsonb, '1', 'active', $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '2026-11-01T00:00:00Z', now())`,
    [trackId, projectId, OWNER, checks]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'closed', 'work', $6::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [sessionId, OWNER, A, projectId, trackId, checks]
  );
  return { projectId, trackId, sessionId };
}

/** "At least `threshold` minutes this month", on the goal. */
const minutesThisMonth = (trackId: string, threshold: number) => ({
  key: "minutes",
  statement: `At least ${threshold} minutes this month`,
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "entities.aggregate",
      params: {
        profileSlug: "practice-log",
        field: "minutes",
        fn: "sum",
        trackId,
      },
      period: "month",
      threshold,
      comparator: "gte",
    },
  },
});

const verdictsOf = async (sessionId: string) =>
  (
    await q<{ verdict: string }>(
      `select verdict from session_evaluations where session_id = $1 order by created_at, attempt`,
      [sessionId]
    )
  ).rows.map((r) => r.verdict);

const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type, timezone) values ($1, 'a@x.test', 'Owner', 'human', $2)`,
    [OWNER, TOKYO]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Life', $2)`,
    [A, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), A, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope, workspace_id) values ($1, 'practice-log', 'Practice log', 'kind', 'workspace', $2)`,
    [LOG, A]
  );
  const { buildStoredConstraints } = await import("@synap/database");
  const status = await field(
    "logStatus",
    "string",
    buildStoredConstraints({
      enumOptions: [
        { key: "planned", category: "open" },
        { key: "done", category: "done" },
      ],
    })
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [LOG, status]
  );
  for (const [slug, type] of [
    ["practice", "string"],
    ["minutes", "number"],
  ] as const) {
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
      [LOG, await field(slug, type)]
    );
  }
  // A post: drafted, published, then measured once its numbers are in.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope, workspace_id) values ($1, 'post', 'Post', 'kind', 'workspace', $2)`,
    [POST, A]
  );
  const postStatus = await field(
    "postStatus",
    "string",
    buildStoredConstraints({
      enumOptions: [
        { key: "draft", category: "open" },
        { key: "published", category: "done" },
        { key: "measured", category: "done" },
      ],
    })
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [POST, postStatus]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
    [POST, await field("publishedOn", "date")]
  );
}, 180_000);

beforeEach(async () => {
  resetGoalFirstCountForTests();
  vi.useFakeTimers({ toFake: ["Date"] });
  await q(`delete from session_evaluations`);
  // An earlier case's run is never counted again here.
  await q(`update focus_sessions set criteria = '[]'::jsonb`);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a check over a calendar period, in the owner's zone", () => {
  it(`"this month" on the 1st reads only this month in the owner's zone`, async () => {
    // 1 January 2027, 02:00 in Tokyo; still 31 December in UTC.
    at("2026-12-31T17:00:00.000Z");
    const w = await work((t) => [minutesThisMonth(t, 60)]);
    // 01:00 on 1 January in Tokyo: this month's.
    await log(w.projectId, "2026-12-31T16:00:00.000Z", { minutes: 30 });
    // 23:00 on 31 December in Tokyo: last month's.
    await log(w.projectId, "2026-12-31T14:00:00.000Z", { minutes: 45 });
    const { params } = minutesThisMonth(w.trackId, 60).check;
    await expect(
      runMeasureCheck(params, { userId: OWNER, workspaceId: null })
    ).resolves.toMatchObject({
      passed: false,
      detail: { value: 30, period: "month", periodStart: "2027-01-01" },
    });
    // CONTROL: both are the goal's; with no period, both are read.
    const { period: _period, ...unperiodic } = params;
    await expect(
      runMeasureCheck(unperiodic, { userId: OWNER, workspaceId: null })
    ).resolves.toMatchObject({ passed: true, detail: { value: 75 } });
  });

  it("a goal met in December is not taken back on 1 January, and nobody is told", async () => {
    // 20 December in Tokyo: 70 minutes this month, met.
    const t1 = "2026-12-20T03:00:00.000Z";
    at(t1);
    const w = await work((t) => [minutesThisMonth(t, 60)]);
    await log(w.projectId, "2026-12-15T03:00:00.000Z", { minutes: 70 });
    await countUngradedChecks(100, w.trackId);
    expect(await verdictsOf(w.sessionId)).toEqual(["pass"]);
    // The grade was made on the 20th (the database's own clock is not faked).
    await q(`update session_evaluations set created_at = $1`, [t1]);

    // 1 January in Tokyo: a new month, nothing in it yet.
    at("2026-12-31T17:00:00.000Z");
    await recheckGoal(w.trackId);
    expect(await verdictsOf(w.sessionId)).toEqual(["pass", "fail"]);
    const [goal] = (
      await q<{ recounted: unknown }>(
        `select metadata->'recounted' as recounted from project_tracks where id = $1`,
        [w.trackId]
      )
    ).rows;
    // Nothing owed: no "taken back" line, no notice.
    expect(goal?.recounted ?? null).toBeNull();
  });

  it("a yes given in December is asked again on 1 January; a check with no period keeps its rule", async () => {
    const t1 = "2026-12-20T03:00:00.000Z";
    // The judge's yes, on the goal, given on the 20th.
    const yes = (trackId: string) =>
      q(
        `update project_tracks set criteria = jsonb_set(criteria, '{0,acceptance}', $2::jsonb) where id = $1`,
        [trackId, JSON.stringify({ decision: "accepted", by: OWNER, at: t1 })]
      );
    at(t1);
    const monthly = await work((t) => [minutesThisMonth(t, 60)]);
    await log(monthly.projectId, "2026-12-15T03:00:00.000Z", {
      minutes: 70,
    });
    const { period: _period, ...ever } = minutesThisMonth("", 60).check.params;
    const lasting = await work((t) => [
      {
        ...minutesThisMonth(t, 60),
        check: {
          ...minutesThisMonth(t, 60).check,
          params: { ...ever, params: { ...ever.params, trackId: t } },
        },
      },
    ]);
    const lastingLog = await log(
      lasting.projectId,
      "2026-12-15T03:00:00.000Z",
      { minutes: 70 }
    );
    for (const w of [monthly, lasting])
      await countUngradedChecks(100, w.trackId);
    await q(`update session_evaluations set created_at = $1`, [t1]);
    await yes(monthly.trackId);
    await yes(lasting.trackId);

    // 1 January in Tokyo. The monthly check starts again at 0 and asks again;
    // the one with no period falls only if its work does (here it does).
    at("2026-12-31T17:00:00.000Z");
    await q(`update entities set properties = $2::jsonb where id = $1`, [
      lastingLog,
      JSON.stringify({ practice: "Run", minutes: 10 }),
    ]);
    await recheckGoal(monthly.trackId);
    await recheckGoal(lasting.trackId);
    expect(await verdictsOf(monthly.sessionId)).toEqual(["pass", "fail"]);
    const recounted = async (trackId: string) =>
      (
        await q<{ recounted: unknown }>(
          `select metadata->'recounted' as recounted from project_tracks where id = $1`,
          [trackId]
        )
      ).rows[0]?.recounted ?? null;
    // A new period is no news: nobody is told.
    expect(await recounted(monthly.trackId)).toBeNull();
    // CONTROL, a check with no period: its yes stood on the count that fell,
    // so it is taken back and the owner is told, as before.
    expect(await verdictsOf(lasting.sessionId)).toEqual(["pass", "fail"]);
    expect(await recounted(lasting.trackId)).not.toBeNull();
  });
});

describe('"N in a row": the lowest week of the throughput', () => {
  it("3, 3, 2 with min and at least 3 is unmet; the running week and another practice are left out", async () => {
    // Wednesday 20 January 2027, noon in Tokyo. Its weeks start on Monday
    // there: 28 Dec, 4 Jan, 11 Jan ended; 18 Jan is running.
    at("2027-01-20T03:00:00.000Z");
    const w = await work(() => []);
    const runs = [
      ...Array(3).fill("2026-12-29T03:00:00.000Z"),
      ...Array(3).fill("2027-01-05T03:00:00.000Z"),
      "2027-01-12T03:00:00.000Z",
      // 01:00 on Monday 11 January in Tokyo, still Sunday the 10th in UTC:
      // the owner's week of the 11th.
      "2027-01-10T16:00:00.000Z",
      // The running week: not ended, so not counted.
      "2027-01-19T03:00:00.000Z",
    ] as string[];
    for (const day of runs) await finished(await log(w.projectId, day), day);
    // Another practice in the short week: the filter keeps it out.
    await finished(
      await log(w.projectId, "2027-01-12T03:00:00.000Z", { practice: "Swim" }),
      "2027-01-12T03:00:00.000Z"
    );
    const streak = {
      op: "lifecycle.throughput",
      params: {
        profileSlug: "practice-log",
        bucket: "week",
        count: 3,
        trackId: w.trackId,
      },
      filters: [
        { field: "properties.practice", operator: "equals", value: "Run" },
      ],
      reduce: "min",
      threshold: 3,
      comparator: "gte",
    };
    await expect(
      runMeasureCheck(streak, { userId: OWNER, workspaceId: null })
    ).resolves.toMatchObject({
      passed: false,
      detail: { value: 2, reduce: "min" },
    });
    // CONTROL: the Swim log is there; unfiltered, the short week reaches 3.
    const { filters: _filters, ...unfiltered } = streak;
    await expect(
      runMeasureCheck(unfiltered, { userId: OWNER, workspaceId: null })
    ).resolves.toMatchObject({ passed: true, detail: { value: 3 } });
  });
});

describe("a goal template's period as a param", () => {
  it("the start writes the person's choice into the check's period", () => {
    const { criteria } = goalContentFromTemplate(
      {
        name: "Read books",
        goalTemplate: "Read {books} books per {per}.",
        params: [
          { name: "books", type: "number", required: true },
          {
            name: "per",
            type: "choice",
            options: ["month", "year"],
            default: "year",
          },
        ],
        criteria: [
          {
            key: "books-read",
            statement: "{books} books were read this {per}.",
            check: {
              kind: "capability",
              capability: "measure.check",
              params: {
                op: "lifecycle.board",
                params: { profileSlug: "book", column: "read" },
                period: { param: "per" },
                threshold: 1,
              },
            },
          },
          {
            key: "notes",
            statement: "Notes were kept.",
            check: { kind: "human" },
          },
        ],
        metadata: { goal: { thresholds: { "books-read": "books" } } },
      } as never,
      { books: 12, per: "month" },
      randomUUID()
    );
    expect(criteria?.[0]?.check.params).toMatchObject({
      period: "month",
      threshold: 12,
    });
    expect(criteria?.[0]?.statement).toBe("12 books were read this month.");
  });
});

describe('a count of records (`fn: "count"`)', () => {
  /** A post filed in the project, with its status and the day it went out. */
  async function post(projectId: string, status: string, publishedOn: string) {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
       values ($1, $2, $3, 'post', $4, 'Post', $5, $6::jsonb, now(), now())`,
      [id, OWNER, A, POST, status, JSON.stringify({ publishedOn })]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
      [randomUUID(), OWNER, A, id, projectId]
    );
    return id;
  }

  it("a post moved from Published to Measured still counts once in its week", async () => {
    // Wednesday 20 January 2027 in Tokyo: the week began on Monday the 18th.
    at("2027-01-20T03:00:00.000Z");
    const w = await work(() => []);
    await post(w.projectId, "published", "2027-01-19");
    const moved = await post(w.projectId, "published", "2027-01-18");
    // A draft, and last week's post: neither is this week's published one.
    await post(w.projectId, "draft", "2027-01-19");
    await post(w.projectId, "published", "2027-01-12");
    const weekly = {
      op: "entities.aggregate",
      params: {
        profileSlug: "post",
        fn: "count",
        statuses: "published,measured",
        dateField: "publishedOn",
        trackId: w.trackId,
      },
      period: "week",
      threshold: 2,
      comparator: "gte",
    };
    const reader = { userId: OWNER, workspaceId: null };
    await expect(runMeasureCheck(weekly, reader)).resolves.toMatchObject({
      passed: true,
      detail: { value: 2, fn: "count", period: "week" },
    });
    await q(`update entities set status = 'measured' where id = $1`, [moved]);
    await expect(runMeasureCheck(weekly, reader)).resolves.toMatchObject({
      passed: true,
      detail: { value: 2 },
    });
    // CONTROL: without the statuses list the draft counts too.
    const { statuses: _statuses, ...anyStatus } = weekly.params;
    await expect(
      runMeasureCheck({ ...weekly, params: anyStatus }, reader)
    ).resolves.toMatchObject({ detail: { value: 3 } });
  });
});
