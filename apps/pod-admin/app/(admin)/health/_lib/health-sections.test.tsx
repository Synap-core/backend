/**
 * Pod health's Work and Reactions: the bundle's `health-section` cell and
 * nothing else draws them (decision c91d26dc).
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bundle runs the cell: that cell's code is read and run, pod-wide (no
 *    anchor, no filters), with no ring of its own (rules out "pod admin draws
 *    the sections itself");
 *  - no bundle: why, with a door to the renderers, no Try again, no frame;
 *  - a bundle without the cell: it updates on its own, no door, no frame;
 *  - a failed renderer read: the failure with Try again;
 *  - none of them is ever "All good".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  cell: { isLoading: true, error: null, data: undefined } as {
    isLoading: boolean;
    error: unknown;
    data: unknown;
  },
  cellAsked: [] as unknown[],
  cellProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../_lib/object/content/rendered-object", async (orig) => {
  const real =
    await orig<typeof import("../../../_lib/object/content/rendered-object")>();
  return {
    ...real,
    CellByKey: (p: Parameters<typeof real.CellByKey>[0]) => {
      h.cellProps.push(p as unknown as Record<string, unknown>);
      return real.CellByKey(p);
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/health",
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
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

import { bundleCellPlacement } from "../../../_lib/bundle-cell/placement";
import { HEALTH_SECTION_CELL, sectionsRegion } from "./health-page-model";
import { HealthSections } from "./health-sections";

const BUNDLE = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19",
};
const KEY = "cell:synap-renderers:health-section";
const status = (installed: unknown[], bundle: unknown = BUNDLE) => ({
  isLoading: false,
  error: null,
  data: { bundle, defaults: {}, installed },
});
const sections = (s: Parameters<typeof bundleCellPlacement>[0]) =>
  renderToStaticMarkup(
    <HealthSections
      region={sectionsRegion(bundleCellPlacement(s, HEALTH_SECTION_CELL))}
      onRetry={() => {}}
    />
  );

describe("the sections are the bundle's health-section cell", () => {
  it("with the cell: reads that cell's code and runs it pod-wide, bare", () => {
    h.cellAsked.length = 0;
    h.cellProps.length = 0;
    const out = sections(status([{ key: KEY, runtime: "frame" }]));
    expect(h.cellAsked).toEqual([{ typeKey: KEY }]);
    const props = h.cellProps.at(-1);
    expect(props?.cellKey).toBe(KEY);
    expect(props?.workspaceId).toBeNull();
    expect(props?.identity).toEqual({ filters: {} });
    // No box in a box: the cell draws its own rows.
    expect(props?.bare).toBe(true);
    expect(out).toContain('data-region="cell"');
    expect(out).not.toContain("All good");
  });

  it("no bundle: why, with a door to the renderers, no Try again, no frame", () => {
    const out = sections(status([], null));
    expect(out).toContain("This pod has no renderers yet");
    expect(out).toContain('href="/building-blocks/renderers"');
    expect(out).not.toContain("Try again");
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("All good");
  });

  it("a bundle that does not draw health yet: said, no door, no frame", () => {
    const out = sections(
      status([{ key: "cell:synap-renderers:forecast", runtime: "frame" }])
    );
    expect(out).toContain("don’t draw health yet");
    expect(out).not.toContain("Open renderers");
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("All good");
  });

  // Catches: a failed renderer read drawn as calm sections.
  it("a failed renderer read: the failure with Try again", () => {
    const out = sections({
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      data: undefined,
    });
    expect(out).toContain('data-region="failed"');
    expect(out).toContain("Try again");
    expect(out).not.toContain("no renderers yet");
    expect(out).not.toContain("All good");
  });
});
