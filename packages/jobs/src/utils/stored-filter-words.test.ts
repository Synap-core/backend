/**
 * The old filter words, read as shared view filters: which filters each one
 * becomes, and what is refused. What those filters MATCH is proven on SQL in
 * `@synap/api` services/rules/record-clause.pglite.test.ts.
 */
import { describe, expect, it } from "vitest";
import type { StepContext } from "../workers/automation-executor-types.js";
import {
  QueryFilterParseError,
  RecordClauseRefusedError,
  readStoredFilter,
  startConditions,
} from "./stored-filter-words.js";

const ctx = (payload: Record<string, unknown> = {}): StepContext =>
  ({
    trigger: { payload, subject: null },
    steps: { now: { output: { result: 1700 } } },
    automation: { id: "a1", state: {} },
  }) as unknown as StepContext;

describe("a find step's older filter", () => {
  it("reads bare names as fields, the four column names as columns", () => {
    expect(
      readStoredFilter({
        profileSlug: "post",
        roleCategory: "x",
        "post-status": "Idea",
        "properties.updatedAt": { $gt: 5 },
        title: "Weekly",
      })
    ).toEqual([
      { field: "properties.post-status", operator: "equals", value: "Idea" },
      {
        field: "properties.updatedAt",
        operator: "greater_than",
        value: "5",
      },
      { field: "title", operator: "equals", value: "Weekly" },
    ]);
  });

  it("reads JSON text with a run's values in it, quoted or not", () => {
    expect(
      readStoredFilter(
        '{"prRef": "{{trigger.payload.repo}}#7", "publish-at-ms": {"$lte": {{steps.now.output.result}}}}',
        ctx({ repo: "a/b" })
      )
    ).toEqual([
      { field: "properties.prRef", operator: "equals", value: "a/b#7" },
      {
        field: "properties.publish-at-ms",
        operator: "less_than_or_equal",
        value: "1700",
      },
    ]);
  });

  it("$ne leaves out a record without the field; $in is a list; a bare day is text", () => {
    const field = "properties.stage";
    expect(readStoredFilter({ stage: { $ne: "won" } })).toEqual([
      { field, operator: "not_equals", value: "won" },
      { field, operator: "contains", value: "" },
    ]);
    expect(readStoredFilter({ stage: { $in: ["a", 1] } })).toEqual([
      { field, operator: "in", value: ["a", "1"] },
    ]);
    expect(readStoredFilter({ stage: "2026-05-02" })).toEqual([
      { field, operator: "in", value: ["2026-05-02"] },
    ]);
  });

  it("a date column takes an ISO text, epoch millis or a Date, as one instant", () => {
    const iso = "2026-07-01T00:00:00.000Z";
    for (const value of [iso, "2026-07-01", Date.parse(iso), new Date(iso)]) {
      expect(readStoredFilter({ updatedAt: { $gte: value } })).toEqual([
        { field: "updatedAt", operator: "greater_than_or_equal", value: iso },
      ]);
    }
  });

  it("the report flow runs with no `since`: an empty date is no limit", () => {
    const gather = '{"updatedAt": {"$gte": "{{trigger.payload.since}}"}}';
    expect(readStoredFilter(gather, ctx())).toEqual([]);
    expect(readStoredFilter(gather, ctx({ since: "2026-07-20" }))).toHaveLength(
      1
    );
    expect(readStoredFilter({ createdAt: null })).toEqual([]);
    expect(readStoredFilter({ createdAt: { $gte: null } })).toEqual([]);
    // Text that is no date used to be dropped: the whole kind came back.
    expect(() => readStoredFilter(gather, ctx({ since: "last week" }))).toThrow(
      /"last week" on "updatedAt" is not a date/
    );
  });

  it("no filter is no filter: absent and blank", () => {
    for (const none of [undefined, null, "", "   ", {}]) {
      expect(readStoredFilter(none, ctx())).toEqual([]);
    }
  });

  it.each<[string, unknown, RegExp]>([
    ["an unknown operator", { stage: { $like: "x" } }, /"\$like" on "stage"/],
    ["a list operator with no list", { stage: { $in: "x" } }, /takes a list/],
    ["an empty condition", { stage: {} }, /has an empty condition/],
    ["a null on a field", { client: null }, /compared with nothing/],
    ["a null under an operator", { a: { $ne: null } }, /compared with nothing/],
    ["not JSON", "not json", /not valid JSON after templating.*unfiltered/],
    ["JSON that is no object", "[1]", /must be a JSON object, got an array/],
    ["a list", [], /must be an object or a JSON string/],
    ["empty once templated", "{{trigger.payload.f}}", /is empty after/],
  ])("refuses %s, never reads it as no filter", (_name, filter, why) => {
    expect(() => readStoredFilter(filter, ctx())).toThrow(
      QueryFilterParseError
    );
    expect(() => readStoredFilter(filter, ctx())).toThrow(why);
  });
});

describe("a start's conditions", () => {
  it("unless is empty, only is in, record is the clause on the start's kind", () => {
    const record = {
      filters: [
        { field: "title", operator: "equals" as const, value: "Launch" },
      ],
    };
    expect(
      startConditions({
        profileSlug: "post",
        unless: { property: "copy-of" },
        only: { property: "format", in: ["Video"] },
        record,
      })
    ).toEqual([
      {
        id: "unless",
        property: "copy-of",
        clause: {
          stored: [{ field: "properties.copy-of", operator: "is_empty" }],
          kind: "post",
        },
      },
      {
        id: "only",
        property: "format",
        clause: {
          stored: [
            { field: "properties.format", operator: "in", value: ["Video"] },
          ],
          kind: "post",
        },
      },
      { id: "record", clause: { profileSlug: "post", ...record } },
    ]);
    expect(startConditions({ profileSlug: "post" })).toEqual([]);
  });

  it("a record this version cannot read is refused, never ignored", () => {
    expect(() =>
      startConditions({
        profileSlug: "post",
        record: {
          filters: [{ field: "title", operator: "sounds_like" }],
        } as never,
      })
    ).toThrow(RecordClauseRefusedError);
  });
});
