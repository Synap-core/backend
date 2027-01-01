/**
 * `/open/cell/<key>`: a module cell runs in the module frame, a page cell in
 * the page frame, any other cell is named and handed to the app; a cell not
 * visible to the reader is "not found", and a failed read is a failure.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import {
  CELL_FRAME_SANDBOX,
  CELL_MODULE_FRAME_SANDBOX,
} from "@synap-core/types/cell-bridge";

const { reads } = vi.hoisted(() => ({
  reads: {
    cell: {} as { data?: unknown; error?: unknown; isLoading?: boolean },
    modules: {} as { data?: unknown; error?: unknown },
    usage: {} as { data?: unknown; error?: unknown },
  },
}));
vi.mock("../../../lib/trpc", () => {
  const answered = (
    pick: () => { data?: unknown; error?: unknown; isLoading?: boolean }
  ) => ({
    useQuery: () => ({
      isLoading: false,
      error: null,
      data: undefined,
      refetch: () => {},
      ...pick(),
    }),
  });
  return {
    trpc: {
      useUtils: () => ({ client: {} }),
      // The frame's context (contract v3): none to wear here.
      surfaces: {
        context: { useQuery: () => ({ data: { brand: null } }) },
        usageHealth: answered(() => reads.usage),
      },
      widgetDefinitions: {
        get: answered(() => reads.cell),
        // No cell here waits for a website (`cell-sites.dom.test.tsx` does).
        sites: {
          useQuery: () => ({ isLoading: false, isError: false, data: null }),
        },
        setSites: { useMutation: () => ({}) },
      },
      renderers: { hostModuleManifest: answered(() => reads.modules) },
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  usePathname: () => "/open/cell/x",
  useSearchParams: () => new URLSearchParams(),
}));

import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { CellView, cellTitle } from "./cell-view";
import { DesktopWindowProvider } from "../../_lib/desktop-window";
import { installHostModulesForTest } from "../../_lib/object/content/host-modules-fixture";

const KEY = "generated:deal-card";
const VIEW_ID = "5b0c1e9e-2f4a-4c1e-9b7a-2d3c4e5f6a7b";
const frames = (m: string) => m.match(/<iframe\b[^>]*>/gi) ?? [];
const draw = () => renderToStaticMarkup(<CellView id={KEY} />);

beforeEach(async () => {
  setAmbientCatalogLocale("en");
  reads.usage = { data: { usage: [] } };
  // The bundle's manifest, each module downloaded (decision a2e3315c).
  reads.modules = {
    data: await installHostModulesForTest({
      react: "r",
      reactDom: "rd",
      reactDomClient: "rdc",
      jsxRuntime: "jsx",
      tokensCss: ":root{}",
    }),
  };
});

describe("/open/cell/<key>", () => {
  it("a module cell runs in the module frame, under its name", () => {
    reads.cell = {
      data: {
        typeKey: KEY,
        name: "Deal card",
        rendererType: "frame",
        rendererSource: "export default function C() { return null; }",
      },
    };
    const out = draw();
    expect(frames(out)).toHaveLength(1);
    expect(frames(out)[0]).toContain(`sandbox="${CELL_MODULE_FRAME_SANDBOX}"`);
    expect(out).toContain("Deal card");
  });

  it("a page cell runs in the page frame", () => {
    reads.cell = {
      data: {
        typeKey: KEY,
        name: "Report",
        rendererType: "iframe",
        rendererSource: "<!doctype html><p>hi</p>",
      },
    };
    const out = draw();
    expect(frames(out)).toHaveLength(1);
    expect(frames(out)[0]).toContain(`sandbox="${CELL_FRAME_SANDBOX}"`);
  });

  it("a cell pod admin does not draw is named, and says so without a door to another app", () => {
    reads.cell = {
      data: { typeKey: KEY, name: "Deal list", rendererType: "builtin" },
    };
    const out = draw();
    expect(frames(out)).toHaveLength(0);
    expect(out).toContain("Deal list");
    expect(out).toContain("This cell is not drawn here yet.");
    expect(out).not.toContain("synap://");
  });

  it("not visible (the pod answers null) is not found", () => {
    reads.cell = { data: null };
    expect(draw()).toContain("couldn’t be found");
  });

  it("a failed read is a failure, never 'not found'", () => {
    reads.cell = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    const out = draw();
    expect(out).toContain("couldn’t be loaded");
    expect(out).not.toContain("couldn’t be found");
  });

  it("opened by its row id (what an approved proposal landed), it is read as its own type key", () => {
    const ROW_ID = "32401d0d-808f-497a-8465-4e932d3f45eb";
    reads.cell = {
      data: {
        typeKey: KEY,
        rendererType: "iframe",
        rendererSource: "<!doctype html><p>hi</p>",
      },
    };
    const out = renderToStaticMarkup(<CellView id={ROW_ID} />);
    expect(frames(out)).toHaveLength(1);
    // Named from the cell's type key, never from the id it was opened by.
    expect(out).toContain("Deal card");
    expect(out).not.toContain("couldn’t be found");
  });

  it("a cell with no name is named from its key", () => {
    expect(cellTitle("cell:crm:deal-board", {})).toBe("Deal board");
  });

  it("a built-in cell (no pod row) opens on its own page, named from the catalog", () => {
    const builtIn = WIDGET_DEFINITIONS.find((d) => !d.aliasOf && d.name)!;
    reads.cell = { data: null };
    const out = renderToStaticMarkup(<CellView id={builtIn.key} />);
    expect(out).not.toContain("couldn’t be found");
    expect(out).toContain(builtIn.name);
    expect(out).toContain("Built into Synap");
    expect(out).toContain("What it can read");
    expect(out).not.toContain("Open in app");
  });

  it("says what a cell may read and change, from what it declared", () => {
    reads.cell = {
      data: {
        typeKey: KEY,
        name: "Deal card",
        rendererType: "builtin",
        reads: [{ op: "entities.list", params: { profileSlug: "deal" } }],
        writes: [],
      },
    };
    const out = draw();
    expect(out).toContain("Added by your company");
    expect(out).toContain("Entities list · ");
    expect(out).toContain("What it can change");
  });

  it("lists where the cell is placed, each place a door", () => {
    reads.cell = {
      data: { typeKey: KEY, name: "Deal card", rendererType: "builtin" },
    };
    reads.usage = {
      data: {
        usage: [
          {
            key: KEY,
            kind: "cell",
            bindings: [
              { store: "view", id: VIEW_ID, name: "Sales board" },
              { store: "profile", id: "p1", name: "Deal", profileSlug: "deal" },
            ],
          },
          {
            key: "other",
            kind: "cell",
            bindings: [{ store: "view", id: "v2", name: "Not this one" }],
          },
        ],
      },
    };
    const out = draw();
    expect(out).toContain("Used in");
    expect(out).toContain(`href="/open/view/${VIEW_ID}"`);
    expect(out).toContain("Sales board");
    // A kind's page is the admin's: a member reads the name, with no door.
    expect(out).toContain("Deal");
    expect(out).not.toContain('href="/kinds/deal"');
    expect(out).not.toContain("Not this one");
    // An admin's kind row opens THAT kind's page (its Default view).
    expect(
      renderToStaticMarkup(
        <ConsoleRoleProvider role="admin">
          <CellView id={KEY} />
        </ConsoleRoleProvider>
      )
    ).toContain('href="/kinds/deal"');
  });

  it("a failed read of where it is placed says so, never 'not placed'", () => {
    reads.cell = {
      data: { typeKey: KEY, name: "Deal card", rendererType: "builtin" },
    };
    reads.usage = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    const out = draw();
    expect(out).toContain("Couldn’t read where it is used.");
    expect(out).not.toContain("Not used anywhere yet.");
  });
});

describe("/open/cell/<key> in a window of the desktop app", () => {
  const alone = () =>
    renderToStaticMarkup(
      <DesktopWindowProvider value>
        <CellView id={KEY} />
      </DesktopWindowProvider>
    );
  const MODULE = {
    typeKey: KEY,
    name: "Deal card",
    rendererType: "frame",
    rendererSource: "export default function C() { return null; }",
  };
  const PAGE = {
    typeKey: KEY,
    name: "Report",
    rendererType: "iframe",
    rendererSource: "<!doctype html><p>hi</p>",
  };

  it.each([
    ["a module cell", MODULE, CELL_MODULE_FRAME_SANDBOX],
    ["a page cell", PAGE, CELL_FRAME_SANDBOX],
  ])(
    "%s is drawn alone, in the same frame as in a browser",
    (_w, data, box) => {
      reads.cell = { data };
      const out = alone();
      expect(frames(out)).toHaveLength(1);
      expect(frames(out)[0]).toContain(`sandbox="${box}"`);
      // Its whole window: no ring, no page around it.
      expect(out).toMatch(/^<main[^>]*data-cell-window/);
      expect(frames(out)[0]).toContain("h-full");
      expect(out).not.toContain("ring-inset");
      expect(out).not.toContain("Used in");
      expect(out).not.toContain("What it can read");
      // A browser keeps the page.
      expect(draw()).toContain("Used in");
      expect(draw()).not.toContain("data-cell-window");
    }
  );

  it("while it loads, the window is the loading cell", () => {
    reads.cell = { isLoading: true };
    const out = alone();
    expect(out).toMatch(/^<main[^>]*data-cell-window/);
    expect(out).toContain('aria-busy="true"');
  });

  it("a failed read is a failure and a missing cell is not found, never a blank window", () => {
    reads.cell = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    expect(alone()).toContain("couldn’t be loaded");
    reads.cell = { data: null };
    expect(alone()).toContain("couldn’t be found");
  });

  it("a cell that is not drawn here says so", () => {
    reads.cell = {
      data: { typeKey: KEY, name: "Deal list", rendererType: "builtin" },
    };
    expect(alone()).toContain("This cell is not drawn here yet.");
  });
});
