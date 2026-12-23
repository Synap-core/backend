/**
 * The pod's maps on /data, /engine and /kinds (graph consolidation step 7):
 * each is a cell of the renderer bundle, run in a frame with no space; pod
 * admin never draws a graph itself (decision c91d26dc).
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bundle runs the cell: `cell:<bundle>:<map>` is read and run, with
 *    no space (rules out "pod admin draws the map" and "the map reads one
 *    space's lens on a pod-wide page");
 *  - no bundle, or a bundle without the cell: the plan note with what the
 *    map draws, no Try again, no frame (rules out "a blank" and "an error tone
 *    for a pod with no plan");
 *  - a failed renderer read: the failure with Try again, never the plan note
 *    (rules out "a failed read reads as no plan");
 *  - the three maps are the bundle's three cell names, each with its own
 *    words.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  cellAsked: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/data",
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    widgetDefinitions: {
      get: {
        useQuery: (input: unknown) => {
          h.cellAsked.push(input);
          return {
            isLoading: true,
            error: null,
            data: undefined,
            refetch: () => {},
          };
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

import { bundleCellPlacement } from "../bundle-cell/placement";
import { GRAPH_MAPS, GraphMapView, type GraphMapId } from "./graph-cell";

const BUNDLE = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19",
};
const status = (installed: unknown[], bundle: unknown = BUNDLE) => ({
  isLoading: false,
  error: null,
  data: { bundle, defaults: {}, installed },
});
const draw = (map: GraphMapId, s: Parameters<typeof bundleCellPlacement>[0]) =>
  renderToStaticMarkup(
    <GraphMapView
      map={map}
      placement={bundleCellPlacement(s, map)}
      onRetry={() => {}}
    />
  );

describe("the pod's maps are the bundle's cells", () => {
  it("names the map cells", () => {
    expect(GRAPH_MAPS).toEqual([
      "data-map",
      "engine-map",
      "kinds-map",
      "entity-graph",
    ]);
  });

  it("with the cell: reads that cell's code, never draws the map itself", () => {
    for (const map of GRAPH_MAPS) {
      const key = `cell:synap-renderers:${map}`;
      h.cellAsked.length = 0;
      const out = draw(map, status([{ key, runtime: "frame" }]));
      expect(h.cellAsked).toEqual([{ typeKey: key }]);
      expect(out).toContain('aria-busy="true"');
      expect(out).not.toContain("<svg");
      expect(out).not.toContain("comes with a Synap plan");
    }
  });

  it("no bundle, or a bundle without the cell: the plan note with what it draws, no Try again, no frame", () => {
    const bodies: Record<GraphMapId, string> = {
      "data-map": "the things this pod holds",
      "engine-map": "processes, automations and tools",
      "kinds-map": "the kinds this pod holds",
      "entity-graph": "every entity you can read",
    };
    for (const map of GRAPH_MAPS) {
      for (const s of [
        status([], null),
        status([{ key: "cell:synap-renderers:board", runtime: "frame" }]),
      ]) {
        h.cellAsked.length = 0;
        const out = draw(map, s);
        expect(out).toContain("The map comes with a Synap plan");
        expect(out).toContain(bodies[map]);
        expect(out).not.toContain("Try again");
        expect(out).not.toContain("<iframe");
        expect(h.cellAsked).toEqual([]);
      }
    }
  });

  it("a failed renderer read: the failure with Try again, never the plan note", () => {
    const out = draw("data-map", {
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      data: undefined,
    });
    expect(out).toContain("Try again");
    expect(out).not.toContain("comes with a Synap plan");
  });

  it("on its own page (Data, Engine) the map fills its region; elsewhere it keeps its box", () => {
    const key = "cell:synap-renderers:data-map";
    const onPage = renderToStaticMarkup(
      <GraphMapView
        map="data-map"
        placement={bundleCellPlacement(
          status([{ key, runtime: "frame" }]),
          "data-map"
        )}
        onRetry={() => {}}
        screen
      />
    );
    expect(onPage).toMatch(
      /class="h-full min-h-0[^"]*"[^>]*data-testid="data-map-frame"/
    );
    expect(onPage).not.toContain("h-[720px]");
    const boxed = draw(
      "kinds-map",
      status([{ key: "cell:synap-renderers:kinds-map", runtime: "frame" }])
    );
    expect(boxed).toContain("h-[720px]");
  });
});
