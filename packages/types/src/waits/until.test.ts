/**
 * ONE `until` GRAMMAR (Waits plan W1): every ref form a hold takes, plus
 * `date:`; THE one problem rule in a hold's, a question's and a Wait's words;
 * the one stored spelling; and the look-back table's classification.
 */
import { describe, expect, it } from "vitest";
import {
  holdProblem,
  untilProblem,
  type HoldUntil,
} from "../lifecycle/hold.js";
import {
  WAIT_LOOK_BACK,
  parseWaitUntil,
  waitLookBack,
  waitUntilOf,
  waitUntilProblem,
} from "./index.js";

const SID = "11111111-1111-4111-8111-111111111111";
const PID = "22222222-2222-4222-8222-222222222222";
const EID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-09T12:00:00.000Z");

const ok = (moves: string, to?: string) =>
  parseWaitUntil({ moves, ...(to != null ? { to } : {}) });

describe("parseWaitUntil: every form a hold takes, plus date:", () => {
  it("a subject's move, with or without `to`", () => {
    expect(ok(`entity:${EID}`)).toEqual({
      kind: "subject",
      subjectType: "entity",
      subjectId: EID,
      to: null,
    });
    for (const type of [
      "track",
      "focus_session",
      "playbook_run",
      "slot",
    ] as const) {
      expect(ok(`${type}:${EID}`, "done")).toMatchObject({
        kind: "subject",
        subjectType: type,
        to: "done",
      });
    }
    // A proposal is a wait form, never a subject form.
    expect(ok(`proposal:${PID}`, "done")).toBeNull();
  });

  it("a producer fact, with the `to` each accepts", () => {
    expect(ok("pr:Synap-core/backend#12")).toEqual({
      kind: "fact",
      ref: { kind: "pr", repo: "Synap-core/backend", number: 12 },
      to: null,
    });
    for (const to of [
      "merged",
      "closed",
      "checks_failed",
      "checks_green",
      "settles",
    ]) {
      expect(ok("pr:a/b#1", to)).toMatchObject({ kind: "fact", to });
    }
    expect(ok("pr:a/b#1", "green")).toBeNull();
    expect(ok("main:a/b")).toMatchObject({
      kind: "fact",
      ref: { kind: "main" },
    });
    expect(ok("main:a/b", "green")).toBeNull();
    expect(ok("job:kit-h", "passed")).toMatchObject({
      kind: "fact",
      ref: { kind: "job", name: "kit-h" },
      to: "passed",
    });
    expect(ok("ai:available")).toMatchObject({
      kind: "fact",
      ref: { kind: "ai" },
    });
    expect(ok("ai:later")).toBeNull();
  });

  it("a wait on the person, never with `to`", () => {
    expect(ok(`answer:${SID}/Which plan`)).toEqual({
      kind: "wait",
      ref: { kind: "answer", sessionId: SID, slot: "Which plan" },
    });
    expect(ok(`proposal:${PID}`)).toEqual({
      kind: "wait",
      ref: { kind: "proposal", proposalId: PID },
    });
    expect(ok(`answer:${SID}/x`, "done")).toBeNull();
  });

  it("date: a calendar day or an instant with its offset, never with `to`", () => {
    expect(ok("date:2026-12-15")).toEqual({ kind: "date", at: "2026-12-15" });
    expect(ok("date:2026-12-15T17:00:00Z")).toEqual({
      kind: "date",
      at: "2026-12-15T17:00:00Z",
    });
    expect(ok("date:2026-12-15T17:00:00+01:00")).toMatchObject({
      kind: "date",
    });
    expect(ok("date:2028-02-29")).toMatchObject({ kind: "date" });
    for (const bad of [
      "date:2026-12-15T17:00:00", // no offset: a different moment per device
      "date:2026-13-45",
      "date:2026-02-30",
      "date:2026-02-30T10:00:00Z",
      "date:tomorrow",
      "date:",
    ]) {
      expect(ok(bad), bad).toBeNull();
    }
    expect(ok("date:2026-12-15", "done")).toBeNull();
  });

  it("a hold's `{ date }` is the same date, as its ISO instant", () => {
    expect(parseWaitUntil({ date: "2026-12-15T17:00:00+01:00" })).toEqual({
      kind: "date",
      at: "2026-12-15T16:00:00.000Z",
    });
    expect(parseWaitUntil({ date: "not a date" })).toBeNull();
  });

  it("a `{ date }` naming a calendar day stays the day, never midnight UTC", () => {
    expect(parseWaitUntil({ date: "2026-12-15" })).toEqual({
      kind: "date",
      at: "2026-12-15",
    });
    const day = waitUntilOf(
      { date: "2026-12-15" },
      { timeZone: "Pacific/Auckland" }
    );
    expect(day?.ref).toBe("date:2026-12-15");
    // Auckland is UTC+13 in December: its 15th starts on the 14th, 11:00 UTC.
    expect(day?.at?.toISOString()).toBe("2026-12-14T11:00:00.000Z");
  });

  it("nothing else", () => {
    for (const bad of ["", "nothing", "deal:1", "pr:nope", "answer:x/y"]) {
      expect(ok(bad), bad).toBeNull();
    }
    expect(parseWaitUntil(null)).toBeNull();
  });
});

describe("THE one problem rule, in each one's words", () => {
  it("a hold's words are unchanged, and a hold never takes `date:` in moves", () => {
    const h = (until: HoldUntil) => holdProblem({ on: "thing", until }, NOW);
    expect(h({ date: "2026-12-10T00:00:00Z" })).toBeNull();
    expect(h({ date: "x" })).toBe("hold.until.date must be an ISO date.");
    expect(h({ date: "2026-12-01T00:00:00Z" })).toBe(
      "hold.until.date must be in the future."
    );
    expect(h({ moves: `answer:${SID}/x`, to: "done" })).toBe(
      'hold.until.to does not apply to "answer:": remove it.'
    );
    expect(h({ moves: "main:a/b", to: "x" })).toBe(
      'hold.until.to does not apply to "main:": remove it.'
    );
    expect(h({ moves: "job:j", to: "x" })).toBe(
      'hold.until.to for "job:" must be passed or failed.'
    );
    const forms = h({ moves: "date:2026-12-15" });
    expect(forms).toMatch(/^hold\.until\.moves must be "<entity\|track\|/);
    expect(forms).not.toMatch(/Or 'date:<ISO>'/);
  });

  it("a Wait's (and a question's) words, with the date: form", () => {
    expect(waitUntilProblem({ moves: "nothing" })).toMatch(
      /^wait\.until\.moves must be .* Or 'template:<space id>' .*, or 'date:<ISO>'\.$/
    );
    expect(
      untilProblem(
        { moves: "nothing" },
        { field: "resolvesWhen", dateRef: true }
      )
    ).toMatch(/^resolvesWhen\.moves must be /);
    expect(waitUntilProblem({ moves: "date:2026-12-15", to: "x" })).toBe(
      'wait.until.to does not apply to "date:": remove it.'
    );
    expect(waitUntilProblem({ moves: "date:2026-02-30" })).toMatch(
      /^wait\.until 'date:' must be followed by an ISO day/
    );
    // With a clock, a date must lie ahead; without, the shape alone counts.
    expect(
      waitUntilProblem({ moves: "date:2026-12-01T00:00:00Z" }, { now: NOW })
    ).toBe("wait.until 'date:' must be in the future.");
    expect(waitUntilProblem({ moves: "date:2026-12-01T00:00:00Z" })).toBeNull();
    expect(waitUntilProblem(null)).toBe("wait.until is required.");
  });

  it("a day-only date is judged by when that day STARTS in the owner's zone", () => {
    const day = (d: string, timeZone?: string) =>
      waitUntilProblem({ moves: `date:${d}` }, { now: NOW, timeZone });
    // Today began at 00:00Z: already past (UTC when no zone).
    expect(day("2026-12-09")).toBe("wait.until 'date:' must be in the future.");
    expect(day("2026-12-10")).toBeNull();
    // 10 December began at 10:00Z on 9 December in UTC+14: past by NOW.
    expect(day("2026-12-10", "Pacific/Kiritimati")).toBe(
      "wait.until 'date:' must be in the future."
    );
    // ...and not yet begun in UTC-8 (08:00Z on 10 December).
    expect(day("2026-12-10", "America/Los_Angeles")).toBeNull();
    // An unknown zone reads in UTC; no clock judges the shape alone.
    expect(day("2026-12-10", "Not/AZone")).toBeNull();
    expect(
      waitUntilProblem({ moves: "date:2026-12-01" }, { timeZone: "UTC" })
    ).toBeNull();
  });
});

describe("waitUntilOf: the one stored spelling", () => {
  it("a fact's repo and a wait's ids lowercased; `to` kept; no due date", () => {
    expect(
      waitUntilOf({ moves: "pr:Synap-core/Backend#9", to: "settles" })
    ).toEqual({ ref: "pr:synap-core/backend#9", to: "settles", at: null });
    expect(waitUntilOf({ moves: `proposal:${PID.toUpperCase()}` })).toEqual({
      ref: `proposal:${PID}`,
      to: null,
      at: null,
    });
    expect(waitUntilOf({ moves: ` entity:${EID} `, to: "done" })).toEqual({
      ref: `entity:${EID}`,
      to: "done",
      at: null,
    });
  });

  it("an instant in UTC; a hold's date the same; a day kept as the day, due at its start in the owner's zone", () => {
    const instant = waitUntilOf({ moves: "date:2026-12-15T17:00:00+01:00" });
    expect(instant).toEqual({
      ref: "date:2026-12-15T16:00:00.000Z",
      to: null,
      at: new Date("2026-12-15T16:00:00.000Z"),
    });
    // The same moment spelled two ways is ONE key (the unique index compares it).
    expect(waitUntilOf({ date: "2026-12-15T16:00:00Z" })?.ref).toBe(
      instant?.ref
    );
    expect(waitUntilOf({ moves: "date:2026-12-15" })).toEqual({
      ref: "date:2026-12-15",
      to: null,
      at: new Date("2026-12-15T00:00:00.000Z"),
    });
    expect(
      waitUntilOf({ moves: "date:2026-12-15" }, { timeZone: "Europe/Paris" })
        ?.at
    ).toEqual(new Date("2026-12-14T23:00:00.000Z"));
    // An unknown zone reads the day in UTC rather than refusing the Wait.
    expect(
      waitUntilOf({ moves: "date:2026-12-15" }, { timeZone: "Mars/Olympus" })
        ?.at
    ).toEqual(new Date("2026-12-15T00:00:00.000Z"));
    expect(waitUntilOf({ moves: "nothing" })).toBeNull();
  });
});

describe("the look-back table: every form classified", () => {
  it("each parsed form reads its row", () => {
    const lb = (moves: string, to?: string) => waitLookBack(ok(moves, to)!);
    expect(lb("date:2026-12-15")).toBe("state");
    expect(lb(`entity:${EID}`)).toBe("both");
    expect(lb(`entity:${EID}`, "done")).toBe("both");
    expect(lb(`answer:${SID}/x`)).toBe("state");
    expect(lb(`proposal:${PID}`)).toBe("state");
    expect(lb("pr:a/b#1")).toBe("state");
    expect(lb("pr:a/b#1", "closed")).toBe("state");
    expect(lb("pr:a/b#1", "checks_failed")).toBe("edge");
    expect(lb("pr:a/b#1", "checks_green")).toBe("edge");
    expect(lb("pr:a/b#1", "settles")).toBe("both");
    expect(lb("main:a/b")).toBe("edge");
    expect(lb("job:j")).toBe("edge");
    expect(lb("job:j", "failed")).toBe("edge");
    expect(lb("ai:available")).toBe("edge");
    expect(lb(`template:${SID}`)).toBe("state");
  });

  it("names nothing it does not classify (non-vacuity: every value is one of three)", () => {
    const values: string[] = [];
    const walk = (v: unknown) =>
      typeof v === "string"
        ? values.push(v)
        : Object.values(v as object).forEach(walk);
    walk(WAIT_LOOK_BACK);
    expect(values.length).toBeGreaterThanOrEqual(15);
    for (const v of values) expect(["state", "edge", "both"]).toContain(v);
  });
});
