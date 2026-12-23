import { describe, expect, it } from "vitest";
import { distinctKeyOf } from "./attention-key.js";

describe("distinctKeyOf", () => {
  it("is the group key when there is one, else the attention key", () => {
    expect(
      distinctKeyOf({ attentionKey: "slot:s1:a", groupKey: "session:s1" })
    ).toBe("session:s1");
    expect(distinctKeyOf({ attentionKey: "permission:s2" })).toBe(
      "permission:s2"
    );
    expect(distinctKeyOf({ attentionKey: "review:s3", groupKey: null })).toBe(
      "review:s3"
    );
  });

  it("prefers a cause shared across sessions over the group", () => {
    const rows = [
      {
        attentionKey: "slot:s1:a",
        groupKey: "session:s1",
        causeKey: "cause:gmail",
      },
      {
        attentionKey: "slot:s2:a",
        groupKey: "session:s2",
        causeKey: "cause:gmail",
      },
      { attentionKey: "slot:s2:b", groupKey: "session:s2", causeKey: null },
    ];
    expect(rows.map(distinctKeyOf)).toEqual([
      "cause:gmail",
      "cause:gmail",
      "session:s2",
    ]);
  });

  it("counts the rows of one group once", () => {
    const rows = [
      { attentionKey: "slot:s1:a", groupKey: "session:s1" },
      { attentionKey: "slot:s1:b", groupKey: "session:s1" },
      { attentionKey: "permission:s2", groupKey: null },
    ];
    expect(new Set(rows.map(distinctKeyOf)).size).toBe(2);
  });
});
