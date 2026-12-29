import { describe, expect, it } from "vitest";
import {
  declineOffersOf,
  isOn,
  pendingCount,
  shownRows,
  startsOn,
  type OfferRow,
  type RowResult,
} from "./setup-offers-model";

const row = (key: string, installable = false): OfferRow => {
  const [kind, ref] = key.split(":") as [OfferRow["kind"], string];
  return {
    key,
    kind,
    ...(installable ? { slug: ref } : { id: ref }),
    name: key,
    description: null,
    readOnly: false,
    installable,
  };
};

describe("where a switch starts (decision f7edcccb)", () => {
  it("an offer from the pod starts ON, one from the catalog OFF", () => {
    expect(startsOn(row("automation:a"))).toBe(true);
    expect(startsOn(row("package:p", true))).toBe(false);
  });

  it("the person's choice wins over where it starts, both ways", () => {
    const own = row("automation:a");
    const cat = row("package:p", true);
    const choices = new Map([
      [own.key, false],
      [cat.key, true],
    ]);
    expect(isOn(choices, own)).toBe(false);
    expect(isOn(choices, cat)).toBe(true);
    expect(isOn(new Map(), own)).toBe(true);
    expect(isOn(new Map(), cat)).toBe(false);
  });

  it("Turn on N counts only the rows that are on and unanswered", () => {
    const rows = [
      row("automation:a"),
      row("automation:b"),
      row("package:p", true),
    ];
    expect(pendingCount(rows, new Map(), {})).toBe(2);
    expect(pendingCount(rows, new Map(), { "automation:a": {} })).toBe(1);
    expect(pendingCount(rows, new Map([["package:p", true]]), {})).toBe(3);
  });
});

describe("what Not now declines (decision 6fa8eb11)", () => {
  const rows = [
    row("automation:a"),
    row("automation:b"),
    row("package:p", true),
    row("package:q", true),
  ];

  it("the drawn rows are the first three, plus a failed row past the cap", () => {
    expect(shownRows(rows, false, {}).map((r) => r.key)).toEqual([
      "automation:a",
      "automation:b",
      "package:p",
    ]);
    const failed: Record<string, RowResult> = {
      "package:q": { status: "failed", reason: null },
    };
    expect(shownRows(rows, false, failed).map((r) => r.key)).toContain(
      "package:q"
    );
    expect(shownRows(rows, true, {})).toHaveLength(4);
  });

  it("declines the drawn rows not answered yet: an id in the pod, a slug from the catalog", () => {
    const shown = shownRows(rows, false, {});
    expect(declineOffersOf(shown, { "automation:b": {} })).toEqual([
      { kind: "automation", id: "a" },
      { kind: "package", slug: "p" },
    ]);
  });
});
