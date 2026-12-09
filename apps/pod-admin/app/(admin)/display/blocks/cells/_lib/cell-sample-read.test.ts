/**
 * The sample data a cell version reads in Display's preview
 * (`cell-sample-read.ts`): the record reads answer in the pod's own shapes,
 * a long name and a sparse record are among them, and any other read FAILS
 * with its reason (never an empty answer a cell would draw as "nothing").
 */
import { describe, expect, it } from "vitest";
import {
  SAMPLE_READ,
  SAMPLE_THINGS,
  sampleAnswer,
  sampleMissMessage,
} from "./cell-sample-read";

const NOW = Date.parse("2026-12-07T12:00:00Z");

describe("the sample data of a cell version's preview", () => {
  it("entities.list answers the pod's list shape, as the asked kind", () => {
    const out = sampleAnswer("entities.list", { profileSlug: "deal" }, NOW) as {
      items: Array<{ type: string; title: string; properties: object }>;
      entities: unknown[];
      total: number;
      hasMore: boolean;
      pagination: { total: number; limit: number; offset: number };
    };
    expect(out.items).toHaveLength(SAMPLE_THINGS.length);
    expect(out.entities).toEqual(out.items);
    expect(out.total).toBe(4);
    expect(out.hasMore).toBe(false);
    expect(out.items.every((i) => i.type === "deal")).toBe(true);
    // What a drawing must survive: a name on two lines, a record with nothing.
    expect(out.items.some((i) => i.title.length > 60)).toBe(true);
    expect(out.items.some((i) => Object.keys(i.properties).length === 0)).toBe(
      true
    );
  });

  it("entities.list pages with limit and offset", () => {
    const out = sampleAnswer("entities.list", { limit: 2, offset: 1 }, NOW) as {
      items: Array<{ id: string }>;
      hasMore: boolean;
    };
    expect(out.items.map((i) => i.id)).toEqual([
      SAMPLE_THINGS[1]!.id,
      SAMPLE_THINGS[2]!.id,
    ]);
    expect(out.hasMore).toBe(true);
  });

  it("entities.get answers a sample record, and fails for any other id", () => {
    const id = SAMPLE_THINGS[0]!.id;
    expect(sampleAnswer("entities.get", { id }, NOW)).toMatchObject({
      entity: { id, title: "Northwind Traders" },
    });
    expect(() =>
      sampleAnswer("entities.get", { id: "not-a-sample" }, NOW)
    ).toThrow(/sample data has nothing/);
  });

  it("any other read fails with its reason, never an empty answer", async () => {
    expect(() => sampleAnswer("views.list", {}, NOW)).toThrow(
      sampleMissMessage("views.list")
    );
    await expect(SAMPLE_READ("lifecycle.board", {})).rejects.toThrow(
      sampleMissMessage("lifecycle.board")
    );
  });
});
