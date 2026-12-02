/**
 * The space map on pod admin's space and project pages (plan d6587451,
 * wave 3): where it is drawn from (the bundle's `space-map` frame cell), the
 * `?layer=` focus, and its honest states. No bundle, a bundle without the
 * cell, or a cell this pod cannot show: the identity card and why, never a
 * blank. A failed renderer read: the failure with Retry, never "absent".
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  status: { isLoading: false, error: null, data: undefined } as {
    isLoading: boolean;
    error: unknown;
    data: unknown;
  },
  cell: { isLoading: true, error: null, data: undefined } as {
    isLoading: boolean;
    error: unknown;
    data: unknown;
  },
  cellAsked: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    renderers: {
      status: { useQuery: () => ({ ...h.status, refetch: () => {} }) },
    },
    widgetDefinitions: {
      get: {
        useQuery: (input: unknown) => {
          h.cellAsked.push(input);
          return { ...h.cell, refetch: () => {} };
        },
      },
    },
    surfaces: {
      context: {
        useQuery: () => ({
          data: undefined,
          isError: false,
          refetch: () => {},
        }),
      },
    },
  },
}));

import { SpaceMap } from "./space-map";
import {
  SPACE_MAP_CELL,
  mapFilters,
  parseMapLayer,
  spaceMapPlacement,
} from "./model";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const SPACE = "44444444-4444-4444-8444-444444444444";
const BUNDLE = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19",
};
const KEY = "cell:synap-renderers:space-map";
const status = (installed: unknown[], bundle: unknown = BUNDLE) => ({
  isLoading: false,
  error: null,
  data: { bundle, defaults: {}, installed },
});

describe("?layer= — the layer the map opens on", () => {
  it("reads the five focuses, and nothing else", () => {
    for (const layer of ["all", "surfaces", "data", "machinery", "outside"]) {
      expect(parseMapLayer(layer)).toBe(layer);
    }
    expect(parseMapLayer("everything")).toBeNull();
    expect(parseMapLayer(undefined)).toBeNull();
    expect(parseMapLayer(["data", "outside"])).toBe("data");
  });

  it("rides the frame's filters only when one is asked", () => {
    expect(mapFilters("machinery")).toEqual({ layer: "machinery" });
    expect(mapFilters(null)).toEqual({});
  });
});

describe("spaceMapPlacement — where the map is drawn from", () => {
  it("the bundle's space-map frame cell, by its type key", () => {
    expect(SPACE_MAP_CELL).toBe("space-map");
    expect(
      spaceMapPlacement(
        status([
          { key: KEY, runtime: "frame", contentKind: "widget", viewTypes: [] },
        ])
      )
    ).toEqual({ state: "cell", cellKey: KEY });
  });

  it("no bundle on this pod, or a bundle without the cell: absent, with why", () => {
    expect(spaceMapPlacement(status([], null))).toEqual({
      state: "absent",
      reason: "no-bundle",
    });
    expect(
      spaceMapPlacement(
        status([{ key: "cell:synap-renderers:board", runtime: "frame" }])
      )
    ).toEqual({ state: "absent", reason: "no-cell" });
    // A cell this host cannot run in a frame is not one it draws.
    expect(
      spaceMapPlacement(status([{ key: KEY, runtime: "direct" }]))
    ).toEqual({ state: "absent", reason: "no-cell" });
  });

  it("a failed read is failed, with its code; never absent", () => {
    const out = spaceMapPlacement({
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
      data: undefined,
    });
    expect(out).toEqual({
      state: "failed",
      failure: {
        step: "resolve",
        code: "INTERNAL_SERVER_ERROR",
        httpStatus: 500,
      },
    });
    expect(
      spaceMapPlacement({ isLoading: false, error: null, data: { nope: 1 } })
    ).toEqual({
      state: "failed",
      failure: { step: "resolve", unusable: true },
    });
    expect(
      spaceMapPlacement({ isLoading: true, error: null, data: undefined })
    ).toEqual({ state: "loading" });
  });
});

describe("SpaceMap — what the page draws", () => {
  const map = () =>
    html(
      <SpaceMap
        anchor={{ kind: "workspace", id: SPACE }}
        workspaceId={SPACE}
        name="Builder"
        layer="data"
        door={<a href="synap://open/workspace/x">Open in app</a>}
      />
    );

  it("with no bundle: the space's identity card, the reason and the door", () => {
    h.status = status([], null);
    const out = map();
    expect(out).toContain("Builder");
    expect(out).toContain("Synap’s renderers aren’t on this pod");
    expect(out).toContain("Open in app");
    expect(out).not.toContain("<iframe");
  });

  it("with a bundle that lacks the cell: says the map is not there yet", () => {
    h.status = status([
      { key: "cell:synap-renderers:board", runtime: "frame" },
    ]);
    const out = map();
    expect(out).toContain("Builder");
    expect(out).toContain("don’t have the space map yet");
  });

  it("a failed renderer read: the failure and Retry, not the card", () => {
    h.status = {
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      data: undefined,
    };
    const out = map();
    expect(out).toContain("Retry");
    expect(out).not.toContain("aren’t on this pod");
  });

  it("with the cell: reads that cell's code, never draws the map itself", () => {
    h.status = status([{ key: KEY, runtime: "frame" }]);
    h.cellAsked.length = 0;
    const out = map();
    expect(h.cellAsked).toEqual([{ typeKey: KEY }]);
    // Its code is still loading: the frame's skeleton, never a blank.
    expect(out).toContain('aria-busy="true"');
  });

  it("a cell this pod hides: the identity card and why", () => {
    h.status = status([{ key: KEY, runtime: "frame" }]);
    h.cell = {
      isLoading: false,
      error: { data: { code: "NOT_FOUND" } },
      data: undefined,
    };
    const out = map();
    expect(out).toContain("Builder");
    expect(out).toContain("The space map can’t be shown here.");
  });
});
