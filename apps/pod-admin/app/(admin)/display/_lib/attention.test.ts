/**
 * The "Needs attention" strip: omitted when nothing needs a person, and
 * ordered broken → waits on a person → could not check, stable within a
 * tone (source order).
 */
import { describe, expect, it } from "vitest";
import { attentionStrip, type AttentionItem } from "./attention";

const item = (key: string, tone: AttentionItem["tone"]): AttentionItem => ({
  key,
  tab: "renderers",
  tone,
  text: key,
  mark: tone,
});

describe("attentionStrip", () => {
  it("is omitted when no source has anything", () => {
    expect(attentionStrip([])).toBeNull();
  });

  it("shows a read that could not be checked: a failure is not 'nothing'", () => {
    expect(attentionStrip([item("a.unchecked", "unknown")])).toEqual([
      item("a.unchecked", "unknown"),
    ]);
  });

  it("puts the broken first, then what waits, then what could not be checked", () => {
    const strip = attentionStrip([
      item("u1", "unknown"),
      item("s1", "stale"),
      item("d1", "down"),
      item("s2", "stale"),
      item("d2", "down"),
    ]);
    expect(strip?.map((i) => i.key)).toEqual(["d1", "d2", "s1", "s2", "u1"]);
  });
});
