// @vitest-environment jsdom
/**
 * The project filter on a space's Home (`ScopeHome`, `projectFilter`):
 *
 *   - a cell Home carries the filter in its frame identity, and is keyed on it
 *     (another project is another frame);
 *   - no filter, no key in the identity;
 *   - a held filter (the project list is still loading) draws the skeleton, not
 *     the unfiltered cell;
 *   - a refused read (the pod's 400 FRAME_PROJECT_FILTER_UNSUPPORTED) says
 *     "this view can't be narrowed to a project" with "Show all", never a
 *     blank, and "Show all" is the page's clear.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SPACE = "22222222-2222-4222-8222-222222222222";
const MAP = "cell:synap-renderers:space-map";

const h = vi.hoisted(() => ({
  cells: [] as { identity: Record<string, unknown> }[],
  mounts: 0,
}));

const ok = (data: unknown) => ({
  isLoading: false,
  isError: false,
  error: null,
  data,
  refetch: () => {},
});

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    renderers: {
      status: {
        useQuery: () =>
          ok({
            bundle: {
              slug: "synap-renderers",
              version: "1.0.0",
              setSha256: "abc",
              reactVersion: "19",
            },
            defaults: {},
            installed: [
              {
                key: MAP,
                runtime: "frame",
                contentKind: "widget",
                viewTypes: [],
              },
            ],
          }),
      },
    },
    // The map is listed pod-wide: its own row is never needed.
    widgetDefinitions: { get: { useQuery: () => ok(undefined) } },
    profiles: {
      getEffectiveRenderers: {
        useQuery: () =>
          ok({
            "entity-detail": { kind: "cell", cellKey: "entity-detail" },
            sources: { "entity-detail": "default" },
            attached: {
              "entity-detail": {
                surface: { type: "cell_instance", id: "ci-map" },
                body: "cell",
                cellKey: MAP,
                props: {},
              },
              "entity-card": null,
            },
          }),
      },
    },
  },
}));

vi.mock("../object/content/rendered-object", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../object/content/rendered-object")>();
  return {
    ...real,
    CellByKey: (props: { identity: Record<string, unknown> }) => {
      useEffect(() => {
        h.mounts += 1;
      }, []);
      h.cells.push({ identity: props.identity });
      return <div data-testid="cell" />;
    },
  };
});

import { ScopeHome, type HomeControl, type HomeScope } from "./scope-home";
import { en } from "./copy";

const scope: HomeScope = {
  of: "workspace",
  id: SPACE,
  name: "Brand",
  workspaceId: SPACE,
};

// A cell Home never reads the picker control (only the invitation does).
const control = {} as HomeControl;

let root: Root | null = null;
let box: HTMLElement | null = null;
const mount = (node: ReactNode) => {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root!.render(node));
  return box;
};
afterEach(() => {
  act(() => root?.unmount());
  box?.remove();
  root = null;
  h.cells = [];
  h.mounts = 0;
});

describe("ScopeHome with a project filter", () => {
  it("a cell Home carries the filter in its frame identity", () => {
    const out = mount(
      <ScopeHome scope={scope} control={control} projectFilter="p-1" />
    );
    expect(out.querySelector("[data-testid=cell]")).not.toBeNull();
    expect(h.cells.at(-1)?.identity).toMatchObject({
      anchor: { kind: "workspace", id: SPACE },
      projectFilter: "p-1",
    });
  });

  it("no filter, no projectFilter key (the whole-space read)", () => {
    mount(<ScopeHome scope={scope} control={control} projectFilter={null} />);
    expect(h.cells.at(-1)?.identity).not.toHaveProperty("projectFilter");
    expect(h.cells.at(-1)?.identity).not.toHaveProperty(
      "onProjectFilterRefused"
    );
  });

  it("a held filter draws no cell (never the unfiltered Home for a moment)", () => {
    const out = mount(
      <ScopeHome
        scope={scope}
        control={control}
        projectFilter={null}
        holdForFilter
      />
    );
    expect(out.querySelector("[data-testid=cell]")).toBeNull();
    expect(h.cells).toEqual([]);
  });

  it("a refused read says so with Show all, never a blank; Show all clears", () => {
    const showAll = vi.fn();
    const out = mount(
      <ScopeHome
        scope={scope}
        control={control}
        projectFilter="p-1"
        onShowAll={showAll}
      />
    );
    const refuse = h.cells.at(-1)!.identity
      .onProjectFilterRefused as () => void;
    act(() => refuse());
    expect(out.querySelector("[data-testid=cell]")).toBeNull();
    expect(out.textContent).toContain(en["home.filter.refused.title"]);
    const button = [...out.querySelectorAll("button")].find(
      (b) => b.textContent === en["home.filter.showAll"]
    );
    expect(button).toBeDefined();
    act(() =>
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(showAll).toHaveBeenCalledTimes(1);
  });

  it("another project is another frame (the cell is keyed on the filter)", () => {
    mount(<ScopeHome scope={scope} control={control} projectFilter="p-1" />);
    expect(h.mounts).toBe(1);
    act(() =>
      root!.render(
        <ScopeHome scope={scope} control={control} projectFilter="p-1" />
      )
    );
    expect(h.mounts).toBe(1);
    act(() =>
      root!.render(
        <ScopeHome scope={scope} control={control} projectFilter="p-2" />
      )
    );
    expect(h.mounts).toBe(2);
  });

  it("another project is a new try: the refusal of one is not the next's", () => {
    const out = mount(
      <ScopeHome scope={scope} control={control} projectFilter="p-1" />
    );
    act(() =>
      (h.cells.at(-1)!.identity.onProjectFilterRefused as () => void)()
    );
    expect(out.textContent).toContain(en["home.filter.refused.title"]);
    act(() =>
      root!.render(
        <ScopeHome scope={scope} control={control} projectFilter="p-2" />
      )
    );
    expect(out.querySelector("[data-testid=cell]")).not.toBeNull();
    expect(out.textContent).not.toContain(en["home.filter.refused.title"]);
  });
});
