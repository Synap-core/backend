/**
 * The Display page's gallery / list choice (decision 284356a7): gallery by
 * default, ONE choice for every tab, kept in the PERSON's preferences
 * (`preferences.getViewModes` / `updateViewMode`, context `display`): the
 * switch draws what the pod kept, and choosing writes it there. The pod side
 * (the door accepts and keeps `display`) is `preferences.review.pglite.test.ts`.
 * Also: every place's toolbar ends with the same switches, the part switch
 * only on a tab with parts, the layout switch only on a place with a list.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  modes: undefined as unknown,
  pathname: "/display/views",
  mutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      preferences: {
        getViewModes: { setData: vi.fn(), invalidate: vi.fn() },
      },
    }),
    preferences: {
      getViewModes: { useQuery: () => ({ data: h.modes }) },
      updateViewMode: { useMutation: () => ({ mutate: h.mutate }) },
    },
  },
}));

import { en } from "./copy";
import {
  DEFAULT_DISPLAY_LAYOUT,
  displayLayoutOf,
  viewModeFor,
} from "./display-layout";
import { DisplayToolbarEnd } from "./display-toolbar";
import { useDisplayLayout } from "./use-display-layout";

beforeEach(() => {
  h.modes = undefined;
  h.pathname = "/display/views";
  h.mutate.mockReset();
});

describe("the Display layout, read from the person's view modes", () => {
  it("is the gallery until the person chose", () => {
    expect(DEFAULT_DISPLAY_LAYOUT).toBe("gallery");
    expect(displayLayoutOf(undefined)).toBe("gallery");
    expect(displayLayoutOf({ entities: "list" })).toBe("gallery");
    expect(displayLayoutOf({ display: "nonsense" })).toBe("gallery");
  });

  it("is what the pod kept under `display`", () => {
    expect(displayLayoutOf({ display: "list" })).toBe("list");
    expect(displayLayoutOf({ display: "table" })).toBe("list");
    expect(displayLayoutOf({ display: "grid" })).toBe("gallery");
    expect(viewModeFor("gallery")).toBe("grid");
    expect(viewModeFor("list")).toBe("list");
  });
});

function pressed(markup: string, label: string): boolean {
  const button = markup.match(
    new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`)
  )?.[0];
  expect(button, label).toBeTruthy();
  return /aria-pressed="true"/.test(button!);
}

describe("the one gallery / list switch", () => {
  it("draws the person's saved choice", () => {
    h.modes = { display: "list" };
    const out = renderToStaticMarkup(<DisplayToolbarEnd />);
    expect(pressed(out, en["layout.list"])).toBe(true);
    expect(pressed(out, en["layout.gallery"])).toBe(false);

    h.modes = {};
    const fresh = renderToStaticMarkup(<DisplayToolbarEnd />);
    expect(pressed(fresh, en["layout.gallery"])).toBe(true);
  });

  it("keeps a new choice in the person's preferences, under `display`", () => {
    let api: ReturnType<typeof useDisplayLayout> | null = null;
    function Probe() {
      api = useDisplayLayout();
      return null;
    }
    renderToStaticMarkup(<Probe />);
    api!.setLayout("list");
    expect(h.mutate).toHaveBeenCalledWith({ context: "display", mode: "list" });
    api!.setLayout("gallery");
    expect(h.mutate).toHaveBeenLastCalledWith({
      context: "display",
      mode: "grid",
    });
  });
});

describe("a place's toolbar end", () => {
  it("has the part switch on a tab with parts, the current part marked", () => {
    h.pathname = "/display/looks/surfaces";
    const out = renderToStaticMarkup(<DisplayToolbarEnd />);
    expect(out).toContain('href="/display/looks/kinds"');
    expect(out).toContain('href="/display/looks/surfaces"');
    expect(out).toContain(en["part.kinds"]);
    const current = out.match(/<a[^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(current).toHaveLength(1);
    expect(current[0]).toContain('href="/display/looks/surfaces"');
    expect(out).toContain(`aria-label="${en["layout.gallery"]}"`);
  });

  it("has no part switch on a tab of one place", () => {
    h.pathname = "/display/pages";
    const out = renderToStaticMarkup(<DisplayToolbarEnd />);
    expect(out).not.toContain("aria-current");
    expect(out).toContain(`aria-label="${en["layout.gallery"]}"`);
  });

  it("has no layout switch on a place with no list (Renderers)", () => {
    h.pathname = "/display/blocks/renderers";
    const out = renderToStaticMarkup(<DisplayToolbarEnd />);
    expect(out).toContain('href="/display/blocks/cells"');
    expect(out).not.toContain(`aria-label="${en["layout.gallery"]}"`);
  });
});
