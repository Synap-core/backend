/**
 * A scope's Home (wave eb60e1fd lane H; decision 544dfb81): a bound cell
 * draws it, anchored to the space or the project; a bound view opens as it;
 * nothing bound shows the INVITATION (never the space map by itself); a
 * failed read is a failure, never the invitation. Change Home's choices
 * write through the door that already stores a Home: a space's start page
 * (`workspaces.setPrimarySurface`), a project's Home row
 * (`profiles.setProfileRendererOverride`, profileSlug `project`).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { catalogProblems } from "@synap-core/types/i18n";

const SPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const HOME_VIEW = "55555555-5555-4555-8555-555555555555";
const BOARD = "66666666-6666-4666-8666-666666666666";
const MAP = "cell:synap-renderers:space-map";
const BUNDLE = {
  slug: "synap-renderers",
  version: "1.0.0",
  setSha256: "abc",
  reactVersion: "19",
};

type Read = { isLoading: boolean; error: unknown; data: unknown };
const ok = (data: unknown): Read => ({ isLoading: false, error: null, data });

const h = vi.hoisted(() => ({
  status: null as unknown as Read,
  effective: null as unknown as Read,
  views: null as unknown as Read,
  viewGet: null as unknown as Read,
  cellAsked: [] as unknown[],
  contextAsked: [] as unknown[],
  startPage: [] as unknown[],
  binding: [] as { input: unknown; opts: unknown }[],
  created: [] as unknown[],
  createAnswer: { status: "created" } as {
    status: string;
    proposalId?: string;
  },
  invalidated: [] as string[],
  spaces: null as unknown as Read,
  // The Home write's local state (`HomeWriteState`): a preset to draw, and
  // every state the component set (`useState` below).
  writeState: null as unknown,
  writeStates: [] as unknown[],
  createThrows: null as Error | null,
  presses: new Map<string, () => unknown>(),
  toasts: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => {
  const query = (get: () => Read) => ({
    useQuery: () => ({ ...get(), isError: !!get().error, refetch: () => {} }),
  });
  return {
    trpc: {
      useUtils: () => ({
        profiles: {
          getEffectiveRenderers: {
            invalidate: async () => {
              h.invalidated.push("profiles.getEffectiveRenderers");
            },
          },
        },
        surfaces: {
          forObject: {
            invalidate: async () => {
              h.invalidated.push("surfaces.forObject");
            },
          },
        },
        client: {
          profiles: {
            setProfileRendererOverride: {
              mutate: async (input: unknown, opts: unknown) => {
                h.binding.push({ input, opts });
                return { success: true, status: "applied" };
              },
            },
          },
        },
      }),
      renderers: { status: query(() => h.status) },
      profiles: { getEffectiveRenderers: query(() => h.effective) },
      views: {
        adminList: query(() => h.views),
        get: query(() => h.viewGet),
      },
      workspaces: {
        list: query(() => h.spaces),
        setPrimarySurface: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              h.startPage.push(input);
              return { status: "updated" };
            },
          }),
        },
      },
      widgetDefinitions: {
        get: {
          useQuery: (input: unknown) => {
            h.cellAsked.push(input);
            return { isLoading: true, error: null, data: undefined };
          },
        },
      },
      surfaces: {
        create: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              h.created.push(input);
              if (h.createThrows) throw h.createThrows;
              return h.createAnswer;
            },
          }),
        },
        context: {
          useQuery: (input: unknown) => {
            h.contextAsked.push(input);
            return { data: undefined, isError: false, refetch: () => {} };
          },
        },
      },
      documents: { get: query(() => ok(null)) },
    },
  };
});

/*
 * The Home write's state is local (`useState`, starting idle): a static
 * render cannot re-render after a press, so the test presets it and records
 * every state the component sets. Only that one `useState` is touched.
 */
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const isIdleWrite = (v: unknown) =>
    !!v && typeof v === "object" && (v as { kind?: unknown }).kind === "idle";
  return {
    ...real,
    useState: (init: unknown) => {
      if (!isIdleWrite(init)) return real.useState(init);
      return [
        h.writeState ?? init,
        (next: unknown) => h.writeStates.push(next),
      ];
    },
  };
});

/* Record each button's handler under its words; draw a plain button. */
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const text = (n: ReactNode): string =>
    typeof n === "string" ? n : Array.isArray(n) ? n.map(text).join("") : "";
  const Button = (props: {
    children?: ReactNode;
    onPress?: () => unknown;
    color?: string;
  }) => {
    if (props.onPress) h.presses.set(text(props.children), props.onPress);
    return (
      <button type="button" data-color={props.color ?? "default"}>
        {props.children}
      </button>
    );
  };
  return {
    ...real,
    Button,
    addToast: (t: unknown) => h.toasts.push(t),
  };
});

import { ScopeHome, HomeChoices, type HomeScope } from "./scope-home";
import { SCOPE_HOME_CATALOGS, en } from "./copy";
import {
  homeState,
  homeViewChoices,
  isDrawableHomeCell,
  homeWrite,
  projectLandingTab,
  projectWhiteboardHome,
} from "./model";

const html = (el: ReactElement) => renderToStaticMarkup(el);
/** A press runs its write in several awaits: let them all settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));
/** The whiteboard act as a button (its words also open the invitation's body). */
const WHITEBOARD_BUTTON = />Start with a whiteboard<\/button>/;
const space: HomeScope = {
  of: "workspace",
  id: SPACE,
  name: "Brand",
  workspaceId: SPACE,
};
const project: HomeScope = {
  of: "project",
  id: PROJECT,
  name: "Launch",
  workspaceId: SPACE,
};
const installed = [
  { key: MAP, runtime: "frame", contentKind: "widget", viewTypes: [] },
];
const page = (bound: unknown, source: string | null) =>
  ok({
    "entity-detail": bound,
    sources: { "entity-detail": source },
    attached: { "entity-detail": null, "entity-card": null },
  });

beforeEach(() => {
  h.status = ok({ bundle: BUNDLE, defaults: {}, installed });
  h.effective = page({ kind: "cell", cellKey: "entity-detail" }, "default");
  h.views = ok({
    items: [
      { id: "v-table", name: "Leads", type: "table" },
      { id: HOME_VIEW, name: "Cockpit", type: "bento" },
    ],
  });
  h.viewGet = ok({ view: { id: HOME_VIEW, name: "Cockpit", type: "bento" } });
  h.cellAsked = [];
  h.contextAsked = [];
  h.startPage = [];
  h.binding = [];
  h.created = [];
  h.createAnswer = { status: "created" };
  h.invalidated = [];
  h.spaces = ok([{ id: SPACE, name: "Brand", role: "editor" }]);
  h.writeState = null;
  h.writeStates = [];
  h.createThrows = null;
  h.presses = new Map();
  h.toasts = [];
});

/** An answer whose space or project carries `look` in its `detail` slot. */
const attachedHome = (look: unknown) =>
  ok({
    "entity-detail": { kind: "cell", cellKey: "entity-detail" },
    sources: { "entity-detail": "default" },
    attached: { "entity-detail": look, "entity-card": null },
  });

describe("the Home draws what is attached in its detail slot (the one store)", () => {
  it("an attached cell runs, opened on the space", () => {
    h.effective = attachedHome({
      surface: { type: "cell_instance", id: "ci-map" },
      body: "cell",
      cellKey: MAP,
      props: {},
    });
    html(<ScopeHome scope={space} />);
    expect(h.cellAsked).toEqual([{ typeKey: MAP }]);
  });

  it("an attached view opens as the Home (its own resolution, else its door)", () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    const out = html(<ScopeHome scope={space} />);
    expect(out).toContain(`/open/view/${HOME_VIEW}`);
    expect(out).not.toContain(en["home.pick.view.set"]);
  });

  it("a home binding left in renderer_bindings is no Home: the invitation (lane H3)", () => {
    h.effective = page({ kind: "cell", cellKey: MAP, props: {} }, "workspace");
    const out = html(<ScopeHome scope={space} />);
    expect(out).toContain("Give this space a Home");
    expect(h.cellAsked).toEqual([]);
  });
});

describe("nothing bound: the invitation, never a default", () => {
  it("invites to make a Home, offering a page or bento, the map and an AI", () => {
    const out = html(<ScopeHome scope={space} />);
    expect(out).toContain("Give this space a Home");
    expect(out).toContain(en["home.pick.view.set"]);
    expect(out).toContain(en["home.pick.map.use"]);
    expect(out).toContain(en["home.pick.ai.copy"]);
    // The map is a choice, not drawn: no cell was read.
    expect(h.cellAsked).toEqual([]);
  });

  it("counts its controls: at most 15, and ONE filled button", () => {
    const out = html(<ScopeHome scope={space} />);
    const buttons = out.match(/<button/g) ?? [];
    const filled = out.match(/data-color="primary"/g) ?? [];
    // Set as Home, Use the map, Copy the request (+ the picker's Select).
    expect(buttons.length).toBeLessThanOrEqual(15);
    expect(filled.length).toBe(1);
  });

  it("a failed binding read is a failure, never the invitation", () => {
    h.effective = { isLoading: false, error: new Error("boom"), data: null };
    const out = html(<ScopeHome scope={space} />);
    expect(out).not.toContain("Give this space a Home");
  });

  it("no space map in the bundle: that choice is left out", () => {
    h.status = ok({ bundle: null, defaults: {}, installed: [] });
    const out = html(<ScopeHome scope={space} />);
    expect(out).toContain("Give this space a Home");
    expect(out).not.toContain(en["home.pick.map.use"]);
  });
});

describe("Change Home writes through the door that stores a Home", () => {
  it("a space: the map becomes its start page (workspaces.setPrimarySurface)", async () => {
    html(<HomeChoices scope={space} />);
    await h.presses.get(en["home.pick.map.use"])!();
    await flush();
    expect(h.startPage).toEqual([
      { workspaceId: SPACE, primarySurface: { kind: "cell", cellKey: MAP } },
    ]);
    expect(h.binding).toEqual([]);
    expect(h.toasts).toEqual([{ title: en["home.set"], color: "default" }]);
  });

  it("a project: its Home row (profiles.setProfileRendererOverride), sent in a space", async () => {
    html(<HomeChoices scope={project} />);
    await h.presses.get(en["home.pick.map.use"])!();
    await flush();
    expect(h.startPage).toEqual([]);
    expect(h.binding).toEqual([
      {
        input: {
          profileSlug: "project",
          contentKind: "entity-detail",
          subjectId: PROJECT,
          scope: "pod",
          ref: { kind: "cell", cellKey: MAP, props: {} },
        },
        opts: { context: { workspaceId: SPACE } },
      },
    ]);
  });

  it("a page or a bento: the view, by id (pure)", () => {
    expect(
      homeWrite("workspace", SPACE, {
        kind: "view",
        viewId: HOME_VIEW,
        title: "Cockpit",
      })
    ).toEqual({
      door: "start-page",
      input: {
        workspaceId: SPACE,
        primarySurface: { kind: "view", viewId: HOME_VIEW, title: "Cockpit" },
      },
    });
  });
});

describe("the model", () => {
  it("lists bentos first, then the other views by name", () => {
    expect(
      homeViewChoices([
        { id: "a", name: "Zeta", type: "table" },
        { id: "b", name: "Alpha", type: "kanban" },
        { id: "c", name: "Cockpit", type: "bento" },
      ]).map((c) => c.id)
    ).toEqual(["c", "b", "a"]);
  });

  it("a bound cell this pod cannot run is said, not drawn", () => {
    expect(
      homeState({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { kind: "cell", cellKey: "cell:desktop:only" },
          via: "binding",
          readFailed: false,
        },
        status: { bundle: null, defaults: {}, installed: [] },
      })
    ).toEqual({ state: "undrawable" });
  });

  it("a bound HTML page cell (runtime direct) draws, as CellByKey runs it", () => {
    expect(
      homeState({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { kind: "cell", cellKey: "generated:space-cockpit" },
          via: "binding",
          readFailed: false,
        },
        status: {
          bundle: null,
          defaults: {},
          installed: [
            {
              key: "generated:space-cockpit",
              runtime: "direct",
              contentKind: "widget",
              viewTypes: [],
            },
          ],
        },
      })
    ).toEqual({ state: "cell", cellKey: "generated:space-cockpit" });
  });

  it("a space package's frame module made for the desktop app is said, not drawn (finding 5d0bc7be)", () => {
    const status = {
      bundle: BUNDLE,
      defaults: {},
      installed: [
        {
          key: "cell:builder-workspace:home",
          runtime: "frame" as const,
          contentKind: "widget",
          viewTypes: [],
        },
      ],
    };
    expect(isDrawableHomeCell(status, "cell:builder-workspace:home")).toBe(
      false
    );
    expect(
      homeState({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { kind: "cell", cellKey: "cell:builder-workspace:home" },
          via: "attached-surface",
          readFailed: false,
        },
        status,
      })
    ).toEqual({ state: "undrawable" });
  });

  it("draws what this host runs: the bundle's cell, a page cell, an HTML cell", () => {
    const status = {
      bundle: BUNDLE,
      defaults: {},
      installed: [
        {
          key: MAP,
          runtime: "frame" as const,
          contentKind: "widget",
          viewTypes: [],
        },
        {
          key: "cell:acme:cockpit",
          runtime: "frame" as const,
          contentKind: "entity-detail",
          viewTypes: [],
        },
        {
          key: "generated:space-cockpit",
          runtime: "direct" as const,
          contentKind: "widget",
          viewTypes: [],
        },
      ],
    };
    expect(isDrawableHomeCell(status, MAP)).toBe(true);
    expect(isDrawableHomeCell(status, "cell:acme:cockpit")).toBe(true);
    expect(isDrawableHomeCell(status, "generated:space-cockpit")).toBe(true);
    expect(isDrawableHomeCell(status, "cell:not:installed")).toBe(false);
  });

  it("speaks through its catalog, French included", () => {
    expect(catalogProblems(SCOPE_HOME_CATALOGS)).toEqual([]);
  });
});

describe("a project starts on a whiteboard (lane G2, founder 7 Dec 2026)", () => {
  it("its invitation leads with ONE filled act: Start with a whiteboard", () => {
    const out = html(<ScopeHome scope={project} />);
    expect(out).toContain(
      "Start with a whiteboard to think the project through"
    );
    expect(out).toContain(en["home.pick.whiteboard.start"]);
    const buttons = out.match(/<button/g) ?? [];
    const filled = out.match(/data-color="primary"/g) ?? [];
    // Start with a whiteboard (filled), Set as Home, Use the map, Copy the
    // request (+ the picker's Select): the budget holds.
    expect(buttons.length).toBeLessThanOrEqual(15);
    expect(filled).toHaveLength(1);
    expect(out.search(WHITEBOARD_BUTTON)).toBeGreaterThan(-1);
    expect(out.search(WHITEBOARD_BUTTON)).toBeLessThan(
      out.indexOf(en["home.pick.view.set"])
    );
    // Nothing is drawn or created by itself.
    expect(h.cellAsked).toEqual([]);
    expect(h.created).toEqual([]);
  });

  it("a space keeps its page or bento pick as the filled act, with no whiteboard", () => {
    const out = html(<ScopeHome scope={space} />);
    expect(out).not.toContain(en["home.pick.whiteboard.start"]);
  });

  it("Change Home does not offer a second whiteboard beside the Home", () => {
    const out = html(<HomeChoices scope={project} />);
    expect(out).not.toContain(en["home.pick.whiteboard.start"]);
  });

  it("a reader without the pod-admin view list is not offered the page or bento pick", () => {
    const out = html(<ScopeHome scope={project} canPickView={false} />);
    expect(out).toContain(en["home.pick.whiteboard.start"]);
    expect(out).not.toContain(en["home.pick.view.label"]);
    expect(out).not.toContain(en["home.pick.view.failed"]);
  });

  it("the press makes the whiteboard FOR the project in its detail slot, then re-reads the Home", async () => {
    html(<ScopeHome scope={project} />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.created).toEqual([
      {
        anchor: { kind: "project", id: PROJECT },
        body: "whiteboard",
        title: "Launch",
        slot: "detail",
      },
    ]);
    expect(h.binding).toEqual([]);
    expect(h.toasts).toEqual([{ title: en["home.set"], color: "default" }]);
    expect(h.invalidated.sort()).toEqual([
      "profiles.getEffectiveRenderers",
      "surfaces.forObject",
    ]);
  });

  it("sent for review is a success the receipt says, nothing re-read", async () => {
    h.createAnswer = { status: "proposed", proposalId: "p-1" };
    html(<ScopeHome scope={project} />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.toasts).toEqual([
      { title: en["home.proposed"], color: "default" },
    ]);
    expect(h.invalidated).toEqual([]);
  });

  it("a project whose whiteboard is attached in its detail slot opens on it", () => {
    h.effective = ok({
      "entity-detail": { kind: "cell", cellKey: "entity-detail" },
      sources: { "entity-detail": "default" },
      attached: {
        "entity-detail": {
          surface: { type: "view", id: BOARD },
          body: "whiteboard",
          title: "Launch",
        },
        "entity-card": null,
      },
    });
    h.viewGet = ok({ view: { id: BOARD, name: "Launch", type: "whiteboard" } });
    const out = html(<ScopeHome scope={project} />);
    expect(out).not.toContain(en["home.pick.whiteboard.start"]);
    expect(out).toContain(`/open/view/${BOARD}`);
  });

  it("a failed Home read says so in plain words, with Retry: never the invitation", () => {
    h.effective = { isLoading: false, error: new Error("boom"), data: null };
    const out = html(<ScopeHome scope={project} />);
    expect(out).toContain("The Home couldn’t be read.");
    expect(out).not.toMatch(/Couldn.t draw|renderer/i);
    expect(out).not.toContain(en["home.pick.whiteboard.start"]);
    expect(out).not.toContain("Give this project a Home");
  });

  it("a reader who cannot write into the project's space is told how, with no act", () => {
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    const out = html(<ScopeHome scope={project} canPickView={false} />);
    expect(out).toContain("Give this project a Home");
    expect(out).toContain(
      "Someone who can edit this project’s space can give it a Home."
    );
    expect(out).not.toContain("<button");
    expect(out).not.toMatch(WHITEBOARD_BUTTON);
  });

  it("a space list that failed is not read as read-only: the act stays", () => {
    h.spaces = { isLoading: false, error: new Error("down"), data: undefined };
    const out = html(<ScopeHome scope={project} canPickView={false} />);
    expect(out).toMatch(WHITEBOARD_BUTTON);
  });

  it("sent for review: the choices give way to Waiting for review (no twin request)", async () => {
    h.createAnswer = { status: "proposed", proposalId: "p-1" };
    html(<ScopeHome scope={project} />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.writeStates).toContainEqual({ kind: "proposed" });
    h.writeState = { kind: "proposed" };
    h.presses = new Map();
    const out = html(<ScopeHome scope={project} />);
    expect(out).toContain(en["home.waiting.title"]);
    expect(out).not.toMatch(WHITEBOARD_BUTTON);
    expect(h.presses.size).toBe(0);
  });

  it("a failed write is a plain sentence, the detail only behind Copy details", async () => {
    h.createThrows = new Error("TRPCClientError: workspace 22222222 denied");
    html(<ScopeHome scope={project} />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.toasts).toEqual([]);
    const failed = h.writeStates.at(-1) as { kind: string; detail: string };
    expect(failed.kind).toBe("failed");
    h.writeState = failed;
    const out = html(<ScopeHome scope={project} />);
    expect(out).toContain(en["home.failed"]);
    expect(out).toContain("Copy details");
    expect(out).not.toContain("TRPCClientError");
    // The choices stay, so the person can try again.
    expect(out).toMatch(WHITEBOARD_BUTTON);
  });

  it("the write is the pure input (a blank name is never refused)", () => {
    expect(projectWhiteboardHome({ id: PROJECT, name: "  " }).title).toBe(
      "Whiteboard"
    );
  });
});

describe("which tab a project's page opens on", () => {
  it("a map link (?layer=) opens the map; any other the Home", () => {
    expect(projectLandingTab("data")).toBe("map");
    expect(projectLandingTab(null)).toBe("home");
  });
});

describe("a Home pod admin cannot draw (lane H3, finding 5d0bc7be)", () => {
  const undrawable = () =>
    ok({
      "entity-detail": null,
      sources: { "entity-detail": null },
      attached: {
        "entity-detail": {
          surface: { type: "cell_instance", id: "ci-1" },
          body: "cell",
          cellKey: "cell:builder-workspace:home",
          props: {},
        },
        "entity-card": null,
      },
    });

  it("explains it, with ONE filled act: Choose another Home; never a dead block", () => {
    h.effective = undrawable();
    const out = html(<ScopeHome scope={space} onChooseHome={() => {}} />);
    expect(out).toContain("This space’s Home can’t be shown here");
    expect(out).toContain(en["home.undrawable.choose"]);
    expect(out.match(/data-color="primary"/g) ?? []).toHaveLength(1);
    expect(out.match(/<button/g) ?? []).toHaveLength(1);
    // Nothing runs in its place: no frame cell is asked for, and the
    // invitation (which would say nothing is set) is not drawn.
    expect(h.cellAsked).toEqual([]);
    expect(out).not.toContain(en["home.pick.view.set"]);
  });
});
