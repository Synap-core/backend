/**
 * TRIPWIRE: every family the access layer reads is offered by the grant
 * editors, or named as not offered with its reason (founder, 3 Dec 2026: "the
 * UI don't show me all those permissions"; a Synap AI turn was refused
 * `track.read`, which no editor had a checkbox for).
 *
 * The set is DERIVED from the read hook (`GRANT_READ_SPECS`, itself pinned to
 * the visibility registry by `grant-read-coverage.tripwire.test.ts`), never
 * hand-listed here: a table that becomes readable through a grant joins the
 * scan by existing, and stays red until its subject is a row of
 * `GRANT_SUBJECT_CATALOG` (`@synap-core/types/grants`, what the Keys page,
 * the Synap AI page and the consent screens draw) or a line of
 * `GRANT_SUBJECTS_NOT_OFFERED`.
 */
import { describe, expect, it } from "vitest";
import {
  GRANT_SUBJECT_CATALOG,
  GRANT_SUBJECTS_NOT_OFFERED,
} from "@synap-core/types/grants";
import "./index.js"; // populates the registry
import { GRANT_READ_SPECS } from "./grant-read.js";

const readSubjects = [
  ...new Set([...GRANT_READ_SPECS.values()].map((s) => s.subject)),
].sort();
const offered = new Set(GRANT_SUBJECT_CATALOG.map((s) => s.subject));
const notOffered = new Set(Object.keys(GRANT_SUBJECTS_NOT_OFFERED));

describe("grant catalog coverage", () => {
  it("scans the real read hook (non-vacuity)", () => {
    expect(readSubjects.length).toBeGreaterThanOrEqual(30);
    expect(readSubjects).toContain("track");
  });

  it("every read subject is offered as a checkbox or named as not offered", () => {
    const missing = readSubjects.filter(
      (s) => !offered.has(s) && !notOffered.has(s)
    );
    expect(
      missing,
      "Add the subject to GRANT_SUBJECT_CATALOG (types/src/grants/catalog.ts), or to GRANT_SUBJECTS_NOT_OFFERED with why."
    ).toEqual([]);
  });

  it("every offered subject is one the access layer reads (a checkbox that grants nothing is a lie)", () => {
    const read = new Set(readSubjects);
    expect(
      GRANT_SUBJECT_CATALOG.filter(
        (s) => s.actions.includes("read") && !read.has(s.subject)
      ).map((s) => s.subject)
    ).toEqual([]);
  });

  it("no subject is both offered and not offered, and none of the unoffered is stale", () => {
    expect([...notOffered].filter((s) => offered.has(s))).toEqual([]);
    expect([...notOffered].filter((s) => !readSubjects.includes(s))).toEqual(
      []
    );
  });
});
