import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

let answer: unknown = null;
/** What `views.get` failed with (null: it answered). */
let viewError: unknown = null;
/** Whether each `proposals.list` read was enabled (a non-board view reads none). */
const proposalReads: boolean[] = [];
/** What `flow.of` answers: the flow, a failure, or still loading. */
let flowRead: { data?: unknown; error?: unknown; isLoading?: boolean } = {};
/** The pod's renderer bundle: none installed unless a test installs it. */
const { renderers, answered } = vi.hoisted(() => ({
  renderers: {
    status: { bundle: null, defaults: {}, installed: [] } as unknown,
    modules: undefined as unknown,
    cell: undefined as unknown,
    /** A failed read of the shared parts or of the cell's code. */
    modulesError: null as unknown,
    cellError: null as unknown,
  },
  answered: (data: () => unknown, error: () => unknown = () => null) => ({
    useQuery: () => ({
      data: data(),
      error: error(),
      isLoading: false,
      refetch: () => {},
    }),
  }),
}));
vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    // Share's person section (`shares.viewPerson`): never opened here.
    shares: (
      await import("../../_lib/object/share/__tests__/shares-trpc-double")
    ).sharesTrpcDouble(),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    renderers: {
      status: answered(() => renderers.status),
      hostModuleManifest: answered(
        () => renderers.modules,
        () => renderers.modulesError
      ),
    },
    widgetDefinitions: {
      get: answered(
        () => renderers.cell,
        () => renderers.cellError
      ),
      // The header's renderer switch: the cells' names.
      listMeta: answered(() => []),
    },
    workspaces: {
      list: answered(() => []),
      // Share with a person's act (not under test here).
      addMember: { useMutation: () => ({ mutateAsync: async () => ({}) }) },
    },
    profiles: { getEffectiveRenderers: answered(() => undefined) },
    views: {
      get: {
        useQuery: () => ({
          data: viewError ? undefined : answer,
          error: viewError,
          isLoading: false,
          isFetching: false,
          refetch: () => {},
        }),
      },
    },
    // The board's waiting changes (`useProposedChanges`): none here.
    proposals: {
      list: {
        useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
          proposalReads.push(opts?.enabled !== false);
          return { data: { items: [] }, isError: false, refetch: () => {} };
        },
      },
    },
    flow: {
      of: {
        useQuery: () => ({
          data: undefined,
          error: null,
          isLoading: false,
          refetch: () => {},
          ...flowRead,
        }),
      },
    },
    useUtils: () => ({ client: {} }),
  },
}));

import { CELL_MODULE_FRAME_SANDBOX } from "@synap-core/types/cell-bridge";
import { ViewView } from "./view-view";
import { BESIDE_FRAME } from "../../_lib/beside/beside-frame";
import { installHostModulesForTest } from "../../_lib/object/content/host-modules-fixture";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { describeView, viewKind, widgetCount } from "./view-summary";
import { pipelineSnapshot, type FlowLike } from "./view-pipeline-model";
import { openT } from "../copy";
import { writePick } from "../../_lib/object/content/renderer-pick";
import { BASIC_PICK } from "../../_lib/object/content/renderer-switch-model";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "33333333-3333-4333-8333-333333333333";
const ID_D = "44444444-4444-4444-8444-444444444444";

const state = (
  key: string,
  label: string,
  order: number,
  count: number,
  cards: { id: string; name: string | null }[] = [],
  extra: Record<string, unknown> = {}
) => ({
  key,
  label,
  order,
  count,
  stuck: null,
  windowed: false,
  cards,
  ...extra,
});

/** Arrives SHUFFLED on purpose: the lifecycle's `order` is the only order. */
const FLOW: FlowLike = {
  states: [
    state("fixed", "Fixed", 2, 188),
    state("open", "Open", 0, 729, [
      { id: ID_A, name: "Run recipe refusal says nothing" },
      { id: ID_B, name: null },
      { id: ID_C, name: "Third card" },
      { id: ID_D, name: "Fourth card" },
    ]),
    state("fixing", "Fixing", 1, 4, [], { stuck: 2 }),
    state("verified", "Verified", 3, 11, [], { windowed: true }),
  ],
  unclassified: { count: 5 },
  totals: { total: 937 },
  window: { days: 30 },
};

const view = (over: Record<string, unknown>) => ({
  view: {
    id: "v1",
    name: "Finding pipeline",
    type: "pipeline",
    description: null,
    workspaceId: "w1",
    updatedAt: null,
    config: { profileSlug: "finding" },
    ...over,
  },
});

/** The same widget list `propose_app_from_playbook` files for a dashboard. */
const BLOCKS = ["count", "by-state", "funnel", "recent"].map((id) => ({
  id,
  kind: "widget",
  config: { profileSlug: "finding" },
}));

describe("/open/view: a view pod admin does not draw", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a generated pipeline says what it shows, and that pod admin does not draw it yet", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("Finding by state, one column per state.");
    expect(out).toContain("This view is not drawn here yet");
  });

  it("the note sends the reader to no other app", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).not.toContain("Open view in the app");
    expect(out).not.toContain("Open in app");
    expect(out).not.toContain("synap://");
  });

  it("a generated dashboard counts its widgets and names its kind", () => {
    answer = view({
      name: "Fix a finding dashboard",
      type: "bento",
      config: { blocks: BLOCKS },
    });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("A dashboard of 4 cells over Finding.");
  });

  it("a written description still wins over the derived sentence", () => {
    answer = view({ description: "What the team triages each Monday." });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("What the team triages each Monday.");
    expect(out).not.toContain("by state, one column per state");
    expect(out).toContain("This view is not drawn here yet");
  });

  it("the words follow the locale", () => {
    setAmbientCatalogLocale("fr");
    try {
      answer = view({});
      const out = renderToStaticMarkup(<ViewView id="v1" />);
      expect(out).toContain("Finding par état, une colonne par état.");
      expect(out).toContain("Cette vue n’est pas encore dessinée ici");
      expect(out).not.toContain("This view is not drawn here yet");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});

describe("/open/view: a pipeline's read-only snapshot", () => {
  beforeEach(() => {
    setAmbientCatalogLocale("en");
    flowRead = { data: FLOW };
  });

  it("draws the declared states in the lifecycle's order, not the order they arrive in", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    const at = (label: string) => out.indexOf(`>${label}<`);
    expect(at("Open")).toBeGreaterThan(-1);
    expect(at("Open")).toBeLessThan(at("Fixing"));
    expect(at("Fixing")).toBeLessThan(at("Fixed"));
    expect(at("Fixed")).toBeLessThan(at("Verified"));
  });

  it("counts are exact; the cards are a capped sample that says how many it left out", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain(">729<");
    expect(out).toContain("Run recipe refusal says nothing");
    expect(out).toContain("Third card");
    expect(out).not.toContain("Fourth card");
    expect(out).toContain("+726 more");
    expect(out).toContain("Untitled");
  });

  it("each card is a door to its own page", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain(`href="/open/entity/${ID_A}"`);
  });

  it("marks stuck, a windowed count and what sits in no declared state", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("2 stuck");
    expect(out).toContain("last 30 days");
    expect(out).toContain("937 in total");
    expect(out).toContain("5 in no declared state");
  });

  it("says it is a read-only summary, with no door to another app", () => {
    answer = view({});
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("read-only summary");
    expect(out).not.toContain("Open view in the app");
  });

  it("a FAILED read says it failed; it is never drawn as an empty pipeline", () => {
    answer = view({});
    flowRead = { data: undefined, error: new Error("boom") };
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("This pipeline couldn’t be read.");
    expect(out).not.toContain("Nothing in this pipeline yet.");
    expect(out).not.toContain("boom");
  });

  it("an empty pipeline says so, and a read in flight says it is loading", () => {
    answer = view({});
    flowRead = {
      data: { ...FLOW, states: [], unclassified: null, totals: { total: 0 } },
    };
    expect(renderToStaticMarkup(<ViewView id="v1" />)).toContain(
      "Nothing in this pipeline yet."
    );
    flowRead = { isLoading: true };
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("Loading this pipeline…");
    expect(out).not.toContain("couldn’t be read");
  });

  it("only a pipeline gets one: a dashboard, or a pipeline naming no kind, is handed over alone", () => {
    answer = view({ type: "bento", config: { blocks: BLOCKS } });
    const dash = renderToStaticMarkup(<ViewView id="v1" />);
    expect(dash).not.toContain(">By state<");
    expect(dash).toContain("Nothing installed here draws this layout");
    expect(dash).not.toContain("read-only summary");

    answer = view({ config: {} });
    const nameless = renderToStaticMarkup(<ViewView id="v1" />);
    expect(nameless).not.toContain(">By state<");
    expect(nameless).toContain("Nothing installed here draws this layout");
  });

  it("the snapshot's words follow the locale", () => {
    setAmbientCatalogLocale("fr");
    try {
      answer = view({});
      const out = renderToStaticMarkup(<ViewView id="v1" />);
      expect(out).toContain("Par état");
      expect(out).toContain("2 bloqués");
      expect(out).toContain("937 au total");
      expect(out).not.toContain("2 stuck");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});

describe("pipelineSnapshot: the model under the snapshot", () => {
  it("sorts by declared order and never mutates what it was given", () => {
    const before = FLOW.states.map((s) => s.key).join();
    const rows = pipelineSnapshot(FLOW).rows.map((r) => r.key);
    expect(rows).toEqual(["open", "fixing", "fixed", "verified"]);
    expect(FLOW.states.map((s) => s.key).join()).toBe(before);
  });

  it("zero stuck is not a mark, and a live state has no window", () => {
    const zero: FlowLike = {
      ...FLOW,
      states: [state("open", "Open", 0, 3, [], { stuck: 0 })],
    };
    const [row] = pipelineSnapshot(zero).rows;
    expect(row?.stuck).toBeNull();
    expect(row?.windowDays).toBeNull();
  });

  it("is empty only when nothing is in any state AND nothing sits outside one", () => {
    const none: FlowLike = {
      states: [],
      unclassified: null,
      totals: { total: 0 },
      window: { days: 30 },
    };
    expect(pipelineSnapshot(none).empty).toBe(true);
    expect(
      pipelineSnapshot({ ...none, unclassified: { count: 2 } }).empty
    ).toBe(false);
  });
});

describe("describeView: only what the row carries", () => {
  const t = () => openT();
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("takes the kind from the first widget that names one", () => {
    expect(
      viewKind({
        blocks: [{ config: {} }, { config: { profileSlug: "deal" } }],
      })
    ).toBe("deal");
  });

  it("never invents a kind: a dashboard that names none says only its size", () => {
    expect(
      describeView({ type: "bento", config: { blocks: [{ config: {} }] } }, t())
    ).toBe("A dashboard of 1 cell.");
    expect(widgetCount({ blocks: [{}, {}] })).toBe(2);
  });

  it("a pipeline that names no kind falls to the plain layout sentence", () => {
    expect(describeView({ type: "pipeline", config: {} }, t())).toBe(
      "Pipeline view."
    );
  });

  it("a view with no layout and no config is still a sentence, never blank", () => {
    expect(describeView({}, t())).toBe("A saved view.");
    expect(describeView({ type: null, config: "not an object" }, t())).toBe(
      "A saved view."
    );
  });
});

describe("/open/view: the changes waiting on a board", () => {
  beforeEach(() => {
    setAmbientCatalogLocale("en");
    proposalReads.length = 0;
  });

  it("a whiteboard reads the changes waiting on its board's document", () => {
    answer = view({ type: "whiteboard", documentId: "d1" });
    renderToStaticMarkup(<ViewView id="v1" />);
    expect(proposalReads).toContain(true);
  });

  it("any other view, or a board with no document, reads none", () => {
    answer = view({ type: "pipeline", documentId: "d1" });
    renderToStaticMarkup(<ViewView id="v1" />);
    answer = view({ type: "whiteboard", documentId: null });
    renderToStaticMarkup(<ViewView id="v1" />);
    expect(proposalReads.length).toBeGreaterThan(0);
    expect(proposalReads).not.toContain(true);
  });
});

describe("/open/view: a board the pod's renderer bundle draws", () => {
  const BOARD = "cell:synap-renderers:board";
  const INSTALLED = {
    bundle: {
      slug: "synap-renderers",
      version: "1",
      setSha256: "s1",
      reactVersion: "19.2.3",
    },
    defaults: { views: { board: "board" } },
    installed: [
      {
        key: BOARD,
        runtime: "frame",
        contentKind: "collection",
        viewTypes: ["board"],
      },
    ],
  };
  beforeEach(async () => {
    setAmbientCatalogLocale("en");
    renderers.status = INSTALLED;
    // The bundle's manifest, each module downloaded (decision a2e3315c).
    renderers.modules = await installHostModulesForTest({
      react: "r",
      reactDom: "rd",
      reactDomClient: "rdc",
      jsxRuntime: "jsx",
      tokensCss: ":root{}",
    });
    renderers.cell = {
      typeKey: BOARD,
      rendererType: "frame",
      rendererSource: "export default function Board() { return null; }",
    };
  });
  afterEach(() => {
    renderers.status = { bundle: null, defaults: {}, installed: [] };
    renderers.modulesError = null;
    renderers.cellError = null;
  });

  it("runs the board under the header in the module frame, with no stop note", () => {
    answer = view({ type: "board" });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    const frames = out.match(/<iframe\b[^>]*>/gi) ?? [];
    expect(frames).toHaveLength(1);
    expect(frames[0]).toContain(`sandbox="${CELL_MODULE_FRAME_SANDBOX}"`);
    expect(out).not.toContain("This view is not drawn here yet");
    expect(out).not.toContain("Open in app");
    // The card reads wide around the drawn view.
    expect(out).toContain("data-reads-wide");
  });

  it("a layout the bundle does not draw keeps its card", () => {
    answer = view({ type: "calendar" });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out.match(/<iframe\b/gi) ?? []).toHaveLength(0);
    expect(out).toContain("This view is not drawn here yet");
  });

  it("a drawn board reads in the whole window: the bar, then the filled body, no card", () => {
    answer = view({ type: "board" });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain('data-reader="fill"');
    // The bar: the mark, the title, Share and the ⋯ menu.
    expect(out).toContain("<svg");
    expect(out).toMatch(/<h1[^>]*>Finding pipeline<\/h1>/);
    expect(out).toContain(">Share</button>");
    expect(out).not.toContain("Copy link");
    expect(out).toContain('aria-label="More about Finding pipeline"');
    // No receiver card around it: the card's page and its facts grid are gone.
    expect(out).not.toContain("min-h-screen");
    expect(out).not.toContain("<dl");
    // The frame runs once, under the bar.
    expect(out.indexOf("<iframe")).toBeGreaterThan(out.indexOf("</header>"));
  });

  it("beside another page, the same frame draws it under its name, with no reader window in the panel", () => {
    answer = view({ type: "board" });
    const out = renderToStaticMarkup(<ViewView id="v1" frame={BESIDE_FRAME} />);
    expect(out.match(/<iframe\b/gi) ?? []).toHaveLength(1);
    expect(out).toContain("Finding pipeline");
    expect(out).not.toContain("data-reader");
    expect(out).not.toContain("h-dvh");
  });

  // Catches: the card that names the view back under a failed draw: the
  // failure stands alone, with Try again and the basic look.
  it("a drawing that fails names its step and stands alone: Try again and the basic look", () => {
    answer = view({ type: "board" });
    renderers.cellError = {
      data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
    };
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    // Still the reader: the layout does not jump when a drawing fails.
    expect(out).toContain('data-reader="fill"');
    const body = out.slice(out.indexOf("</header>"));
    expect(body).toContain("Couldn’t draw this view");
    expect(body).toContain("Couldn’t load this renderer’s code.");
    expect(body).toContain("Show the basic look");
    expect(body).not.toContain("This view is not drawn here yet");
    expect(body).not.toContain("Open view in the app");
  });

  it("shared parts that fail to load: the failure alone too", () => {
    answer = view({ type: "board" });
    renderers.modulesError = {
      data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 },
    };
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    const body = out.slice(out.indexOf("</header>"));
    expect(body).toContain("Couldn’t load the renderer’s shared parts.");
    expect(body).toContain("SERVICE_UNAVAILABLE");
    expect(body).toContain("Show the basic look");
    expect(body).not.toContain("This view is not drawn here yet");
    expect(body).not.toContain("Open view in the app");
    expect(body.match(/<iframe\b/gi) ?? []).toHaveLength(0);
  });

  // Catches: the basic look saying nothing installed draws this layout when
  // the person chose it over the renderer that does.
  it("the basic look the person chose says so, never that nothing draws it", () => {
    answer = view({ type: "board" });
    writePick("view:v1", { pick: BASIC_PICK });
    try {
      const out = renderToStaticMarkup(<ViewView id="v1" />);
      expect(out.match(/<iframe\b/gi) ?? []).toHaveLength(0);
      expect(out).toContain("This view is not drawn here yet");
      expect(out).toContain("You chose the basic look for this view.");
      expect(out).not.toContain("Nothing installed here draws this layout");
    } finally {
      writePick("view:v1", null);
    }
  });

  it("an undrawn layout never opens the reader", () => {
    answer = view({ type: "calendar" });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).not.toContain("data-reader");
    expect(out).toContain("min-h-screen");
  });
});

describe("/open/view: no renderer bundle on this pod", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a pod admin reads it in ONE line inside the stop note, never a pill above it", () => {
    answer = view({ type: "board" });
    const out = renderToStaticMarkup(
      <ConsoleRoleProvider role="admin">
        <ViewView id="v1" />
      </ConsoleRoleProvider>
    );
    const card = out.indexOf("This view is not drawn here yet");
    const line = out.indexOf("Synap’s renderers aren’t on this pod.");
    expect(card).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(card);
    expect(out).not.toContain("Not drawn");
  });

  it("a member is not told about the pod's setup", () => {
    answer = view({ type: "board" });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("This view is not drawn here yet");
    expect(out).not.toContain("Synap’s renderers aren’t on this pod.");
  });

  it('no "Open in app" in the header', () => {
    answer = view({ type: "board" });
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).not.toContain("Open in app");
  });
});

describe("/open/view: a read that failed (dogfood, 17 Dec 2026)", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));
  afterEach(() => {
    viewError = null;
  });

  it("says Try again and holds the button that does it", () => {
    viewError = { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } };
    const out = renderToStaticMarkup(<ViewView id="v1" />);
    expect(out).toContain("This view couldn’t be loaded");
    expect(out).toContain("data-open-retry");
    expect(out).toContain("Try again");
  });

  it("not for a view that is not there or not yours: another try would not change it", () => {
    for (const code of ["NOT_FOUND", "FORBIDDEN"]) {
      viewError = { data: { code } };
      expect(renderToStaticMarkup(<ViewView id="v1" />)).not.toContain(
        "data-open-retry"
      );
    }
  });
});
