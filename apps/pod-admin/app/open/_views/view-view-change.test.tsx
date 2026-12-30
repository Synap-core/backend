/**
 * A WHITEBOARD change opened on its board's page (`/open/view/<viewId>
 * ?change=<id>`, plan b24e4f1a Track 1 slice 1), RENDERED through the real
 * view page (react-dom/server; pod-admin's vitest runs in node): the page
 * holds the changes waiting on the board's DOCUMENT (a board request's
 * target), the change is drawn in place of the board as the board's change
 * (`data-change-in-view="whiteboard"`), decided by the page's one bar.
 * A placement (no preview on the board yet) is not drawn as one.
 *
 * No renderer is installed here: the board's cell cannot draw the change,
 * so the page draws its own words for it; the frame's drawing is the app's
 * test (`whiteboard/proposed`).
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const { state, presses, calls, ids } = vi.hoisted(() => ({
  state: {
    /** `proposals.get` by id. */
    proposals: {} as Record<string, unknown>,
    /** `proposals.get` is being asked again (after a decision). */
    fetching: false,
    /** What `proposals.list` (pending, on this document) answers. */
    waiting: [] as unknown[],
    /** What `documents.get` answers: the page as it is now. */
    document: undefined as unknown,
    /** What `views.get` answers: the board. */
    view: undefined as unknown,
    /** The targets `proposals.list` was asked about. */
    listed: [] as string[],
  },
  presses: new Map<string, () => void>(),
  calls: { approve: [] as unknown[], refetched: [] as string[] },
  ids: {
    CHANGE: "11111111-1111-4111-8111-111111111111",
    DOC: "66666666-6666-4666-8666-666666666666",
    VIEW: "77777777-7777-4777-8777-777777777777",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

// The address a request sends to the page it changes.
vi.mock("next/navigation", () => ({
  usePathname: () => `/open/view/${ids.VIEW}`,
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(`change=${ids.CHANGE}`),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});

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

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    shares: (
      await import("../../_lib/object/share/__tests__/shares-trpc-double")
    ).sharesTrpcDouble(),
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
        useQuery: ({ targetId }: { targetId: string }) => {
          state.listed.push(targetId);
          return loaded({
            items: state.waiting,
            pagination: { hasMore: false },
          });
        },
      },
      get: {
        useQuery: ({ proposalId }: { proposalId: string }) => ({
          ...loaded(state.proposals[proposalId]),
          isFetching: state.fetching,
          refetch: () => calls.refetched.push(proposalId),
        }),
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
      repairOptions: {
        useQuery: () => loaded({ repairable: false, missingKind: "widget" }),
      },
      repair: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
    views: { get: { useQuery: () => loaded(state.view) } },
    flow: { of: { useQuery: () => loaded(undefined) } },
    documents: {
      get: { useQuery: () => loaded(state.document) },
      // The header's Share → Download a copy (not under test here).
      exportStatus: { useQuery: () => loaded({ pdfEngine: "off" }) },
      exportPdf: {
        useMutation: () => ({
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
    },
    renderers: {
      status: {
        useQuery: () => loaded({ bundle: null, defaults: {}, installed: [] }),
      },
      hostModules: { useQuery: () => loaded(undefined) },
    },
    profiles: {
      get: { useQuery: () => ({ data: undefined }) },
      getEffectiveRenderers: { useQuery: () => loaded(undefined) },
    },
    widgetDefinitions: {
      get: { useQuery: () => loaded(undefined) },
      listMeta: { useQuery: () => ({ data: [] }) },
    },
    workspaces: {
      list: { useQuery: () => ({ data: [] }) },
      get: { useQuery: () => ({ data: undefined }) },
      // Share with a person's act (not under test here).
      addMember: { useMutation: () => ({ mutateAsync: async () => ({}) }) },
    },
    focusSessions: { get: { useQuery: () => loaded(undefined) } },
    playbooks: { get: { useQuery: () => loaded(undefined) } },
    entities: { get: { useQuery: () => loaded(undefined) } },
    lifecycle: { statusOf: { useQuery: () => loaded(undefined) } },
    signals: {
      needsYou: { useQuery: () => loaded(undefined) },
      list: { useQuery: () => loaded({ signals: [] }) },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { ViewView } from "./view-view";

const APPROVE = resolveActionLabel("approve");
const BAR = "data-review-decision";
const IN_VIEW = 'data-change-in-view="whiteboard"';
/** The board's own card when no renderer draws it (the live board). */
const LIVE_CARD = "This view is not drawn here yet";

const board = {
  view: {
    id: ids.VIEW,
    name: "Launch board",
    type: "whiteboard",
    description: null,
    workspaceId: null,
    updatedAt: null,
    config: {},
    documentId: ids.DOC,
  },
};

/** An agent's request on the board, as the gate files it (target: its document). */
function boardRequest(changeType: string, data: Record<string, unknown>) {
  const payload = { viewId: ids.VIEW, documentId: ids.DOC, ...data };
  return {
    id: ids.CHANGE,
    workspaceId: null,
    status: "pending",
    agentUserId: ids.AGENT,
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    targetType: "whiteboard",
    targetId: ids.DOC,
    targetName: "Launch board",
    proposalType: changeType,
    createdAt: new Date(Date.now() - 3_600_000),
    data: { data: payload, changeType, targetType: "whiteboard" },
    request: {
      targetType: "whiteboard",
      targetId: ids.DOC,
      changeType,
      data: payload,
    },
    review: { changes: [] },
  };
}

const render = () => renderToStaticMarkup(<ViewView id={ids.VIEW} />);
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

beforeEach(() => {
  setAmbientCatalogLocale("en");
  presses.clear();
  state.proposals = {};
  state.fetching = false;
  state.waiting = [];
  state.listed = [];
  state.view = board;
});

describe("a board change, waiting, on the board's own page", () => {
  it("reads the changes waiting on the board's DOCUMENT, never on the view", () => {
    render();
    expect(state.listed).toContain(ids.DOC);
    expect(state.listed).not.toContain(ids.VIEW);
  });

  it("shapes changed: drawn in place of the board, as the board's change, the bar under it", () => {
    const p = boardRequest("update_shapes", {
      update: [{ shapeId: "shape:a", x: 40 }],
      shapeCount: 1,
    });
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    const html = render();
    expect(html).toContain(IN_VIEW);
    const bar = html.indexOf(BAR);
    expect(bar).toBeGreaterThan(html.indexOf(IN_VIEW));
    expect(presses.has(APPROVE)).toBe(true);
    // The live board is not drawn beside its change.
    expect(html).not.toContain(LIVE_CARD);
  });

  it("shapes removed: the same, and the page says what it removes when no cell draws it", () => {
    const p = boardRequest("delete_shapes", {
      shapeIds: ["shape:a", "shape:b"],
      shapeCount: 2,
    });
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    const html = render();
    expect(html).toContain(IN_VIEW);
    expect(text(html)).toContain("Removes 2 shapes from the board");
    expect(presses.has(APPROVE)).toBe(true);
  });

  it("a placement is not drawn as a board change (no preview yet)", () => {
    const p = boardRequest("place", {
      resources: [{ kind: "note", text: "Hi" }],
    });
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    expect(render()).not.toContain(IN_VIEW);
  });
});
