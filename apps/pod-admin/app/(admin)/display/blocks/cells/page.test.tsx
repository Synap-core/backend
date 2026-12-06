/**
 * Display › Cells: every cell OPENS in the console (`?open=<key>`, where its
 * preview, code and inspector are; its own page `/open/cell/<key>` is in
 * the ⋯ menu). Before 3 Dec 2026 a row of the list had no door at all.
 * Drawn through the real page, with the built-in cells from the real
 * catalog and one custom cell; the Origin filter comes from the address.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";

// `vi.mock` factories are hoisted above the file: what they read is hoisted too.
const { h, answered } = vi.hoisted(() => ({
  h: { modes: undefined as unknown, search: "" },
  answered: (data: unknown) => ({
    useQuery: () => ({
      data,
      isLoading: false,
      isError: false,
      refetch: () => {},
    }),
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/display/blocks/cells",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: {
        getViewModes: { setData: vi.fn(), invalidate: vi.fn() },
      },
    }),
    widgetDefinitions: {
      // A tile's preview reads its cell only near the screen (never here).
      get: answered(null),
      listMeta: answered([
        {
          typeKey: "cell:crm:deal-board",
          name: "Deal board",
          description: "Deals by stage.",
          workspaceId: null,
        },
      ]),
    },
    surfaces: { usageHealth: answered({ usage: [] }) },
    workspaces: { adminListAll: answered([]) },
    preferences: {
      getViewModes: { useQuery: () => ({ data: h.modes }) },
      updateViewMode: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

import { consoleItemHref } from "../../_lib/display-tabs";
import DisplayCellsPage from "./page";
const builtIns = WIDGET_DEFINITIONS.filter((d) => !d.aliasOf);
const firstBuiltIn = [...builtIns].sort((a, b) =>
  a.name.localeCompare(b.name)
)[0];
/** The page's first page: 24 tiles (`PAGE_SIZE` in `page.tsx`), or fewer. */
const FIRST_PAGE = Math.min(24, 1 + builtIns.length);
const amp = (href: string) => href.replace(/&/g, "&amp;");

beforeEach(() => {
  h.modes = undefined;
  h.search = "";
});

describe("a cell in Display opens in the console", () => {
  it("every tile is a door to the cell, keeping the section's filters", () => {
    const out = renderToStaticMarkup(<DisplayCellsPage />);
    const doors =
      out.match(/href="\/display\/blocks\/cells\?open=[^"]+"/g) ?? [];
    // Every tile on the first page is a door: a custom cell and the built-ins.
    expect(doors.length).toBe(FIRST_PAGE);
    expect(out).toContain(
      `href="${consoleItemHref("cells", "cell:crm:deal-board")}"`
    );
    expect(out).toContain(
      `href="${consoleItemHref("cells", firstBuiltIn.key)}"`
    );
    // No tile goes straight to the cell page any more.
    expect(out).not.toMatch(/href="\/open\/cell\//);
  });

  it("filters by origin from the address, and keeps it on the doors", () => {
    h.search = "origin=custom";
    const out = renderToStaticMarkup(<DisplayCellsPage />);
    const doors = out.match(/href="\/display\/blocks\/cells\?[^"]+"/g) ?? [];
    expect(doors).toEqual([
      `href="${amp(consoleItemHref("cells", "cell:crm:deal-board", { origin: "custom" }))}"`,
    ]);
  });
});
