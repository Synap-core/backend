/**
 * A DOCUMENT CREATE still waiting, opened on the id its filer reserved
 * (`proposalOpenTarget`, founder 15 Dec 2026: pending creates open on the
 * object page), RENDERED through the real document view (react-dom/server;
 * pod-admin's vitest runs in node). No row exists under the id yet
 * (`documents.get` answers NOT_FOUND):
 *
 *   - a create of it waits: the document not created yet, its proposed name,
 *     a mark in words, the proposed body and its one bar (decided whole);
 *     never the named card of a document that is not there;
 *   - the reads that say which still answer: a wait, no "not found" flash;
 *   - refused: the decided line and one sentence, no bar;
 *   - approved here, the document read again: a wait, then its own page;
 *   - negative controls: nothing would create it, or a create of another
 *     id: the named card, as before.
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
    /** What `proposals.list` (pending, on this id) answers. */
    waiting: [] as unknown[],
    /** `proposals.list` has not answered yet. */
    listLoading: false,
    /** What `documents.get` answers when a row exists. */
    document: undefined as unknown,
    /** `documents.get` answers NOT_FOUND: no row under the id. */
    documentMissing: true,
    /** `documents.get` is being asked again. */
    documentFetching: false,
    /** The address's query string. */
    search: "",
  },
  presses: new Map<string, () => void>(),
  calls: {
    approve: [] as unknown[],
    refetched: [] as string[],
    /** Every `proposals.get` the page and its parts ask (enabled or not). */
    gets: [] as { proposalId: string; enabled: boolean }[],
  },
  ids: {
    CHANGE: "11111111-1111-4111-8111-111111111111",
    DOC: "66666666-6666-4666-8666-666666666666",
    OTHER: "77777777-7777-4777-8777-777777777777",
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
  useSearchParams: () => new URLSearchParams(state.search),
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
      documents: { versions: { list: { invalidate() {} } } },
      signals: { invalidate() {} },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useQueries: () => [],
    proposals: {
      list: {
        useQuery: () =>
          state.listLoading
            ? { ...loaded(undefined), isLoading: true }
            : loaded({ items: state.waiting, pagination: { hasMore: false } }),
      },
      get: {
        useQuery: (
          { proposalId }: { proposalId: string },
          opts?: { enabled?: boolean }
        ) => {
          calls.gets.push({ proposalId, enabled: opts?.enabled !== false });
          return {
            ...loaded(state.proposals[proposalId]),
            isFetching: state.fetching,
            refetch: () => calls.refetched.push(proposalId),
          };
        },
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
      get: {
        useQuery: () =>
          state.documentMissing
            ? {
                data: undefined,
                isLoading: false,
                isFetching: state.documentFetching,
                isError: true,
                error: {
                  message: "Document not found",
                  data: { code: "NOT_FOUND" },
                },
                refetch: () => calls.refetched.push("document"),
              }
            : loaded(state.document),
      },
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
    },
    focusSessions: { get: { useQuery: () => loaded(undefined) } },
    // The named card a document the reader cannot read gets (`BounceView`).
    diagnose: { resolveOpen: { useQuery: () => loaded(null) } },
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
import { DocumentView } from "./document-view";

const APPROVE = resolveActionLabel("approve");
const TITLE = "Launch brief";
const BODY = "LAUNCH-BRIEF-BODY-TEXT";
const BAR = "data-review-decision";
const NOT_CREATED = "Not created yet";
const WAITING_SENTENCE = "This document does not exist yet.";
const DECIDED_SENTENCE = "This document does not exist.";
/** The page's not-created state (waiting or decided). */
const UNCREATED = "data-document-not-created";
/** The page's wait: its skeleton, named for assistive tech (`OpenLoading`). */
const LOADING = 'aria-label="Loading document…"';

/** An agent's create of a document, under the id it reserved. */
function docCreate(status = "pending", targetId = ids.DOC) {
  const payload = {
    id: targetId,
    title: TITLE,
    type: "markdown",
    content: `# ${TITLE}\n\n${BODY}`,
    url: null,
    workspaceId: null,
  };
  return {
    id: ids.CHANGE,
    workspaceId: null,
    status,
    agentUserId: ids.AGENT,
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    // The pod's answer (`revertableForRow`): a waiting document create is
    // predicted undoable (its row is written under `targetId`), so Approve
    // applies in one press; a refused one has nothing to undo.
    revertable: status === "pending" || status === "approved",
    targetType: "document",
    targetId,
    targetName: TITLE,
    proposalType: "create",
    createdAt: new Date(Date.now() - 3_600_000),
    data: { data: payload, changeType: "create", targetType: "document" },
    request: {
      targetType: "document",
      targetId,
      changeType: "create",
      data: payload,
    },
    // What the pod's read computes for a create (as on the request page).
    review: {
      changes: [
        { path: "title", label: "Title", operation: "create", after: TITLE },
        {
          path: "content",
          label: "Content",
          operation: "create",
          after: payload.content,
        },
      ],
      reasoning: null,
    },
  };
}

const render = () => renderToStaticMarkup(<DocumentView id={ids.DOC} />);
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

beforeEach(() => {
  setAmbientCatalogLocale("en");
  presses.clear();
  calls.approve.length = 0;
  calls.refetched.length = 0;
  calls.gets.length = 0;
  state.proposals = {};
  state.fetching = false;
  state.waiting = [];
  state.listLoading = false;
  state.document = undefined;
  state.documentMissing = true;
  state.documentFetching = false;
  state.search = `change=${ids.CHANGE}`;
});

describe("a document create waiting, opened on the id it reserved", () => {
  beforeEach(() => {
    const p = docCreate();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
  });

  it("the document not created yet: its name, the mark in words, the proposed body, then the one bar", () => {
    const html = render();
    const words = text(html);
    expect(words).toContain(TITLE);
    expect(words).toContain(NOT_CREATED);
    expect(html).toContain(BODY);
    const bar = html.indexOf(BAR);
    expect(bar).toBeGreaterThan(-1);
    expect(html.indexOf(BODY)).toBeLessThan(bar);
    expect(presses.has(APPROVE)).toBe(true);
    // Never the named card of a document that is not there.
    expect(words).not.toContain("No page yet");
    expect(words).not.toMatch(/not found|isn.t here/i);
  });

  it("also opened from the chip (no `?change=`): the chip, and the sentence where the body goes", () => {
    state.search = "";
    const html = render();
    expect(html).toContain('data-proposed-changes="chip"');
    expect(html).toContain('data-document-not-created="waiting"');
    expect(text(html)).toContain(WAITING_SENTENCE);
    expect(html).not.toContain(BAR);
  });

  it("approving it on the page sends the one approval and reads the document again", async () => {
    render();
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.approve[0]).toMatchObject({ proposalId: ids.CHANGE });
    // The request and the document are both read again.
    await vi.waitFor(() => expect(calls.refetched).toContain(ids.CHANGE));
    await vi.waitFor(() => expect(calls.refetched).toContain("document"));
  });
});

describe("while the reads that say which answer", () => {
  it("the waiting list has not answered: a wait, no not-found", () => {
    state.listLoading = true;
    const html = render();
    expect(html).not.toContain(UNCREATED);
    expect(text(html)).not.toContain(NOT_CREATED);
    expect(html).toContain(LOADING);
  });

  it("approved here, the document read again: a wait, never the named card", () => {
    state.proposals[ids.CHANGE] = docCreate("approved");
    state.documentFetching = true;
    const html = render();
    expect(html).not.toContain(UNCREATED);
    expect(html).toContain(LOADING);
  });
});

describe("a document create refused, named by the address", () => {
  it("its decided line and one sentence, the mark in words, no bar", () => {
    state.proposals[ids.CHANGE] = docCreate("rejected");
    const html = render();
    const words = text(html);
    expect(html).toContain('data-decided-line="rejected"');
    expect(words).toContain("Not created");
    expect(words).not.toContain(NOT_CREATED);
    expect(html).toContain('data-document-not-created="decided"');
    expect(words).toContain(DECIDED_SENTENCE);
    expect(html).not.toContain(BAR);
    expect(presses.has(APPROVE)).toBe(false);
  });
});

describe("negative controls: nothing would create this id", () => {
  it("nothing waits and the address names nothing: the named card, as before", () => {
    state.search = "";
    const html = render();
    expect(html).not.toContain(UNCREATED);
    expect(text(html)).not.toContain(NOT_CREATED);
    expect(html).not.toContain(LOADING);
  });

  it("a create of ANOTHER id: the named card, never that create here", () => {
    state.search = "";
    state.waiting = [docCreate("pending", ids.OTHER)];
    const html = render();
    expect(html).not.toContain(UNCREATED);
    expect(html).not.toContain(BODY);
    expect(html).not.toContain(LOADING);
  });

  it("the document exists: its own page, never the not-created state", () => {
    state.search = "";
    state.documentMissing = false;
    state.document = {
      document: {
        id: ids.DOC,
        title: TITLE,
        type: "markdown",
        size: 10,
        workspaceId: null,
        updatedAt: null,
        storageKey: "k",
        storageUrl: null,
      },
      content: "LIVE-BODY",
      canEdit: false,
    };
    const html = render();
    expect(html).toContain("LIVE-BODY");
    expect(text(html)).not.toContain(NOT_CREATED);
    expect(html).not.toContain(LOADING);
    // The page of a document that exists reads no request: the not-created
    // read is asked only under an id with no row.
    expect(calls.gets).toEqual([]);
  });
});
