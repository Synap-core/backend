// @vitest-environment jsdom
/**
 * A member's two long lists (Views, Building blocks › In use) start over when
 * the search changes. Rules out "back to the first page only when the offset
 * runs past the results": with 120 matches, a search typed on page 2 would
 * open on 51 to 100 and hide the first 50.
 */
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const ids = Array.from({ length: 120 }, (_, i) =>
    String(i + 1).padStart(3, "0")
  );
  return {
    views: ids.map((n) => ({
      id: `view-${n}`,
      name: `Board ${n}`,
      type: "table",
      workspaceId: null,
      updatedAt: "2026-12-01T00:00:00Z",
      config: {},
    })),
    bindings: ids.map((n) => ({ store: "view", id: n, name: `Board ${n}` })),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/views",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    views: {
      list: {
        useQuery: () => ({
          data: { items: h.views, pagination: { hasMore: false } },
          isLoading: false,
          isError: false,
          error: null,
          refetch: () => {},
        }),
      },
    },
    renderers: {
      status: {
        useQuery: () => ({
          data: undefined,
          isError: false,
          refetch: () => {},
        }),
      },
    },
  },
}));
vi.mock("./use-display-layout", () => ({
  useDisplayLayout: () => ({ layout: "list", setLayout: () => {} }),
}));
vi.mock("./console/use-display-where", () => ({
  useDisplayWhere: () => ({ where: { kind: "all" }, retry: () => {} }),
}));
vi.mock("./console/use-place-spaces", () => ({
  usePlaceSpaces: () => ({ data: [] }),
}));
vi.mock("../blocks/cells/_lib/use-cells", () => ({
  useCells: () => ({
    rows: [{ key: "cell:a", name: "Card" }],
    custom: { isLoading: false, isError: false, refetch: () => {} },
    usageQuery: {
      data: {
        usage: [{ key: "cell:a", kind: "cell", bindings: h.bindings }],
      },
      isLoading: false,
      isError: false,
      refetch: () => {},
    },
  }),
}));

import { MemberPlaces } from "../in-use/member-places";
import { MemberViews } from "../views/_lib/member-views";
import { DisplayShellContext } from "./display-shell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    // framer-motion still asks the old listener names.
    addListener() {},
    removeListener() {},
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Shell({ query, children }: { query: string; children: ReactNode }) {
  return (
    <DisplayShellContext.Provider
      value={{ query, filterSlot: null, clearSearch: () => {} }}
    >
      {children}
    </DisplayShellContext.Provider>
  );
}

describe.each<[string, ComponentType]>([
  ["Views", MemberViews],
  ["In use", MemberPlaces],
])("a member's %s", (_name, List) => {
  it("shows 1 to 50 of 120 matches for a search typed on page 2", async () => {
    const draw = (query: string) =>
      act(async () => {
        root.render(
          <Shell query={query}>
            <List />
          </Shell>
        );
      });
    await draw("");
    const next = [...host.querySelectorAll("button")].find((b) =>
      /next/i.test(b.getAttribute("aria-label") ?? b.textContent ?? "")
    );
    expect(next).toBeDefined();
    await act(async () => next!.click());
    // Non-vacuity: the person really is on page 2.
    expect(host.textContent).toContain("Board 051");
    expect(host.textContent).not.toContain("Board 001");

    await draw("Board");
    expect(host.textContent).toContain("Board 001");
    expect(host.textContent).toContain("Board 050");
    expect(host.textContent).not.toContain("Board 051");
  });
});
