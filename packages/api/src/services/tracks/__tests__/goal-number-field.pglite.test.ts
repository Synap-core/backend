/**
 * A GOAL'S CHECK THAT READS A NUMBER (`measure.check` with
 * `entities.aggregate`): "the paid invoices sum to at least 10 000".
 *
 * Real, on PGlite (rows read back): the `entities.aggregate` door (the list's
 * WHERE, its read floor and project lens, the field check), `runMeasureCheck`,
 * `evaluateSession`, `recordSessionEvaluation`, the pod's first count
 * (`countUngradedChecks`). Stubbed, as in `goal-count-across-spaces`:
 * `executeCapability` hands the arguments to the real verb and turns a throw
 * into its `error` outcome; the notification door; the event log's echo.
 *
 *   OWNER reads spaces A and B; WIDE reads A, B and C. A project's home is A,
 *   its invoices live in A, B and C. The invoice kind declares `amount` (a
 *   number), `issuedOn` (a date), `pin` (a secret) and its lifecycle.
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

import { TRPCError } from "@trpc/server";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../../../routers/entities.js";
import { evaluateSession } from "../../focus-sessions/evaluations/evaluate.js";
import {
  isNotMeasurable,
  runMeasureCheck,
} from "../../capabilities/measure-check-read.js";
import {
  countUngradedChecks,
  resetGoalFirstCountForTests,
} from "../goal-first-count.js";
import { recheckGoal } from "../goal-recheck.js";

/** Reads A and B. */
const OWNER = "11111111-1111-4111-8111-111111111111";
/** Reads A, B and C. */
const WIDE = "22222222-2222-4222-8222-222222222222";
const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()] as const;
const INVOICE = randomUUID();
const DAY = 86_400_000;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

async function field(slug: string, valueType: string, constraints = {}) {
  const def = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, $2, $3, $4::jsonb)`,
    [def, slug, valueType, JSON.stringify(constraints)]
  );
  return def;
}

/** An invoice filed in the project, with these properties. */
async function invoice(
  projectId: string,
  space: string,
  status: string,
  properties: Record<string, unknown>,
  createdDaysAgo = 0
): Promise<string> {
  const id = randomUUID();
  // The person who may read it in its space: C's is not OWNER's.
  const by = space === C ? WIDE : OWNER;
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
     values ($1, $2, $3, 'invoice', $4, 'Invoice', $5, $6::jsonb, $7, now())`,
    [
      id,
      by,
      space,
      INVOICE,
      status,
      JSON.stringify(properties),
      ago(createdDaysAgo),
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
async function work(
  checksOf: (trackId: string) => unknown[],
  runStatus = "active"
) {
  const [projectId, trackId, sessionId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  const checks = JSON.stringify(checksOf(trackId));
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, $3, 'Rivemont', 'active', now(), now())`,
    [projectId, OWNER, A]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Get paid', '{}'::jsonb, '1', 'active', $4::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [trackId, projectId, OWNER, checks]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, track_id, status, goal, criteria, expected_outputs, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 'work', $7::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [sessionId, OWNER, A, projectId, trackId, runStatus, checks]
  );
  return { projectId, trackId, sessionId, userId: OWNER };
}

/** "The paid invoices add up to …": a check on the goal's number. */
const billed = (
  trackId: string | null,
  threshold: number,
  o: {
    fn?: string;
    comparator?: string;
    params?: Record<string, unknown>;
  } = {}
) => ({
  key: "billed",
  statement: `The paid invoices add up to ${threshold}`,
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "entities.aggregate",
      params: {
        profileSlug: "invoice",
        field: "amount",
        fn: o.fn ?? "sum",
        statuses: "paid",
        ...(trackId ? { trackId } : {}),
        ...o.params,
      },
      threshold,
      comparator: o.comparator ?? "gte",
    },
  },
});

interface Grade {
  criterion_key: string;
  verdict: string;
  rationale: string | null;
  evidence: { result?: { value: number; scope?: string; fn?: string } };
}
const gradesOf = async (sessionId: string) =>
  (
    await q<Grade>(
      `select criterion_key, verdict, rationale, evidence from session_evaluations where session_id = $1 order by created_at`,
      [sessionId]
    )
  ).rows;
const verdictsOf = async (w: { sessionId: string }) =>
  (await gradesOf(w.sessionId)).map((g) => g.verdict);

async function evaluate(w: { sessionId: string; userId: string }) {
  await evaluateSession({ sessionId: w.sessionId, userId: w.userId });
  return Object.fromEntries(
    (await gradesOf(w.sessionId)).map((g) => [g.criterion_key, g])
  );
}

const door = (userId = OWNER) =>
  entitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
    agentUserId: null,
    isHubProtocol: false,
  } as never);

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
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope, workspace_id) values ($1, 'invoice', 'invoice', 'kind', 'workspace', $2)`,
    [INVOICE, B]
  );
  const { buildStoredConstraints } = await import("@synap/database");
  const status = await field(
    "invoiceStatus",
    "string",
    buildStoredConstraints({
      enumOptions: [
        { key: "sent", category: "open" },
        { key: "paid", category: "done" },
      ],
    })
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [INVOICE, status]
  );
  for (const [slug, type] of [
    ["amount", "number"],
    ["issuedOn", "date"],
    ["pin", "secret"],
  ] as const) {
    await q(
      `insert into profile_properties (profile_id, property_def_id) values ($1, $2)`,
      [INVOICE, await field(slug, type)]
    );
  }
}, 180_000);

beforeEach(async () => {
  resetGoalFirstCountForTests();
  await q(`delete from session_evaluations`);
  // An earlier case's run is never counted for the first time here.
  await q(`update focus_sessions set criteria = '[]'::jsonb`);
});

describe("the door: entities.aggregate", () => {
  it("sum, avg, min, max and latest of the paid ones, under the list's WHERE", async () => {
    const { projectId } = await work(() => []);
    await invoice(
      projectId,
      A,
      "paid",
      { amount: 100, issuedOn: "2026-12-20" },
      3
    );
    await invoice(
      projectId,
      B,
      "paid",
      { amount: 300, issuedOn: "2026-12-01" },
      1
    );
    await invoice(
      projectId,
      B,
      "sent",
      { amount: 50, issuedOn: "2026-12-10" },
      2
    );
    // Another project's invoice is not this one's.
    const other = await work(() => []);
    await invoice(other.projectId, B, "paid", { amount: 9999 });
    const read = (fn: string, more: Record<string, unknown> = {}) =>
      door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: fn as never,
        statuses: ["paid"],
        projectId,
        ...more,
      });
    expect(await read("sum")).toEqual({ value: 400, counted: 2, skipped: 0 });
    expect((await read("avg")).value).toBe(200);
    expect((await read("min")).value).toBe(100);
    expect((await read("max")).value).toBe(300);
    // Latest by when it was made, else by the date the kind names.
    expect((await read("latest")).value).toBe(300);
    expect((await read("latest", { dateField: "issuedOn" })).value).toBe(100);
    expect(await read("sum", { statuses: undefined })).toEqual({
      value: 450,
      counted: 3,
      skipped: 0,
    });
  });

  it("a record with no number is skipped and counted apart, never read as 0", async () => {
    const { projectId } = await work(() => []);
    await invoice(projectId, B, "paid", { amount: 100 });
    await invoice(projectId, B, "paid", { amount: "12" });
    await invoice(projectId, B, "paid", {});
    expect(
      await door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "sum",
        projectId,
      })
    ).toEqual({ value: 100, counted: 1, skipped: 2 });
    const none = await work(() => []);
    await invoice(none.projectId, B, "paid", {});
    expect(
      await door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "avg",
        projectId: none.projectId,
      })
    ).toEqual({ value: null, counted: 0, skipped: 1 });
  });

  it("the window reads the dateField, else when it was made; one with no date in the field is skipped", async () => {
    const { projectId } = await work(() => []);
    await invoice(projectId, B, "paid", { amount: 70, issuedOn: ago(3) });
    await invoice(projectId, B, "paid", { amount: 30, issuedOn: ago(20) });
    await invoice(projectId, B, "paid", { amount: 5 }, 20);
    const read = (more: Record<string, unknown>) =>
      door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "sum",
        projectId,
        windowDays: 7,
        ...more,
      });
    expect(await read({ dateField: "issuedOn" })).toEqual({
      value: 70,
      counted: 1,
      skipped: 1,
    });
    expect(await read({})).toEqual({ value: 100, counted: 2, skipped: 0 });
  });

  it("a date that does not exist (31 February) is undated, never a failed read", async () => {
    const { projectId } = await work(() => []);
    await invoice(projectId, B, "paid", { amount: 70, issuedOn: ago(3) });
    await invoice(projectId, B, "paid", { amount: 30, issuedOn: "2026-02-31" });
    await invoice(projectId, B, "paid", {
      amount: 5,
      issuedOn: "2026-12-01T25:00",
    });
    expect(
      await door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "sum",
        projectId,
        windowDays: 7,
        dateField: "issuedOn",
      })
    ).toEqual({ value: 70, counted: 1, skipped: 2 });
    // CONTROL: a real one on the last day of February is dated.
    const leap = await work(() => []);
    await invoice(leap.projectId, B, "paid", {
      amount: 9,
      issuedOn: "2028-02-29",
    });
    expect(
      await door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "latest",
        projectId: leap.projectId,
        dateField: "issuedOn",
      })
    ).toEqual({ value: 9, counted: 1, skipped: 0 });
  });

  it("a field that is no number, an unknown one, a secret, and a dateField that is no date: BAD_REQUEST", async () => {
    const { projectId } = await work(() => []);
    await invoice(projectId, B, "paid", { amount: 1 });
    const refused = async (more: Record<string, unknown>, said: RegExp) => {
      const err = await door()
        .aggregate({
          profileSlug: "invoice",
          field: "amount",
          fn: "sum",
          projectId,
          ...more,
        })
        .then(
          () => null,
          (e: unknown) => e
        );
      expect(err).toBeInstanceOf(TRPCError);
      expect((err as TRPCError).code).toBe("BAD_REQUEST");
      expect((err as TRPCError).message).toMatch(said);
    };
    await refused({ field: "invoiceStatus" }, /is a string, not a number/);
    await refused({ field: "nope" }, /Unknown property "nope"/);
    await refused({ field: "pin" }, /secret/);
    await refused({ dateField: "amount" }, /is a number, not a date/);
  });

  it("space × project (a frame's project filter): only what is in both", async () => {
    const { projectId } = await work(() => []);
    await invoice(projectId, B, "paid", { amount: 100 });
    await invoice(projectId, A, "paid", { amount: 20 });
    // In the space, filed in no project.
    const loose = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at, updated_at)
       values ($1, $2, $3, 'invoice', $4, 'Invoice', 'paid', '{"amount": 3}'::jsonb, now(), now())`,
      [loose, OWNER, B, INVOICE]
    );
    const read = (more: Record<string, unknown>) =>
      door().aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "sum",
        workspaceId: B,
        ...more,
      });
    expect(
      (await read({ projectId, projectWithinWorkspace: true })).value
    ).toBe(100);
    // CONTROL: the space alone holds the loose one too.
    expect((await read({})).value).toBeGreaterThanOrEqual(103);
  });

  it("a record of a space the reader may not read is not in it", async () => {
    const { projectId } = await work(() => []);
    await invoice(projectId, B, "paid", { amount: 100 });
    await invoice(projectId, C, "paid", { amount: 1000 });
    const read = (userId: string) =>
      door(userId).aggregate({
        profileSlug: "invoice",
        field: "amount",
        fn: "sum",
        projectId,
      });
    expect((await read(OWNER)).value).toBe(100);
    expect((await read(WIDE)).value).toBe(1100);
  });
});

describe("a goal's check that reads a number", () => {
  it("sums the goal's project across spaces, and says it summed", async () => {
    const w = await work((t) => [billed(t, 10_000)]);
    await invoice(w.projectId, A, "paid", { amount: 6000 });
    await invoice(w.projectId, B, "paid", { amount: 5000 });
    await invoice(w.projectId, B, "sent", { amount: 7000 });
    const g = (await evaluate(w)).billed!;
    expect(g).toMatchObject({
      verdict: "pass",
      evidence: {
        result: { value: 11_000, scope: "project", fn: "sum" },
      },
    });
    expect(g.rationale).toContain("The total of amount is 11000");
  });

  it("NEGATIVE CONTROL: one record the owner may not read refuses a passing 'at least': unmeasured, never met", async () => {
    const w = await work((t) => [billed(t, 10_000)]);
    await invoice(w.projectId, B, "paid", { amount: 11_000 });
    // In C, which the owner does not read: it could be a refund of -5000.
    await invoice(w.projectId, C, "paid", { amount: 10 });
    const g = (await evaluate(w)).billed!;
    expect(g.verdict).toBe("unmeasured");
    expect(g.rationale).toContain("may not read");
    expect(g.evidence.result).toBeUndefined();
  });

  it("no reading: an average of nothing is not measured; a sum of nothing that would pass is 'nothing to count yet'; one that fails is a plain no", async () => {
    const w = await work((t) => [
      billed(t, 100, { fn: "avg" }),
      { ...billed(t, 500, { comparator: "lte" }), key: "spent" },
      { ...billed(t, 1), key: "some" },
    ]);
    await invoice(w.projectId, B, "sent", { amount: 40 });
    const g = await evaluate(w);
    expect(g.billed!.verdict).toBe("unmeasured");
    expect(g.billed!.rationale).toMatch(/No reading yet/);
    expect(g.spent!.verdict).toBe("unmeasured");
    expect(g.spent!.rationale).toMatch(/Nothing to count yet/);
    expect(g.some).toMatchObject({
      verdict: "fail",
      evidence: { result: { value: 0 } },
    });
  });

  it("records with no number: not measured, and it says how many", async () => {
    const w = await work((t) => [billed(t, 100)]);
    await invoice(w.projectId, B, "paid", { amount: 500 });
    await invoice(w.projectId, B, "paid", { amount: "500" });
    await invoice(w.projectId, B, "paid", {});
    const g = (await evaluate(w)).billed!;
    expect(g.verdict).toBe("unmeasured");
    expect(g.rationale).toContain(
      '2 of the records it reads have no number in "amount"'
    );
  });

  it("a read that FAILS throws, and is never taken for 'not measurable'", async () => {
    const w = await work(() => []);
    await invoice(w.projectId, B, "paid", { amount: 500 });
    const check = billed(w.trackId, 100).check.params;
    await q(`alter table entities rename to entities_away`);
    let err: unknown = null;
    try {
      await runMeasureCheck(check, { userId: OWNER, workspaceId: null });
    } catch (e) {
      err = e;
    } finally {
      await q(`alter table entities_away rename to entities`);
    }
    expect(err).toBeInstanceOf(Error);
    expect(isNotMeasurable(err)).toBe(false);
    // CONTROL: the same check, with the table back, reads.
    await expect(
      runMeasureCheck(check, { userId: OWNER, workspaceId: null })
    ).resolves.toMatchObject({ passed: true, detail: { value: 500 } });
  });

  it("an average met on the goal's own records stays met when counted again: records from before the goal never pull it down", async () => {
    const w = await work(
      (t) => [billed(t, 4, { fn: "avg", params: { dateField: "issuedOn" } })],
      "closed"
    );
    await q(`update project_tracks set created_at = $2 where id = $1`, [
      w.trackId,
      ago(50),
    ]);
    // Before the goal: low. Since: met.
    await invoice(w.projectId, B, "paid", { amount: 1, issuedOn: ago(60) });
    await invoice(w.projectId, B, "paid", { amount: 5, issuedOn: ago(10) });
    // CONTROL: over all time the average is 3, under the bar.
    expect(
      (
        await door().aggregate({
          profileSlug: "invoice",
          field: "amount",
          fn: "avg",
          statuses: ["paid"],
          trackId: w.trackId,
        })
      ).value
    ).toBe(3);
    await countUngradedChecks(100, w.trackId);
    expect(await verdictsOf(w)).toEqual(["pass"]);
    // The hour counts it again, on the goal's own records: nothing changed.
    await recheckGoal(w.trackId);
    expect(await verdictsOf(w)).toEqual(["pass"]);
  });

  it("the pod's first count sums only what is dated since the goal began", async () => {
    const w = await work(
      (t) => [billed(t, 10_000, { params: { dateField: "issuedOn" } })],
      "closed"
    );
    await q(`update project_tracks set created_at = $2 where id = $1`, [
      w.trackId,
      ago(50),
    ]);
    // Dated before the goal began: not the goal's.
    await invoice(w.projectId, B, "paid", { amount: 6000, issuedOn: ago(60) });
    await invoice(w.projectId, B, "paid", { amount: 5000, issuedOn: ago(10) });
    // CONTROL: both are in the project; read without the goal's start, met.
    expect(
      (
        await door().aggregate({
          profileSlug: "invoice",
          field: "amount",
          fn: "sum",
          statuses: ["paid"],
          trackId: w.trackId,
        })
      ).value
    ).toBe(11_000);
    await countUngradedChecks(100, w.trackId);
    expect(await verdictsOf(w)).toEqual([]);

    await invoice(w.projectId, B, "paid", { amount: 5000, issuedOn: ago(2) });
    await countUngradedChecks(100, w.trackId);
    expect(await verdictsOf(w)).toEqual(["pass"]);
  });
});
