/**
 * The CRM digest's "overdue" is the RECIPIENT's day (time plan T1): a
 * follow-up is overdue once its day is before their today, in their zone,
 * never the server's midnight. DB-free: the pure rule only.
 */
import { describe, expect, it } from "vitest";
import { overdueFollowUpsOf } from "./crm-daily-digest.js";

const row = (title: string, nextFollowUpDate: unknown) => ({
  title,
  properties: { nextFollowUpDate },
});

describe("overdueFollowUpsOf", () => {
  // 20 Dec 23:30 UTC: the 20th in UTC, the 21st in Paris, the 20th (15:30)
  // in Los Angeles.
  const now = new Date("2026-12-20T23:30:00.000Z");
  const rows = [
    row("Ada", "2026-12-20"),
    row("Grace", "2026-12-19"),
    row("Linus", "2026-12-21"),
  ];

  it("a follow-up due 20 Dec is overdue in Paris at 00:30 on the 21st, not in UTC or LA", () => {
    expect(overdueFollowUpsOf(rows, "Europe/Paris", now, 5)).toEqual([
      { title: "Grace", daysOverdue: 2 },
      { title: "Ada", daysOverdue: 1 },
    ]);
    expect(overdueFollowUpsOf(rows, "UTC", now, 5)).toEqual([
      { title: "Grace", daysOverdue: 1 },
    ]);
    expect(overdueFollowUpsOf(rows, "America/Los_Angeles", now, 5)).toEqual([
      { title: "Grace", daysOverdue: 1 },
    ]);
  });

  it("a timestamp falls on its local day in the recipient's zone", () => {
    // 20 Dec 23:30 UTC is 21 Dec in Paris: today there, not overdue.
    const late = [row("Ada", "2026-12-20T23:30:00.000Z")];
    const parisMorning = new Date("2026-12-21T07:55:00.000Z");
    expect(overdueFollowUpsOf(late, "Europe/Paris", parisMorning, 5)).toEqual(
      []
    );
    expect(overdueFollowUpsOf(late, "UTC", parisMorning, 5)).toEqual([
      { title: "Ada", daysOverdue: 1 },
    ]);
  });

  it("skips what is not a date, keeps the oldest first, and caps", () => {
    const mixed = [
      row("Bad", "next week"),
      row("None", null),
      row("C", "2026-12-10"),
      row("B", "2026-12-01"),
      row("A", "2026-11-20"),
    ];
    expect(overdueFollowUpsOf(mixed, "UTC", now, 2)).toEqual([
      { title: "A", daysOverdue: 30 },
      { title: "B", daysOverdue: 19 },
    ]);
    expect(
      overdueFollowUpsOf([{ title: null, properties: null }], "UTC", now, 5)
    ).toEqual([]);
  });
});
