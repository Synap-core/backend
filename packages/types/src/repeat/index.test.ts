import { describe, expect, it } from "vitest";
import {
  REPEAT_LATE_POLICIES,
  REPEAT_LATE_POLICY,
  formatRepeat,
  nextOccurrence,
  parseRepeat,
  repeatSentence,
  shiftDateValue,
  type RepeatRule,
} from "./index.js";

function rule(text: string): RepeatRule {
  const parsed = parseRepeat(text);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.rule;
}

function next(
  text: string,
  due: string,
  now: string,
  tz = "Europe/Paris",
  closedAt?: string
) {
  return nextOccurrence({
    rule: rule(text),
    due,
    timeZone: tz,
    now: new Date(now),
    closedAt: closedAt ? new Date(closedAt) : undefined,
  });
}

describe("parseRepeat", () => {
  it("reads the subset and writes it back canonically", () => {
    expect(formatRepeat(rule("RRULE:freq=weekly;interval=2;byday=MO"))).toBe(
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO"
    );
    expect(formatRepeat(rule("FREQ=MONTHLY;BYDAY=-1FR;X-FROM=DONE"))).toBe(
      "FREQ=MONTHLY;BYDAY=-1FR;X-FROM=DONE"
    );
    expect(formatRepeat(rule("FREQ=YEARLY;UNTIL=20270630"))).toBe(
      "FREQ=YEARLY;UNTIL=2027-06-30"
    );
  });

  it("refuses what is outside the subset, naming what to write", () => {
    for (const bad of [
      "",
      "FREQ=HOURLY",
      "FREQ=WEEKLY;BYSETPOS=1",
      "FREQ=WEEKLY;BYDAY=-1FR",
      "FREQ=MONTHLY;BYDAY=MO,TU",
      "FREQ=DAILY;UNTIL=2027-02-30",
      "FREQ=DAILY;COUNT=3;UNTIL=2027-01-01",
      "FREQ=MONTHLY;BYMONTHDAY=0",
    ]) {
      const parsed = parseRepeat(bad);
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.reason).toContain("Example:");
    }
  });
});

describe("repeatSentence", () => {
  it("says the rule in words", () => {
    expect(repeatSentence(rule("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"))).toBe(
      "Every weekday"
    );
    expect(repeatSentence(rule("FREQ=WEEKLY;INTERVAL=2;BYDAY=FR,MO"))).toBe(
      "Every 2 weeks on Monday and Friday"
    );
    expect(repeatSentence(rule("FREQ=MONTHLY;BYDAY=-1FR"))).toBe(
      "Every month on the last Friday"
    );
    expect(repeatSentence(rule("FREQ=MONTHLY;BYMONTHDAY=31"))).toBe(
      "Every month on the 31st"
    );
    expect(repeatSentence(rule("FREQ=DAILY;X-FROM=DONE;COUNT=3"))).toBe(
      "Every day, counted from when it is done, 3 times"
    );
  });
});

describe("nextOccurrence", () => {
  it("takes the next slot after the due date when closed early", () => {
    // Due Friday 18 Dec, closed Monday 14 Dec: next Friday.
    expect(
      next("FREQ=WEEKLY", "2026-12-18", "2026-12-14T10:00:00Z")
    ).toMatchObject({
      status: "next",
      due: "2026-12-25",
      dayShift: 7,
    });
  });

  it("skips missed slots: never a next item dated in the past", () => {
    // Daily, due 1 Dec, still open on 14 Dec: the next is today, not 2 Dec.
    expect(
      next("FREQ=DAILY", "2026-12-01", "2026-12-14T10:00:00Z")
    ).toMatchObject({
      status: "next",
      due: "2026-12-14",
    });
  });

  it("keeps the shape of the stored value (UTC midnight stays UTC midnight)", () => {
    expect(
      next("FREQ=WEEKLY", "2026-12-18T00:00:00.000Z", "2026-12-14T10:00:00Z")
    ).toMatchObject({ due: "2026-12-25T00:00:00.000Z" });
  });

  it("clamps month ends and keeps the series' day (Jan 31 → Feb 28 → Mar 31)", () => {
    const feb = next("FREQ=MONTHLY", "2027-01-31", "2027-01-20T10:00:00Z");
    expect(feb).toMatchObject({ status: "next", due: "2027-02-28" });
    if (feb.status !== "next") throw new Error("no next");
    expect(formatRepeat(feb.rule)).toBe("FREQ=MONTHLY;BYMONTHDAY=31");
    const mar = nextOccurrence({
      rule: feb.rule,
      due: feb.due,
      timeZone: "Europe/Paris",
      now: new Date("2027-02-20T10:00:00Z"),
    });
    expect(mar).toMatchObject({ status: "next", due: "2027-03-31" });
  });

  it("clamps Feb 29 yearly to Feb 28 and returns to Feb 29 in a leap year", () => {
    const y1 = next("FREQ=YEARLY", "2028-02-29", "2028-02-01T10:00:00Z");
    expect(y1).toMatchObject({ due: "2029-02-28" });
    const leap = next(
      "FREQ=YEARLY;INTERVAL=4",
      "2028-02-29",
      "2028-02-01T10:00:00Z"
    );
    expect(leap).toMatchObject({ due: "2032-02-29" });
  });

  it("finds the last Friday of the month", () => {
    expect(
      next("FREQ=MONTHLY;BYDAY=-1FR", "2026-12-25", "2026-12-20T10:00:00Z")
    ).toMatchObject({
      due: "2027-01-29",
    });
  });

  it("keeps the wall clock across the Paris spring change (last Sunday of March)", () => {
    // 09:00 Paris on Sat 21 Mar 2026 is 08:00Z (CET). A week later, Sat 28
    // Mar is still CET; Sun 29 Mar 2026 is the change: 09:00 is 07:00Z.
    expect(
      next("FREQ=DAILY", "2026-03-28T08:00:00.000Z", "2026-03-27T12:00:00Z")
    ).toMatchObject({
      status: "next",
      due: "2026-03-29T07:00:00.000Z",
      dayShift: 1,
    });
  });

  it("moves a time the spring gap skips forward by the gap (02:30 → 03:30)", () => {
    // 02:30 Paris on Sat 28 Mar 2026 = 01:30Z. Sun 29 Mar has no 02:30.
    expect(
      next("FREQ=DAILY", "2026-03-28T01:30:00.000Z", "2026-03-27T12:00:00Z")
    ).toMatchObject({ due: "2026-03-29T01:30:00.000Z" });
    // 01:30Z on 29 Mar is 03:30 CEST: the gap moved it forward.
  });

  it("counts from the close day with X-FROM=DONE", () => {
    expect(
      next(
        "FREQ=WEEKLY;INTERVAL=2;X-FROM=DONE",
        "2026-12-01",
        "2026-12-10T10:00:00Z",
        "Europe/Paris",
        "2026-12-10T10:00:00Z"
      )
    ).toMatchObject({ due: "2026-12-24" });
  });

  it("ends with COUNT and UNTIL", () => {
    expect(
      next("FREQ=DAILY;COUNT=1", "2026-12-14", "2026-12-14T10:00:00Z")
    ).toEqual({
      status: "ended",
      reason: "count",
    });
    const counted = next(
      "FREQ=DAILY;COUNT=3",
      "2026-12-14",
      "2026-12-14T10:00:00Z"
    );
    expect(counted.status === "next" && counted.rule.count).toBe(2);
    expect(
      next("FREQ=WEEKLY;UNTIL=2026-12-20", "2026-12-18", "2026-12-14T10:00:00Z")
    ).toEqual({
      status: "ended",
      reason: "until",
    });
  });

  it("weekly on several days takes the next one in the same week first", () => {
    // Due Monday 14 Dec, MO,TH: next is Thursday 17 Dec.
    expect(
      next("FREQ=WEEKLY;BYDAY=MO,TH", "2026-12-14", "2026-12-14T08:00:00Z")
    ).toMatchObject({
      due: "2026-12-17",
    });
    // From Thursday with INTERVAL=2: the Monday two weeks on.
    expect(
      next(
        "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH",
        "2026-12-17",
        "2026-12-17T08:00:00Z"
      )
    ).toMatchObject({ due: "2026-12-28" });
  });
});

describe("shiftDateValue", () => {
  it("moves a start by whole days, keeping the wall clock across DST", () => {
    expect(shiftDateValue("2026-03-28T08:00:00.000Z", 1, "Europe/Paris")).toBe(
      "2026-03-29T07:00:00.000Z"
    );
    expect(shiftDateValue("2026-12-14", 7, "Europe/Paris")).toBe("2026-12-21");
  });
});

describe("the late-item setting", () => {
  it("defaults to the recommended policy and is one of the declared ones", () => {
    expect(REPEAT_LATE_POLICY).toBe("keep_and_one_more");
    expect(REPEAT_LATE_POLICIES).toContain(REPEAT_LATE_POLICY);
  });
});
