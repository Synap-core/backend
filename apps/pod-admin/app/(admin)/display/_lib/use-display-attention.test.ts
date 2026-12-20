/**
 * The "Needs attention" row's sources. Views are NOT one: their one honest
 * line lives in the Views list itself, so the row on Views and on every part
 * of Building blocks never repeats "N views are not drawn here" (founder's
 * pod, 20 Dec 2026).
 */
import { describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "./attention";

const HELD: AttentionItem = {
  key: "renderers.held",
  tab: "renderers",
  tone: "stale",
  text: "Version 2 is held",
  mark: "Held",
};
const UNDRAWN: AttentionItem = {
  key: "views.undrawn",
  tab: "views",
  tone: "stale",
  text: "10 views are not drawn here",
  mark: "Not drawn here",
};

vi.mock("../renderers/_lib/use-renderers-attention", () => ({
  useRenderersAttention: () => [HELD],
}));
// A views source, were one wired in, would answer with the banner's item.
vi.mock("../views/_lib/use-views-attention", () => ({
  useUndrawnViews: () => ({ state: "loading", retry: () => {} }),
  useViewsAttention: () => [UNDRAWN],
}));

import { useDisplayAttention } from "./use-display-attention";

describe("useDisplayAttention", () => {
  it("lists the renderers' items and never a views item", () => {
    expect(useDisplayAttention()).toEqual([HELD]);
  });
});
