/**
 * The time reads' lean answers and their window rule (frame contract 33).
 *
 * Rows, each ruling out a wrong outcome:
 *  - an event's payload never crosses to a frame, even when the procedure's
 *    row carries one (rules out "a frame reads `data`");
 *  - a dated thing's properties never cross; its span does (rules out "a
 *    calendar misses a thing that covers the whole window");
 *  - an answer without its list throws (rules out "a failed read is an empty
 *    window");
 *  - a window is bounded: inverted, empty or wider than 93 days is refused;
 *  - a cursor round-trips, and anything else is not a cursor.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_LIST_PARAMS,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_PROJECT_REFUSED_OPS,
  CELL_BRIDGE_READ_OPS,
  TIME_READ_CAPS,
  TIME_READ_MAX_DAYS,
  happenedWiderWith,
  happenedWindowMaxDays,
  decodeEventsWindowCursor,
  encodeEventsWindowCursor,
  entitiesWindowAnswer,
  eventsWindowAnswer,
  pickBridgeParams,
  timeCapRefusal,
  timeWindowProblem,
} from "./index.js";

const DAY = 24 * 60 * 60 * 1000;
const ID = "7b0f3c1e-1d2a-4f5e-9a8b-0c1d2e3f4a5b";

describe("the time read ops", () => {
  it("are in the one table with their params; the lists ride as lists", () => {
    expect(CELL_BRIDGE_READ_OPS["events.window"]).toEqual([
      "from",
      "to",
      "subjectIds",
      "sessionId",
      "types",
      "subjectTypes",
      "cursor",
      "limit",
    ]);
    expect(CELL_BRIDGE_READ_OPS["entities.window"]).toEqual([
      "from",
      "to",
      "statusCategories",
      "timeZone",
      "limit",
    ]);
    for (const p of ["subjectIds", "types", "subjectTypes", "statusCategories"])
      expect(CELL_BRIDGE_LIST_PARAMS.has(p)).toBe(true);
    expect(
      pickBridgeParams("events.window", {
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-08T00:00:00Z",
        types: ["dev.pr_merged", "ci.finished"],
        workspaceId: "not a param",
        data: true,
      })
    ).toEqual({
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      types: "dev.pr_merged,ci.finished",
    });
  });

  it("events.window is refused on a project; entities.window narrows and reads a project once", () => {
    expect(CELL_BRIDGE_PROJECT_REFUSED_OPS.has("events.window")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["events.window"]).toBe("refused");
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["entities.window"]).toBe("filters");
    expect(CELL_BRIDGE_PROJECT_MERGED_OPS.has("entities.window")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_REFUSED_OPS.has("entities.window")).toBe(false);
  });
});

describe("timeWindowProblem — a read of time is always bounded", () => {
  const from = new Date(Date.UTC(2026, 11, 1));
  it("a window up to 93 days is read", () => {
    expect(TIME_READ_MAX_DAYS).toBe(93);
    expect(
      timeWindowProblem(from, new Date(from.getTime() + 93 * DAY))
    ).toBeNull();
  });
  it("wider, inverted, empty or not an instant is refused", () => {
    expect(
      timeWindowProblem(from, new Date(from.getTime() + 93 * DAY + 1))
    ).toMatch(/93 days/);
    expect(timeWindowProblem(from, new Date(from.getTime() - 1))).toMatch(
      /before/
    );
    expect(timeWindowProblem(from, from)).toMatch(/before/);
    expect(timeWindowProblem(new Date("nope"), from)).toMatch(/ISO/);
  });
});

describe("the events.window cursor", () => {
  it("round-trips a microsecond time and an id; anything else is not a cursor", () => {
    const c = encodeEventsWindowCursor("2026-12-14T01:02:03.123456Z", ID);
    expect(decodeEventsWindowCursor(c)).toEqual({
      at: "2026-12-14T01:02:03.123456Z",
      id: ID,
    });
    expect(decodeEventsWindowCursor("2026-12-14")).toBeNull();
    expect(decodeEventsWindowCursor(`x~${ID}`)).toBeNull();
    expect(
      decodeEventsWindowCursor("2026-12-14T01:02:03Z~'; drop table events")
    ).toBeNull();
  });
});

describe("eventsWindowAnswer — lean, never a payload", () => {
  it("keeps the allowlist and drops everything else", () => {
    const answer = eventsWindowAnswer({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-08T00:00:00.000Z",
      nextCursor: "c1",
      items: [
        {
          id: ID,
          at: "2026-12-03T10:00:00.123456Z",
          type: "entity.update.completed",
          subject: { type: "entity", id: "e1", name: "Acme", secret: 1 },
          workspaceId: "w1",
          sessionId: null,
          actor: { kind: "agent", id: "a1", email: "x@y" },
          data: { body: "a long payload" },
          metadata: { token: "t" },
        },
        // No time: not a row.
        { id: "x2", type: "entity.update.completed" },
      ],
    });
    expect(answer).toEqual({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-08T00:00:00.000Z",
      nextCursor: "c1",
      items: [
        {
          id: ID,
          at: "2026-12-03T10:00:00.123456Z",
          type: "entity.update.completed",
          subject: { type: "entity", id: "e1", name: "Acme" },
          workspaceId: "w1",
          sessionId: null,
          actor: { kind: "agent", id: "a1" },
        },
      ],
    });
  });

  it("an answer without its list was not that read: it throws", () => {
    expect(() => eventsWindowAnswer({ from: "x" })).toThrow(
      /could not be read/
    );
    expect(() => eventsWindowAnswer(null)).toThrow(/could not be read/);
  });
});

describe("entitiesWindowAnswer — identity, status and dates, never properties", () => {
  it("keeps the matches and the span, drops the properties", () => {
    const answer = entitiesWindowAnswer({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-08T00:00:00.000Z",
      truncated: false,
      temporalFields: 3,
      items: [
        {
          id: "e1",
          title: "Launch",
          kind: "event",
          workspaceId: "w1",
          status: "planned",
          statusCategory: "open",
          matched: [
            {
              at: "2026-12-03T00:00:00.000Z",
              day: "2026-12-03",
              field: "startsAt",
              role: "start",
              via: "kind",
            },
          ],
          properties: { budget: 100000 },
        },
        {
          id: "e2",
          title: "Quarter plan",
          kind: "project_phase",
          workspaceId: "w1",
          status: null,
          statusCategory: null,
          matched: [],
          span: {
            start: { at: "2026-11-01T00:00:00.000Z", field: "startsAt" },
            end: { at: "2027-01-31T00:00:00.000Z", field: "endsAt" },
          },
        },
      ],
    });
    expect(answer.items[0]).toEqual({
      id: "e1",
      title: "Launch",
      kind: "event",
      workspaceId: "w1",
      status: "planned",
      statusCategory: "open",
      matched: [
        {
          at: "2026-12-03T00:00:00.000Z",
          day: "2026-12-03",
          field: "startsAt",
          role: "start",
          via: "kind",
        },
      ],
    });
    expect(answer.items[1]!.span).toEqual({
      start: { at: "2026-11-01T00:00:00.000Z", field: "startsAt" },
      end: { at: "2027-01-31T00:00:00.000Z", field: "endsAt" },
    });
    expect(answer.temporalFields).toBe(3);
    expect(answer.truncated).toBe(false);
  });

  it("an answer without its list throws", () => {
    expect(() => entitiesWindowAnswer({ truncated: false })).toThrow(
      /could not be read/
    );
  });
});

describe("THE time caps: the window widens as the scope narrows", () => {
  it("are one constant: happened 31 d wide, 93 d narrowed, a year for <=50 named subjects; dated 93 d; prior run 7 d", () => {
    expect(TIME_READ_CAPS).toEqual({
      happened: {
        wideDays: 31,
        narrowedDays: 93,
        namedDays: 366,
        namedMax: 50,
      },
      dated: { wideDays: 93, narrowedDays: 366 },
      priorSettledRunDays: 7,
    });
    expect(TIME_READ_MAX_DAYS).toBe(TIME_READ_CAPS.dated.wideDays);
    expect(Object.isFrozen(TIME_READ_CAPS.happened)).toBe(true);
  });

  it("happenedWindowMaxDays reads the ladder from what the read names", () => {
    expect(happenedWindowMaxDays({})).toBe(31);
    expect(happenedWindowMaxDays({ sessionId: true })).toBe(93);
    expect(happenedWindowMaxDays({ types: true })).toBe(93);
    // A project is broad: wide by itself, narrowed only by what it names.
    expect(happenedWindowMaxDays({ projectId: true })).toBe(
      TIME_READ_CAPS.happened.wideDays
    );
    expect(happenedWindowMaxDays({ projectId: true, types: true })).toBe(
      TIME_READ_CAPS.happened.narrowedDays
    );
    // Named subjects with their types: the subject index's leading column.
    expect(happenedWindowMaxDays({ subjectIds: 1, subjectTypes: true })).toBe(
      366
    );
    expect(happenedWindowMaxDays({ subjectIds: 50, subjectTypes: true })).toBe(
      366
    );
    // Without their types (92-125 ms for one rare subject over a year) or
    // more than 50: narrowed, not named.
    expect(happenedWindowMaxDays({ subjectIds: 1 })).toBe(93);
    expect(happenedWindowMaxDays({ subjectIds: 51, subjectTypes: true })).toBe(
      93
    );
  });

  it("timeWindowProblem takes the scope's cap", () => {
    const from = new Date(Date.UTC(2026, 0, 1));
    const at = (days: number) => new Date(from.getTime() + days * DAY);
    expect(timeWindowProblem(from, at(31), 31)).toBeNull();
    expect(timeWindowProblem(from, at(32), 31)).toMatch(/at most 31 days/);
    expect(timeWindowProblem(from, at(366), 366)).toBeNull();
    expect(timeWindowProblem(from, at(367), 366)).toMatch(/366 days/);
  });
});

describe("THE refusal past a cap: the cap, and how to read more", () => {
  const names = { narrowed: "a sessionId", named: "one subject" };

  it("says the cap and consecutive windows, plus the narrower scope when there is one", () => {
    expect(timeCapRefusal(93)).toBe(
      "This read spans at most 93 days for its scope: ask for consecutive windows (the end of one is the start of the next)."
    );
    expect(timeCapRefusal(31, "name a sessionId")).toMatch(
      /at most 31 days .*consecutive windows.*, or name a sessionId\.$/
    );
  });

  it("happenedWiderWith names the next rungs of the ladder, from the cap hit", () => {
    expect(happenedWiderWith(31, names)).toBe(
      "name a sessionId (up to 93 days) or one subject (up to 366 days)"
    );
    expect(happenedWiderWith(93, names)).toBe(
      "name one subject (up to 366 days)"
    );
    expect(happenedWiderWith(366, names)).toBeUndefined();
  });

  it("timeWindowProblem carries the door's hint past the cap, and only there", () => {
    const from = new Date(Date.UTC(2026, 0, 1));
    const at = (days: number) => new Date(from.getTime() + days * DAY);
    expect(timeWindowProblem(from, at(32), 31, "name a sessionId")).toBe(
      timeCapRefusal(31, "name a sessionId")
    );
    expect(timeWindowProblem(from, at(31), 31, "name a sessionId")).toBeNull();
  });
});
