/**
 * Display › Views and boards: "Drawn here" is the one renderer resolution
 * pod admin runs on `/open/view/:id`, fed by the INSTALLED bundle (never a
 * list of layouts); the undrawn count comes from the pod-wide census; the
 * Drawn filter becomes the `types` the door reads.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../../lib/trpc", () => ({ trpc: {} }));

import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import {
  drawsLayoutHere,
  drawsViewHere,
  layoutOptions,
  layoutsLine,
  readDrawnFilter,
  typesFilter,
  undrawnSummary,
} from "./views-model";

const BOARD = "cell:synap-renderers:board";

function status(extra: { views?: Record<string, string>; installed?: unknown[] } = {}) {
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
  { type: "kanban", count: 5 },
  { type: "whiteboard", count: 19 },
  { type: "graph", count: 11 },
  { type: "calendar", count: 9 },
  { type: "bento", count: 3 },
  { type: "sheet", count: 0 },
];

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
    expect(drawsLayoutHere(s, "whiteboard")).toBe(true);
  });

  it("no bundle: nothing is drawn", () => {
    const none = readRenderersStatus({ bundle: null, defaults: {}, installed: [] })!;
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
      undrawnSummary(status(), [{ type: "kanban", count: 4 }]).count
    ).toBe(0);
  });
});

describe("typesFilter — the Type and Drawn filters as the door's `types`", () => {
  const s = status();
  it("Drawn: no → the undrawn layouts present", () => {
    expect(
      typesFilter({ type: null, drawn: "no", status: s, typeCounts: CENSUS })
    ).toEqual(["whiteboard", "graph", "calendar", "sheet"]);
  });
  it("Drawn: yes → the drawn layouts present", () => {
    expect(
      typesFilter({ type: null, drawn: "yes", status: s, typeCounts: CENSUS })
    ).toEqual(["kanban", "bento"]);
  });
  it("a Type the Drawn filter excludes matches nothing", () => {
    expect(
      typesFilter({
        type: "whiteboard",
        drawn: "yes",
        status: s,
        typeCounts: CENSUS,
      })
    ).toEqual([]);
  });
  it("no filter → no types; a Type alone → that type", () => {
    expect(
      typesFilter({ type: null, drawn: null, status: s, typeCounts: CENSUS })
    ).toBeUndefined();
    expect(
      typesFilter({ type: "graph", drawn: null, status: null, typeCounts: null })
    ).toEqual(["graph"]);
  });
});

describe("words", () => {
  it("layoutsLine caps the list and says how many more", () => {
    const line = layoutsLine(
      layoutOptions(CENSUS),
      (t) => t,
      (n) => `${n} more`,
      2
    );
    expect(line).toBe("whiteboard 19, graph 11, 17 more");
  });
  it("readDrawnFilter keeps only its two values", () => {
    expect(readDrawnFilter("no")).toBe("no");
    expect(readDrawnFilter("yes")).toBe("yes");
    expect(readDrawnFilter("maybe")).toBeNull();
    expect(readDrawnFilter(null)).toBeNull();
  });
});
