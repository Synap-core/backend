/**
 * `measure.check` (pathways P8): a criterion's KPI read by the pod. The pure
 * half (the arguments, the number each op yields, the comparison, the
 * sentence) and the read (which procedure, as whom, in which space), with the
 * routers stubbed: the procedures themselves are their own tests'.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{
    router: string;
    proc: string;
    ctx: Record<string, unknown>;
    input: Record<string, unknown>;
  }>,
  answers: {} as Record<string, unknown>,
}));

function stubRouter(router: string) {
  return {
    createCaller: (ctx: Record<string, unknown>) =>
      new Proxy(
        {},
        {
          get: (_t, proc: string) => async (input: Record<string, unknown>) => {
            h.calls.push({ router, proc, ctx, input });
            return h.answers[`${router}.${proc}`];
          },
        }
      ),
  };
}

// Partial: `db` is faked (the stubbed routers never touch it; a goal's row
// reads as none), and every person's zone is UTC.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const none = {
    select: () => none,
    from: () => none,
    where: () => none,
    limit: async () => [],
  };
  return { ...actual, db: none, personTimeZone: async () => "UTC" };
});
// What a goal's job is missing: its own tests, on a real database.
vi.mock("../tracks/goal-job-records.js", () => ({
  jobRecords: async () => ({
    job: null,
    filed: [],
    filedUnseen: 0,
    outside: [],
    unseen: [],
  }),
}));
// The kind's field labels: read on a real database in the PGlite suites.
vi.mock("../../utils/entity-list-filters.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  declaredLabels: async () => ({}),
}));
vi.mock("../../routers/entities.js", () => ({
  entitiesRouter: stubRouter("entities"),
}));
vi.mock("../../routers/lifecycle.js", () => ({
  lifecycleRouter: stubRouter("lifecycle"),
}));
// A check reads throughput through the door's own read, in its owner's zone.
vi.mock("../lifecycle/throughput.js", () => ({
  // The door's parse is its own test's: here the input as it is given.
  throughputInput: {
    safeParse: (input: unknown) => ({ success: true, data: input }),
  },
  readThroughput: async (
    input: Record<string, unknown>,
    ctx: Record<string, unknown>,
    opts: Record<string, unknown>
  ) => {
    h.calls.push({
      router: "lifecycle",
      proc: "throughput",
      ctx: { ...ctx, ...opts },
      input,
    });
    return h.answers["lifecycle.throughput"];
  },
}));
vi.mock("../../routers/signals.js", () => ({
  signalsRouter: stubRouter("signals"),
}));

import {
  compareMeasure,
  describeMeasure,
  filterValueParam,
  isMeasureDetail,
  measureSpecSchema,
  measureValue,
  templateMeasureSpecSchema,
  moreCouldChange,
} from "./measure-check.js";
import { runMeasureCheck } from "./measure-check-read.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const SPACE = "22222222-2222-4222-8222-222222222222";
const GOAL = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  h.calls.length = 0;
  h.answers = {};
});

describe("measure.check — pure half", () => {
  it("compares with each comparator", () => {
    expect(compareMeasure(10, "gte", 10)).toBe(true);
    expect(compareMeasure(9, "gte", 10)).toBe(false);
    expect(compareMeasure(10, "gt", 10)).toBe(false);
    expect(compareMeasure(3, "lte", 3)).toBe(true);
    expect(compareMeasure(3, "lt", 3)).toBe(false);
    expect(compareMeasure(3, "eq", 3)).toBe(true);
  });

  it("each op yields its one number, or says why it has none", () => {
    expect(measureValue("entities.list", { total: 12 }, {})).toEqual({
      value: 12,
    });
    const board = {
      live: 5,
      columns: [
        { key: "open", count: 4 },
        { key: "won", count: 2 },
      ],
    };
    expect(measureValue("lifecycle.board", board, {})).toEqual({ value: 5 });
    expect(measureValue("lifecycle.board", board, { column: "won" })).toEqual({
      value: 2,
    });
    expect(
      measureValue("lifecycle.board", board, { column: "lost" })
    ).toHaveProperty("reason");
    expect(
      measureValue(
        "lifecycle.throughput",
        { buckets: [{ done: 1 }, { done: 0 }, { done: 3 }] },
        {}
      )
    ).toEqual({ value: 4 });
    expect(measureValue("attention.count", { needsYou: 6 }, {})).toEqual({
      value: 6,
    });
    // An answer with no count is never read as zero.
    expect(measureValue("entities.list", { items: [] }, {})).toHaveProperty(
      "reason"
    );
    expect(measureValue("attention.count", null, {})).toHaveProperty("reason");
  });

  it("says the grade in one sentence and knows a measure detail", () => {
    const d = {
      value: 7,
      threshold: 10,
      comparator: "gte" as const,
      op: "entities.list" as const,
    };
    expect(describeMeasure(d)).toBe(
      "entities.list counted 7; the bar is at least 10."
    );
    expect(isMeasureDetail(d)).toBe(true);
    expect(isMeasureDetail({ ...d, op: "entities.get" })).toBe(false);
    expect(isMeasureDetail("7 of 10")).toBe(false);
  });
});

describe("measure.check — filters narrow what is counted", () => {
  const board = {
    op: "lifecycle.board",
    params: { profileSlug: "practice-log", column: "done" },
    threshold: 2,
  };
  const run = { field: "title", operator: "equals", value: "Run" };
  const paths = (spec: object) => {
    const r = measureSpecSchema.safeParse(spec);
    return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
  };

  it("the board, the list, the aggregate and the throughput take the list's filters; the needs-you count takes none", () => {
    expect(paths({ ...board, filters: [run] })).toEqual([]);
    expect(
      paths({
        op: "entities.aggregate",
        params: { profileSlug: "invoice", field: "amount", fn: "sum" },
        filters: [
          { field: "properties.client", operator: "equals", value: "c1" },
        ],
        threshold: 1,
      })
    ).toEqual([]);
    expect(
      paths({
        op: "lifecycle.throughput",
        params: { profileSlug: "practice-log" },
        filters: [run],
        threshold: 1,
      })
    ).toEqual([]);
    expect(
      paths({ op: "attention.count", filters: [run], threshold: 1 })
    ).toContain("filters");
  });

  it("refuses a misspelled operator, a board's status filter, and more than 10", () => {
    expect(
      paths({ ...board, filters: [{ ...run, operator: "bogus" }] })
    ).toContain("filters.0.operator");
    expect(
      paths({
        ...board,
        filters: [{ field: "status", operator: "equals", value: "done" }],
      })
    ).toEqual(["filters.0.field"]);
    expect(paths({ ...board, filters: Array(11).fill(run) })).toContain(
      "filters"
    );
  });

  it("a goal TEMPLATE's one-value filter may name a param; a session's or a goal's own check, and the verb, never take one", async () => {
    const named = {
      ...board,
      filters: [{ ...run, value: { param: "practice" } }],
    };
    const template = (spec: object) => {
      const r = templateMeasureSpecSchema.safeParse(spec);
      return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
    };
    expect(template(named)).toEqual([]);
    expect(
      template({
        ...board,
        params: { ...board.params, windowDays: { param: "days" } },
      })
    ).toEqual([]);
    // Outside a template nothing fills it: an accepted check never measured.
    expect(paths(named)).toEqual(["filters.0.value"]);
    expect(
      paths({
        ...board,
        params: { ...board.params, windowDays: { param: "days" } },
      })
    ).toEqual(["params.windowDays"]);
    expect(
      template({
        ...board,
        filters: [{ ...run, operator: "in", value: { param: "practice" } }],
      })
    ).toEqual(["filters.0.value"]);
    // Only a filter's value and windowDays: a param elsewhere is still refused.
    expect(
      template({ ...board, params: { profileSlug: { param: "kind" } } })
    ).toContain("params.profileSlug");
    expect(filterValueParam(named.filters[0])).toBe("practice");
    expect(filterValueParam(run)).toBeNull();
    // A start writes the answer in its place: unwritten, it is never measured.
    await expect(
      runMeasureCheck(named, { userId: OWNER, workspaceId: null })
    ).rejects.toThrow(/cannot be read: filters\.0\.value/);
  });
});

describe("measure.check — one number of a number field (entities.aggregate)", () => {
  const sum = {
    op: "entities.aggregate",
    params: { profileSlug: "invoice", field: "amount", fn: "sum" },
    threshold: 10_000,
  };

  it("the spec refuses a check without its field or its fn, or with an fn it does not know", () => {
    expect(measureSpecSchema.safeParse(sum).success).toBe(true);
    const without = (name: string) => {
      const params: Record<string, unknown> = { ...sum.params };
      delete params[name];
      return measureSpecSchema.safeParse({ ...sum, params });
    };
    for (const name of ["field", "fn", "profileSlug"]) {
      const parsed = without(name);
      expect(parsed.success, name).toBe(false);
      expect(
        parsed.error!.issues.map((i) => i.path.join(".")),
        name
      ).toContain(`params.${name}`);
    }
    expect(
      measureSpecSchema.safeParse({
        ...sum,
        params: { ...sum.params, fn: "median" },
      }).success
    ).toBe(false);
    // A count reads no number: it needs no field.
    expect(
      measureSpecSchema.safeParse({
        ...sum,
        params: { profileSlug: "invoice", fn: "count", statuses: "paid" },
      }).success
    ).toBe(true);
    // A list that is not one is refused, never read as "every status".
    expect(
      measureSpecSchema.safeParse({
        ...sum,
        params: { ...sum.params, statuses: "," },
      }).success
    ).toBe(false);
    expect(
      measureSpecSchema.safeParse({
        ...sum,
        params: { ...sum.params, statuses: "paid,sent", dateField: "issuedOn" },
      }).success
    ).toBe(true);
  });

  it("its number is the value; a record with no number, or no reading at all, is no number", () => {
    const p = { field: "amount", fn: "avg" };
    expect(
      measureValue(
        "entities.aggregate",
        { value: 250, counted: 4, skipped: 0 },
        p
      )
    ).toEqual({ value: 250 });
    expect(
      measureValue(
        "entities.aggregate",
        { value: 250, counted: 4, skipped: 2 },
        p
      )
    ).toEqual({
      reason: expect.stringContaining(
        '2 of the records it reads have no number in "amount"'
      ),
    });
    expect(
      measureValue(
        "entities.aggregate",
        { value: 250, counted: 4, skipped: 1 },
        { ...p, dateField: "issuedOn" }
      )
    ).toEqual({
      reason: expect.stringContaining(
        'has no number in "amount" (or no date in "issued on")'
      ),
    });
    // The kind's own labels, and a noun for the fn: never a slug or a token.
    expect(
      measureValue(
        "entities.aggregate",
        { value: 250, counted: 4, skipped: 1 },
        { field: "amount_eur", fn: "avg" },
        { field: "Amount (EUR)" }
      )
    ).toEqual({
      reason:
        '1 of the records it reads has no number in "amount (EUR)", so the average cannot be told.',
    });
    for (const fn of ["avg", "min", "max", "latest"]) {
      expect(
        measureValue(
          "entities.aggregate",
          { value: null, counted: 0, skipped: 0 },
          { field: "amount", fn }
        ),
        fn
      ).toEqual({ reason: expect.stringMatching(/^No reading yet/) });
    }
    // Nothing adds up to 0.
    expect(
      measureValue(
        "entities.aggregate",
        { value: null, counted: 0, skipped: 0 },
        { field: "amount", fn: "sum" }
      )
    ).toEqual({ value: 0 });
    expect(measureValue("entities.aggregate", { value: 3 }, p)).toHaveProperty(
      "reason"
    );
  });

  it("says what it made of the field", () => {
    const d = {
      value: 12_000,
      threshold: 10_000,
      comparator: "gte" as const,
      op: "entities.aggregate" as const,
      fn: "sum" as const,
      field: "amount",
    };
    expect(describeMeasure(d)).toBe(
      "The total of amount is 12000; the bar is at least 10000."
    );
    expect(
      describeMeasure({
        ...d,
        fn: "latest",
        field: "amount_eur",
        fieldLabel: "Amount (EUR)",
      })
    ).toBe(
      "The latest value of amount (EUR) is 12000; the bar is at least 10000."
    );
    expect(describeMeasure({ ...d, fn: "avg", field: "amount_eur" })).toBe(
      "The average of amount eur is 12000; the bar is at least 10000."
    );
    expect(isMeasureDetail(d)).toBe(true);
  });

  it("reads through the aggregate door, in the run's space, or across the goal's project", async () => {
    h.answers["entities.aggregate"] = { value: 12_000, counted: 3, skipped: 0 };
    const done = await runMeasureCheck(
      {
        ...sum,
        params: { ...sum.params, statuses: "paid", windowDays: 30 },
      },
      { userId: OWNER, workspaceId: SPACE }
    );
    expect(done).toEqual({
      passed: true,
      detail: {
        value: 12_000,
        threshold: 10_000,
        comparator: "gte",
        op: "entities.aggregate",
        fn: "sum",
        field: "amount",
      },
    });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({
      router: "entities",
      proc: "aggregate",
      ctx: { userId: OWNER, agentUserId: null },
      input: {
        profileSlug: "invoice",
        field: "amount",
        fn: "sum",
        statuses: ["paid"],
        windowDays: 30,
        workspaceId: SPACE,
      },
    });
  });
});

describe("measure.check — a calendar period, and the lowest bucket", () => {
  const paths = (spec: object, schema = measureSpecSchema) => {
    const r = schema.safeParse(spec);
    return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
  };
  const board = {
    op: "lifecycle.board",
    params: { profileSlug: "book", column: "read" },
    threshold: 12,
  };
  const streak = {
    op: "lifecycle.throughput",
    params: { profileSlug: "practice-log", bucket: "week", count: 4 },
    threshold: 3,
  };

  it("a period goes on a board or a number, never with windowDays; reduce and countCurrent on throughput only", () => {
    for (const period of ["week", "month", "quarter", "year"])
      expect(paths({ ...board, period })).toEqual([]);
    expect(paths({ ...board, period: "fortnight" })).toEqual(["period"]);
    expect(
      paths({
        ...board,
        period: "year",
        params: { ...board.params, windowDays: 30 },
      })
    ).toEqual(["period"]);
    expect(paths({ ...streak, period: "month" })).toEqual(["period"]);
    expect(
      paths({
        op: "entities.list",
        params: { profileSlug: "book" },
        period: "year",
        threshold: 1,
      })
    ).toEqual(["period"]);
    expect(paths({ ...streak, reduce: "min" })).toEqual([]);
    expect(paths({ ...streak, reduce: "min", countCurrent: true })).toEqual([]);
    expect(paths({ ...streak, countCurrent: true })).toEqual(["countCurrent"]);
    expect(paths({ ...board, reduce: "min" })).toEqual(["reduce"]);
  });

  it("a goal TEMPLATE's period and reduce may name a param; a session's or a goal's own check never", () => {
    const named = { ...board, period: { param: "per" } };
    expect(paths(named, templateMeasureSpecSchema)).toEqual([]);
    expect(paths(named)).toContain("period");
    expect(
      paths({ ...streak, reduce: { param: "how" } }, templateMeasureSpecSchema)
    ).toEqual([]);
    expect(paths({ ...streak, reduce: { param: "how" } })).toContain("reduce");
  });

  it("min is the lowest bucket; sum adds them; no bucket is no number", () => {
    const answer = { buckets: [{ done: 3 }, { done: 3 }, { done: 2 }] };
    expect(measureValue("lifecycle.throughput", answer, {}, {}, "min")).toEqual(
      { value: 2 }
    );
    expect(measureValue("lifecycle.throughput", answer, {}, {}, "sum")).toEqual(
      { value: 8 }
    );
    expect(
      measureValue("lifecycle.throughput", { buckets: [] }, {}, {}, "min")
    ).toHaveProperty("reason");
  });

  it("says the period, and the lowest bucket, in its sentence", () => {
    expect(
      describeMeasure({
        value: 7,
        threshold: 12,
        comparator: "gte",
        op: "lifecycle.board",
        period: "month",
        periodStart: "2027-01-01",
      })
    ).toBe("lifecycle.board counted 7 this month; the bar is at least 12.");
    expect(
      describeMeasure({
        value: 2,
        threshold: 3,
        comparator: "gte",
        op: "lifecycle.throughput",
        reduce: "min",
      })
    ).toBe(
      "lifecycle.throughput counted 2 in its lowest period; the bar is at least 3."
    );
  });

  it("with a reduce, reads one bucket more and leaves the running one out, in the owner's zone", async () => {
    h.answers["lifecycle.throughput"] = {
      buckets: [{ done: 3 }, { done: 3 }, { done: 2 }, { done: 0 }],
    };
    const out = await runMeasureCheck(
      { ...streak, params: { ...streak.params, count: 3 }, reduce: "min" },
      { userId: OWNER, workspaceId: SPACE }
    );
    expect(out).toMatchObject({
      passed: false,
      detail: { value: 2, reduce: "min" },
    });
    expect(h.calls[0]).toMatchObject({
      proc: "throughput",
      ctx: { timeZone: "UTC" },
      input: { period: { bucket: "week", count: 4 } },
    });
  });
});

describe("moreCouldChange: unseen things only add to a count", () => {
  it.each([
    [2, "gte", 2, false],
    [1, "gte", 2, true],
    [2, "gt", 2, true],
    [0, "lte", 0, true],
    [1, "lte", 0, false],
    [0, "lt", 1, true],
    [2, "eq", 2, true],
    [1, "eq", 2, true],
    [3, "eq", 2, false],
  ] as const)("%s %s %s: %s", (value, comparator, threshold, could) => {
    expect(moreCouldChange(value, comparator, threshold)).toBe(could);
  });
});

describe("measure.check — the read", () => {
  it("reads as the caller, in the run's space, through the op's own procedure; the space is never a param", async () => {
    h.answers["entities.list"] = { total: 12, items: [] };
    const out = await runMeasureCheck(
      {
        op: "entities.list",
        params: { profileSlug: "meeting" },
        threshold: 10,
        // What the evaluator adds to every check verb: stripped here.
        sessionId: "s",
        criterionKey: "ten-meetings",
      },
      { userId: OWNER, workspaceId: SPACE }
    );
    expect(out).toEqual({
      passed: true,
      detail: {
        value: 12,
        threshold: 10,
        comparator: "gte",
        op: "entities.list",
      },
    });
    expect(h.calls).toHaveLength(1);
    const [call] = h.calls;
    expect(call!.router).toBe("entities");
    expect(call!.proc).toBe("list");
    // A person context: the owner's floor, no agent, not the hub door.
    expect(call!.ctx).toMatchObject({
      userId: OWNER,
      agentUserId: null,
      isHubProtocol: false,
    });
    expect(call!.input).toMatchObject({
      profileSlug: "meeting",
      workspaceId: SPACE,
      limit: 1,
    });
  });

  it("a check that names a goal is never narrowed to the run's space, for every op that takes one", async () => {
    h.answers["lifecycle.board"] = { live: 3, columns: [] };
    h.answers["lifecycle.throughput"] = { buckets: [{ done: 3 }] };
    h.answers["signals.count"] = { needsYou: 3 };
    for (const op of [
      "lifecycle.board",
      "lifecycle.throughput",
      "attention.count",
    ]) {
      const out = await runMeasureCheck(
        { op, params: { profileSlug: "deal", trackId: GOAL }, threshold: 3 },
        { userId: OWNER, workspaceId: SPACE }
      );
      expect(out.detail.scope, op).toBe("project");
    }
    expect(h.calls).toHaveLength(3);
    for (const c of h.calls) {
      expect(c.input).toMatchObject({ trackId: GOAL });
      expect(c.input).not.toHaveProperty("workspaceId");
    }
  });

  it("a board column, a throughput sum and a needs-you count each go to their procedure", async () => {
    h.answers["lifecycle.board"] = {
      live: 9,
      columns: [{ key: "won", count: 3 }],
    };
    h.answers["lifecycle.throughput"] = { buckets: [{ done: 2 }, { done: 2 }] };
    h.answers["signals.count"] = { needsYou: 4 };
    const board = await runMeasureCheck(
      {
        op: "lifecycle.board",
        params: { profileSlug: "deal", column: "won" },
        threshold: 3,
        comparator: "gte",
      },
      { userId: OWNER, workspaceId: null }
    );
    expect(board.passed).toBe(true);
    const thru = await runMeasureCheck(
      {
        op: "lifecycle.throughput",
        params: { profileSlug: "deal", bucket: "month", count: 3 },
        threshold: 5,
      },
      { userId: OWNER, workspaceId: SPACE }
    );
    expect(thru.detail.value).toBe(4);
    expect(thru.passed).toBe(false);
    const needs = await runMeasureCheck(
      {
        op: "attention.count",
        params: { profileSlug: "deal" },
        threshold: 5,
        comparator: "lt",
      },
      { userId: OWNER, workspaceId: SPACE }
    );
    expect(needs.passed).toBe(true);
    expect(h.calls.map((c) => `${c.router}.${c.proc}`)).toEqual([
      "lifecycle.board",
      "lifecycle.throughput",
      "signals.count",
    ]);
    expect(h.calls[0]!.input).toMatchObject({ column: "won", firstN: 0 });
    // A pod-wide run reads the owner's floor: no space stamped.
    expect(h.calls[0]!.input).not.toHaveProperty("workspaceId");
    expect(h.calls[1]!.input).toMatchObject({
      period: { bucket: "month", count: 3 },
    });
  });

  it("refuses a measure it cannot read, before any read", async () => {
    await expect(
      runMeasureCheck(
        { op: "entities.list", params: { workspaceId: SPACE }, threshold: 1 },
        { userId: OWNER, workspaceId: null }
      )
    ).rejects.toThrow();
    await expect(
      runMeasureCheck(
        { op: "sessions.list", threshold: 1 },
        { userId: OWNER, workspaceId: null }
      )
    ).rejects.toThrow();
    expect(h.calls).toHaveLength(0);
    // An answer without a count is an error (unmeasured), never a zero.
    h.answers["signals.count"] = {};
    await expect(
      runMeasureCheck(
        {
          op: "attention.count",
          params: { profileSlug: "deal" },
          threshold: 0,
        },
        { userId: OWNER, workspaceId: null }
      )
    ).rejects.toThrow(/without a count/);
  });
});
