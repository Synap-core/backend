/**
 * Building blocks › Cells: every cell opens as its OWN page in Display
 * (`/building-blocks/cells/<key>`, where its preview, code and inspector are;
 * the reader page `/open/cell/<key>` is in its ⋯ menu), and an old address
 * `?open=<key>` redirects there. Before 3 Dec 2026 a row of the list had no
 * door at all.
 * Drawn through the real page, with the built-in cells from the real
 * catalog and one custom cell; the Origin filter comes from the address.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";

// `vi.mock` factories are hoisted above the file: what they read is hoisted too.
const { h, answered, redirect } = vi.hoisted(() => ({
  redirect: vi.fn(),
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
  redirect,
  usePathname: () => "/building-blocks/cells",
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
    workspaces: { adminListAll: answered([]), list: answered([]) },
    projects: { get: answered(undefined) },
    // Display opened in a project reads its spaces from the views census
    // (no project in this file).
    views: { adminList: answered(undefined) },
    preferences: {
      getViewModes: { useQuery: () => ({ data: h.modes }) },
      updateViewMode: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

import { consoleItemHref } from "../../_lib/display-tabs";
import DisplayCellsPage from "./cells-page";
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
  redirect.mockClear();
});

describe("a cell in Display opens as its own page", () => {
  it("every tile is a door to the cell's page, keeping the section's filters", () => {
    const out = renderToStaticMarkup(<DisplayCellsPage />);
    const doors = out.match(/href="\/building-blocks\/cells\/[^"]+"/g) ?? [];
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
    const doors = out.match(/href="\/building-blocks\/cells\/[^"]+"/g) ?? [];
    expect(doors).toEqual([
      `href="${amp(consoleItemHref("cells", "cell:crm:deal-board", { origin: "custom" }))}"`,
    ]);
  });

  it("sends an old ?open= address to the cell's page, its filters kept", () => {
    h.search = "open=cell%3Acrm%3Adeal-board&origin=custom";
    renderToStaticMarkup(<DisplayCellsPage />);
    expect(redirect).toHaveBeenCalledWith(
      consoleItemHref("cells", "cell:crm:deal-board", { origin: "custom" })
    );
    expect(consoleItemHref("cells", "cell:crm:deal-board")).toBe(
      "/building-blocks/cells/cell%3Acrm%3Adeal-board"
    );
  });

  it("does not redirect a plain list address", () => {
    h.search = "origin=custom";
    renderToStaticMarkup(<DisplayCellsPage />);
    expect(redirect).not.toHaveBeenCalled();
  });
});
