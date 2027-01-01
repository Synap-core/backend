/**
 * Views and boards: "Drawn here" is the one renderer resolution
 * pod admin runs on `/open/view/:id`, fed by the INSTALLED bundle (never a
 * list of layouts); the row mark, the undrawn count and the Drawn filter are
 * that ONE function of a view's layout AND bound renderer, the count read
 * from the pod-wide census, the filter sent as the `layouts` the door reads.
 */
import { describe, expect, it, vi } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { en, fr } from "./copy";
import {
  drawsViewHere,
  layoutOptions,
  MEMBER_VIEWS_READ,
  memberViewsInput,
  readDrawnFilter,
  undrawnSummary,
  viewsFilter,
} from "./views-model";

const BOARD = "cell:synap-renderers:board";

function status(
  extra: { views?: Record<string, string>; installed?: unknown[] } = {}
) {
  return readRenderersStatus({
    bundle: {
      slug: "synap-renderers",
      version: "1.0.0",
      setSha256: "abc",
      reactVersion: "19.2.3",
    },
    defaults: {
      views: { bento: "board", kanban: "board", ...extra.views },
    },
    installed: [
      {
        key: BOARD,
        runtime: "frame",
        contentKind: "collection",
        viewTypes: ["bento", "kanban"],
      },
      // A cell this console cannot run: it never makes a view "drawn".
      {
        key: "cell:synap-renderers:calendar",
        runtime: "direct",
        contentKind: "collection",
        viewTypes: ["calendar"],
      },
      ...(extra.installed ?? []),
    ],
  })!;
}

const CENSUS = [
  { type: "kanban", render: null, count: 5 },
  { type: "whiteboard", render: null, count: 19 },
  { type: "graph", render: null, count: 11 },
  { type: "calendar", render: null, count: 9 },
  { type: "bento", render: null, count: 3 },
  { type: "sheet", render: null, count: 0 },
];
const TYPES = [
  { type: "kanban", count: 5 },
  { type: "whiteboard", count: 19 },
  { type: "graph", count: 11 },
  { type: "calendar", count: 9 },
  { type: "bento", count: 3 },
  { type: "sheet", count: 0 },
];

/** A frame cell that draws whiteboards, installed with no bundle default for them. */
const CANVAS = "cell:synap-renderers:canvas";
const canvasInstalled = () =>
  status({
    installed: [
      {
        key: CANVAS,
        runtime: "frame",
        contentKind: "collection",
        viewTypes: ["whiteboard"],
      },
    ],
  });
const BOUND = { rendererRef: { kind: "cell", cellKey: CANVAS } };

describe("drawsViewHere — the resolution pod admin opens views with", () => {
  it("draws a layout the installed bundle draws, not one it does not", () => {
    const s = status();
    expect(drawsViewHere(s, { id: "v1", type: "kanban" })).toBe(true);
    expect(drawsViewHere(s, { id: "v2", type: " bento " })).toBe(true);
    expect(drawsViewHere(s, { id: "v3", type: "whiteboard" })).toBe(false);
    // Installed, but not a frame this console runs.
    expect(drawsViewHere(s, { id: "v4", type: "calendar" })).toBe(false);
  });

  it("follows the bundle: a cell that learns a layout draws it the day it is installed", () => {
    const s = status({
      views: { whiteboard: "canvas" },
      installed: [
        {
          key: "cell:synap-renderers:canvas",
          runtime: "frame",
          contentKind: "collection",
          viewTypes: ["whiteboard"],
        },
      ],
    });
    expect(drawsViewHere(s, { type: "whiteboard" })).toBe(true);
  });

  it("a view's bound renderer decides it, not its layout alone", () => {
    const s = canvasInstalled();
    expect(drawsViewHere(s, { type: "whiteboard", render: BOUND })).toBe(true);
    expect(drawsViewHere(s, { type: "whiteboard", render: null })).toBe(false);
  });

  it("no bundle: nothing is drawn", () => {
    const none = readRenderersStatus({
      bundle: null,
      defaults: {},
      installed: [],
    })!;
    expect(drawsViewHere(none, { id: "v1", type: "kanban" })).toBe(false);
  });
});

describe("undrawnSummary — from the pod-wide census, most views first", () => {
  it("counts the views in layouts this console does not draw", () => {
    const summary = undrawnSummary(status(), CENSUS);
    expect(summary.count).toBe(19 + 11 + 9);
    expect(summary.layouts.map((c) => c.type)).toEqual([
      "whiteboard",
      "graph",
      "calendar",
    ]);
  });

  it("is zero when every layout present is drawn", () => {
    expect(
      undrawnSummary(status(), [{ type: "kanban", render: null, count: 4 }])
        .count
    ).toBe(0);
  });

  it("counts by the same function as the row mark: a bound view is drawn", () => {
    const summary = undrawnSummary(canvasInstalled(), [
      { type: "whiteboard", render: BOUND, count: 4 },
      { type: "whiteboard", render: null, count: 2 },
    ]);
    expect(summary).toEqual({
      count: 2,
      layouts: [{ type: "whiteboard", count: 2 }],
    });
  });
});

describe("viewsFilter — the Type and Drawn filters as the door's input", () => {
  const s = status();
  const types = (f: { layouts?: { type: string }[] }) =>
    f.layouts?.map((l) => l.type);
  it("Drawn: no → the undrawn pairs present", () => {
    expect(
      types(
        viewsFilter({
          type: null,
          drawn: "no",
          status: s,
          layoutCounts: CENSUS,
        })
      )
    ).toEqual(["whiteboard", "graph", "calendar"]);
  });
  it("Drawn: yes → the drawn pairs present", () => {
    expect(
      viewsFilter({ type: null, drawn: "yes", status: s, layoutCounts: CENSUS })
    ).toEqual({
      layouts: [
        { type: "kanban", render: null },
        { type: "bento", render: null },
      ],
    });
  });
  it("splits one layout by its bound renderer, as the row mark does", () => {
    const census = [
      { type: "whiteboard", render: BOUND, count: 4 },
      { type: "whiteboard", render: null, count: 2 },
    ];
    const c = canvasInstalled();
    expect(
      viewsFilter({
        type: "whiteboard",
        drawn: "yes",
        status: c,
        layoutCounts: census,
      })
    ).toEqual({ layouts: [{ type: "whiteboard", render: BOUND }] });
    expect(
      viewsFilter({ type: null, drawn: "no", status: c, layoutCounts: census })
    ).toEqual({ layouts: [{ type: "whiteboard", render: null }] });
  });
  it("a Type the Drawn filter excludes matches nothing", () => {
    expect(
      viewsFilter({
        type: "whiteboard",
        drawn: "yes",
        status: s,
        layoutCounts: CENSUS,
      })
    ).toEqual({ layouts: [] });
  });
  it("no filter → nothing sent; a Type alone → that type", () => {
    expect(
      viewsFilter({ type: null, drawn: null, status: s, layoutCounts: CENSUS })
    ).toEqual({});
    expect(
      viewsFilter({
        type: "graph",
        drawn: null,
        status: null,
        layoutCounts: null,
      })
    ).toEqual({ types: ["graph"] });
  });
});

describe("whiteboards and bentos are views like the rest (founder, 19-20 Dec 2026)", () => {
  it("offers each layout the pod holds in the Type filter, whiteboards and bentos included", () => {
    expect(layoutOptions(TYPES).map((c) => c.type)).toEqual([
      "whiteboard",
      "graph",
      "calendar",
      "kanban",
      "bento",
    ]);
  });

  it("narrows to one layout by name, the door's `types`", () => {
    for (const type of ["whiteboard", "bento"]) {
      expect(
        viewsFilter({
          type,
          drawn: null,
          status: null,
          layoutCounts: null,
        })
      ).toEqual({ types: [type] });
    }
  });
});

describe("words", () => {
  it("readDrawnFilter keeps only its two values", () => {
    expect(readDrawnFilter("no")).toBe("no");
    expect(readDrawnFilter("yes")).toBe("yes");
    expect(readDrawnFilter("maybe")).toBeNull();
    expect(readDrawnFilter(null)).toBeNull();
  });
});

describe("catalogs", () => {
  it("French has every English key, with the same placeholders", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("memberViewsInput", () => {
  it("never asks a member's door for a project with no readable space", () => {
    for (const spaces of [[], "loading", "failed"] as const)
      expect(memberViewsInput({ kind: "project", id: "p", spaces })).toBeNull();
    expect(
      memberViewsInput({ kind: "project", id: "p", spaces: ["a"] })
    ).toEqual({ limit: MEMBER_VIEWS_READ, workspaceIds: ["a"] });
  });
});
