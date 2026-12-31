/**
 * An HTML page's update, opened on the page's own `/open` page through the
 * address a request sends there (`?change=<id>`), RENDERED through the real
 * document view (react-dom/server; pod-admin's vitest runs in node): the
 * door, the request body and its one bar, and the live page.
 *
 * Founder, 7 Dec 2026 (document 5b551dd2): the page was drawn TWICE, the
 * request's frame, its reason and note and Approve / Reject, then the live
 * page again under the bar; once approved, the reason and the note stayed
 * outside the fold and the live page was cut short. The cause: the request
 * the address named was placed by the waiting LIST alone, and after a
 * decision only the list was read again, so the request's own read (still
 * "waiting") was drawn above the object, verbs and all, the object under it.
 *
 *   - waiting: the page drawn ONCE, before the bar, nothing of it after;
 *     also when the waiting list has not caught up with the request;
 *   - read again after a decision: nothing guessed while it answers;
 *   - decided: ONE line with a door to the request's details (rule
 *     89d5beaa: the page has no history line), nothing else of the
 *     request, then the live page filling the window;
 *   - a decision on the page reads the request again.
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
  },
  presses: new Map<string, () => void>(),
  calls: { approve: [] as unknown[], refetched: [] as string[] },
  ids: {
    CHANGE: "11111111-1111-4111-8111-111111111111",
    DOC: "66666666-6666-4666-8666-666666666666",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

// The address a request sends to the page it changes.
vi.mock("next/navigation", () => ({
  usePathname: () => `/open/document/${ids.DOC}`,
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
    users: { me: { useQuery: () => ({ data: { locale: "en" } }) } },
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
        useQuery: () =>
          loaded({ items: state.waiting, pagination: { hasMore: false } }),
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
    documents: {
      // "Make a page": the door's mutation and a made page's source note
      // (not under test here; a page made from no document says nothing).
      madePages: {
        useQuery: () => ({ data: undefined, isError: false, refetch() {} }),
      },
      makePage: {
        useMutation: () => ({
          mutate() {},
          reset() {},
          isPending: false,
          isError: false,
          error: null,
          data: undefined,
        }),
      },
      pageSource: {
        useQuery: () => ({
          data: { madeFrom: null },
          isError: false,
          refetch() {},
        }),
      },
      // The version line under the title: still loading here, none drawn.
      versions: {
        list: {
          useQuery: () => ({ data: undefined, isError: false, refetch() {} }),
          useInfiniteQuery: () => ({
            data: undefined,
            isError: false,
            refetch() {},
            hasNextPage: false,
            isFetchingNextPage: false,
            fetchNextPage() {},
          }),
        },
      },
      get: { useQuery: () => loaded(state.document) },
      // The header's Share → Download a copy (not under test here).
      exportStatus: { useQuery: () => loaded({ pdfEngine: "off" }) },
      saveVersion: { useMutation: () => ({}) },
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
import { governanceReasonMark } from "@synap-core/types/proposals";
import { DocumentView } from "./document-view";
import { BESIDE_FRAME } from "../../_lib/beside/beside-frame";

const APPROVE = resolveActionLabel("approve");
const NOTE = "AGENT-NOTE-ABOUT-THE-PAGE";
const REASON_CODE = "UNTRUSTED_ORIGIN";
const REASON = governanceReasonMark(REASON_CODE)!.label;

const PAGE_HEAD =
  "<!doctype html><html><head><style>:root{--a:1}</style></head>";
const PAGE_BEFORE = `${PAGE_HEAD}<body><h1>OLD-HEADLINE</h1></body></html>`;
const PAGE_AFTER = `${PAGE_HEAD}<body><h1>NEW-HEADLINE</h1></body></html>`;

/** The page as the pod answers it now. */
const livePage = (content: string) => ({
  document: {
    id: ids.DOC,
    title: "D2 design preview",
    type: "html",
    size: content.length,
    workspaceId: null,
    updatedAt: null,
    storageKey: "k",
    storageUrl: null,
  },
  content,
  canEdit: false,
});

/** An agent's whole-page rewrite of the page, with its reason and its note. */
function pageReplace(status = "pending") {
  const payload = {
    id: ids.DOC,
    title: "D2 design preview",
    documentId: ids.DOC,
    ops: [{ op: "replace_all", content: PAGE_AFTER }],
    preview: [{ sectionId: null, title: null, before: "old", after: "new" }],
    baseVersion: 1,
  };
  return {
    id: ids.CHANGE,
    workspaceId: null,
    status,
    agentUserId: ids.AGENT,
    governanceReason: REASON_CODE,
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    targetType: "document",
    targetId: ids.DOC,
    targetName: "D2 design preview",
    proposalType: "update",
    createdAt: new Date(Date.now() - 3_600_000),
    data: {
      data: payload,
      changeType: "update",
      targetType: "document",
      ...(status === "approved"
        ? {
            materialized: {
              documentEdit: {
                documentId: ids.DOC,
                granularity: "body",
                changes: [
                  {
                    before: PAGE_BEFORE,
                    after: PAGE_AFTER,
                    title: null,
                    sectionId: null,
                  },
                ],
              },
            },
          }
        : {}),
    },
    request: {
      targetType: "document",
      targetId: ids.DOC,
      changeType: "update",
      data: payload,
    },
    review: { changes: [], reasoning: NOTE },
    ...(status === "approved"
      ? {
          landed: [
            {
              id: ids.DOC,
              kind: "document",
              name: "D2 design preview",
              role: "updated",
              next: null,
            },
          ],
        }
      : {}),
  };
}

const iframes = (html: string) => html.match(/<iframe\b[^>]*>/g) ?? [];
const BAR = "data-review-decision";
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = () => renderToStaticMarkup(<DocumentView id={ids.DOC} />);
/** The page's body, under the reader's bar. */
const body = (html: string) => html.slice(html.indexOf("<main"));
/** Where the page's own body (the live page) starts. */
const LIVE = "data-document-read";
const LOADING = "Loading the proposed change";

beforeEach(() => {
  setAmbientCatalogLocale("en");
  presses.clear();
  calls.approve.length = 0;
  calls.refetched.length = 0;
  state.proposals = {};
  state.fetching = false;
  state.waiting = [];
  state.document = livePage(PAGE_BEFORE);
});

/** The page drawn once, before the bar, nothing of it after the bar. */
function expectDrawnOnce(html: string) {
  const main = body(html);
  expect(iframes(main)).toHaveLength(1);
  const bar = main.indexOf(BAR);
  expect(bar).toBeGreaterThan(-1);
  expect(main.indexOf("<iframe")).toBeLessThan(bar);
  expect(iframes(main.slice(bar))).toHaveLength(0);
  // The proposed page, filling the reader; the live page is not drawn too.
  expect(main).toMatch(/data-frame-fill=""[^>]*>\s*<iframe\b/);
  expect(main).toContain("NEW-HEADLINE");
  expect(main).not.toContain("OLD-HEADLINE");
  // Its reason, its note, then the verbs.
  expect(main.indexOf(NOTE)).toBeLessThan(bar);
  expect(presses.has(APPROVE)).toBe(true);
}

describe("an HTML page's update, waiting, on the page's own /open page", () => {
  it("the waiting list holds it: the page drawn once, before the bar", () => {
    const p = pageReplace();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    expectDrawnOnce(render());
  });

  it("the waiting list has not caught up with it (a stale or failed read): still drawn once, in place, never above the page", () => {
    state.proposals[ids.CHANGE] = pageReplace();
    state.waiting = [];
    const html = render();
    expectDrawnOnce(html);
    expect(html).not.toContain("data-decided-line");
  });

  it("while its read is asked again (right after a decision), nothing is guessed: no verbs, no page twice", () => {
    state.proposals[ids.CHANGE] = pageReplace();
    state.waiting = [];
    state.fetching = true;
    const main = body(render());
    expect(main).not.toContain(BAR);
    expect(presses.has(APPROVE)).toBe(false);
    expect(iframes(main)).toHaveLength(0);
    expect(main).not.toContain(LIVE);
    expect(main).toContain(LOADING);
  });

  it("beside another page, the address is that page's: its ?change= opens nothing here", () => {
    const p = pageReplace();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    const html = renderToStaticMarkup(
      <DocumentView id={ids.DOC} frame={BESIDE_FRAME} />
    );
    expect(html).toContain("OLD-HEADLINE");
    expect(html).not.toContain(BAR);
    // In the panel, never the page's own window inside it.
    expect(html).toContain("D2 design preview");
    expect(html).not.toContain("data-reader");
  });

  it("deciding it on the page reads the request again, not only the list", async () => {
    const p = pageReplace();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    render();
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    await vi.waitFor(() => expect(calls.refetched).toContain(ids.CHANGE));
  });
});

describe("an HTML page's update, decided, on the page's own /open page", () => {
  beforeEach(() => {
    state.proposals[ids.CHANGE] = pageReplace("approved");
    state.document = livePage(PAGE_AFTER);
  });

  it("ONE line with a door to its details, nothing else of the request; then the live page, filling", () => {
    const main = body(render());
    expect(main).toContain('data-decided-line="approved"');
    const liveAt = main.indexOf(LIVE);
    expect(liveAt).toBeGreaterThan(main.indexOf("data-decided-line"));
    const top = main.slice(0, liveAt);
    expect(top).toContain(`data-request-details="${ids.CHANGE}"`);
    // Who asked, the change, the reason and the note: on its details page.
    expect(top).not.toContain("data-what-changed");
    expect(top).not.toContain("data-head-part");
    expect(main).not.toContain(NOTE);
    expect(text(main)).not.toContain(REASON);
    expect(main).not.toContain(BAR);
    expect(presses.has(APPROVE)).toBe(false);
    // Then the live page, once, filling the window.
    expect(iframes(main)).toHaveLength(1);
    const after = main.slice(liveAt);
    expect(after).toMatch(/data-frame-fill=""[^>]*>\s*<iframe\b/);
    expect(after).toContain("NEW-HEADLINE");
  });
});
