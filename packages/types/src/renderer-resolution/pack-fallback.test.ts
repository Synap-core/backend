/**
 * The host's fallback through renderer PACKS (decision d69849d3):
 * `resolvePackFallback` walks the pack chosen for the content type → the
 * default pack (`effectiveDefaultPack`: the chosen one, else the oldest
 * install) → nothing. What a surface marks "Default" is what draws.
 *
 *   - every shared case that carries `packs` states its `localFallback` as
 *     the walk's answer (so the desktop's adapters, which ignore packs, get
 *     the same expected answer while this test pins the walk);
 *   - the walk's rungs, each named (`via`);
 *   - the walk reads the content type `subjectContentType` gives.
 *
 * Every name comes through the resolution's own entry: the one door a host
 * imports the walk from.
 */
import { describe, expect, it } from "vitest";
import {
  RENDERER_RESOLUTION_CASES,
  effectiveDefaultPack,
  resolvePackFallback,
  subjectContentType,
  type InstalledRenderer,
  type RendererContentType,
  type RendererPackDefaultsView,
} from "./index.js";

const lookup =
  (cells: readonly InstalledRenderer[]) =>
  (key: string): InstalledRenderer | undefined =>
    cells.find((c) => c.key === key);

describe("the cases that carry packs state the walk's answer", () => {
  const withPacks = RENDERER_RESOLUTION_CASES.filter((c) => c.input.packs);

  it("has pack cases (non-vacuity): each rung and the precedence over a binding", () => {
    expect(withPacks.length).toBeGreaterThanOrEqual(6);
  });

  for (const c of withPacks) {
    it(c.name, () => {
      const walked = resolvePackFallback({
        contentType: subjectContentType(c.input.subject),
        packs: c.input.packs!.packs,
        choices: c.input.packs!.choices,
        installed: lookup(c.input.installed),
      });
      expect(walked?.ref ?? null).toEqual(c.input.localFallback);
    });
  }
});

const A: RendererPackDefaultsView = {
  slug: "a",
  defaults: { "entity-card": "card", views: { table: "table" } },
};
const B: RendererPackDefaultsView = {
  slug: "b",
  defaults: { "entity-card": "card", views: { table: "table" } },
};
const cells: InstalledRenderer[] = ["a", "b"].flatMap((slug) => [
  {
    key: `cell:${slug}:card`,
    runtime: "frame" as const,
    contentKind: "entity-card",
    viewTypes: [],
  },
  {
    key: `cell:${slug}:table`,
    runtime: "frame" as const,
    contentKind: "collection",
    viewTypes: ["table"],
  },
]);

describe("resolvePackFallback", () => {
  const walk = (
    contentType: RendererContentType | null,
    choices: Parameters<typeof resolvePackFallback>[0]["choices"],
    packs: RendererPackDefaultsView[] = [A, B],
    installed: InstalledRenderer[] = cells
  ) =>
    resolvePackFallback({
      contentType,
      packs,
      choices,
      installed: lookup(installed),
    });

  it("the pack chosen for the type first", () => {
    expect(
      walk("views.table", { default: "a", types: { "views.table": "b" } })
    ).toEqual({
      ref: { kind: "cell", cellKey: "cell:b:table", props: {} },
      pack: "b",
      via: "type-choice",
    });
  });

  it("then the default pack", () => {
    expect(
      walk("entity-card", { default: "a", types: { "views.table": "b" } })
    ).toMatchObject({ pack: "a", via: "default-pack" });
  });

  it("then the only pack, with no choice at all", () => {
    expect(walk("entity-card", null, [B])).toMatchObject({
      pack: "b",
      via: "only-pack",
    });
  });

  it("two packs and no saved default: the pack marked Default draws", () => {
    // Review of the renderers wave (code-quality #2): pod admin marked the
    // oldest pack "Default" while this walk drew nothing. One rule now.
    const choices = { default: null, types: {} };
    const marked = effectiveDefaultPack([A, B], choices);
    expect(marked?.slug).toBe("a");
    expect(walk("entity-card", choices)).toMatchObject({
      pack: marked?.slug,
      via: "default-pack",
    });
  });

  it("a chosen pack whose cell is not installed falls to the default", () => {
    const installed = cells.filter((c) => c.key !== "cell:b:table");
    expect(
      walk(
        "views.table",
        { default: "a", types: { "views.table": "b" } },
        [A, B],
        installed
      )
    ).toMatchObject({ pack: "a", via: "default-pack" });
  });

  it("a default naming no installed pack, one pack left: that pack", () => {
    expect(
      walk("views.table", { default: "gone", types: {} }, [A])
    ).toMatchObject({ pack: "a", via: "only-pack" });
  });

  it("no content type: nothing", () => {
    expect(walk(null, { default: "a", types: {} })).toBeNull();
  });
});

describe("effectiveDefaultPack: the one rule for the default pack", () => {
  it("the chosen default when it is installed", () => {
    expect(effectiveDefaultPack([A, B], { default: "b", types: {} })).toBe(B);
  });

  it("else the oldest install (packs come oldest first)", () => {
    expect(effectiveDefaultPack([A, B], null)).toBe(A);
    expect(effectiveDefaultPack([A, B], { default: "gone", types: {} })).toBe(
      A
    );
  });

  it("no pack: none", () => {
    expect(effectiveDefaultPack([], { default: "a", types: {} })).toBeNull();
  });
});
