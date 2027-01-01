/**
 * Building blocks › Renderers › Packs, the pure view (decision d69849d3): which packs
 * show and what each offers, which content types offer a choice (only those
 * another pack than the default declares, by group), and the patch Save
 * sends (only what changed; `null` = back to the default pack). Plus Synap's
 * card describing Synap's own pack whichever pack is the default.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import {
  bundleFallback,
  readRenderersStatus,
} from "../../../../_lib/object/content/use-object-renderer";
import { choicesPatch, packsView } from "./packs-model";
import { synapPackOf } from "./renderers-model";

const SYNAP = {
  slug: "synap-renderers",
  version: "h-1",
  versionInstalledAt: "2026-12-11T09:30:00.000Z",
  setSha256: "s1",
  source: "synap",
  defaults: {
    "entity-card": "card",
    document: "editor",
    views: { table: "collection", kanban: "board" },
  },
  cells: [],
};
const ACME = {
  slug: "acme-pack",
  version: "2.0.0",
  setSha256: "s2",
  source: "synap",
  defaults: { "entity-card": "card", views: { table: "grid", map: "map" } },
  cells: [],
};
const status = (choices: unknown, packs: unknown[] = [SYNAP, ACME]) =>
  readRenderersStatus({
    bundle: {
      slug: "synap-renderers",
      version: "h-1",
      setSha256: "s1",
      reactVersion: "19",
    },
    defaults: SYNAP.defaults,
    installed: [],
    packs,
    choices,
  })!;

describe("packsView", () => {
  it("one pack: nothing to choose, the section does not show", () => {
    expect(packsView(status({ default: null, types: {} }, [SYNAP])).show).toBe(
      false
    );
  });

  it("lists each pack, marks the default, and offers Make default only on the others", () => {
    const view = packsView(status({ default: "synap-renderers", types: {} }));
    expect(view.show).toBe(true);
    expect(view.defaultSlug).toBe("synap-renderers");
    expect(view.packs).toEqual([
      {
        slug: "synap-renderers",
        synap: true,
        version: "h-1",
        versionInstalledAt: "2026-12-11T09:30:00.000Z",
        isDefault: true,
        menu: ["remove"],
      },
      {
        slug: "acme-pack",
        synap: false,
        version: "2.0.0",
        // ACME's pod row did not say: no date, never a made-up one.
        versionInstalledAt: null,
        isDefault: false,
        menu: ["make-default", "remove"],
      },
    ]);
  });

  it("no default chosen: the oldest install is the default", () => {
    expect(packsView(status({ default: null, types: {} })).defaultSlug).toBe(
      "synap-renderers"
    );
  });

  // Review of the renderers wave (code-quality #2): the Packs card marked the
  // oldest pack "Default" while the walk drew nothing. One rule now.
  it("two packs, no saved default: the pack marked Default is the pack that draws", () => {
    for (const packs of [
      [SYNAP, ACME],
      [ACME, SYNAP],
    ]) {
      const s = readRenderersStatus({
        bundle: null,
        defaults: null,
        installed: packs.map((p) => ({
          key: `cell:${p.slug}:card`,
          runtime: "frame",
          contentKind: "entity-card",
          viewTypes: [],
        })),
        packs,
        choices: { default: null, types: {} },
      })!;
      const marked = packsView(s).packs.find((p) => p.isDefault)?.slug;
      expect(marked).toBe(packs[0]!.slug);
      expect(
        bundleFallback(s, {
          kind: "entity",
          slot: "entity-card",
          entityId: "11111111-1111-4111-8111-111111111111",
          profileSlug: "deal",
        })
      ).toEqual({
        kind: "cell",
        cellKey: `cell:${marked}:card`,
        props: {},
      });
    }
  });

  it("offers a choice only for what another pack declares, by group, the default's order first", () => {
    const view = packsView(
      status({
        default: "synap-renderers",
        types: { "views.table": "acme-pack" },
      })
    );
    expect(view.groups).toEqual([
      {
        group: "views",
        rows: [
          { type: "views.table", chosen: "acme-pack", options: ["acme-pack"] },
          { type: "views.map", chosen: null, options: ["acme-pack"] },
        ],
      },
      {
        group: "records",
        rows: [{ type: "entity-card", chosen: null, options: ["acme-pack"] }],
      },
    ]);
  });

  it("a draft pick shows over what is saved", () => {
    const view = packsView(
      status({
        default: "synap-renderers",
        types: { "views.table": "acme-pack" },
      }),
      { "views.table": null, "entity-card": "acme-pack" }
    );
    const rows = view.groups.flatMap((g) => g.rows);
    expect(rows.find((r) => r.type === "views.table")?.chosen).toBeNull();
    expect(rows.find((r) => r.type === "entity-card")?.chosen).toBe(
      "acme-pack"
    );
  });
});

describe("choicesPatch", () => {
  const saved = status({
    default: "synap-renderers",
    types: { "views.table": "acme-pack" },
  });

  it("sends only what changed, null = back to the default pack", () => {
    expect(
      choicesPatch(saved, {
        "views.table": null,
        "entity-card": "acme-pack",
        "views.map": null,
      })
    ).toEqual({ "views.table": null, "entity-card": "acme-pack" });
  });

  it("a draft equal to what is saved: nothing to save", () => {
    expect(choicesPatch(saved, { "views.table": "acme-pack" })).toEqual({});
  });
});

describe("Synap's card describes Synap's own pack", () => {
  it("whichever pack is the default", () => {
    expect(synapPackOf(status({ default: "acme-pack", types: {} }))).toEqual({
      slug: "synap-renderers",
      version: "h-1",
      versionInstalledAt: "2026-12-11T09:30:00.000Z",
    });
    expect(
      synapPackOf(status({ default: null, types: {} }, [ACME]))
    ).toBeNull();
  });
});
