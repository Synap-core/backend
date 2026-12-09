/**
 * The work graph a frame reads (`work.graph`, frame contract 21) on PGlite,
 * through the REAL frame read table (`runFrameReadOp`), the REAL project read
 * (`readProjectWorkGraph`), the REAL `buildWorkGraph` with its floors, and the
 * REAL fold (`workGraphFrameAnswer`).
 *
 *   ALICE  owns project PA (spaces W and W2) and its goals:
 *     MAIN   the project's main goal
 *     SUB    serves MAIN (primary)
 *     LEAF   serves MAIN (older, not primary) and SUB (primary)
 *     EMPTY  no session, no parent
 *     ORPHAN serves BOBGOAL (primary), a goal of BOB's project
 *     ARCH   archived
 *   and sessions: s1 (W, SUB), s2 (W, LEAF, spawned from s1), s3 (W2, no
 *   goal, waits on s1, serves MAIN), sOld (W, LEAF, closed 60 days ago),
 *   sOut (W, no project).
 *
 * Rows, each ruling out a wrong outcome:
 *  - the project read lists every goal of the project, EMPTY included (rules
 *    out "a goal is drawn only once a session is filed in it"), never ARCH;
 *  - LEAF sits under SUB (rules out "the first serves link is the parent");
 *    ORPHAN's parent reads null and BOB's goal id is nowhere (rules out "a
 *    parent the viewer cannot see is named");
 *  - the main goal is marked;
 *  - sessions carry their goal and parent; sOut and sOld are not there (rules
 *    out "the project lens is not applied", "the window is lifted");
 *  - edges: spawned_from, blocked_by and serves, session and goal ends;
 *  - `trackId`: LEAF's sessions, the settled old one too, s1 only as a far
 *    end;
 *  - the space lens: W2's sessions;
 *  - BOB reads PA's graph EMPTY with every part `ok`; with the goals read
 *    failing, ALICE's answer says `unavailable` and keeps its sessions (rules
 *    out "empty and failed draw the same");
 *  - more goals cost no more statements (rules out "a read per goal");
 *  - past the goal ceiling the rest are counted, the oldest kept;
 *  - no user: refused; a `trackId` that is not an id: the frame's error.
 *
 * Stubbed: `db`/`getDb` → a PGlite drizzle over every schema table; one seam,
 * `readGraphGoals` can be made to throw. Not seen: production Postgres plans,
 * a narrowed key's grant (`work-graph.grant.pglite.test.ts` covers the graph's
 * own withholding), the frame door's declaration check and project 403
 * (`frame-read.project.pglite.test.ts`).
 */

import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** Every statement sent to the PGlite client. */
    seen: [] as string[],
    failGoals: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        const query = client.query.bind(client);
        (client as unknown as { query: unknown }).query = (
          sql: string,
          params?: unknown[],
          opts?: unknown
        ) => {
          state.seen.push(sql);
          return query(sql, params, opts as never);
        };
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    // The lineage read lives inside @synap/database and imports `db` from its
    // client module: route it onto the same PGlite (as work-graph.pglite.test).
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});
// The one seam: the real goals read, made to fail.
vi.mock("../focus-sessions/work-graph-nodes.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../focus-sessions/work-graph-nodes.js")
    >();
  return {
    ...actual,
    readGraphGoals: async (
      ...args: Parameters<typeof actual.readGraphGoals>
    ) => {
      if (h.failGoals) throw new Error("goals read failed (test)");
      return actual.readGraphGoals(...args);
    },
  };
});

import { getTableConfig } from "drizzle-orm/pg-core";
import {
  WORK_GRAPH_FRAME_MAX_GOALS,
  type WorkGraphFrameAnswer,
} from "@synap-core/types/cell-bridge";
import { allSchemaTables, pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { readProjectWorkGraph, runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const ALICE = randomUUID();
const BOB = randomUUID();
const W = randomUUID();
const W2 = randomUUID();
const PA = randomUUID();
const PB = randomUUID();
const G = {
  main: randomUUID(),
  sub: randomUUID(),
  leaf: randomUUID(),
  empty: randomUUID(),
  orphan: randomUUID(),
  arch: randomUUID(),
  bob: randomUUID(),
};
const S = {
  s1: randomUUID(),
  s2: randomUUID(),
  s3: randomUUID(),
  old: randomUUID(),
  out: randomUUID(),
};

const as = (userId: string | null) =>
  ({ authenticated: true, userId, workspaceId: null }) as unknown as Context;

const project = (userId: string, params: Record<string, string> = {}) =>
  readProjectWorkGraph(as(userId), PA, params) as Promise<WorkGraphFrameAnswer>;

const inSpace = (userId: string | null, workspaceId: string | null) =>
  runFrameReadOp(
    as(userId),
    "work.graph",
    {},
    workspaceId
  ) as Promise<WorkGraphFrameAnswer>;

async function goal(
  id: string,
  projectId: string,
  userId: string,
  name: string,
  daysAgo: number,
  status = "active"
) {
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status, created_at, updated_at)
     values ($1, $2, $3, $4, $5, now() - make_interval(days => $6::int), now())`,
    [id, projectId, userId, name, status, daysAgo]
  );
}

async function session(
  id: string,
  o: {
    title: string;
    status?: string;
    workspaceId: string;
    projectId?: string;
    trackId?: string;
    closedDaysAgo?: number;
  }
) {
  const days = o.closedDaysAgo ?? 0;
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, origin, workspace_id, project_id, track_id, metadata, expected_outputs, criteria, stages, agent_ids, started_at, created_at, updated_at, closed_at)
     values ($1, $2, $3, 'the goal', $4, 'human', $5, $6, $7, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}',
             now() - make_interval(days => $8::int) - interval '2 hours',
             now() - make_interval(days => $8::int) - interval '2 hours',
             now() - make_interval(days => $8::int) - interval '1 hour',
             case when $4 = 'closed' then now() - make_interval(days => $8::int) - interval '1 hour' else null end)`,
    [
      id,
      ALICE,
      o.title,
      o.status ?? "active",
      o.workspaceId,
      o.projectId ?? null,
      o.trackId ?? null,
      days,
    ]
  );
}

const link = (
  fromType: string,
  from: string,
  toType: string,
  to: string,
  linkType: string,
  o: { primary?: boolean; minutesAgo?: number } = {}
) =>
  q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, now() - make_interval(mins => $8::int))`,
    [
      randomUUID(),
      fromType,
      from,
      toType,
      to,
      linkType,
      JSON.stringify(o.primary ? { primary: true } : {}),
      o.minutesAgo ?? 0,
    ]
  );

const parents = (a: WorkGraphFrameAnswer) =>
  Object.fromEntries(a.goals.map((g) => [g.id, g.parentGoalId]));
const edgesOf = (a: WorkGraphFrameAnswer) =>
  a.edges
    .map(
      (e) =>
        `${e.kind}:${e.fromKind ?? "session"}:${e.from}>${e.toKind ?? "session"}:${e.to}`
    )
    .sort();
const windowIds = (a: WorkGraphFrameAnswer, inWindow = true) =>
  a.sessions
    .filter((s) => s.inWindow === inWindow)
    .map((s) => s.id)
    .sort();
const ALL_OK = {
  blockedBy: { status: "ok" },
  farEnds: { status: "ok" },
  goals: { status: "ok" },
  crossKind: { status: "ok" },
  serves: { status: "ok" },
};

afterEach(() => {
  h.failGoals = false;
});

beforeAll(async () => {
  await h.init();
  const tables = allSchemaTables();
  // Non-vacuity: the schema walk saw the tables this read joins.
  expect(tables.map((t) => getTableConfig(t).name)).toEqual(
    expect.arrayContaining([
      "focus_sessions",
      "links",
      "projects",
      "project_tracks",
    ])
  );
  for (const t of tables) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, user_type) values ($1, $2, 'human'), ($3, $4, 'human')`,
    [ALICE, `${ALICE}@x.test`, BOB, `${BOB}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'W',$3,'{}'::jsonb), ($2,'W2',$3,'{}'::jsonb)`,
    [W, W2, ALICE]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $3, 'owner'), (gen_random_uuid(), $2, $3, 'owner')`,
    [W, W2, ALICE]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, main_goal_id) values
       ($1,$2,$3,'Alice project',$4), ($5,$6,null,'Bob project',null)`,
    [PA, ALICE, W, G.main, PB, BOB]
  );
  await goal(G.main, PA, ALICE, "Fund Synap", 10);
  await goal(G.sub, PA, ALICE, "Close the seed", 9);
  await goal(G.leaf, PA, ALICE, "Build the deck", 8);
  await goal(G.empty, PA, ALICE, "Not started", 7);
  await goal(G.orphan, PA, ALICE, "Under a hidden goal", 6);
  await goal(G.arch, PA, ALICE, "Given up", 5, "archived");
  await goal(G.bob, PB, BOB, "Bob's goal", 4);
  await link("track", G.sub, "track", G.main, "serves", { primary: true });
  // LEAF: the OLDER link is not the primary one.
  await link("track", G.leaf, "track", G.main, "serves", { minutesAgo: 30 });
  await link("track", G.leaf, "track", G.sub, "serves", { primary: true });
  await link("track", G.orphan, "track", G.bob, "serves", { primary: true });

  await session(S.s1, {
    title: "Raise",
    workspaceId: W,
    projectId: PA,
    trackId: G.sub,
  });
  await session(S.s2, {
    title: "Deck",
    status: "paused",
    workspaceId: W,
    projectId: PA,
    trackId: G.leaf,
  });
  await session(S.s3, { title: "Numbers", workspaceId: W2, projectId: PA });
  await session(S.old, {
    title: "First deck",
    status: "closed",
    workspaceId: W,
    projectId: PA,
    trackId: G.leaf,
    closedDaysAgo: 60,
  });
  await session(S.out, { title: "Elsewhere", workspaceId: W });
  await link("session", S.s2, "session", S.s1, "spawned_from");
  await link("session", S.s3, "session", S.s1, "blocked_by");
  await link("session", S.s3, "track", G.main, "serves");
}, 120_000);

describe("work.graph on a project", () => {
  it("lists every goal of the project with the goal it sits under, the main one marked", async () => {
    const a = await project(ALICE);
    expect(parents(a)).toEqual({
      [G.main]: null,
      [G.sub]: G.main,
      // The primary parent, not the older link.
      [G.leaf]: G.sub,
      // No session is filed in it: listed all the same.
      [G.empty]: null,
      // Its parent is BOB's: never named.
      [G.orphan]: null,
    });
    expect(a.goals.filter((g) => g.isMain).map((g) => g.id)).toEqual([G.main]);
    expect(a.goals.find((g) => g.id === G.sub)).toEqual({
      id: G.sub,
      name: "Close the seed",
      status: "active",
      projectId: PA,
      parentGoalId: G.main,
    });
    const wire = JSON.stringify(a);
    expect(wire).not.toContain(G.bob);
    expect(wire).not.toContain(G.arch);
    expect(a.sections).toEqual(ALL_OK);
    expect(a.window).toMatchObject({
      allSettled: false,
      truncated: false,
      omitted: 0,
      goalsOmitted: 0,
    });
  });

  it("carries the project's sessions with their goal and parent, and the links between them", async () => {
    const a = await project(ALICE);
    expect(
      a.sessions
        .map((s) => ({
          id: s.id,
          title: s.title,
          status: s.status,
          goalId: s.goalId,
          parentSessionId: s.parentSessionId,
          inWindow: s.inWindow,
        }))
        .sort((x, y) => x.title.localeCompare(y.title))
    ).toEqual([
      {
        id: S.s2,
        title: "Deck",
        status: "paused",
        goalId: G.leaf,
        parentSessionId: S.s1,
        inWindow: true,
      },
      {
        id: S.s3,
        title: "Numbers",
        status: "active",
        goalId: null,
        parentSessionId: null,
        inWindow: true,
      },
      {
        id: S.s1,
        title: "Raise",
        status: "active",
        goalId: G.sub,
        parentSessionId: null,
        inWindow: true,
      },
    ]);
    // Not of the project, and settled before the window: not there.
    const wire = JSON.stringify(a);
    expect(wire).not.toContain(S.out);
    expect(wire).not.toContain(S.old);
    expect(edgesOf(a)).toEqual(
      [
        `spawned_from:session:${S.s2}>session:${S.s1}`,
        `blocked_by:session:${S.s3}>session:${S.s1}`,
        `serves:session:${S.s3}>track:${G.main}`,
        `serves:track:${G.sub}>track:${G.main}`,
        `serves:track:${G.leaf}>track:${G.main}`,
        `serves:track:${G.leaf}>track:${G.sub}`,
      ].sort()
    );
  });

  it("trackId: that goal's sessions, settled ones of any age, the rest only as far ends", async () => {
    const a = await project(ALICE, { trackId: G.leaf });
    expect(windowIds(a)).toEqual([S.s2, S.old].sort());
    expect(windowIds(a, false)).toEqual([S.s1]);
    expect(a.window.allSettled).toBe(true);
    expect(parents(a)[G.leaf]).toBe(G.sub);
    // One goal's read lists no other goal of the project for itself.
    expect(a.goals.map((g) => g.id)).not.toContain(G.empty);
    expect(a.goals.some((g) => g.isMain)).toBe(false);
  });

  it("another person reads it empty, every part ok: nothing of the owner's", async () => {
    const a = await project(BOB);
    expect(a.goals).toEqual([]);
    expect(a.sessions).toEqual([]);
    expect(a.edges).toEqual([]);
    expect(a.sections).toEqual(ALL_OK);
  });

  it("a goals read that failed is said unavailable, never an empty graph", async () => {
    h.failGoals = true;
    const a = await project(ALICE);
    expect(a.sections.goals).toEqual({
      status: "unavailable",
      reason: expect.any(String),
    });
    expect(a.goals).toEqual([]);
    expect(windowIds(a)).toEqual([S.s1, S.s2, S.s3].sort());
    // A link to a goal the answer does not hold is not drawn.
    expect(edgesOf(a)).toEqual(
      [
        `spawned_from:session:${S.s2}>session:${S.s1}`,
        `blocked_by:session:${S.s3}>session:${S.s1}`,
      ].sort()
    );
  });
});

describe("work.graph in a space", () => {
  it("reads that space's sessions; what they point at comes as a far end", async () => {
    const a = await inSpace(ALICE, W2);
    expect(windowIds(a)).toEqual([S.s3]);
    expect(windowIds(a, false)).toEqual([S.s1]);
    expect(a.goals.some((g) => g.isMain)).toBe(false);
    expect(a.window.goalsOmitted).toBe(0);
  });

  it("refuses a viewer with no user, a trackId that is not an id, and a project filter", async () => {
    await expect(inSpace(null, W)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      runFrameReadOp(as(ALICE), "work.graph", { trackId: "leaf" }, W)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      readProjectWorkGraph(as(ALICE), PA, { trackId: "leaf" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // "This space, only this project" is not a lens the work graph has.
    await expect(
      runFrameReadOp(as(ALICE), "work.graph", {}, W, PA)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("work.graph: the goals' cost and ceiling", () => {
  const statements = async () => {
    const before = h.seen.length;
    const a = await project(ALICE);
    return { n: h.seen.length - before, a };
  };

  it("more goals, each with a parent, cost no more statements", async () => {
    await statements(); // warm
    const base = await statements();
    expect(base.n).toBeGreaterThan(3);
    expect((await statements()).n).toBe(base.n);
    for (let i = 0; i < 6; i++) {
      const id = randomUUID();
      await goal(id, PA, ALICE, `More ${i}`, 3);
      await link("track", id, "track", G.main, "serves", { primary: true });
    }
    const more = await statements();
    expect(more.a.goals.length).toBe(base.a.goals.length + 6);
    expect(
      more.a.goals
        .filter((g) => g.name.startsWith("More "))
        .map((g) => g.parentGoalId)
    ).toEqual(Array.from({ length: 6 }, () => G.main));
    expect(more.n).toBe(base.n);
  });

  it("past the ceiling the rest are counted, and the oldest are kept", async () => {
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status, created_at, updated_at)
       select gen_random_uuid(), $1, $2, 'Bulk ' || n, 'active', now(), now()
       from generate_series(1, $3::int) n`,
      [PA, ALICE, WORK_GRAPH_FRAME_MAX_GOALS]
    );
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from project_tracks where project_id = $1 and status <> 'archived'`,
      [PA]
    );
    const total = rows[0]!.n;
    expect(total).toBeGreaterThan(WORK_GRAPH_FRAME_MAX_GOALS);
    const a = await project(ALICE);
    expect(a.window.goalsOmitted).toBe(total - WORK_GRAPH_FRAME_MAX_GOALS);
    expect(a.goals.length).toBe(WORK_GRAPH_FRAME_MAX_GOALS);
    expect(a.goals.map((g) => g.id)).toEqual(
      expect.arrayContaining([G.main, G.sub, G.leaf, G.empty, G.orphan])
    );
  });
});
