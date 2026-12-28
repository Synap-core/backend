/**
 * A GOAL'S CHANGE AND ITS FACT ARE ONE TRANSACTION, on PGlite: the REAL goal
 * writes (`startTrack`, `applyTrackStatus`, `applyTrackStageAdvance`,
 * `applyTrackDirection`, `applyTrackParams`, `applyTrackStageAdd`,
 * `acceptGoalCriterion`), the REAL repository and the REAL `oweEvent`.
 *
 *   - an owe that fails takes the change back with it, and its echo is never
 *     appended (owing after the commit would leave the change behind);
 *   - a write owes exactly one fact, and delivers it;
 *   - a refused compare-and-set owes nothing;
 *   - a move joined to the caller's transaction is delivered only when the
 *     caller says it committed, and rolls back with it;
 *   - a birth taken back half-way leaves no fact to deliver, and nobody can
 *     deliver one still going on.
 *
 * Stubbed: governance (granted), the delivery (its ids are recorded).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  /** The type whose owe throws. */
  failType: null as string | null,
  /** The birth's step after its row throws. */
  birthFails: false,
  /** Runs inside the birth, once the goal's row is committed. */
  duringBirth: null as null | (() => Promise<void>),
  delivered: [] as string[],
  echoes: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const mocked = {
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () => h.db,
    EventRepository: class {
      async append(e: { type: string; subjectId: string }) {
        h.echoes.push(`${e.type} ${e.subjectId}`);
      }
    },
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async () => ({ granted: true }),
  previewPermissionDecision: async () => ({ decision: "execute" }),
  proposedMessageFor: (_t: string, fallback: string) => fallback,
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => {}, { failType: () => h.failType }),
    dispatchOwed: async (owed: { id: string }) => {
      h.delivered.push(owed.id);
      return 1;
    },
  };
});
vi.mock("../track-participant-store.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../track-participant-store.js")>();
  return {
    ...actual,
    seedGoalOwner: async (...args: Parameters<typeof actual.seedGoalOwner>) => {
      if (h.birthFails) throw new Error("no owner (test)");
      await h.duringBirth?.();
      return actual.seedGoalOwner(...args);
    },
  };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getDb, listDueOwedEvents, listFreshOwedEvents } from "@synap/database";
import * as schema from "@synap/database/schema";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { holdTrackEchoes } from "../track-repo.js";
import {
  acceptGoalCriterion,
  applyTrackDirection,
  applyTrackParams,
  applyTrackStageAdd,
  applyTrackStageAdvance,
  applyTrackStatus,
  getTrack,
  startTrack,
} from "../tracks-service.js";

const USER = "user-1";
const PROJECT = randomUUID();
const actor = { userId: USER };
const project = { id: PROJECT, workspaceId: null, userId: USER };
const who = { userId: USER, statedBy: USER, confirmedBy: USER };
const LOOP_ON = { loop: { on: true } };

let client: PGlite;
const q = async <T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
) => (await client.query<T>(sql, params)).rows;

const goalNamed = (name: string) =>
  q<{ id: string }>(`select id from project_tracks where name = $1`, [name]);
const owedBy = (trackId: string) =>
  q<{ id: string; type: string; payload: { data: Record<string, unknown> } }>(
    `select id, type, payload from event_outbox where subject_key = $1`,
    [`track:${trackId}`]
  );
const goalOf = async (id: string) => (await getTrack(id, actor))!;

/** A running goal on stage `a` of two, owing and having announced nothing. */
async function goal() {
  const started = await startTrack({
    projectId: PROJECT,
    name: `Goal ${randomUUID()}`,
    actor,
  });
  if (started.status !== "started") throw new Error(started.status);
  const { id } = started.track;
  await q(
    `update project_tracks set current_stage = 'a', definition_snapshot = $2::jsonb, criteria = $3::jsonb where id = $1`,
    [
      id,
      JSON.stringify({
        stages: [
          { key: "a", name: "A", category: "planned" },
          { key: "b", name: "B", category: "started" },
        ],
        params: [{ name: "budget", type: "number" }],
      }),
      JSON.stringify([
        { key: "x", statement: "It is x.", check: { kind: "judge" } },
      ]),
    ]
  );
  await q(`delete from event_outbox`);
  h.delivered.length = 0;
  h.echoes.length = 0;
  return goalOf(id);
}
type Goal = Awaited<ReturnType<typeof goal>>;

const MOVES: Array<{
  name: string;
  type: string;
  run: (track: Goal) => Promise<unknown>;
  /** Someone else changes what the write was decided on (none: no compare-and-set). */
  overtaken?: string;
  data: Record<string, unknown>;
}> = [
  {
    name: "a status move",
    type: "track.update.completed",
    run: (t) => applyTrackStatus(t, project, "paused", USER),
    overtaken: `status = 'completed'`,
    data: { projectId: PROJECT, fromStatus: "active", toStatus: "paused" },
  },
  {
    name: "a stage move",
    type: "track.stage_changed.completed",
    run: (t) =>
      applyTrackStageAdvance({
        track: t,
        project,
        toStage: "b",
        userId: USER,
        gate: false,
      }),
    overtaken: `current_stage = 'b'`,
    data: {
      projectId: PROJECT,
      playbookId: null,
      fromStage: "a",
      toStage: "b",
      workspaceId: null,
      userId: USER,
    },
  },
  {
    name: "the loop switched on",
    type: "track.update.completed",
    run: (t) =>
      applyTrackDirection(
        t,
        project,
        {
          ...LOOP_ON,
          criteria: ["x", "y"].map((key) => ({
            key,
            statement: `It is ${key}.`,
            check: { kind: "judge" },
          })),
        },
        who
      ),
    overtaken: `criteria = '[{"key":"z","statement":"It is z."}]'::jsonb`,
    data: { projectId: PROJECT, workspaceId: null, loop: "on" },
  },
  {
    // Before: only `loop: "on"` owed; an edit that left the loop off echoed.
    name: "a criteria edit, the loop left off",
    type: "track.update.completed",
    run: (t) =>
      applyTrackDirection(
        t,
        project,
        {
          criteria: ["x", "y"].map((key) => ({
            key,
            statement: `It is ${key}.`,
            check: { kind: "judge" },
          })),
        },
        who
      ),
    overtaken: `criteria = '[{"key":"z","statement":"It is z."}]'::jsonb`,
    data: { projectId: PROJECT, workspaceId: null },
  },
  {
    name: "a direction edit",
    type: "track.update.completed",
    run: (t) => applyTrackDirection(t, project, { direction: "Aim" }, who),
    data: { projectId: PROJECT, workspaceId: null },
  },
  {
    name: "a params change",
    type: "track.update.completed",
    run: (t) => applyTrackParams(t, project, { budget: "5" }, USER),
    data: { projectId: PROJECT, workspaceId: null, changedKeys: ["budget"] },
  },
  {
    name: "a criterion verdict",
    type: "track.update.completed",
    run: (t) =>
      acceptGoalCriterion({
        trackId: t.id,
        criterionKey: "x",
        decision: "changes_asked",
        note: "Redo it.",
        actor,
      }),
    data: {
      projectId: PROJECT,
      workspaceId: null,
      criterion: "x",
      decision: "changes_asked",
    },
  },
  {
    name: "a stage added",
    type: "track.update.completed",
    run: (t) =>
      applyTrackStageAdd(
        t,
        project,
        { name: "C", key: "c" },
        { userId: USER, addedBy: USER }
      ),
    overtaken: `definition_snapshot = '{"stages":[{"key":"a","name":"A","category":"planned"}]}'::jsonb`,
    data: { projectId: PROJECT, workspaceId: null, addedStage: "c" },
  },
];

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  await client.exec(linksUniqueEdgeDdl());
  h.db = drizzle(client, { schema });
  await q(
    `insert into users (id, email, user_type) values ($1, 'u@example.test', 'human')`,
    [USER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, null, 'Launch', 'active')`,
    [PROJECT, USER]
  );
});

beforeEach(async () => {
  await q(`delete from event_outbox`);
  h.failType = null;
  h.birthFails = false;
  h.duringBirth = null;
  h.delivered.length = 0;
  h.echoes.length = 0;
});

describe.each(MOVES)("$name", ({ type, run, overtaken, data }) => {
  it("is taken back whole when its fact cannot be owed", async () => {
    const track = await goal();
    h.failType = type;
    await expect(run(track)).rejects.toThrow("owe failed (test)");
    expect(await goalOf(track.id)).toEqual(track);
    expect(await owedBy(track.id)).toEqual([]);
    expect(h.echoes).toEqual([]);
    expect(h.delivered).toEqual([]);
  });

  it("owes exactly one fact, and delivers it", async () => {
    const track = await goal();
    await run(track);
    const owed = await owedBy(track.id);
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ type });
    expect(owed[0]!.payload.data).toEqual({ trackId: track.id, ...data });
    expect(h.delivered).toEqual([owed[0]!.id]);
    expect(h.echoes).toEqual([`track.update.completed ${track.id}`]);
  });

  it.skipIf(!overtaken)(
    "owes nothing when someone else moved the goal first",
    async () => {
      const track = await goal();
      await q(`update project_tracks set ${overtaken} where id = $1`, [
        track.id,
      ]);
      await expect(run(track)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await owedBy(track.id)).toEqual([]);
      expect(h.echoes).toEqual([]);
      expect(h.delivered).toEqual([]);
    }
  );
});

describe("a start", () => {
  const start = (name: string) =>
    startTrack({ projectId: PROJECT, name, actor });

  it("leaves no goal when its fact cannot be owed", async () => {
    h.failType = "track.create.completed";
    await expect(start("Unowed")).rejects.toThrow("owe failed (test)");
    expect(await goalNamed("Unowed")).toEqual([]);
    expect(await q(`select 1 from event_outbox`)).toEqual([]);
    expect(h.echoes).toEqual([]);
    expect(h.delivered).toEqual([]);
  });

  it("owes exactly one fact; the same start again owes none", async () => {
    const first = await start("Once");
    if (first.status !== "started") throw new Error(first.status);
    const owed = await owedBy(first.track.id);
    expect(owed.map((o) => o.type)).toEqual(["track.create.completed"]);
    expect(owed[0]!.payload.data).toEqual({
      trackId: first.track.id,
      projectId: PROJECT,
      playbookId: null,
      methodVersion: "1",
    });
    expect(h.delivered).toEqual([owed[0]!.id]);

    expect((await start("Once")).status).toBe("exists");
    expect(await owedBy(first.track.id)).toHaveLength(1);
    expect(h.delivered).toHaveLength(1);
  });

  /** RED without `holdMs` on the goal's fact: both lists name it. */
  it("a birth that takes long is announced by nobody before it is whole", async () => {
    let due: string[] | null = null;
    h.duringBirth = async () => {
      await q(
        `update event_outbox set created_at = now() - interval '5 minutes' where type = 'track.create.completed'`
      );
      expect(await goalNamed("Slow")).toHaveLength(1);
      const db = (await getDb()) as never;
      due = [
        ...(await listFreshOwedEvents(db)),
        ...(await listDueOwedEvents(db)),
      ];
    };
    const started = await start("Slow");
    expect(due).toEqual([]);
    if (started.status !== "started") throw new Error(started.status);
    const [owed] = await owedBy(started.track.id);
    expect(h.delivered).toEqual([owed!.id]);
  });

  it("taken back half-way leaves nothing to deliver", async () => {
    h.birthFails = true;
    await expect(start("Half")).rejects.toThrow("no owner (test)");
    expect(await goalNamed("Half")).toEqual([]);
    expect(await q(`select 1 from event_outbox`)).toEqual([]);
    expect(h.delivered).toEqual([]);
  });
});

describe("a status move in its caller's transaction", () => {
  it("is announced after the caller's commit, never before", async () => {
    const track = await goal();
    const held = holdTrackEchoes();
    const db = await getDb();
    await db.transaction(async (tx) => {
      await applyTrackStatus(
        track,
        project,
        "completed",
        USER,
        { verdict: "met" },
        {},
        { tx, held }
      );
      expect(h.echoes).toEqual([]);
      expect(h.delivered).toEqual([]);
    });
    const [owed] = await owedBy(track.id);
    expect(h.delivered).toEqual([]);
    await held.flush();
    expect(h.echoes).toEqual([`track.update.completed ${track.id}`]);
    expect(h.delivered).toEqual([owed!.id]);
  });

  it("rolls back with the caller", async () => {
    const track = await goal();
    const held = holdTrackEchoes();
    const db = await getDb();
    await expect(
      db.transaction(async (tx) => {
        await applyTrackStatus(
          track,
          project,
          "paused",
          USER,
          {},
          {},
          {
            tx,
            held,
          }
        );
        throw new Error("the caller failed");
      })
    ).rejects.toThrow("the caller failed");
    expect(await goalOf(track.id)).toEqual(track);
    expect(await owedBy(track.id)).toEqual([]);
    expect(h.echoes).toEqual([]);
    expect(h.delivered).toEqual([]);
  });
});
