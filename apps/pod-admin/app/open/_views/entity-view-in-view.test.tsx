/**
 * An entity's update, opened on the entity's own `/open` page through the
 * address a request sends there (`?change=<id>`), RENDERED through the real
 * entity view (react-dom/server; pod-admin's vitest runs in node): the door,
 * the request body and its one bar, and the kind's detail cell drawn by the
 * real renderer resolution (`RenderedObject` → `CellByKey`), the frame
 * itself standing in as one marked element.
 *
 * Founder, 7 Dec 2026 ("the link to an update is a link to the view with,
 * inside of it, the update"; audit abacf276 slice S5): the change was drawn
 * as the REQUEST in the entity's place, a frame around it. Now the entity's
 * detail carries it:
 *
 *   - a detail cell that declared the `proposed` input (frame contract v9)
 *     is handed the fields the request sets and draws them;
 *   - a cell that did not declare it never runs: the shared field layer (the
 *     object reading) draws the change, each field marked;
 *   - no request frame, no chips: ONE line above the bar says who asked.
 *
 * Decided earlier and reached by its address (rule 89d5beaa, audit
 * 7b470540 §5): the entity's history line holds the request, so nothing is
 * drawn above the entity; an approved create opened on what it made shows
 * the entity alone, its ONE next-step mark the body's own (never "What it
 * made" listing this same entity with a second "Needs you").
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const { state, presses, calls, ids } = vi.hoisted(() => ({
  state: {
    /** `proposals.get` by id. */
    proposals: {} as Record<string, unknown>,
    /** What `proposals.list` (pending, on this entity) answers. */
    waiting: [] as unknown[],
    /** The detail cell as the pod answers it (`widgetDefinitions.get`). */
    cell: undefined as unknown,
    /** The renderer bundle's manifest, each module downloaded (decision a2e3315c). */
    manifest: undefined as unknown,
    /** The work read (`useWorkRead`): carries the entity's next move. */
    work: undefined as unknown,
    /** More of the entity: its kind's extra fields and their values. */
    extraDefs: [] as unknown[],
    extraProps: {} as Record<string, unknown>,
  },
  presses: new Map<string, () => void>(),
  calls: { approve: [] as unknown[] },
  ids: {
    CHANGE: "11111111-1111-4111-8111-111111111111",
    TASK: "77777777-7777-4777-8777-777777777777",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

// The address a request sends to the entity it changes.
vi.mock("next/navigation", () => ({
  usePathname: () => `/open/entity/${ids.TASK}`,
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(`change=${ids.CHANGE}`),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});

/* What the header and the body read on their own: not the point here. */
vi.mock("../../_lib/object/history/history-line", () => ({
  HistoryLine: () => null,
}));
vi.mock("../../_lib/object/content/renderer-switch", () => ({
  RendererSwitch: (p: { placement?: string }) =>
    createElement("span", { "data-switch": p.placement ?? "chip" }),
}));
vi.mock("../../_lib/object/views/work-section", () => ({
  useWorkRead: () => ({ query: { data: state.work } }),
  WorkSection: () => null,
}));
/* What the body draws after the record (the decided states reach them). */
vi.mock("../../_lib/object/surfaces-section", () => ({
  SurfacesSection: () => null,
}));
vi.mock("../../_lib/object/connected-objects", () => ({
  ConnectedObjects: () => null,
}));

/* The cell's sandboxed frame, as one element saying what it was handed. */
vi.mock("../../_lib/object/content/module-frame", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../_lib/object/content/module-frame")
  >()),
  ModuleFrame: (props: { proposed?: unknown; identity?: unknown }) =>
    createElement("div", {
      "data-module-frame": "",
      "data-proposed": JSON.stringify(props.proposed ?? null),
    }),
}));

/* Record each button's press under its text, and render the real one. */
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const key =
      (props["data-verb"] as string | undefined) ??
      (typeof props.children === "string" ? props.children : undefined);
    if (key && typeof props.onPress === "function") {
      presses.set(key, props.onPress as () => void);
    }
    return createElement(real.Button, props as never);
  };
  return { ...real, Button, addToast: () => "", closeToast() {} };
});

const loaded = (data: unknown) => ({
  data,
  isLoading: false,
  isFetching: false,
  error: null,
  isError: false,
  refetch() {},
});

/** The task's kind, read with the entity. */
const TASK_DEFS = [{ slug: "owner", valueType: "string" }];
const DETAIL_CELL = "cell:acme:task-detail";

vi.mock("../../../lib/trpc", async () => ({
  POD_URL: "",
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({
      client: {},
      proposals: {
        invalidate() {},
        get: { getData: () => undefined, invalidate() {} },
        list: { invalidate() {} },
        approvalProgress: { invalidate() {} },
      },
      activity: { list: { invalidate() {} } },
      signals: { invalidate() {} },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useQueries: () => [],
    proposals: {
      list: {
        useQuery: () =>
          loaded({ items: state.waiting, pagination: { hasMore: false } }),
      },
      get: {
        useQuery: ({ proposalId }: { proposalId: string }) =>
          loaded(state.proposals[proposalId]),
      },
      source: {
        useQuery: () => ({
          data: {
            targets: [{ kind: "agent", id: ids.AGENT, label: "Claude-code" }],
          },
          isFetched: true,
        }),
      },
      approve: {
        useMutation: () => ({
          mutate: (input: unknown) => calls.approve.push(input),
          mutateAsync: async (input: unknown) => {
            calls.approve.push(input);
            return {};
          },
          isPending: false,
        }),
      },
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      revert: {
        useMutation: () => ({
          mutateAsync: async () => ({ success: true }),
          isPending: false,
        }),
      },
      reopen: {
        useMutation: () => ({
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      revise: { useMutation: () => ({ mutate() {}, isPending: false }) },
      offers: { useQuery: () => loaded(undefined) },
      approvalProgress: { useQuery: () => loaded(null) },
    },
    // The entity as it is now (its page and the request's layer share it).
    entities: {
      get: {
        useQuery: () =>
          loaded({
            entity: {
              id: ids.TASK,
              title: "Ship the onboarding",
              profileSlug: "task",
              workspaceId: null,
              documentId: null,
              properties: { owner: "OWNER-BEFORE", ...state.extraProps },
              updatedAt: new Date(),
            },
            profile: { slug: "task", displayName: "Task" },
            effectiveProperties: [...TASK_DEFS, ...state.extraDefs],
          }),
      },
    },
    // The task kind's detail is bound to an installed frame cell.
    renderers: {
      status: {
        useQuery: () =>
          loaded({
            bundle: {
              slug: "synap-renderers",
              version: "1",
              setSha256: "s1",
              reactVersion: "19.2.3",
            },
            defaults: {},
            installed: [
              {
                key: DETAIL_CELL,
                runtime: "frame",
                contentKind: "entity-detail",
                viewTypes: [],
              },
            ],
          }),
      },
      hostModuleManifest: { useQuery: () => loaded(state.manifest) },
    },
    profiles: {
      get: { useQuery: () => ({ data: undefined }) },
      getEffectiveRenderers: {
        useQuery: () =>
          loaded({
            "entity-detail": { kind: "cell", cellKey: DETAIL_CELL, props: {} },
            sources: { "entity-detail": "profile" },
          }),
      },
    },
    widgetDefinitions: {
      get: { useQuery: () => loaded(state.cell) },
      listMeta: { useQuery: () => ({ data: [] }) },
    },
    documents: { get: { useQuery: () => loaded(undefined) } },
    lifecycle: { statusOf: { useQuery: () => loaded(undefined) } },
    signals: {
      needsYou: { useQuery: () => loaded(undefined) },
      list: { useQuery: () => loaded({ signals: [] }) },
    },
    workspaces: {
      list: { useQuery: () => ({ data: [] }) },
      get: { useQuery: () => ({ data: undefined }) },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { forgetHostModules } from "../../_lib/object/content/use-host-modules";
import { installHostModulesForTest } from "../../_lib/object/content/host-modules-fixture";
import { nextStepOf } from "../../_lib/object/next-step-model";
import { EntityView } from "./entity-view";

const APPROVE = resolveActionLabel("approve");
const BAR = "data-review-decision";

/** The detail cell's stored definition; `declares` adds the `proposed` input. */
const detailCell = (declares: boolean) => ({
  typeKey: DETAIL_CELL,
  rendererType: "frame",
  rendererSource: "export default function Detail() { return null; }",
  workspaceId: null,
  ...(declares ? { defaultConfig: { inputs: ["proposed"] } } : {}),
});

/** An agent's update of the task's owner. */
function ownerUpdate() {
  const payload = { properties: { owner: "OWNER-AS-ASKED" } };
  return {
    id: ids.CHANGE,
    workspaceId: null,
    targetType: "entity",
    targetId: ids.TASK,
    targetName: "Ship the onboarding",
    proposalType: "update",
    status: "pending",
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: { data: payload, changeType: "update", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: ids.TASK,
      changeType: "update",
      data: payload,
    },
    review: {
      changes: [
        {
          path: "properties.owner",
          label: "Owner",
          operation: "update",
          before: "OWNER-BEFORE",
          after: "OWNER-AS-ASKED",
        },
      ],
    },
  };
}

const render = () => renderToStaticMarkup(<EntityView id={ids.TASK} />);
/** The entity's view carrying the change: from its mark to the bar. */
const viewOf = (html: string) =>
  html.slice(
    html.indexOf('data-change-in-view="entity"'),
    html.indexOf(BAR) > -1 ? html.indexOf(BAR) : undefined
  );
const frames = (html: string) =>
  [...html.matchAll(/data-module-frame="" data-proposed="([^"]*)"/g)].map(
    (m) => JSON.parse(m[1]!.replace(/&quot;/g, '"')) as unknown
  );

beforeEach(async () => {
  setAmbientCatalogLocale("en");
  forgetHostModules();
  state.manifest = await installHostModulesForTest({
    react: "r",
    reactDom: "rd",
    reactDomClient: "rdc",
    jsxRuntime: "jsx",
    tokensCss: ":root{}",
  });
  presses.clear();
  calls.approve.length = 0;
  const p = ownerUpdate();
  state.proposals = { [ids.CHANGE]: p };
  state.waiting = [p];
  state.cell = detailCell(false);
  state.work = undefined;
});

describe("an entity's update, waiting, inside the entity's own view", () => {
  it("a detail cell that declared `proposed` is handed the fields the request sets, and draws them", () => {
    state.cell = detailCell(true);
    const html = render();
    expect(html).toContain('data-change-in-view="entity"');
    const view = viewOf(html);
    const handed = frames(view);
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({
      op: "update",
      fields: [
        {
          path: "properties.owner",
          op: "change",
          before: "OWNER-BEFORE",
          after: "OWNER-AS-ASKED",
        },
      ],
    });
  });

  it("a cell that did not declare it never runs: the shared field layer draws the change", () => {
    const html = render();
    const view = viewOf(html);
    expect(frames(html)).toHaveLength(0);
    expect(view.startsWith('data-change-in-view="entity"')).toBe(true);
    // The shared field layer (the record reading), inside the entity's view.
    expect(view).toContain("data-proposed-record=");
    expect(view).toContain('data-record-field="properties.owner"');
    expect(view).toContain("OWNER-AS-ASKED");
    expect(view).toContain("OWNER-BEFORE");
  });

  it("no request around it: no frame, no chips; ONE line above the bar says who asked", () => {
    const html = render();
    expect(html).not.toContain("data-proposed-frame");
    expect(html).not.toContain("data-story-node");
    expect(html).not.toContain("data-story-head");
    const view = html.slice(html.indexOf('data-change-in-view="entity"'));
    const line = view.indexOf("data-change-line");
    expect(line).toBeGreaterThan(view.indexOf("data-change-view"));
    expect(view.indexOf(BAR)).toBeGreaterThan(line);
    expect(view.slice(line, view.indexOf(BAR))).toContain("Claude-code");
  });

  it("the bar on the page decides it, for this request", async () => {
    render();
    expect(presses.has(APPROVE)).toBe(true);
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.approve[0]).toMatchObject({ proposalId: ids.CHANGE });
  });
});

/** The task an approved create made, its next step owed by the person. */
function approvedCreate() {
  const payload = {
    title: "Ship the onboarding",
    properties: { owner: "Ada" },
  };
  const owed = {
    action: "answer",
    reason: "owed_slot",
    sessionId: ids.AGENT,
  };
  return {
    ...ownerUpdate(),
    status: "approved",
    reviewedAt: new Date(Date.now() - 60_000),
    targetId: null,
    proposalType: "create",
    data: { data: payload, changeType: "create", targetType: "entity" },
    request: { targetType: "entity", changeType: "create", data: payload },
    review: { changes: [] },
    landed: [
      {
        id: ids.TASK,
        kind: "entity",
        name: "Ship the onboarding",
        role: "created",
        profileSlug: "task",
        next: owed,
      },
    ],
  };
}

describe("an approved create, opened on the entity it made (by its address)", () => {
  beforeEach(() => {
    state.proposals = { [ids.CHANGE]: approvedCreate() };
    state.waiting = [];
    // The entity's own next step: an answer the person owes.
    state.work = [
      {
        nextMove: {
          kind: "owed_slot",
          actor: "user",
          label: "Answer the brief",
          sessionId: ids.AGENT,
        },
      },
    ];
  });

  it("the entity alone: nothing of the request above it, its history line holds it", () => {
    const html = render();
    expect(html).not.toContain("data-decided-line");
    expect(html).not.toContain("data-made");
    expect(html).not.toContain("data-start-work");
    expect(html).not.toContain("data-what-changed");
    expect(html).not.toContain('data-verb="undo"');
  });

  it("ONE next-step mark on the page: the entity's own", () => {
    const html = render();
    expect(html.split("data-next-step").length - 1).toBe(1);
    expect(html.split("Answer the brief").length - 1).toBe(1);
    // Its mark ("Needs you"), said once: never again on a row of the request.
    const mark = nextStepOf(
      { kind: "entity", id: ids.TASK },
      { action: "answer", reason: "owed_slot" },
      "row"
    )!.pill.label;
    expect(html.split(`>${mark}<`).length - 1).toBe(1);
  });
});

describe("the record's header (page grammar §5, §7)", () => {
  const STATUS_DEF = {
    slug: "status",
    valueType: "string",
    constraints: { enum: ["open", "fixing", "closed"] },
  };
  // The object's own header (the receiver card's shell has one too).
  const start = (html: string) =>
    html.lastIndexOf("<header", html.indexOf("data-header-title"));
  const header = (html: string) =>
    html.slice(start(html), html.indexOf("</header>", start(html)));
  const after = (html: string) =>
    html.slice(html.indexOf("</header>", start(html)));
  const needsYou = nextStepOf(
    { kind: "entity", id: ids.TASK },
    { action: "answer", reason: "owed_slot" },
    "row"
  )!.pill.label;

  beforeEach(() => {
    // The page as an approved create left it (its request decided earlier).
    state.proposals = { [ids.CHANGE]: approvedCreate() };
    state.waiting = [];
    state.work = [
      {
        nextMove: {
          kind: "owed_slot",
          actor: "user",
          label: "Answer the brief",
          sessionId: ids.AGENT,
        },
      },
    ];
    state.extraDefs = [STATUS_DEF];
    state.extraProps = { status: "open" };
  });
  afterEach(() => {
    state.extraDefs = [];
    state.extraProps = {};
  });

  it("carries ONE status chip, the lifecycle status, and the body never repeats it", () => {
    const html = renderToStaticMarkup(<EntityView id={ids.TASK} />);
    expect(header(html).split(">Open<").length - 1).toBe(1);
    // Not a status row in the facts, and no second mark beside the next step.
    expect(after(html)).not.toContain(">Open<");
    expect(html).not.toContain(`>${needsYou}<`);
    // The next step itself stays, with its words.
    expect(after(html)).toContain("Answer the brief");
  });

  it("with no lifecycle status, its next step's mark is the one chip", () => {
    state.extraDefs = [];
    state.extraProps = {};
    const html = renderToStaticMarkup(<EntityView id={ids.TASK} />);
    expect(header(html).split(`>${needsYou}<`).length - 1).toBe(1);
    expect(after(html)).not.toContain(`>${needsYou}<`);
  });

  it("holds the renderer choice in its ⋯ menu, last on the row, and ONE Open in app", () => {
    const html = renderToStaticMarkup(<EntityView id={ids.TASK} />);
    const top = header(html);
    expect(top).toContain('data-switch="menu"');
    expect(top).not.toContain('data-switch="chip"');
    expect(top.indexOf('data-switch="menu"')).toBeGreaterThan(
      top.indexOf("Open in app")
    );
    // The next step opens its session here, not a second "Open in app".
    expect(top).toContain("Open in app");
    expect(after(html)).not.toContain("Open in app");
    expect(after(html)).toContain(`/open/session/${ids.AGENT}`);
  });
});
