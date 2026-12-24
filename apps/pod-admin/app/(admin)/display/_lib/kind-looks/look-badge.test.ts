/**
 * A look's ONE state mark: sent for review wins (the person must see it is
 * not done), then a failed read, then nothing while it loads, then Synap's
 * default or a custom look.
 */
import { describe, expect, it } from "vitest";
import { en, kindLooksT } from "./copy";
import type { KindLookRow, PartLook } from "./kind-looks-model";
import { lookBadge } from "./look-badge";

const t = kindLooksT();
const part = (chosenBy: PartLook["chosenBy"]): PartLook => ({
  name: "x",
  source: null,
  chosenBy,
  cellKey: null,
});
const row = (
  look: KindLookRow["look"],
  chosenBy: KindLookRow["chosenBy"]
): Pick<KindLookRow, "look" | "chosenBy"> => ({ look, chosenBy });
const custom = row({ card: part("pod"), detail: part("builtIn") }, "pod");

describe("a look's state mark", () => {
  it("says sent for review over anything else", () => {
    expect(
      lookBadge(custom, { kind: "proposed", proposalId: null }, t)
    ).toEqual({ kind: "stale", label: en["state.sentForReview"] });
  });

  it("says a failed read as such, and nothing while it loads", () => {
    expect(lookBadge(row("failed", null), undefined, t)?.kind).toBe("down");
    expect(lookBadge(row(null, null), undefined, t)).toBeNull();
  });

  it("tells Synap's default from a custom look", () => {
    expect(lookBadge(custom, undefined, t)).toEqual({
      kind: "healthy",
      label: en["state.custom"],
    });
    expect(
      lookBadge(
        row({ card: part("builtIn"), detail: part("builtIn") }, "builtIn"),
        { kind: "applied" },
        t
      )
    ).toEqual({ kind: "unknown", label: en["state.default"] });
  });
});
