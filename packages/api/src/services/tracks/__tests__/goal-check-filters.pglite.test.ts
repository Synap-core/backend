/**
 * A GOAL'S CHECK THAT COUNTS ONLY WHAT MATCHES A FILTER (`measure.check` with
 * `filters`): "Keep a practice up" counts the logs of THIS practice, never
 * every log of the kind.
 *
 * Real, on PGlite (rows read back): the goal's start from its template
 * (`goalContentFromTemplate`, the `{ param }` of a filter written with the
 * answer), `evaluateSession`, `runMeasureCheck`, the board and aggregate
 * reads, the entity list's filter door (`entityListFiltersWhere`: the field
 * checks, a secret refused), the read floor and the project lens. Stubbed, as
 * in `goal-number-field`: `executeCapability` hands the arguments to the real
 * verb and turns a throw into its `error` outcome; the notification door; the
 * event log's echo.
 *
 *   OWNER reads spaces A and B; WIDE reads A, B and C. A project's home is A,
 *   its practice logs live in B (and one in C). The practice-log kind declares
 *   its lifecycle (planned, done), `practice` (which practice, a text),
 *   `minutes` (a number) and `pin` (a secret).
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
import { evaluateSession } from "../../focus-sessions/evaluations/evaluate.js";
import {
  isNotMeasurable,
  runMeasureCheck,
} from "../../capabilities/measure-check-read.js";
import { goalContentFromTemplate } from "../goal-template.js";

/** Reads A and B. */
const OWNER = "11111111-1111-4111-8111-111111111111";
/** Reads A, B and C. */
const WIDE = "22222222-2222-4222-8222-222222222222";
const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()] as const;
const LOG = randomUUID();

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

/** A practice log of `practice` (its title and its field), filed in the project. */
async function log(
  projectId: string,
  practice: string,
  o: { space?: string; status?: string; minutes?: number } = {}
): Promise<string> {
  const id = randomUUID();
  const space = o.space ?? B;
  // The person who may read it in its space: C's is not OWNER's.
  const by = space === C ? WIDE : OWNER;
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
     values ($1, $2, $3, 'practice-log', $4, $5, $6, $7::jsonb, now(), now())`,
    [
      id,
      by,
      space,
      LOG,
      practice,
      o.status ?? "done",
      JSON.stringify({
        practice,
        ...(o.minutes === undefined ? {} : { minutes: o.minutes }),
      }),
    ]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
     values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
    [randomUUID(), by, space, id, projectId]
  );
  return id;
}

/** A project whose home is A, a goal in it, and a run of OWNER in A. */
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
     values ($1, $2, $3, 'Run twice a week', '{}'::jsonb, '1', 'active', $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [trackId, projectId, OWNER, checks]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'active', 'work', $6::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [sessionId, OWNER, A, projectId, trackId, checks]
  );
  return { projectId, trackId, sessionId, userId: OWNER };
}

/** The life-os template, as the catalog ships it: the practice filters the count. */
const KEEP_A_PRACTICE_UP = {
  name: "Keep a practice up",
  goalTemplate: "Do {practice} {times} times a week for {weeks} weeks.",
  params: [
    { name: "practice", type: "text", required: true },
    { name: "times", type: "number", required: true },
    { name: "weeks", type: "number", required: true },
    { name: "days", type: "number", default: 7 },
  ],
  criteria: [
    {
      key: "sessions-this-week",
      statement: "{practice} was logged {times} times in the last {days} days.",
      check: {
        kind: "capability",
        capability: "measure.check",
        params: {
          op: "lifecycle.board",
          params: {
            profileSlug: "practice-log",
            column: "done",
            windowDays: { param: "days" },
          },
          filters: [
            {
              field: "properties.practice",
              operator: "equals",
              value: { param: "practice" },
            },
          ],
          threshold: 1,
          comparator: "gte",
        },
      },
    },
    {
      key: "kept-up-weeks",
      statement: "It was kept up for {weeks} weeks.",
      check: { kind: "human", hint: "Read the log week by week." },
    },
  ],
  metadata: {
    goal: {
      workKind: "project",
      thresholds: { "sessions-this-week": "times" },
    },
  },
};

interface Grade {
  criterion_key: string;
  verdict: string;
  rationale: string | null;
  evidence: { result?: { value: number; scope?: string } };
}
async function evaluate(w: { sessionId: string; userId: string }) {
  await evaluateSession({ sessionId: w.sessionId, userId: w.userId });
  const rows = (
    await q<Grade>(
      `select criterion_key, verdict, rationale, evidence from session_evaluations where session_id = $1 order by created_at`,
      [w.sessionId]
    )
  ).rows;
  return Object.fromEntries(rows.map((g) => [g.criterion_key, g]));
}

/** A check on the practice logs of the goal, narrowed by `filters`. */
const counted = (
  trackId: string,
  filters: unknown[],
  o: {
    threshold?: number;
    comparator?: string;
    op?: string;
    params?: Record<string, unknown>;
  } = {}
) => ({
  key: "counted",
  statement: "Counted",
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: o.op ?? "lifecycle.board",
      params: {
        profileSlug: "practice-log",
        ...(o.op ? {} : { column: "done" }),
        trackId,
        ...o.params,
      },
      filters,
      threshold: o.threshold ?? 1,
      ...(o.comparator ? { comparator: o.comparator } : {}),
    },
  },
});

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'b@x.test', 'Wide', 'human')`,
    [OWNER, WIDE]
  );
  for (const [id, name, owner] of [
    [A, "Strategy", OWNER],
    [B, "Life", OWNER],
    [C, "Club", WIDE],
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
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope, workspace_id) values ($1, 'practice-log', 'Practice log', 'kind', 'workspace', $2)`,
    [LOG, B]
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
    ["pin", "secret"],
  ] as const) {
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
      [LOG, await field(slug, type)]
    );
  }
}, 180_000);

beforeEach(async () => {
  await q(`delete from session_evaluations`);
  // An earlier case's run is never graded again here.
  await q(`update focus_sessions set criteria = '[]'::jsonb`);
});

describe('"Keep a practice up": the practice param filters the count', () => {
  it("the start writes the answer into the filter, and the check counts only that practice's logs", async () => {
    const w = await work((trackId) => {
      const { criteria } = goalContentFromTemplate(
        KEEP_A_PRACTICE_UP as never,
        { practice: "Run", times: 2, weeks: 4 },
        trackId
      );
      return criteria ?? [];
    });
    const stored = (
      await q<{ criteria: Array<{ check: { params: any } }> }>(
        `select criteria from project_tracks where id = $1`,
        [w.trackId]
      )
    ).rows[0]!.criteria[0]!.check.params;
    expect(stored.filters).toEqual([
      { field: "properties.practice", operator: "equals", value: "Run" },
    ]);
    expect(stored.params).toMatchObject({ windowDays: 7, trackId: w.trackId });
    expect(stored.threshold).toBe(2);

    await log(w.projectId, "Run");
    await log(w.projectId, "Run");
    await log(w.projectId, "Run", { status: "planned" });
    // Other practices of the same kind, in the same project: not this goal's.
    await log(w.projectId, "Swim");
    await log(w.projectId, "Swim");
    await log(w.projectId, "Yoga");

    const g = (await evaluate(w))["sessions-this-week"]!;
    expect(g).toMatchObject({
      verdict: "pass",
      evidence: { result: { value: 2, scope: "project" } },
    });
  });

  it("a filter param left without an answer refuses the start, naming it", () => {
    expect(() =>
      goalContentFromTemplate(
        {
          ...KEEP_A_PRACTICE_UP,
          params: KEEP_A_PRACTICE_UP.params.map((p) =>
            p.name === "practice" ? { ...p, required: false } : p
          ),
        } as never,
        { times: 2, weeks: 4 },
        randomUUID()
      )
    ).toThrow(/counts only what matches "practice".*Pass params: practice/);
  });

  it("the aggregate and the list take the same filters", async () => {
    const w = await work(() => []);
    await log(w.projectId, "Run", { minutes: 30 });
    await log(w.projectId, "Run", { minutes: 45 });
    // Unique: the list below reads the whole space, every case's logs.
    const swim = `Swim ${randomUUID()}`;
    await log(w.projectId, swim, { minutes: 60 });
    const run = [{ field: "title", operator: "equals", value: "Run" }];
    const minutes = counted(w.trackId, run, {
      op: "entities.aggregate",
      params: { field: "minutes", fn: "sum" },
    }).check.params;
    await expect(
      runMeasureCheck(minutes, { userId: OWNER, workspaceId: null })
    ).resolves.toMatchObject({ detail: { value: 75 } });
    // CONTROL: unfiltered, it sums the swim too.
    await expect(
      runMeasureCheck(
        { ...minutes, filters: undefined },
        { userId: OWNER, workspaceId: null }
      )
    ).resolves.toMatchObject({ detail: { value: 135 } });
    const listed = {
      op: "entities.list",
      params: { profileSlug: "practice-log" },
      filters: [{ field: "title", operator: "equals", value: swim }],
      threshold: 1,
    };
    await expect(
      runMeasureCheck(listed, { userId: OWNER, workspaceId: B })
    ).resolves.toMatchObject({ detail: { value: 1 } });
  });
});

describe("a filter never reads more than the reader may", () => {
  it("a filter on a secret field is refused: unmeasured, never a count", async () => {
    const w = await work((t) => [
      counted(t, [
        { field: "properties.pin", operator: "equals", value: "1234" },
      ]),
    ]);
    await log(w.projectId, "Run");
    const check = counted(w.trackId, [
      { field: "properties.pin", operator: "equals", value: "1234" },
    ]).check.params;
    const err = await runMeasureCheck(check, {
      userId: OWNER,
      workspaceId: null,
    }).then(
      () => null,
      (e: unknown) => e
    );
    expect(isNotMeasurable(err)).toBe(true);
    expect((err as Error).message).toMatch(/"pin" is a secret/);
    const g = (await evaluate(w)).counted!;
    expect(g.verdict).toBe("unmeasured");
    expect(g.evidence.result).toBeUndefined();
  });

  it("an unknown field is refused, never a filter that matches nothing", async () => {
    const w = await work(() => []);
    await expect(
      runMeasureCheck(
        counted(w.trackId, [
          { field: "properties.nope", operator: "equals", value: "x" },
        ]).check.params,
        { userId: OWNER, workspaceId: null }
      )
    ).rejects.toThrow(/Unknown property "nope"/);
  });

  it("narrowed by a filter and nothing matches: it says so, never that the project holds none", async () => {
    const w = await work((t) => [
      counted(t, [{ field: "title", operator: "equals", value: "Yoga" }], {
        threshold: 0,
        comparator: "lte",
      }),
    ]);
    await log(w.projectId, "Run");
    const g = (await evaluate(w)).counted!;
    expect(g.verdict).toBe("unmeasured");
    expect(g.rationale).toContain(
      "no practice log in this goal's project matches this check"
    );
    expect(g.rationale).not.toContain("holds no");
  });

  it("a field one space adds to the kind filters a goal's board as it filters the list", async () => {
    // Declared in B alone (a space overlay), not on the kind's base.
    const coach = randomUUID();
    await q(
      `insert into property_defs (id, slug, value_type, constraints, profile_id, workspace_id) values ($1, 'coach', 'string', '{}'::jsonb, $2, $3)`,
      [coach, LOG, B]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
      [LOG, coach]
    );
    const w = await work(() => []);
    const withAna = await log(w.projectId, "Run");
    await log(w.projectId, "Run");
    await q(
      `update entities set properties = properties || '{"coach": "Ana"}'::jsonb where id = $1`,
      [withAna]
    );
    const ana = [
      { field: "properties.coach", operator: "equals", value: "Ana" },
    ];
    await expect(
      runMeasureCheck(counted(w.trackId, ana).check.params, {
        userId: OWNER,
        workspaceId: null,
      })
    ).resolves.toMatchObject({ detail: { value: 1 } });
    // CONTROL: the list reads it the same way.
    await expect(
      runMeasureCheck(
        {
          op: "entities.list",
          params: { profileSlug: "practice-log" },
          filters: ana,
          threshold: 1,
        },
        { userId: OWNER, workspaceId: B }
      )
    ).resolves.toMatchObject({ detail: { value: 1 } });
  });

  it("a record the owner may not read still refuses a filtered check: unmeasured, never failed", async () => {
    const w = await work((t) => [
      counted(t, [{ field: "title", operator: "equals", value: "Run" }], {
        threshold: 2,
      }),
    ]);
    await log(w.projectId, "Run");
    // In C, which the owner does not read: it could be the second run.
    await log(w.projectId, "Run", { space: C });
    const g = (await evaluate(w)).counted!;
    expect(g.verdict).toBe("unmeasured");
    expect(g.rationale).toContain("may not read");
  });
});

/**
 * A ROLE's field: a member's tier lives on the member facet, never in the
 * person's own properties. A goal's board and the list read it there.
 * Rows rule out a filter that reads the RECORD's bag (`TRAP`: the person's
 * own `tier` says gold, its member facet says silver).
 */
describe("a filter on a role's field reads the role's facet", () => {
  const PERSON = randomUUID();
  const MEMBER = randomUUID();

  beforeAll(async () => {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, entity_scope, workspace_id) values ($1, 'gc-person', 'Person', 'kind', 'workspace', $3), ($2, 'gc-member', 'Member', 'role', 'workspace', $3)`,
      [PERSON, MEMBER, B]
    );
    const { buildStoredConstraints } = await import("@synap/database");
    const stage = await field(
      "memberStage",
      "string",
      buildStoredConstraints({
        enumOptions: [
          { key: "invited", category: "open" },
          { key: "joined", category: "done" },
        ],
      })
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
      [MEMBER, stage]
    );
    for (const [slug, type] of [
      ["tier", "string"],
      ["badge", "secret"],
    ] as const)
      await q(
        `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
        [MEMBER, await field(slug, type)]
      );
  });

  /** A person filed in the project, wearing the member role in `tier`. */
  async function member(projectId: string, tier: string, own?: string) {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties, created_at, updated_at)
       values ($1, $2, $3, 'gc-person', $4, 'Someone', $5::jsonb, now(), now())`,
      [id, OWNER, B, PERSON, JSON.stringify(own ? { tier: own } : {})]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, properties, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'joined', 'done', $6::jsonb, '{}'::jsonb, now(), now())`,
      [
        randomUUID(),
        id,
        MEMBER,
        OWNER,
        B,
        JSON.stringify({ tier, memberStage: "joined" }),
      ]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       values ($1, $2, $3, $4, $5, 'belongs_to_project')`,
      [randomUUID(), OWNER, B, id, projectId]
    );
  }

  const tierIs = (tier: string) => [
    { field: "properties.tier", operator: "equals", value: tier },
  ];
  const onBoard = (trackId: string, filters: unknown[]) => ({
    op: "lifecycle.board",
    params: { profileSlug: "gc-member", column: "joined", trackId },
    ...(filters.length ? { filters } : {}),
    threshold: 1,
  });

  it("a goal's board counts the members whose facet says gold, never a record's own field", async () => {
    const w = await work(() => []);
    // Unique: the list below reads the whole space, every case's members.
    const gold = `gold-${randomUUID().slice(0, 8)}`;
    // Two members whose facet says gold, and one whose RECORD says gold: a
    // filter that read the record's bag would count 1, never 2.
    await member(w.projectId, gold);
    await member(w.projectId, gold);
    await member(w.projectId, "silver", gold); // TRAP
    await member(w.projectId, "bronze");
    await expect(
      runMeasureCheck(onBoard(w.trackId, tierIs(gold)), {
        userId: OWNER,
        workspaceId: null,
      })
    ).resolves.toMatchObject({ detail: { value: 2 } });
    // CONTROL: unfiltered, every member.
    await expect(
      runMeasureCheck(onBoard(w.trackId, []), {
        userId: OWNER,
        workspaceId: null,
      })
    ).resolves.toMatchObject({ detail: { value: 4 } });
    // The list reads it the same way: the TRAP's own field is not its tier.
    await expect(
      runMeasureCheck(
        {
          op: "entities.list",
          params: { profileSlug: "gc-member" },
          filters: tierIs(gold),
          threshold: 1,
        },
        { userId: OWNER, workspaceId: B }
      )
    ).resolves.toMatchObject({ detail: { value: 2 } });
  });

  it("a role's secret field is refused, and an unknown one, never a filter that matches nothing", async () => {
    const w = await work(() => []);
    await member(w.projectId, "gold");
    await expect(
      runMeasureCheck(
        onBoard(w.trackId, [
          { field: "properties.badge", operator: "equals", value: "x" },
        ]),
        { userId: OWNER, workspaceId: null }
      )
    ).rejects.toThrow(/"badge" is a secret/);
    await expect(
      runMeasureCheck(
        onBoard(w.trackId, [
          { field: "properties.nope", operator: "equals", value: "x" },
        ]),
        { userId: OWNER, workspaceId: null }
      )
    ).rejects.toThrow(/Unknown property "nope" on role "gc-member"/);
  });
});
