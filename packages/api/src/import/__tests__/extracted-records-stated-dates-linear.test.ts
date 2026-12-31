/**
 * Security review B (23 Dec 2026): `statedDates` read a month as any run of
 * letters (`[a-z]+`), so one note of 200,000 letters, read once per record
 * drawn from it, held the API's event loop for about a minute. A month is now
 * one of the month names the import knows: a long run of letters is read in
 * linear time, and the dates the note states are read the same.
 */
import { describe, it, expect } from "vitest";
import { statedDates, withoutInvention } from "../extracted-records.js";

const LETTERS = 200_000;
const BUDGET_MS = 250;

const timed = <T>(run: () => T): { value: T; ms: number } => {
  const started = performance.now();
  const value = run();
  return { value, ms: performance.now() - started };
};

describe("statedDates: a run of letters is read in linear time", () => {
  it("reads 200,000 letters before a date within the budget", () => {
    const { value, ms } = timed(() =>
      statedDates(`${"a".repeat(LETTERS)} may 5, 2023`)
    );
    expect(value).toEqual(["2023-05-05"]);
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("checks a record's date field against such a note within the budget", () => {
    const note = `${"q".repeat(LETTERS)} 1er janvier 2024`;
    const { value, ms } = timed(() =>
      withoutInvention({ askedAt: "2024-01-01" }, undefined, {
        text: note,
        fields: [{ slug: "askedAt", valueType: "date" }],
      })
    );
    expect(value.properties).toEqual({ askedAt: "2024-01-01" });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("reads the month names it read before, and only whole ones", () => {
    expect(statedDates("May 5, 2023")).toEqual(["2023-05-05"]);
    expect(statedDates("5 mai 2023")).toEqual(["2023-05-05"]);
    expect(statedDates("Sept. 3, 2023")).toEqual(["2023-09-03"]);
    expect(statedDates("the 5th of December 2022")).toEqual(["2022-12-05"]);
    expect(statedDates("Février 12 2021")).toEqual(["2021-02-12"]);
    expect(statedDates("xmay 5, 2023")).toEqual([]);
  });
});
