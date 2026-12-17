import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { HAPPENED_CATALOGS } from "./copy";
import {
  DEFAULT_HAPPENED_RANGE,
  happenedEntries,
  happenedNextCursor,
  happenedRangeOf,
  happenedReadInput,
  happenedUnreadable,
  happenedWindows,
} from "./happened-model";

const W = "11111111-2222-4333-8444-555555555555";
// 14 Dec 2026, 00:30 in Paris (still the 13th in UTC).
const now = new Date("2026-12-13T23:30:00Z");

describe("the range a Happened reads", () => {
  it("is the address's, else the last 7 days", () => {
    expect(happenedRangeOf("this-month")).toBe("this-month");
    expect(happenedRangeOf("on-this-day")).toBe("on-this-day");
    expect(happenedRangeOf(null)).toBe(DEFAULT_HAPPENED_RANGE);
    expect(happenedRangeOf("forever")).toBe("last-7-days");
  });

  it("a named range is one window cut in the viewer's zone", () => {
    const [w] = happenedWindows("today", "Europe/Paris", now);
    expect(w!.range.from.toISOString()).toBe("2026-12-13T23:00:00.000Z");
    expect(w!.range.to.toISOString()).toBe("2026-12-14T23:00:00.000Z");
  });

  it("on this day is one window per earlier day, newest first", () => {
    const ws = happenedWindows("on-this-day", "Europe/Paris", now);
    expect(ws).toHaveLength(16);
    expect(ws[0]!.key).toBe("2026-11-14");
    expect(ws[0]!.ago).toEqual({ unit: "month", n: 1 });
    expect(ws.at(-1)!.key).toBe("2021-12-14");
  });

  it("reads the Hub's Happened inside the window: since its start, older than its end", () => {
    const [w] = happenedWindows("last-7-days", "UTC", now);
    expect(happenedReadInput({ workspaceId: W }, w!.range, 25)).toEqual({
      lens: "history",
      workspaceId: W,
      since: "2026-12-07T00:00:00.000Z",
      cursor: "2026-12-14T00:00:00.000Z",
      limit: 25,
      partial: true,
    });
  });

  it("a project reads through its own scope, never a space", () => {
    const [w] = happenedWindows("today", "UTC", now);
    const input = happenedReadInput({ projectId: "p1" }, w!.range, 25);
    expect(input).toMatchObject({ lens: "history", projectId: "p1" });
    expect(input).not.toHaveProperty("workspaceId");
  });

  it("names every half a page could not read, once; none when it read whole", () => {
    expect(
      happenedUnreadable([
        { signals: [], unreadable: ["events"] },
        { signals: [] },
        { signals: [], unreadable: ["events", "activity"] },
      ])
    ).toEqual(["events", "activity"]);
    expect(happenedUnreadable([{ signals: [] }, undefined])).toEqual([]);
  });

  it("pages older from the oldest row of a full page; a short page is the last", () => {
    const sig = (at: string) => ({
      id: at,
      kind: "event",
      title: "",
      occurredAt: at,
    });
    expect(
      happenedNextCursor(
        [sig("2026-12-10T10:00:00Z"), sig("2026-12-09T10:00:00Z")],
        2
      )
    ).toBe("2026-12-09T10:00:00.000Z");
    expect(happenedNextCursor([sig("2026-12-10T10:00:00Z")], 2)).toBeNull();
  });
});

describe("a page of the Happened read as the ONE timeline row", () => {
  const data = (id: string, at: string) => ({
    id: `event:${id}`,
    kind: "event",
    title: "",
    occurredAt: at,
    target: { kind: "contact", id },
    event: { action: "create", objectKind: "contact", origin: "sync" },
  });

  it("a run of the same data change is one batched line with no single door", () => {
    const rows = happenedEntries(
      [
        data("c1", "2026-12-13T10:00:03Z"),
        data("c2", "2026-12-13T10:00:02Z"),
        data("c3", "2026-12-13T10:00:01Z"),
      ],
      "UTC",
      now
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toMatch(/3/);
    expect(rows[0]!.door).toBeNull();
  });

  it("a single change is its own row, the record its door", () => {
    const rows = happenedEntries(
      [data("c1", "2026-12-13T10:00:00Z")],
      "UTC",
      now
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.door).toEqual({ kind: "contact", id: "c1" });
  });

  it("a signal the pod could not read as a change is never a raw row", () => {
    expect(
      happenedEntries(
        [
          {
            id: "x",
            kind: "event",
            title: "",
            occurredAt: "2026-12-13T10:00:00Z",
          },
        ],
        "UTC",
        now
      )
    ).toEqual([]);
  });
});

describe("the Happened words", () => {
  it("translate every English key, with the same arguments", () => {
    expect(catalogProblems(HAPPENED_CATALOGS)).toEqual([]);
  });
});
