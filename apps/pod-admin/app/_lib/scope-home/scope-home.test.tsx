/**
 * A scope's Home (wave eb60e1fd lane H; decision 544dfb81): a bound cell
 * draws it, anchored to the space or the project; a bound view opens as it;
 * nothing bound shows the INVITATION (title, one sentence, ONE filled act
 * "Choose a Home"; never the space map by itself); a failed read is a
 * failure, never the invitation. The act opens the PICKER (list + live
 * preview + one filled act), whose every choice writes through the ONE
 * surface door in the `detail` slot: a view `surfaces.attach`, the map and a
 * new whiteboard `surfaces.create`, for a space and a project alike.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { catalogProblems } from "@synap-core/types/i18n";

/** A status read with no pack list of its own (`RenderersStatus.packs`). */
const NO_PACKS = {
  packs: [],
  choices: { default: null, types: {} },
} as const;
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
  viewsAsked: [] as unknown[],
  viewGet: null as unknown as Read,
  cellAsked: [] as unknown[],
  /** What `widgetDefinitions.get` answers (null: still loading). */
  cellRow: null as Read | null,
  contextAsked: [] as unknown[],
  attached: [] as unknown[],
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
  // The pages and documents the picker lists, per kind (`documents.list`),
  // and the props every Home document section was drawn with.
  docs: { html: [] as unknown[], markdown: [] as unknown[] },
  docsError: null as unknown,
  docsAsked: [] as unknown[],
  sections: [] as Record<string, unknown>[],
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
      }),
      renderers: {
        status: query(() => h.status),
        // A frame that is drawn asks for its host modules: still loading.
        hostModuleManifest: query(() => ({
          isLoading: true,
          error: null,
          data: undefined,
        })),
      },
      profiles: { getEffectiveRenderers: query(() => h.effective) },
      views: {
        adminList: {
          useQuery: (input: unknown) => {
            h.viewsAsked.push(input);
            return {
              ...h.views,
              isError: !!h.views.error,
              refetch: () => {},
            };
          },
        },
        get: query(() => h.viewGet),
      },
      workspaces: {
        list: query(() => h.spaces),
      },
      widgetDefinitions: {
        get: {
          useQuery: (input: unknown, opts?: { enabled?: boolean }) => {
            if (opts?.enabled === false)
              return { isLoading: false, error: null, data: undefined };
            h.cellAsked.push(input);
            return {
              ...(h.cellRow ?? {
                isLoading: true,
                error: null,
                data: undefined,
              }),
              refetch: () => {},
            };
          },
        },
      },
      surfaces: {
        attach: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              h.attached.push(input);
              return { status: "attached" };
            },
          }),
        },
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
      documents: {
        get: query(() => ok(null)),
        list: {
          // As the pod answers: narrowed to `workspaceId` when sent, the
          // most recent `limit` rows pod-wide when not.
          useQuery: (input: {
            type: "html" | "markdown";
            limit: number;
            workspaceId?: string;
          }) => {
            h.docsAsked.push(input);
            const rows = (
              h.docs[input.type] as Array<{ workspaceId?: string }>
            ).filter(
              (d) => !input.workspaceId || d.workspaceId === input.workspaceId
            );
            return {
              isLoading: false,
              isError: !!h.docsError,
              error: h.docsError,
              data: h.docsError
                ? undefined
                : { documents: rows.slice(0, input.limit) },
              refetch: () => {},
            };
          },
        },
      },
    },
  };
});

/* A Home document draws through the shared section: record how it is called. */
vi.mock("../object/content/content-block", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../object/content/content-block")>()),
  DocumentContentSection: (props: Record<string, unknown>) => {
    h.sections.push(props);
    return <div data-home-document />;
  },
}));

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
    isDisabled?: boolean;
  }) => {
    if (props.onPress) h.presses.set(text(props.children), props.onPress);
    return (
      <button
        type="button"
        data-color={props.color ?? "default"}
        disabled={props.isDisabled || undefined}
      >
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
  ChangeHomeButton,
  ScopeHome,
  ScopeHomeWithPicker,
  HomePicker,
  useHomeControl,
  useHomeState,
  type HomeScope,
} from "./scope-home";
import { SCOPE_HOME_CATALOGS, en } from "./copy";
import {
  AI_KEY,
  currentHomeKey,
  homeSpaceName,
  homeState,
  homePageChoices,
  homeViewChoices,
  homeViewsInput,
  isDrawableHomeCell,
  homeCellToRead,
  pageKey,
  homeWhiteboard,
  homeWrite,
  MAP_KEY,
  preselectedCandidate,
  projectLandingTab,
  viewKey,
  visibleHomeViews,
  WHITEBOARD_KEY,
  type HomeChoice,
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
  declared?: HomeChoice | null;
  initialKey?: string | null;
  /** Draw the page header's "Change Home", as the pages do once a Home is set. */
  withChange?: boolean;
}) {
  const live = useHomeControl(props.scope);
  const control = { ...live, picking: props.open ?? false };
  const home = useHomeState(props.scope);
  const homeIsSet = home.state === "cell" || home.state === "surface";
  return (
    <>
      {props.withChange && homeIsSet && (
        <ChangeHomeButton scope={props.scope} control={control} />
      )}
      <ScopeHome scope={props.scope} control={control} />
      <HomePicker
        scope={props.scope}
        control={control}
        canPickView={props.canPickView}
        declaredHome={props.declared}
        initialKey={props.initialKey}
      />
    </>
  );
}
const count = (out: string, re: RegExp) => (out.match(re) ?? []).length;
const controls = (out: string) => count(out, /<button|<a href|<input/g);
const filled = (out: string) => count(out, /data-color="primary"/g);
const DECLARED = (viewId: string): HomeChoice => ({ kind: "view", viewId });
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
  h.viewsAsked = [];
  h.cellAsked = [];
  h.cellRow = null;
  h.contextAsked = [];
  h.attached = [];
  h.created = [];
  h.createAnswer = { status: "created" };
  h.invalidated = [];
  h.spaces = ok([{ id: SPACE, name: "Brand", role: "editor" }]);
  h.writeState = null;
  h.writeStates = [];
  h.createThrows = null;
  h.presses = new Map();
  h.toasts = [];
  h.docs = { html: [], markdown: [] };
  h.docsError = null;
  h.docsAsked = [];
  h.sections = [];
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

  it("a failed Home read says so in plain words, with Try again and Copy details beside it (2 controls)", () => {
    h.effective = { isLoading: false, error: new Error("boom"), data: null };
    const out = html(<Page scope={project} />);
    expect(out).toContain("The Home couldn’t be read.");
    expect(out).toContain("Try again");
    expect(out).toContain(en["home.copyDetails"]);
    expect(controls(out)).toBe(2);
    expect(filled(out)).toBe(0);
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
    // A space offers a new whiteboard too (the detail slot replaces).
    expect(out).toContain(en["home.pick.whiteboard.name"]);
    expect(out).not.toContain('aria-checked="true"');
    // Close, 2 views, the whiteboard, the map, the AI row, Cancel (+ the
    // invitation's act under the dialog).
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(controls(dialog)).toBe(7);
    expect(filled(dialog)).toBe(0);
    expect(controls(out)).toBeLessThanOrEqual(15);
  });

  it("a declared start page that is a listed view is pre-selected, marked Suggested, ONE filled act", () => {
    const out = html(
      <Page scope={space} open declared={DECLARED(HOME_VIEW)} />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain('aria-checked="true"');
    expect(dialog).toContain(en["home.pick.suggested"]);
    expect(dialog).toContain(`>${en["home.pick.set"]}</button>`);
    // Close, 5 rows, "← All choices" (phone only), Cancel, Set as Home = 9,
    // plus whatever the live preview's renderer draws inside its frame.
    expect(controls(dialog)).toBeGreaterThanOrEqual(9);
    expect(controls(dialog)).toBeLessThanOrEqual(15);
    expect(filled(dialog)).toBe(1);
  });

  it("Change Home starts on the CURRENT Home, tagged Current, its Set as Home disabled", () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    const out = html(<Page scope={space} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    // The one checked row is the Home now, and says so.
    expect(count(dialog, /aria-checked="true"/g)).toBe(1);
    expect(dialog).toMatch(
      new RegExp(
        `aria-checked="true"(?:(?!</button>).)*Cockpit(?:(?!</button>).)*>${en["home.pick.currentTag"]}<`
      )
    );
    expect(dialog).not.toContain(en["home.pick.suggested"]);
    // Setting what is already set does nothing: the act is there, disabled.
    expect(dialog).toMatch(
      new RegExp(`<button[^>]*disabled=""[^>]*>${en["home.pick.set"]}</button>`)
    );
    expect(dialog).toContain("Brand already opens on this.");
  });

  it("another choice says what it replaces, and that a view stays in Views", () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    const out = html(
      <Page scope={space} open initialKey={viewKey("v-table")} />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain(
      "Replaces Cockpit for everyone who opens Brand; Cockpit stays in Views."
    );
    expect(dialog).toMatch(
      new RegExp(
        `<button(?![^>]*disabled)[^>]*>${en["home.pick.set"]}</button>`
      )
    );
    // The current row keeps its tag while another is selected.
    expect(dialog).toContain(`>${en["home.pick.currentTag"]}<`);
  });

  it("a declared view that is not listed pre-selects nothing", () => {
    const out = html(<Page scope={space} open declared={DECLARED("gone")} />);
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
    // One door, named: never the retired start-page tool.
    expect(dialog).toContain("synap_create_surface");
    expect(dialog).toContain("synap_attach_surface");
    expect(dialog).not.toContain("synap_set_start_page");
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

  it("folded, 'Show all' counts the rows it opens and is the ONE control; the search is sent to the pod", () => {
    h.views = ok({
      items: Array.from({ length: 8 }, (_, i) => ({
        id: `v${i}`,
        name: `View ${i}`,
        type: "table",
      })),
      total: 120,
    });
    const out = html(<Page scope={space} open />);
    expect(out).toContain("Show all 8 views");
    expect(out).not.toContain("Show all 120 views");
    // The paged-read note waits until the list is open: never two show-alls.
    expect(out).not.toContain("Showing");
    expect(out).not.toContain('href="/views"');
    expect(out).toContain('type="search"');
    // No words yet: the read carries none; with words it carries them.
    expect(h.viewsAsked.at(-1)).toEqual({
      workspaceId: SPACE,
      limit: 50,
      hideEmptyAutoBoards: true,
    });
    expect(homeViewsInput(SPACE, "  board ")).toEqual({
      workspaceId: SPACE,
      limit: 50,
      hideEmptyAutoBoards: true,
      search: "board",
    });
  });

  it("the candidate list is ONE radio group: no listbox, headings for groups, the checked row is the selection", () => {
    const out = html(
      <Page scope={space} open initialKey={viewKey(HOME_VIEW)} />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).not.toContain('role="listbox"');
    expect(dialog).not.toContain('role="option"');
    expect(dialog).not.toContain("aria-selected");
    expect(count(dialog, /<h3/g)).toBe(2);
    expect(dialog).toContain('role="radiogroup"');
    expect(count(dialog, /aria-checked="true"/g)).toBe(1);
  });

  it("open, a space with more views than the read holds says so, with a door to all of them", () => {
    h.views = ok({
      items: Array.from({ length: 5 }, (_, i) => ({
        id: `v${i}`,
        name: `View ${i}`,
        type: "table",
      })),
      total: 120,
    });
    // A selected row past the cap opens the list.
    const out = html(<Page scope={space} open initialKey={viewKey("v4")} />);
    expect(out).toContain("View 4");
    expect(out).not.toContain("Show all");
    expect(out).toContain("Showing 5 of 120 views");
    expect(out).toContain('href="/views"');
    h.views = ok({
      items: [{ id: "v0", name: "Only", type: "table" }],
      total: 1,
    });
    expect(html(<Page scope={space} open />)).not.toContain("Showing");
  });

  it("a project lists its space's views under its space's NAME, and no search", () => {
    const out = html(<Page scope={project} open />);
    expect(out).toContain(">In Brand</h3>");
    expect(out).not.toContain("In this project’s space");
    expect(out).not.toContain("Made for this project");
    expect(out).not.toContain('type="search"');
  });

  it("a project whose space the reader's list does not name says 'this project’s space'", () => {
    // A seat that can write (so the picker lists), with no name to say.
    h.spaces = ok([{ id: SPACE, name: "", role: "editor" }]);
    const out = html(<Page scope={project} open />);
    expect(out).toContain("In this project’s space");
  });

  it("a failed view list says so with Try again, never 'no views'", () => {
    h.views = { isLoading: false, error: new Error("down"), data: undefined };
    const out = html(<Page scope={space} open />);
    expect(out).toContain(en["home.pick.views.failed"]);
    expect(out).toContain("Try again");
    expect(out).not.toContain("has no page or bento yet");
  });

  it("a member's page (canPickView false) draws no view group and reads none", () => {
    const out = html(<Page scope={project} open canPickView={false} />);
    expect(out).not.toContain("In this project’s space");
    expect(out).toContain(en["home.pick.ai.name"]);
  });

  it("a read-only reader who opens it is told how, with no choices", () => {
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    const out = html(<Page scope={project} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain("Someone who can edit this project’s space");
    expect(dialog).not.toContain("aria-checked");
    expect(filled(dialog)).toBe(0);
  });

  it("a SPACE viewer gets no act: the invitation and the picker both say how, no button", () => {
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    const invite = html(<Page scope={space} />);
    expect(invite).toContain(
      "Someone who can edit this space can give it a Home."
    );
    expect(invite).not.toContain("<button");
    const out = html(<Page scope={space} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain("Someone who can edit this space");
    expect(dialog).not.toContain("aria-checked");
    expect(filled(dialog)).toBe(0);
  });

  it("a pod admin with no seat in the space (not in workspaces.list) gets no act either", () => {
    h.spaces = ok([{ id: "another-space", name: "Other", role: "owner" }]);
    const invite = html(<Page scope={space} />);
    expect(invite).toContain(
      "Someone who can edit this space can give it a Home."
    );
    expect(invite).not.toContain("<button");
    const out = html(<Page scope={space} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).not.toContain("aria-checked");
    expect(dialog).not.toContain(en["home.pick.set"]);
    expect(filled(dialog)).toBe(0);
  });

  it("a space list still loading keeps the act (unknown is not read-only)", () => {
    h.spaces = { isLoading: true, error: null, data: undefined };
    expect(html(<Page scope={space} />)).toContain(en["home.invite.choose"]);
  });

  it("a failure is cleared when the picker opens again: an old failure is not shown again", async () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    h.writeState = { kind: "failed", detail: "old" };
    html(<Page scope={space} withChange />);
    await h.presses.get(en["home.change"])!();
    expect(h.writeStates).toContainEqual({ kind: "idle" });
  });
});

describe("Change Home follows who may write and what waits", () => {
  const set = () =>
    attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });

  it("a writer gets it (1 control)", () => {
    h.effective = set();
    const out = html(<Page scope={space} withChange />);
    expect(out).toContain(en["home.change"]);
  });

  it("a reader who cannot write gets none", () => {
    h.effective = set();
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    expect(html(<Page scope={space} withChange />)).not.toContain(
      en["home.change"]
    );
  });

  it("while a request waits for review it says so, and opens no second picker", () => {
    h.effective = set();
    h.writeState = { kind: "proposed" };
    const out = html(<Page scope={space} withChange />);
    expect(out).not.toContain(en["home.change"]);
    expect(out).toContain(en["home.waiting.title"]);
  });

  it("a project editor on /open/project (no pod-admin read) gets Change Home on a set Home", () => {
    h.effective = set();
    const out = html(
      <ScopeHomeWithPicker scope={project} canPickView={false} />
    );
    expect(out).toContain(en["home.change"]);
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    expect(
      html(<ScopeHomeWithPicker scope={project} canPickView={false} />)
    ).not.toContain(en["home.change"]);
  });
});

describe("a project starts on a whiteboard (lane G2, founder 7 Dec 2026)", () => {
  it("its picker pre-selects New whiteboard (Suggested) with ONE filled act: Start the whiteboard", () => {
    const out = html(<Page scope={project} open />);
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain(en["home.pick.whiteboard.name"]);
    expect(dialog).toContain(en["home.pick.suggested"]);
    expect(dialog).toContain(`>${en["home.pick.whiteboard.start"]}</button>`);
    // The kind-aware sentence, in its project branch.
    expect(dialog).toContain(
      "It is made for the project and opens as its Home."
    );
    // Close, 2 views, whiteboard, map, AI, back (phone), Cancel, the act.
    expect(controls(dialog)).toBe(9);
    expect(filled(dialog)).toBe(1);
    // Nothing is created by itself.
    expect(h.created).toEqual([]);
  });

  it("a space offers the whiteboard but does not pre-select it; the press makes it FOR the space", async () => {
    const out = html(<Page scope={space} open />);
    expect(out).toContain(en["home.pick.whiteboard.name"]);
    expect(out).not.toContain(en["home.pick.whiteboard.start"]);
    html(<Page scope={space} open initialKey={WHITEBOARD_KEY} />);
    await h.presses.get(en["home.pick.whiteboard.start"])!();
    await flush();
    expect(h.created).toEqual([
      {
        anchor: { kind: "workspace", id: SPACE },
        body: "whiteboard",
        title: "Brand",
        slot: "detail",
      },
    ]);
  });

  it("Change Home on a project that has a Home still offers a whiteboard (it replaces), unselected, and names the current Home", () => {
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
    expect(dialog).toContain(en["home.pick.whiteboard.name"]);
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
    expect(h.attached).toEqual([]);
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
    expect(
      homeWhiteboard({ of: "project", id: PROJECT, name: "  " }).title
    ).toBe("Whiteboard");
  });
});

describe("the picker writes through the ONE surface door (detail slot)", () => {
  it("a space: the map is made as a cell surface in the space (surfaces.create)", async () => {
    html(<Page scope={space} open initialKey={MAP_KEY} />);
    await h.presses.get(en["home.pick.set"])!();
    await flush();
    expect(h.created).toEqual([
      {
        anchor: { kind: "workspace", id: SPACE },
        body: "cell",
        title: MAP,
        slot: "detail",
        spec: { cellKey: MAP, workspaceId: SPACE },
      },
    ]);
    expect(h.attached).toEqual([]);
    expect(h.toasts).toEqual([{ title: en["home.set"], color: "default" }]);
  });

  it("a space: a view is attached by id, its name as the label (surfaces.attach)", async () => {
    html(<Page scope={space} open initialKey={viewKey(HOME_VIEW)} />);
    await h.presses.get(en["home.pick.set"])!();
    await flush();
    expect(h.attached).toEqual([
      {
        anchor: { kind: "workspace", id: SPACE },
        surface: { type: "view", id: HOME_VIEW },
        slot: "detail",
        label: "Cockpit",
      },
    ]);
    expect(h.created).toEqual([]);
  });

  it("a project: the same door, anchored to the project, in its space (no pod-admin binding)", async () => {
    html(<Page scope={project} open initialKey={MAP_KEY} />);
    await h.presses.get(en["home.pick.set"])!();
    await flush();
    expect(h.created).toEqual([
      {
        anchor: { kind: "project", id: PROJECT },
        body: "cell",
        title: MAP,
        slot: "detail",
        spec: { cellKey: MAP, workspaceId: SPACE },
      },
    ]);
    expect(h.attached).toEqual([]);
    expect(h.invalidated.sort()).toEqual([
      "profiles.getEffectiveRenderers",
      "surfaces.forObject",
    ]);
  });

  it("a page or a bento: the view, by id (pure)", () => {
    expect(
      homeWrite(
        "project",
        PROJECT,
        { kind: "view", viewId: HOME_VIEW, title: "Cockpit" },
        SPACE
      )
    ).toEqual({
      door: "attach",
      input: {
        anchor: { kind: "project", id: PROJECT },
        surface: { type: "view", id: HOME_VIEW },
        slot: "detail",
        label: "Cockpit",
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
    pageIds: [] as string[],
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
  it("a scope with a Home starts on it when it is a listed row (the map included); else nothing", () => {
    const bound = { ...base, unbound: false };
    expect(preselectedCandidate({ ...bound, current: viewKey("b") })).toBe(
      viewKey("b")
    );
    expect(preselectedCandidate({ ...bound, current: MAP_KEY })).toBe(MAP_KEY);
    expect(
      preselectedCandidate({ ...bound, current: viewKey("zzz") })
    ).toBeNull();
    expect(
      preselectedCandidate({ ...bound, mapCellKey: null, current: MAP_KEY })
    ).toBeNull();
    // A project with a Home starts on it too, never on a new whiteboard.
    expect(
      preselectedCandidate({ ...bound, of: "project", current: viewKey("a") })
    ).toBe(viewKey("a"));
  });
  it("the current Home's row: a view it opens on, or the map; anything else none", () => {
    expect(
      currentHomeKey(
        {
          state: "surface",
          surface: { type: "view", id: "b" },
          body: "bento",
          title: null,
        },
        MAP
      )
    ).toBe(viewKey("b"));
    expect(currentHomeKey({ state: "cell", cellKey: MAP }, MAP)).toBe(MAP_KEY);
    expect(
      currentHomeKey({ state: "cell", cellKey: "cell:x" }, MAP)
    ).toBeNull();
    expect(
      currentHomeKey(
        {
          state: "surface",
          surface: { type: "document", id: "d" },
          body: "page",
          title: null,
        },
        MAP
      )
    ).toBeNull();
    expect(currentHomeKey({ state: "unbound" }, MAP)).toBeNull();
  });
  it("the space a project's views are in, by name, from the reader's own spaces", () => {
    const spaces = [
      { id: "s1", name: " Brand " },
      { id: "s2", name: "" },
    ];
    expect(homeSpaceName("s1", spaces)).toBe("Brand");
    expect(homeSpaceName("s2", spaces)).toBeNull();
    expect(homeSpaceName("s3", spaces)).toBeNull();
    expect(homeSpaceName(null, spaces)).toBeNull();
    expect(homeSpaceName("s1", undefined)).toBeNull();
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

describe("a Home a template installed in its own space (27 Dec 2026)", () => {
  // `renderers.status` lists pod-wide cells only: this one is never in it.
  const KEY = "cell:music:home";
  const shipped = () =>
    ok({
      "entity-detail": null,
      sources: { "entity-detail": null },
      attached: {
        "entity-detail": {
          surface: { type: "cell_instance", id: "ci-2" },
          body: "cell",
          cellKey: KEY,
          props: {},
        },
        "entity-card": null,
      },
    });
  const module = {
    typeKey: KEY,
    rendererType: "frame",
    rendererSource: "export default function Home() { return null }",
    workspaceId: SPACE,
  };

  it("is drawn: its own row says it runs here, whatever the pod-wide list holds", () => {
    h.effective = shipped();
    h.cellRow = ok(module);
    const out = html(<Page scope={space} />);
    expect(out).not.toContain("can’t be shown here");
    expect(out).not.toContain(en["home.undrawable.choose"]);
    expect(h.cellAsked).toContainEqual({ typeKey: KEY });
  });

  it("is offered in the picker of a space with no Home, and only when it runs", () => {
    const declared: HomeChoice = { kind: "cell", cellKey: KEY };
    h.cellRow = ok(module);
    expect(html(<Page scope={space} open declared={declared} />)).toContain(
      en["home.pick.fromTemplate.meta"]
    );
    h.cellRow = ok(null);
    expect(html(<Page scope={space} open declared={declared} />)).not.toContain(
      en["home.pick.fromTemplate.meta"]
    );
  });

  it("while its row is read, or when that read failed, it is never called undrawable", () => {
    h.effective = shipped();
    expect(html(<Page scope={space} />)).not.toContain("can’t be shown here");
    h.cellRow = {
      isLoading: false,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      data: undefined,
    };
    const out = html(<Page scope={space} />);
    expect(out).not.toContain("can’t be shown here");
    expect(out).toContain(en["home.failedRead"]);
  });

  it("a row this reader cannot see, or with no source of its own, is explained", () => {
    h.effective = shipped();
    h.cellRow = {
      isLoading: false,
      error: { data: { code: "NOT_FOUND" } },
      data: undefined,
    };
    expect(html(<Page scope={space} />)).toContain("can’t be shown here");
    h.cellRow = ok({ ...module, rendererType: "builtin", rendererSource: "" });
    expect(html(<Page scope={space} />)).toContain("can’t be shown here");
  });
});

describe("a Home pod admin cannot draw (lane H3, finding 5d0bc7be)", () => {
  beforeEach(() => {
    h.cellRow = ok(null);
  });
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
    // Only its own row was asked, to know.
    expect(new Set(h.cellAsked.map((x) => JSON.stringify(x)))).toEqual(
      new Set([JSON.stringify({ typeKey: "cell:builder-workspace:home" })])
    );
    // The invitation's act is not drawn (its sentence also says "Choose a
    // Home that works here": the button is what must be absent).
    expect(out).not.toContain(`>${en["home.invite.choose"]}</button>`);
  });

  it("names the current Home when it has a title, else a neutral phrase", () => {
    h.effective = undrawable();
    expect(html(<Page scope={space} />)).toContain(
      "The current Home is a screen"
    );
    h.effective = ok({
      "entity-detail": null,
      sources: { "entity-detail": null },
      attached: {
        "entity-detail": {
          surface: { type: "cell_instance", id: "ci-1" },
          body: "cell",
          cellKey: "cell:builder-workspace:home",
          title: "Builder home",
          props: {},
        },
        "entity-card": null,
      },
    });
    expect(html(<Page scope={space} />)).toContain(
      "“Builder home” is a screen"
    );
  });

  it("a reader who cannot write is told so with no act; a waiting request says so", () => {
    h.effective = undrawable();
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    const ro = html(<Page scope={space} />);
    expect(ro).toContain("Someone who can edit this space");
    expect(ro).not.toContain("<button");
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "editor" }]);
    h.writeState = { kind: "proposed" };
    const waiting = html(<Page scope={space} />);
    expect(waiting).toContain(en["home.waiting.title"]);
    expect(waiting).not.toContain("<button");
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
        status: { ...NO_PACKS, bundle: null, defaults: {}, installed: [] },
      })
    ).toEqual({ state: "undrawable" });
  });

  it("an undrawable Home carries its title when it has one", () => {
    expect(
      homeState({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { kind: "cell", cellKey: "cell:desktop:only", title: " Mine " },
          via: "attached-surface",
          readFailed: false,
        },
        status: { ...NO_PACKS, bundle: null, defaults: {}, installed: [] },
      })
    ).toEqual({ state: "undrawable", title: "Mine" });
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
          ...NO_PACKS,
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

  it("a cell the pod-wide list does not vouch for waits for its own row", () => {
    const status = {
      ...NO_PACKS,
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
    const read = {
      state: "resolved" as const,
      resolution: {
        kind: "cell" as const,
        ref: { kind: "cell" as const, cellKey: "cell:builder-workspace:home" },
        via: "attached-surface" as const,
        readFailed: false,
      },
      status,
    };
    expect(homeCellToRead(read)).toBe("cell:builder-workspace:home");
    expect(homeState(read, { state: "loading" })).toEqual({ state: "loading" });
    expect(
      homeState(read, {
        state: "ok",
        row: { rendererType: "frame", rendererSource: "export default 1" },
      })
    ).toEqual({ state: "cell", cellKey: "cell:builder-workspace:home" });
  });

  it("draws what this host runs: the bundle's cell, a page cell, an HTML cell", () => {
    const status = {
      ...NO_PACKS,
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

const DOC_HTML = "77777777-7777-4777-8777-777777777777";
const DOC_MD = "88888888-8888-4888-8888-888888888888";
const doc = (id: string, title: string, type: string, workspaceId = SPACE) => ({
  id,
  title,
  type,
  workspaceId,
});

// Founder, 29 Dec 2026: typed views stay drawn only by the renderer bundles;
// a Home that is a page (or a markdown document) pod admin draws itself, on
// every pod, a self-hosted one with no bundle included.
describe("with no renderer bundle (a self-hosted pod)", () => {
  const NO_BUNDLE = { ...NO_PACKS, bundle: null, defaults: {}, installed: [] };

  it("a page Home still draws, in pod admin's own isolated frame", () => {
    h.status = ok(NO_BUNDLE);
    h.effective = attachedHome({
      surface: { type: "document", id: DOC_HTML },
      body: "html",
      title: "Money",
    });
    const out = html(<Page scope={space} />);
    expect(out).toContain("data-home-document");
    expect(h.sections).toHaveLength(1);
    expect(h.sections[0]).toMatchObject({ frameTitle: "Money" });
    expect(out).not.toContain(`>${en["home.invite.choose"]}</button>`);
  });

  it("negative control: a view Home is not drawn without a bundle, only its door", () => {
    h.status = ok(NO_BUNDLE);
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    const out = html(<Page scope={space} />);
    expect(out).toContain(`/open/view/${HOME_VIEW}`);
    expect(out).not.toContain("data-home-document");
    expect(h.sections).toHaveLength(0);
  });

  it("a page the template declared is pre-selected in the picker of a space with no Home", () => {
    expect(
      preselectedCandidate({
        of: "workspace",
        unbound: true,
        declared: { kind: "document", documentId: DOC_HTML },
        viewIds: [HOME_VIEW],
        pageIds: [DOC_HTML],
        mapCellKey: null,
      })
    ).toBe(pageKey(DOC_HTML));
    // Not listed (another space's, or the person deleted it): nothing.
    expect(
      preselectedCandidate({
        of: "workspace",
        unbound: true,
        declared: { kind: "document", documentId: DOC_HTML },
        viewIds: [HOME_VIEW],
        pageIds: [],
        mapCellKey: null,
      })
    ).toBeNull();
  });
});

describe("a page or a document is a Home too", () => {
  it("an attached document draws BARE and filling: no section title, its own title only names the frame", () => {
    h.effective = attachedHome({
      surface: { type: "document", id: DOC_HTML },
      body: "html",
      title: "Welcome",
    });
    const out = html(<Page scope={space} />);
    expect(out).toContain("data-home-document");
    expect(h.sections).toHaveLength(1);
    // `title` omitted is what makes DocumentContentSection fill the Home.
    expect("title" in h.sections[0]!).toBe(false);
    expect(h.sections[0]).toMatchObject({ frameTitle: "Welcome" });
  });

  it("the picker lists the scope's pages (HTML first) under their own heading", () => {
    h.docs = {
      html: [doc(DOC_HTML, "Welcome", "html")],
      markdown: [doc(DOC_MD, "Brief", "markdown")],
    };
    const out = html(<Page scope={space} open />);
    expect(out).toContain("Pages and documents in this space");
    expect(out.indexOf("Welcome")).toBeLessThan(out.indexOf("Brief"));
    expect(out).toContain(en["home.pick.page.html"]);
    expect(out).toContain(en["home.pick.page.document"]);
    expect(h.docsAsked).toEqual(
      expect.arrayContaining([
        { type: "html", limit: 20, offset: 0, workspaceId: SPACE },
        { type: "markdown", limit: 20, offset: 0, workspaceId: SPACE },
      ])
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(filled(dialog)).toBe(0);
    expect(controls(out)).toBeLessThanOrEqual(15);
  });

  it("on a busy pod, the template's page is read in THIS space: listed, pre-selected and tagged Suggested", () => {
    // 20 pages of other spaces changed since: pod-wide, the 20 most recent
    // would not hold the space's own page.
    h.docs = {
      html: [
        ...Array.from({ length: 20 }, (_, i) =>
          doc(`busy-${i}`, `Busy ${i}`, "html", "other-space")
        ),
        doc(DOC_HTML, "Welcome", "html"),
      ],
      markdown: [],
    };
    const out = html(
      <Page
        scope={space}
        open
        declared={{ kind: "document", documentId: DOC_HTML }}
      />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(dialog).toContain("Welcome");
    expect(dialog).not.toContain("Busy 0");
    // The page's own row: checked, and tagged Suggested.
    const at = dialog.indexOf("Welcome");
    const welcome = dialog.slice(
      dialog.lastIndexOf("<button", at),
      dialog.indexOf("</button>", at)
    );
    expect(welcome).toContain('aria-checked="true"');
    expect(welcome).toContain(en["home.pick.suggested"]);
    expect(filled(dialog)).toBe(1);
  });

  it("a space with a Home tags the template's page as coming with it", () => {
    h.effective = attachedHome({
      surface: { type: "view", id: HOME_VIEW },
      body: "bento",
      title: "Cockpit",
    });
    h.docs = { html: [doc(DOC_HTML, "Welcome", "html")], markdown: [] };
    const out = html(
      <Page
        scope={space}
        open
        declared={{ kind: "document", documentId: DOC_HTML }}
      />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    const at = dialog.indexOf("Welcome");
    const welcome = dialog.slice(
      dialog.lastIndexOf("<button", at),
      dialog.indexOf("</button>", at)
    );
    expect(welcome).toContain(en["home.pick.fromTemplate"]);
  });

  it("a document in another space is never offered", () => {
    h.docs = {
      html: [doc(DOC_HTML, "Elsewhere", "html", "other-space")],
      markdown: [],
    };
    const out = html(<Page scope={space} open />);
    expect(out).not.toContain("Elsewhere");
    expect(out).not.toContain("Pages and documents");
  });

  it("with no page the group is not drawn (OMIT)", () => {
    const out = html(<Page scope={space} open />);
    expect(out).not.toContain("Pages and documents");
  });

  it("a failed page read says so with Try again, never an empty list", () => {
    h.docsError = new Error("boom");
    const out = html(<Page scope={space} open />);
    expect(out).toContain(en["home.pick.pages.failed"]);
    expect(h.presses.has("Try again")).toBe(true);
  });

  it("choosing a page is the ONE filled act, and its write is surfaces.attach of a document in the detail slot", async () => {
    h.docs = { html: [doc(DOC_HTML, "Welcome", "html")], markdown: [] };
    const out = html(
      <Page scope={space} open initialKey={pageKey(DOC_HTML)} />
    );
    const dialog = out.slice(out.indexOf('role="dialog"'));
    expect(filled(dialog)).toBe(1);
    await h.presses.get(en["home.pick.set"])!();
    await flush();
    expect(h.attached).toEqual([
      {
        anchor: { kind: "workspace", id: SPACE },
        surface: { type: "document", id: DOC_HTML },
        slot: "detail",
        label: "Welcome",
      },
    ]);
    expect(h.created).toEqual([]);
  });

  it("a project's page: the same door, anchored to the project (pure)", () => {
    expect(
      homeWrite(
        "project",
        PROJECT,
        {
          kind: "document",
          documentId: DOC_MD,
          title: "Brief",
        },
        SPACE
      )
    ).toEqual({
      door: "attach",
      input: {
        anchor: { kind: "project", id: PROJECT },
        surface: { type: "document", id: DOC_MD },
        slot: "detail",
        label: "Brief",
      },
    });
  });

  it("homePageChoices keeps the scope's space only, HTML first, then by title", () => {
    expect(
      homePageChoices(
        [
          doc("b", "B", "markdown"),
          doc("a", "A", "markdown"),
          doc("h", "Z", "html"),
          doc("x", "X", "html", "other"),
        ],
        SPACE
      ).map((p) => p.id)
    ).toEqual(["h", "a", "b"]);
  });
});
