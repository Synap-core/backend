/**
 * Display › Building blocks › Cells: every cell OPENS its own page
 * (`/open/cell/<key>`). Before this, a row of the list had no door at all
 * (founder, 3 Dec 2026). Drawn through the real page, in the gallery the
 * person gets by default and in the list they can switch to, with the
 * built-in cells from the real catalog and one custom cell.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";

// `vi.mock` factories are hoisted above the file: what they read is hoisted too.
const { h, answered } = vi.hoisted(() => ({
  h: { modes: undefined as unknown },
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
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: {
        getViewModes: { setData: vi.fn(), invalidate: vi.fn() },
      },
    }),
    widgetDefinitions: {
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

import DisplayCellsPage from "./page";
const builtIns = WIDGET_DEFINITIONS.filter((d) => !d.aliasOf);
const firstBuiltIn = [...builtIns].sort((a, b) =>
  a.name.localeCompare(b.name)
)[0];
/** The page's first page: 50 rows (`PAGE_SIZE` in `page.tsx`), or fewer. */
const FIRST_PAGE = Math.min(50, 1 + builtIns.length);

beforeEach(() => {
  h.modes = undefined;
});

describe("a cell in Display opens its own page", () => {
  it("in the gallery (the default), every card is a door to its cell's page", () => {
    const out = renderToStaticMarkup(<DisplayCellsPage />);
    const doors = out.match(/href="\/open\/cell\/[^"]+"/g) ?? [];
    // Every card on the first page is a door: a custom cell and the built-ins.
    expect(doors.length).toBe(FIRST_PAGE);
    expect(out).toContain(
      `href="/open/cell/${encodeURIComponent("cell:crm:deal-board")}"`
    );
    expect(out).toContain(`href="/open/cell/${firstBuiltIn.key}"`);
  });

  it("in the list, each row is a control that opens it", () => {
    h.modes = { display: "list" };
    const out = renderToStaticMarkup(<DisplayCellsPage />);
    // A row with a door is a focusable button (ResourceRow `onSelect`).
    const rows = out.match(/<div role="button" tabindex="0"/g) ?? [];
    expect(rows.length).toBe(FIRST_PAGE);
  });
});
