/**
 * A scope's Home (wave eb60e1fd lane H; decision 544dfb81): a bound cell
 * draws it, anchored to the space or the project; a bound view opens as it;
 * nothing bound shows the INVITATION (title, one sentence, ONE filled act
 * "Choose a Home"; never the space map by itself); a failed read is a
 * failure, never the invitation. The act opens the PICKER (list + live
 * preview + one filled act), whose choices write through the door that
 * already stores a Home: a space's start page (`workspaces.setPrimarySurface`),
 * a project's Home row (`profiles.setProfileRendererOverride`), a project's
 * new whiteboard (`surfaces.create`).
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
  // An open dialog draws inline (with its close button); a closed one nothing.
  const Modal = (props: {
    isOpen?: boolean;
    children?: ReactNode;
    closeButton?: ReactNode;
  }) =>
    props.isOpen ? (
      <div role="dialog">
        {props.closeButton}
        {props.children}
      </div>
    ) : null;
  const Box = (props: { children?: ReactNode }) => <div>{props.children}</div>;
  const Input = (props: { "aria-label"?: string }) => (
    <input type="search" aria-label={props["aria-label"]} />
  );
  return {
    ...real,
    Button,
    Modal,
    ModalContent: Box,
    ModalHeader: Box,
    ModalBody: Box,
    ModalFooter: Box,
    Input,
    addToast: (t: unknown) => h.toasts.push(t),
  };
});

import {
  ScopeHome,
  HomePicker,
  useHomeControl,
  type HomeScope,
} from "./scope-home";
import { SCOPE_HOME_CATALOGS, en } from "./copy";
import {
  AI_KEY,
  declaredStartPage,
  homeState,
  homeViewChoices,
  isDrawableHomeCell,
  homeWrite,
  MAP_KEY,
  preselectedCandidate,
  projectLandingTab,
  projectWhiteboardHome,
  viewKey,
  visibleHomeViews,
  WHITEBOARD_KEY,
} from "./model";

const html = (el: ReactElement) => renderToStaticMarkup(el);
/** A press runs its write in several awaits: let them all settle. */
const flush = () => new Promise((r) => setTimeout(r, 0));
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

/** The page: the Home and its picker over ONE control (as the pages wire it). */
function Page(props: {
  scope: HomeScope;
  open?: boolean;
  canPickView?: boolean;
  settings?: unknown;
  initialKey?: string | null;
}) {
  const live = useHomeControl(props.scope);
  const control = { ...live, picking: props.open ?? false };
  return (
    <>
      <ScopeHome scope={props.scope} control={control} />
      <HomePicker
        scope={props.scope}
        control={control}
        canPickView={props.canPickView}
        workspaceSettings={props.settings}
        initialKey={props.initialKey}
      />
    </>
  );
}
const count = (out: string, re: RegExp) => (out.match(re) ?? []).length;
const controls = (out: string) => count(out, /<button|<a href|<input/g);
const filled = (out: string) => count(out, /data-color="primary"/g);
const DECLARED = (viewId: string) => ({
  layout: { primarySurface: { kind: "view", viewId } },
});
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
    html(<Page scope={space} />);
    expect(h.cellAsked).toEqual([{ typeKey: MAP }]);
  });

  it("an attached view opens as the Home (its own resolution, else its door)", () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    const out = html(<Page scope={space} />);
    expect(out).toContain(`/open/view/${HOME_VIEW}`);
    expect(out).not.toContain(`>${en["home.invite.choose"]}</button>`);
  });

  it("a home binding left in renderer_bindings is no Home: the invitation (lane H3)", () => {
    h.effective = page({ kind: "cell", cellKey: MAP, props: {} }, "workspace");
    const out = html(<Page scope={space} />);
    expect(out).toContain("Give this space a Home");
    expect(h.cellAsked).toEqual([]);
  });
});

describe("nothing bound: the invitation, never a default", () => {
  it("a space: title, one sentence, ONE filled act (1 control, 1 filled)", () => {
    const out = html(<Page scope={space} />);
    expect(out).toContain("Give this space a Home");
    expect(out).toContain(en["home.invite.choose"]);
    // Nothing of the old blocks: no pick, no map act, no AI copy.
    expect(out).not.toContain(en["home.pick.set"]);
    expect(out).not.toContain(en["home.pick.ai.copy"]);
    expect(controls(out)).toBe(1);
    expect(filled(out)).toBe(1);
    // The map is a choice, not drawn: no cell was read.
    expect(h.cellAsked).toEqual([]);
  });

  it("a project: the same, 1 control and 1 filled", () => {
    const out = html(<Page scope={project} />);
    expect(out).toContain("Give this project a Home");
    expect(out).toContain(en["home.invite.choose"]);
    expect(controls(out)).toBe(1);
    expect(filled(out)).toBe(1);
    expect(h.created).toEqual([]);
  });

  it("a failed binding read is a failure, never the invitation", () => {
    h.effective = { isLoading: false, error: new Error("boom"), data: null };
    const out = html(<Page scope={space} />);
    expect(out).not.toContain("Give this space a Home");
  });

  it("a failed Home read says so in plain words, with Retry", () => {
    h.effective = { isLoading: false, error: new Error("boom"), data: null };
    const out = html(<Page scope={project} />);
    expect(out).toContain("The Home couldn’t be read.");
    expect(out).not.toMatch(/Couldn.t draw|renderer/i);
    expect(out).not.toContain(en["home.invite.choose"]);
  });

  it("a reader who cannot write into the project's space is told how, with no act", () => {
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    const out = html(<Page scope={project} canPickView={false} />);
    expect(out).toContain("Give this project a Home");
    expect(out).toContain(
      "Someone who can edit this project’s space can give it a Home."
    );
    expect(out).not.toContain("<button");
  });

  it("a space list that failed is not read as read-only: the act stays", () => {
    h.spaces = { isLoading: false, error: new Error("down"), data: undefined };
    const out = html(<Page scope={project} />);
    expect(out).toContain(en["home.invite.choose"]);
  });

  it("sent for review: 'Waiting for review', no act left to press (no twin request)", () => {
    h.writeState = { kind: "proposed" };
    const out = html(<Page scope={project} />);
    expect(out).toContain(en["home.waiting.title"]);
    expect(out).not.toContain(en["home.invite.choose"]);
    expect(out).not.toContain("<button");
  });
});

describe("the picker (lane H3 prototype)", () => {
  it("closed, it draws nothing and asks for no list", () => {
    const out = html(<Page scope={space} />);
    expect(out).not.toContain('role="dialog"');
  });

  it("a space with no declared default: the list, the hint, NO filled act (6 controls, 0 filled)", () => {
    const out = html(<Page scope={space} open />);
    expect(out).toContain(en["home.pick.title"].replace("{name}", "Brand"));
    expect(out).toContain(en["home.pick.hint"]);
    expect(out).toContain("In this space");
    expect(out).toContain("Cockpit");
    expect(out).toContain("Leads");
    expect(out).toContain("The space map");
    expect(out).toContain(en["home.pick.ai.name"]);
    // A space has no whiteboard row.
    expect(out).not.toContain(en["home.pick.whiteboard.name"]);
    expect(out).not.toContain('aria-selected="true"');
    // Close, 2 views, the map, the AI row, Cancel (+ the invitation's act
    // under the dialog).
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(controls(dialog)).toBe(6);
    expect(filled(dialog)).toBe(0);
    expect(controls(out)).toBeLessThanOrEqual(15);
  });

  it("a declared start page that is a listed view is pre-selected, marked Suggested, ONE filled act", () => {
    const out = html(
      <Page scope={space} open settings={DECLARED(HOME_VIEW)} />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain('aria-selected="true"');
    expect(dialog).toContain(en["home.pick.suggested"]);
    expect(dialog).toContain(`>${en["home.pick.set"]}</button>`);
    // Close, 4 rows, "← All choices" (phone only), Cancel, Set as Home = 8,
    // plus whatever the live preview's renderer draws inside its frame.
    expect(controls(dialog)).toBeGreaterThanOrEqual(8);
    expect(controls(dialog)).toBeLessThanOrEqual(15);
    expect(filled(dialog)).toBe(1);
  });

  it("a declared view that is not listed pre-selects nothing", () => {
    const out = html(<Page scope={space} open settings={DECLARED("gone")} />);
    expect(out).toContain(en["home.pick.hint"]);
    expect(out).not.toContain(en["home.pick.suggested"]);
  });

  it("the map row is only offered when the bundle carries it", () => {
    h.status = ok({ bundle: null, defaults: {}, installed: [] });
    const out = html(<Page scope={space} open />);
    expect(out).not.toContain("The space map");
  });

  it("Ask an AI: the request is the preview, Copy the request the one filled act", () => {
    const out = html(<Page scope={space} open initialKey={AI_KEY} />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain("Make a Home for the space “Brand”");
    expect(dialog).toContain(`>${en["home.pick.ai.copy"]}</button>`);
    expect(filled(dialog)).toBe(1);
    expect(dialog).toContain(en["home.pick.why.ai"]);
  });

  it("more than four views: four rows and 'Show all n views'; a search past six", () => {
    h.views = ok({
      items: Array.from({ length: 8 }, (_, i) => ({
        id: `v${i}`,
        name: `View ${i}`,
        type: "table",
      })),
    });
    const out = html(<Page scope={space} open />);
    expect(out).toContain("Show all 8 views");
    expect(out).not.toContain("View 4");
    expect(out).toContain('type="search"');
  });

  it("a project lists its own views under 'Made for this project', and no search", () => {
    const out = html(<Page scope={project} open />);
    expect(out).toContain("Made for this project");
    expect(out).not.toContain('type="search"');
  });

  it("a failed view list says so with Try again, never 'no views'", () => {
    h.views = { isLoading: false, error: new Error("down"), data: undefined };
    const out = html(<Page scope={space} open />);
    expect(out).toContain(en["home.pick.views.failed"]);
    expect(out).toContain(en["home.pick.views.retry"]);
    expect(out).not.toContain("has no page or bento yet");
  });

  it("a member's page (canPickView false) draws no view group and reads none", () => {
    const out = html(<Page scope={project} open canPickView={false} />);
    expect(out).not.toContain("Made for this project");
    expect(out).toContain(en["home.pick.ai.name"]);
  });

  it("a read-only reader who opens it is told how, with no choices", () => {
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    const out = html(<Page scope={project} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain("Someone who can edit this project’s space");
    expect(dialog).not.toContain('role="option"');
    expect(filled(dialog)).toBe(0);
  });
});

describe("a project starts on a whiteboard (lane G2, founder 7 Dec 2026)", () => {
  it("its picker pre-selects New whiteboard (Suggested) with ONE filled act: Start the whiteboard", () => {
    const out = html(<Page scope={project} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain(en["home.pick.whiteboard.name"]);
    expect(dialog).toContain(en["home.pick.suggested"]);
    expect(dialog).toContain(`>${en["home.pick.whiteboard.start"]}</button>`);
    expect(dialog).toContain(en["home.pick.whiteboard.body"]);
    // Close, 2 views, whiteboard, map, AI, back (phone), Cancel, the act.
    expect(controls(dialog)).toBe(9);
    expect(filled(dialog)).toBe(1);
    // Nothing is created by itself.
    expect(h.created).toEqual([]);
  });

  it("a space has no whiteboard row", () => {
    const out = html(<Page scope={space} open />);
    expect(out).not.toContain(en["home.pick.whiteboard.start"]);
  });

  it("Change Home on a project that has a Home offers no second whiteboard, and names the current Home", () => {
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
    const out = html(<Page scope={project} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).not.toContain(en["home.pick.whiteboard.start"]);
    expect(dialog).toContain("Current Home: Launch");
    expect(dialog).toContain(en["home.pick.hint"]);
  });

  it("the press makes the whiteboard FOR the project in its detail slot, then re-reads the Home", async () => {
    html(<Page scope={project} open />);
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

  it("sent for review is a success the receipt says, nothing re-read, the state kept", async () => {
    h.createAnswer = { status: "proposed", proposalId: "p-1" };
    html(<Page scope={project} open />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.toasts).toEqual([
      { title: en["home.proposed"], color: "default" },
    ]);
    expect(h.invalidated).toEqual([]);
    expect(h.writeStates).toContainEqual({ kind: "proposed" });
  });

  it("a failed write is a plain sentence in the picker, the detail only behind Copy details; the choices stay", async () => {
    h.createThrows = new Error("TRPCClientError: workspace 22222222 denied");
    html(<Page scope={project} open />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.toasts).toEqual([]);
    const failed = h.writeStates.at(-1) as { kind: string; detail: string };
    expect(failed.kind).toBe("failed");
    h.writeState = failed;
    const out = html(<Page scope={project} open />);
    expect(out).toContain(en["home.failed"]);
    expect(out).toContain("Copy details");
    expect(out).not.toContain("TRPCClientError");
    expect(out).toContain(en["home.pick.whiteboard.start"]);
  });

  it("the write is the pure input (a blank name is never refused)", () => {
    expect(projectWhiteboardHome({ id: PROJECT, name: "  " }).title).toBe(
      "Whiteboard"
    );
  });
});

describe("the picker writes through the door that stores a Home", () => {
  it("a space: the map becomes its start page (workspaces.setPrimarySurface)", async () => {
    html(<Page scope={space} open initialKey={MAP_KEY} />);
    await h.presses.get(en["home.pick.set"])!();
    await flush();
    expect(h.startPage).toEqual([
      { workspaceId: SPACE, primarySurface: { kind: "cell", cellKey: MAP } },
    ]);
    expect(h.binding).toEqual([]);
    expect(h.toasts).toEqual([{ title: en["home.set"], color: "default" }]);
  });

  it("a space: a view, by id and title", async () => {
    html(<Page scope={space} open initialKey={viewKey(HOME_VIEW)} />);
    await h.presses.get(en["home.pick.set"])!();
    await flush();
    expect(h.startPage).toEqual([
      {
        workspaceId: SPACE,
        primarySurface: { kind: "view", viewId: HOME_VIEW, title: "Cockpit" },
      },
    ]);
  });

  it("a project: its Home row (profiles.setProfileRendererOverride), sent in a space", async () => {
    html(<Page scope={project} open initialKey={MAP_KEY} />);
    await h.presses.get(en["home.pick.set"])!();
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

describe("pre-selection is only a DECLARED default (pure)", () => {
  const base = {
    of: "workspace" as const,
    unbound: true,
    declared: null,
    viewIds: ["a", "b"],
    mapCellKey: MAP,
  };
  it("a project with no Home starts on the whiteboard; with a Home, nothing", () => {
    expect(preselectedCandidate({ ...base, of: "project" })).toBe(
      WHITEBOARD_KEY
    );
    expect(
      preselectedCandidate({ ...base, of: "project", unbound: false })
    ).toBeNull();
  });
  it("a space with no declared start page: nothing", () => {
    expect(preselectedCandidate(base)).toBeNull();
  });
  it("a declared view in the list, or the map cell, is pre-selected", () => {
    expect(
      preselectedCandidate({
        ...base,
        declared: { kind: "view", viewId: "b" },
      })
    ).toBe(viewKey("b"));
    expect(
      preselectedCandidate({
        ...base,
        declared: { kind: "cell", cellKey: MAP },
      })
    ).toBe(MAP_KEY);
  });
  it("a declared surface that is not a listed, drawable candidate: nothing", () => {
    expect(
      preselectedCandidate({
        ...base,
        declared: { kind: "view", viewId: "zzz" },
      })
    ).toBeNull();
    expect(
      preselectedCandidate({
        ...base,
        declared: { kind: "cell", cellKey: "cell:other" },
      })
    ).toBeNull();
    expect(
      preselectedCandidate({
        ...base,
        mapCellKey: null,
        declared: { kind: "cell", cellKey: MAP },
      })
    ).toBeNull();
  });
  it("a space that already has a Home keeps its choice: nothing is suggested", () => {
    expect(
      preselectedCandidate({
        ...base,
        unbound: false,
        declared: { kind: "view", viewId: "a" },
      })
    ).toBeNull();
  });
  it("reads the declaration off the space's settings", () => {
    expect(declaredStartPage(DECLARED("a"))).toEqual({
      kind: "view",
      viewId: "a",
    });
    expect(
      declaredStartPage({
        layout: { primarySurface: { kind: "cell", cellKey: MAP } },
      })
    ).toEqual({ kind: "cell", cellKey: MAP });
    expect(
      declaredStartPage({
        layout: { primarySurface: { kind: "url", url: "https://x" } },
      })
    ).toBeNull();
    expect(declaredStartPage(undefined)).toBeNull();
  });
  it("caps the view rows at four, expands, and filters by name", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      name: `View ${i}`,
      type: "table",
    }));
    expect(visibleHomeViews(rows, { query: "", expanded: false })).toEqual({
      rows: rows.slice(0, 4),
      hidden: 2,
    });
    expect(
      visibleHomeViews(rows, { query: "", expanded: true }).rows
    ).toHaveLength(6);
    expect(
      visibleHomeViews(rows, { query: "view 5", expanded: false })
    ).toEqual({ rows: [rows[5]], hidden: 0 });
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

  it("explains it, with ONE filled act: Choose another Home (1 control, 1 filled); never a dead block", () => {
    h.effective = undrawable();
    const out = html(<Page scope={space} />);
    expect(out).toContain("This space’s Home can’t be shown here");
    expect(out).toContain(en["home.undrawable.choose"]);
    expect(filled(out)).toBe(1);
    expect(controls(out)).toBe(1);
    expect(h.cellAsked).toEqual([]);
    // The invitation's act is not drawn (its sentence also says "Choose a
    // Home that works here": the button is what must be absent).
    expect(out).not.toContain(`>${en["home.invite.choose"]}</button>`);
  });

  it("its picker names the current Home as a non-selectable line", () => {
    h.effective = undrawable();
    const out = html(<Page scope={space} open />);
    expect(out).toContain("Current Home: a screen this pod can’t show");
  });
});

describe("Home set and read failed are unchanged", () => {
  it("a Home that is set draws, with no invitation", () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    const out = html(<Page scope={space} />);
    expect(out).toContain(`/open/view/${HOME_VIEW}`);
    expect(out).not.toContain(en["home.invite.choose"]);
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

describe("which tab a project's page opens on", () => {
  it("a map link (?layer=) opens the map; any other the Home", () => {
    expect(projectLandingTab("data")).toBe("map");
    expect(projectLandingTab(null)).toBe("home");
  });
});
