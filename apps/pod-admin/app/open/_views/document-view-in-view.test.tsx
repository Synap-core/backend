/**
 * A Markdown document's update, opened on the document's own `/open` page
 * through the address a request sends there (`?change=<id>`), RENDERED
 * through the real document view (react-dom/server; pod-admin's vitest runs
 * in node): the door, the request body and its one bar, the live document.
 *
 * Founder, 7 Dec 2026 ("the link to an update is a link to the view with,
 * inside of it, the update"; audit abacf276 slice S3): the change was drawn
 * as the REQUEST in the document's place, its frame around it, the page
 * still laid out for the editor it unmounted. Now the document's own view
 * carries it:
 *
 *   - waiting: the document itself at the reader's measure, inserted and
 *     removed text marked where it applies, the far paragraphs still there,
 *     then ONE line above the bar (who asked, the note folded); no request
 *     frame, no chips, no Read · Source switch, the editor not mounted;
 *   - the bar decides it, for this request;
 *   - decided: one slim line, then the document as it is now.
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
    /** What `documents.get` answers: the document as it is now. */
    document: undefined as unknown,
    /** What `renderers.status` answers. */
    renderers: undefined as unknown,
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
      // Synap's renderers are on this pod: its document editor draws text.
      status: { useQuery: () => loaded(state.renderers) },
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
import { DocumentView } from "./document-view";

const APPROVE = resolveActionLabel("approve");
const NOTE = "AGENT-NOTE-ABOUT-THE-GUIDE";
const DOC_CELL = "cell:synap-renderers:document";

/** A pod with Synap's renderers: its document editor draws a text document. */
const EDITOR_ON_POD = {
  bundle: {
    slug: "synap-renderers",
    version: "1",
    setSha256: "s1",
    reactVersion: "19.2.3",
  },
  defaults: { document: "document" },
  installed: [
    {
      key: DOC_CELL,
      runtime: "frame",
      contentKind: "document",
      viewTypes: [],
    },
  ],
};

const BEFORE = "Invite your team by email from Settings.";
const AFTER = "Invite your team from Settings and Members.";
/** The live Markdown document the edit is placed in. */
const guide = (middle: string) =>
  ["# Onboarding guide", middle, "LAST-PARAGRAPH pay monthly."].join("\n\n");

const liveDocument = (content: string) => ({
  document: {
    id: ids.DOC,
    title: "Onboarding guide",
    type: "markdown",
    size: content.length,
    workspaceId: null,
    updatedAt: null,
    storageKey: "k",
    storageUrl: null,
  },
  content,
  canEdit: true,
});

/** An agent's edit of one paragraph, with its note. */
function guideEdit(status = "pending") {
  const payload = {
    id: ids.DOC,
    title: "Onboarding guide",
    documentId: ids.DOC,
    ops: [{ op: "replace_section", sectionId: "s1", content: AFTER }],
    preview: [{ sectionId: null, title: null, before: BEFORE, after: AFTER }],
    baseVersion: 1,
  };
  return {
    id: ids.CHANGE,
    workspaceId: null,
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    targetType: "document",
    targetId: ids.DOC,
    targetName: "Onboarding guide",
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
                granularity: "section",
                changes: [
                  {
                    before: BEFORE,
                    after: AFTER,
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
              name: "Onboarding guide",
              role: "updated",
              next: null,
            },
          ],
        }
      : {}),
  };
}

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
const iframes = (html: string) => html.match(/<iframe\b[^>]*>/g) ?? [];

beforeEach(() => {
  setAmbientCatalogLocale("en");
  presses.clear();
  calls.approve.length = 0;
  calls.refetched.length = 0;
  state.proposals = {};
  state.fetching = false;
  state.waiting = [];
  state.document = liveDocument(guide(BEFORE));
  state.renderers = EDITOR_ON_POD;
});

describe("a Markdown document's update, waiting, inside the document's own view", () => {
  beforeEach(() => {
    const p = guideEdit();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
  });

  it("the document itself, its edit marked where it applies, at the reader's measure", () => {
    const html = render();
    const main = body(html);
    // The page reads as a document, not as the editor's fill.
    expect(html).toContain('data-reader="document"');
    const view = main.slice(main.indexOf('data-change-in-view="document"'));
    expect(main).toContain('data-change-in-view="document"');
    // The whole document, the change where it happens.
    const doc = view.slice(view.indexOf("data-change-view"));
    expect(doc).toContain("data-document-inline");
    expect(doc).toMatch(/<del[^>]*>.*email/);
    expect(doc).toMatch(/<ins[^>]*>.*Members/);
    expect(text(doc)).toContain("Onboarding guide");
    expect(text(doc)).toContain("LAST-PARAGRAPH");
  });

  it("no request around it: no frame, no story, no Read · Source, no editor", () => {
    const html = render();
    const main = body(html);
    expect(main).not.toContain("data-proposed-frame");
    expect(main).not.toContain("data-story-node");
    expect(html).not.toContain("data-document-read");
    expect(iframes(main)).toHaveLength(0);
    // The bar's Read · Source switch is not offered over a change.
    expect(html).not.toContain("How to show this document");
  });

  it("its metadata is ONE line above the bar: who asked, the note folded; no chips, no sections", () => {
    const main = body(render());
    const doc = main.indexOf("data-change-view");
    const line = main.indexOf("data-change-line");
    const bar = main.indexOf(BAR);
    expect(doc).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(doc);
    expect(bar).toBeGreaterThan(line);
    const one = main.slice(line, bar);
    expect(text(one)).toContain("Claude-code");
    // The note is folded in that line, never a section of its own.
    expect(one).toMatch(/<details[^>]*data-change-note[^>]*>/);
    expect(one).toContain(NOTE);
    expect(main.split(NOTE)).toHaveLength(2);
    expect(main).not.toContain("data-story-head");
    expect(main).not.toContain("data-review-note");
  });

  it("the bar on the page decides it, for this request", async () => {
    render();
    expect(presses.has(APPROVE)).toBe(true);
    presses.get(APPROVE)!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.approve[0]).toMatchObject({ proposalId: ids.CHANGE });
  });
});

describe("a Markdown document's update, decided, on the document's own page", () => {
  beforeEach(() => {
    state.proposals[ids.CHANGE] = guideEdit("approved");
    state.document = liveDocument(guide(AFTER));
  });

  it("one slim line, then the document as it is now; nothing to decide", () => {
    const main = body(render());
    const line = main.indexOf('data-decided-line="approved"');
    const live = main.indexOf("data-document-read");
    expect(line).toBeGreaterThan(-1);
    expect(live).toBeGreaterThan(line);
    expect(text(main.slice(live))).toContain("Members");
    expect(main).not.toContain("data-change-in-view");
    expect(main).not.toContain(BAR);
    expect(presses.has(APPROVE)).toBe(false);
  });
});
