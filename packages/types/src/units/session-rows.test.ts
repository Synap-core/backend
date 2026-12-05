/**
 * A session's outputs and criteria as rows: ONE reader each, shared by the
 * session page and the pending session layer. Moved from pod admin
 * (`session-status.ts`) on 4 Dec 2026; pod admin's own tests
 * (`session-status.test.ts`) still read them through its re-export.
 */
import { describe, expect, it } from "vitest";
import { criterionRows, deliverableRows } from "./session-rows.js";

describe("deliverableRows", () => {
  it("counts only the pod's done stamp, keyed by THE slot key, junk left out", () => {
    expect(
      deliverableRows([
        { key: "brief", label: "Brief", status: "done" },
        { label: "Draft", claimedDone: true },
        { label: "  " },
        "junk",
      ])
    ).toEqual([
      { key: "brief", label: "Brief", done: true, door: null },
      { key: "draft", label: "Draft", done: false, door: null },
    ]);
    expect(deliverableRows(null)).toEqual([]);
  });

  it("carries its ref as a door: a page outside the pod, or an object in it", () => {
    expect(
      deliverableRows([
        { key: "pr", label: "PR", ref: { url: " https://x.test/1 " } },
        { key: "brief", label: "Brief", ref: { kind: "document", id: "d1" } },
        { key: "none", label: "None", ref: { url: "  " } },
      ]).map((r) => r.door)
    ).toEqual([
      { url: "https://x.test/1" },
      { kind: "document", id: "d1" },
      null,
    ]);
  });
});

describe("criterionRows", () => {
  it("pairs each criterion with its current verdict; required unless said otherwise", () => {
    expect(
      criterionRows(
        [
          { key: "tests", statement: "Tests pass" },
          { key: "docs", statement: "Docs updated", required: false },
        ],
        [{ criterionKey: "tests", verdict: "fail" }]
      )
    ).toEqual([
      {
        key: "tests",
        statement: "Tests pass",
        verdict: "fail",
        required: true,
      },
      {
        key: "docs",
        statement: "Docs updated",
        verdict: null,
        required: false,
      },
    ]);
  });
});
