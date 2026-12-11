/**
 * Renderer packs (decision d69849d3): the check a requested set of pack
 * choices passes against the installed packs. The content types themselves
 * are `content-types.test.ts`; the walk is `renderer-resolution/pack-fallback.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  rendererPackChoiceProblems,
  type RendererPackDefaultsView,
} from "./renderer-packs.js";

const synap: RendererPackDefaultsView = {
  slug: "synap-renderers",
  defaults: {
    "entity-card": "entity-card",
    document: "document",
    views: { table: "collection", kanban: "board" },
  },
};
const acme: RendererPackDefaultsView = {
  slug: "acme",
  defaults: { views: { table: "grid" } },
};
const packs = [synap, acme];

describe("rendererPackChoiceProblems", () => {
  it("accepts a default and a type a pack covers, and no choice at all", () => {
    expect(
      rendererPackChoiceProblems(
        { default: "synap-renderers", types: { "views.table": "acme" } },
        packs
      )
    ).toEqual([]);
    expect(
      rendererPackChoiceProblems({ default: null, types: {} }, packs)
    ).toEqual([]);
  });

  it("refuses a pack that is not installed, as default or for a type", () => {
    expect(
      rendererPackChoiceProblems(
        { default: "gone", types: { document: "gone" } },
        packs
      ).map((p) => p.path)
    ).toEqual(["default", "document"]);
  });

  it("refuses a pack for a type its defaults do not declare, saying why", () => {
    for (const type of [
      "document",
      "views.kanban",
      "views.calendar",
    ] as const) {
      const [problem] = rendererPackChoiceProblems(
        { default: "synap-renderers", types: { [type]: "acme" } },
        packs
      );
      expect(problem).toEqual({
        path: type,
        message: expect.stringContaining(`does not draw ${type}`),
      });
    }
  });

  it("refuses a key that is not a content type", () => {
    expect(
      rendererPackChoiceProblems(
        { default: null, types: { card: "acme", "views.": "acme" } as never },
        packs
      ).map((p) => p.path)
    ).toEqual(["card", "views."]);
  });
});
