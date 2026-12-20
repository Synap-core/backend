/**
 * The type mark's tone and the thumbnail's state, as pure rules: a type
 * keeps its tone (colour is a mark, the word stays), and a thumbnail is
 * never a skeleton for a preview that is not coming.
 */
import { describe, expect, it } from "vitest";
import {
  PREVIEW_GIVE_UP_MS,
  resolvePreviewState,
  skeletonShapeOf,
} from "./card-preview-model";

describe("skeletonShapeOf", () => {
  it("draws the content's shape", () => {
    expect(skeletonShapeOf("document", "markdown")).toBe("lines");
    expect(skeletonShapeOf("document", "html")).toBe("page");
    expect(skeletonShapeOf("view", "table")).toBe("grid");
    expect(skeletonShapeOf("view", "kanban")).toBe("columns");
    expect(skeletonShapeOf("view", "calendar")).toBe("calendar");
    expect(skeletonShapeOf("view", "whiteboard")).toBe("canvas");
  });
});

describe("resolvePreviewState", () => {
  it("no source is can't-draw at once, never a skeleton", () => {
    expect(resolvePreviewState(null, false)).toBe("cant-draw");
    expect(resolvePreviewState(undefined, false)).toBe("cant-draw");
  });
  it("a pending source loads, then gives up", () => {
    expect(resolvePreviewState("pending", false)).toBe("loading");
    expect(resolvePreviewState("pending", true)).toBe("cant-draw");
    expect(PREVIEW_GIVE_UP_MS).toBeGreaterThan(0);
    expect(PREVIEW_GIVE_UP_MS).toBeLessThanOrEqual(10_000);
  });
  it("a ready source is drawn, a failed one can't draw", () => {
    expect(resolvePreviewState("ready", false)).toBe("drawn");
    expect(resolvePreviewState("failed", false)).toBe("cant-draw");
  });
});
