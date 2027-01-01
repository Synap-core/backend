/**
 * The header's renderer switch, driven through the real switch, pick store,
 * resolution and `RenderedObject` against a fake tRPC (HeroUI's Button and
 * DropdownMenu capture their handlers so a test can press them):
 *   - picking a renderer redraws the object with it, and writes NOTHING
 *   - the mark "Not your default" shows with Save and Reset; Reset clears
 *   - Save calls exactly the one door of its subject
 *   - Basic is never savable (Save absent)
 *   - a failed draw offers the basic look, which is the same pick as Basic
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";

type Read = { isLoading?: boolean; error?: unknown; data?: unknown };
const { reads, query, presses, actions, writes, toasts } = vi.hoisted(() => {
  const reads: {
    status: Read;
    effective: Read;
    cell: Read;
    asked: string[];
  } = { status: {}, effective: {}, cell: { isLoading: true }, asked: [] };
  const query = (pick: () => Read, name?: string) => ({
    useQuery: (input: unknown) => {
      if (name) reads.asked.push(`${name}:${JSON.stringify(input)}`);
      return {
        isLoading: false,
        error: null,
        data: undefined,
        refetch: () => {},
        ...pick(),
      };
    },
  });
  const presses = new Map<string, () => void>();
  const actions: { onAction?: (key: string) => void } = {};
  const writes = {
    kind: [] as unknown[][],
    view: [] as unknown[][],
    answer: { status: "applied", proposalId: null } as {
      status: string;
      proposalId: string | null;
    },
  };
  const toasts: string[] = [];
  return { reads, query, presses, actions, writes, toasts };
});

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        profiles: {
          setProfileRendererOverride: {
            mutate: async (...args: unknown[]) => {
              writes.kind.push(args);
              return writes.answer;
            },
          },
        },
        views: {
          update: {
            mutate: async (...args: unknown[]) => {
              writes.view.push(args);
              return { status: "updated" };
            },
          },
        },
      },
      profiles: {
        getEffectiveRenderers: {
          getData: () => reads.effective.data,
          invalidate: async () => {},
        },
      },
      views: { get: { invalidate: async () => {} } },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    renderers: {
      status: query(() => reads.status),
      hostModuleManifest: query(() => ({ isLoading: true })),
    },
    profiles: { getEffectiveRenderers: query(() => reads.effective) },
    widgetDefinitions: {
      get: query(() => reads.cell, "cell"),
      listMeta: query(() => ({
        data: [
          { typeKey: "cell:synap-renderers:board", name: "Board" },
          { typeKey: "cell:mine:sprint-board", name: "Sprint board" },
          { typeKey: "cell:mine:deal-page", name: "Deal page" },
        ],
      })),
    },
    workspaces: { list: query(() => ({ data: [{ id: "ws-1" }] })) },
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const key =
      (props["aria-label"] as string | undefined) ??
      (typeof props.children === "string" ? props.children : undefined);
    if (key && typeof props.onPress === "function") {
      presses.set(key, props.onPress as () => void);
    }
    return createElement(real.Button, props as never);
  };
  // The menu, drawn open and plain: its items are in the markup, and its
  // onAction is what a test calls to pick one.
  const Pass = ({ children }: { children?: unknown }) =>
    createElement("div", null, children as never);
  const DropdownMenu = (props: Record<string, unknown>) => {
    actions.onAction = props.onAction as (key: string) => void;
    return createElement("ul", { "data-menu": "" }, props.children as never);
  };
  const DropdownSection = (props: Record<string, unknown>) =>
    createElement("li", null, props.title as never, props.children as never);
  const DropdownItem = (props: Record<string, unknown>) =>
    createElement(
      "li",
      { "data-item": "" },
      props.startContent as never,
      props.children as never,
      props.description as never,
      props.endContent as never
    );
  return {
    ...real,
    Button,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu,
    DropdownSection,
    DropdownItem,
    addToast: (t: { title: string }) => {
      toasts.push(t.title);
      return "";
    },
  };
});

import { RenderedObject } from "./rendered-object";
import { RendererSwitch } from "./renderer-switch";
import { forgetPicks } from "./renderer-pick";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const flush = () => new Promise((r) => setTimeout(r, 0));

const BOARD = "cell:synap-renderers:board";
const SPRINT = "cell:mine:sprint-board";
const DEAL_PAGE = "cell:mine:deal-page";
const STATUS = {
  bundle: {
    slug: "synap-renderers",
    version: "1",
    setSha256: "s1",
    reactVersion: "19",
  },
  defaults: { views: { kanban: "board" } },
  installed: [
    {
      key: BOARD,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["kanban"],
    },
    {
      key: SPRINT,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["kanban"],
    },
    {
      key: DEAL_PAGE,
      runtime: "frame",
      contentKind: "entity-detail",
      viewTypes: [],
    },
  ],
};
const kanban: RendererSubject = {
  kind: "view",
  viewId: "v1",
  viewType: "kanban",
};
const deal: RendererSubject = {
  kind: "entity",
  slot: "entity-detail",
  entityId: "e1",
  profileSlug: "deal",
};
const SAVE = "Save as default";
const RESET = "Go back to the default look";
const BASIC_DOOR = "Show the basic look";

const sw = (subject: RendererSubject = kanban) =>
  html(
    <RendererSwitch
      subject={subject}
      workspaceId="ws-1"
      viewConfig={{ groupBy: "stage" }}
    />
  );
const body = (subject: RendererSubject = kanban) =>
  html(
    <RenderedObject
      subject={subject}
      workspaceId="ws-1"
      title="Deals"
      fallback={<p>OWN-CONTENT</p>}
    />
  );
const askedCells = () => reads.asked.filter((a) => a.startsWith("cell:"));

beforeEach(() => {
  setAmbientCatalogLocale("en");
  forgetPicks();
  reads.status = { data: STATUS };
  reads.effective = { data: { sources: { "entity-detail": "default" } } };
  reads.cell = { isLoading: true };
  reads.asked = [];
  presses.clear();
  actions.onAction = undefined;
  writes.kind = [];
  writes.view = [];
  writes.answer = { status: "applied", proposalId: null };
  toasts.length = 0;
});
afterEach(() => forgetPicks());

describe("the header's renderer switch", () => {
  it("names the renderer drawing the object, with no mark at the default", () => {
    const m = sw();
    expect(m).toContain("Drawn by Board");
    // The menu: only what can draw a board view, the default named, Basic.
    const menu = m.slice(m.indexOf("data-menu"));
    expect(menu).toContain("Board");
    expect(menu).toContain("Sprint board");
    expect(menu).toContain("Basic");
    expect(menu).toContain("Default");
    expect(menu).not.toContain("Deal page");
    expect(m).not.toContain("Not your default");
    expect(m).not.toContain(SAVE);
  });

  it("is absent when no renderer can draw the object", () => {
    reads.status = { data: { ...STATUS, installed: [] } };
    expect(sw()).toBe("");
  });

  it("picking a renderer redraws with it and writes nothing", () => {
    sw();
    actions.onAction?.(`cell:${SPRINT}`);
    reads.asked = [];
    body();
    expect(askedCells()).toEqual([
      `cell:${JSON.stringify({ typeKey: SPRINT })}`,
    ]);
    expect(writes.kind).toEqual([]);
    expect(writes.view).toEqual([]);
    const m = sw();
    expect(m).toContain("Drawn by Sprint board");
    expect(m).toContain("Not your default");
    expect(m).toContain(SAVE);
  });

  it("Reset goes back to the default", () => {
    sw();
    actions.onAction?.(`cell:${SPRINT}`);
    sw();
    presses.get(RESET)?.();
    expect(sw()).not.toContain("Not your default");
    reads.asked = [];
    body();
    expect(askedCells()).toEqual([
      `cell:${JSON.stringify({ typeKey: BOARD })}`,
    ]);
  });

  it("Save on a view calls only the view's own binding door", async () => {
    sw();
    actions.onAction?.(`cell:${SPRINT}`);
    sw();
    presses.get(SAVE)?.();
    await flush();
    expect(writes.view).toEqual([
      [
        {
          id: "v1",
          config: {
            groupBy: "stage",
            rendererRef: { kind: "cell", cellKey: SPRINT },
          },
        },
      ],
    ]);
    expect(writes.kind).toEqual([]);
  });

  it("Save on a record calls only its kind's governed door; proposed is success", async () => {
    writes.answer = { status: "proposed", proposalId: "p-1" };
    sw(deal);
    actions.onAction?.(`cell:${DEAL_PAGE}`);
    sw(deal);
    presses.get(SAVE)?.();
    await flush();
    expect(writes.kind).toEqual([
      [
        {
          profileSlug: "deal",
          contentKind: "entity-detail",
          ref: { kind: "cell", cellKey: DEAL_PAGE, props: {} },
          scope: "pod",
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(writes.view).toEqual([]);
    const m = sw(deal);
    expect(m).toContain("Sent for review");
    expect(m).not.toContain(SAVE);
  });

  it("Basic is marked with Reset, never with Save", () => {
    sw();
    actions.onAction?.("basic");
    const m = sw();
    expect(m).toContain("Not your default");
    expect(m).toContain("Reset");
    expect(m).not.toContain(SAVE);
    reads.asked = [];
    expect(body()).toContain("OWN-CONTENT");
    expect(askedCells()).toEqual([]);
  });
});

describe("the switch as an object header's ⋯ menu (page grammar §5)", () => {
  const menu = (subject: RendererSubject = kanban) =>
    html(
      <RendererSwitch subject={subject} workspaceId="ws-1" placement="menu" />
    );

  it("is the ⋯ button: no named chip on the row, the choices inside", () => {
    const m = menu();
    expect(m).toContain('data-renderer-switch="menu"');
    // The button says what it is; the renderer's name is inside the menu.
    expect(m).toContain('aria-label="More"');
    expect(m).not.toContain("drawn by");
    // The choices live in the menu, not as a labelled header button.
    const row = m.slice(0, m.indexOf("data-menu"));
    expect(row).not.toContain(">Board<");
    expect(m.slice(m.indexOf("data-menu"))).toContain("Sprint board");
    expect(m).not.toContain("Not your default");
  });

  it("a pick that is not the default: its mark, Save and Reset are items of the menu", async () => {
    menu();
    actions.onAction?.("basic");
    const m = menu();
    expect(m).toContain('aria-label="More: not your default look"');
    const items = m.slice(m.indexOf("data-menu"));
    expect(items).toContain("Not your default");
    expect(items).toContain("Reset");
    // Basic is never savable.
    expect(items).not.toContain(SAVE);
    actions.onAction?.("menu:reset");
    expect(menu()).not.toContain("not your default");
  });

  it("is absent when no renderer can draw the object", () => {
    reads.status = { data: { ...STATUS, installed: [] } };
    expect(menu()).toBe("");
  });
});

describe("a failed draw offers the basic look", () => {
  it("when the renderers could not be read", () => {
    reads.status = {
      error: { message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } },
    };
    const m = body();
    expect(m).toContain(BASIC_DOOR);
    presses.get(BASIC_DOOR)?.();
    const after = body();
    expect(after).not.toContain(BASIC_DOOR);
    expect(after).toContain("OWN-CONTENT");
    // The switch shows the pick, with its Reset, even unread.
    expect(sw()).toContain("Not your default");
  });

  it("when the renderer's code could not be read", () => {
    reads.cell = {
      error: { message: "gone", data: { code: "INTERNAL_SERVER_ERROR" } },
    };
    const m = body();
    expect(m).toContain(BASIC_DOOR);
    presses.get(BASIC_DOOR)?.();
    reads.asked = [];
    expect(body()).toContain("OWN-CONTENT");
    expect(askedCells()).toEqual([]);
  });
});

describe("the switch behind another button (“Create its page”)", () => {
  const behind = () =>
    html(
      <RendererSwitch
        subject={kanban}
        workspaceId="ws-1"
        viewConfig={{ groupBy: "stage" }}
        placement="menu"
        button={<button data-create="">Create its page</button>}
      />
    );
  it("opens the same list, in place of the ⋯ button", () => {
    reads.status = { data: STATUS };
    const out = behind();
    expect(out).toContain("data-create");
    expect(out).not.toContain('data-renderer-switch="menu"');
    expect(out).toContain("Sprint board");
  });
  it("is absent when what draws it now is all there is to pick", () => {
    reads.status = {
      data: {
        ...STATUS,
        installed: STATUS.installed.filter((c) => c.key !== SPRINT),
      },
    };
    expect(behind()).toBe("");
  });
});
