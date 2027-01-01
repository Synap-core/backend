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
 *
 * Founder, 27 Dec 2026: when the installed editor draws an edit
 * (`proposed-edit`), the page opens on the change by itself, in the editor's
 * place.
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
    /** What `widgetDefinitions.get` answers: the installed document cell. */
    cell: undefined as unknown,
    /** `?change=`: the request the address names. */
    named: true,
  },
  presses: new Map<string, () => void>(),
  calls: {
    approve: [] as unknown[],
    revise: [] as unknown[],
    refetched: [] as string[],
  },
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
  useSearchParams: () =>
    new URLSearchParams(state.named ? `change=${ids.CHANGE}` : ""),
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

// The ⋯ menu has its own test (`document-more-menu.dom.test.tsx`).
vi.mock("../../_lib/object/document-delete/document-more-menu", () => ({
  DocumentMoreMenu: ({ documentId }: { documentId: string }) => (
    <i data-more-menu={documentId} />
  ),
}));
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
      revise: {
        useMutation: () => ({
          // Recorded, and answered: the approve that follows it is sent.
          mutate: (input: unknown, opts?: { onSuccess?: () => void }) => {
            calls.revise.push(input);
            opts?.onSuccess?.();
          },
          isPending: false,
        }),
      },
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
      get: { useQuery: () => loaded(state.cell) },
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
import { CELL_FRAME_INPUTS_CONFIG_KEY } from "@synap-core/types/cell-bridge";
import { DocumentView } from "./document-view";
import { DecisionBar } from "../../_lib/request/decision-bar";
import type { ProposalReviewData } from "../../proposal/[id]/ProposalReviewCard";
import { documentChanges } from "../../_lib/object/content/document-changes-model";
import {
  hunkCounts,
  hunkReviewOf,
  planHunkDecisions,
  type HunkDecision,
} from "../../proposal/[id]/document-hunks-model";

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
  calls.revise.length = 0;
  calls.refetched.length = 0;
  state.proposals = {};
  state.fetching = false;
  state.waiting = [];
  state.document = liveDocument(guide(BEFORE));
  state.renderers = EDITOR_ON_POD;
  state.cell = undefined;
  state.named = true;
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

/* ── Decided change by change ─────────────────────────────────────────── */

const TWO = {
  before: ["# Onboarding guide", "A one.", "B two.", "C three."].join("\n\n"),
  after: ["# Onboarding guide", "A uno.", "B two.", "C tres."].join("\n\n"),
};

/** An agent's edit of two paragraphs, drafted on revision 3 of the document. */
function twoChangeEdit() {
  const payload = {
    documentId: ids.DOC,
    ops: [
      { op: "replace_text", old: "A one.", new: "A uno." },
      { op: "replace_text", old: "C three.", new: "C tres." },
    ],
    preview: [
      {
        sectionId: null,
        title: null,
        before: "A one.\n\nB two.\n\nC three.",
        after: "A uno.\n\nB two.\n\nC tres.",
      },
    ],
    baseRevision: 3,
  };
  const p = guideEdit() as Record<string, unknown>;
  return {
    ...p,
    revisionHistory: [],
    data: { data: payload, changeType: "update", targetType: "document" },
    request: { ...(p.request as object), data: payload },
  };
}

const atRevision = (content: string, contentRevision: number) => {
  const read = liveDocument(content);
  return { ...read, document: { ...read.document, contentRevision } };
};

describe("a document edit of two changes, decided change by change on the document", () => {
  beforeEach(() => {
    const p = twoChangeEdit();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    state.document = atRevision(TWO.before, 3);
  });

  it("each change carries its own Approve / Reject, after it, in order", () => {
    const main = body(render());
    const first = main.indexOf('data-hunk="0"');
    const second = main.indexOf('data-hunk="1"');
    expect(first).toBeGreaterThan(main.indexOf("uno"));
    expect(second).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(main.indexOf("tres"));
    expect(main).toContain('aria-label="Change 1 of 2"');
    // Toggles, said in words, never by colour alone: undecided, nothing said.
    expect(main.match(/aria-pressed="false"/g)?.length).toBeGreaterThanOrEqual(
      4
    );
    expect(main).not.toContain("data-hunk-state");
    expect(presses.has("hunk-approve:0")).toBe(true);
    expect(presses.has("hunk-reject:1")).toBe(true);
  });

  it("the bar offers Approve all and Reject all, with the live counts", () => {
    const main = body(render());
    const bar = main.slice(main.indexOf(BAR));
    expect(text(bar)).toContain("Approve all");
    expect(text(bar)).toContain("Reject all…");
    expect(text(bar)).toContain("0 to apply · 0 left out · 2 to decide");
    // Nothing approved yet: no "Approve N selected".
    expect(bar).not.toContain('data-verb="approve-selected"');
  });

  it("Approve all approves the request as asked: no revision", async () => {
    render();
    presses.get("Approve all")!();
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.revise).toHaveLength(0);
    expect(calls.approve[0]).toMatchObject({
      proposalId: ids.CHANGE,
      expectedRevision: 0,
    });
  });

  it("a document changed since it was asked is decided whole, as before", () => {
    state.document = atRevision(TWO.before, 4);
    const main = body(render());
    expect(main).not.toContain("data-hunk=");
    expect(main).not.toContain("data-hunk-counts");
    expect(presses.has(APPROVE)).toBe(true);
  });
});

describe("the review is a mode of the editor (founder, 27 Dec 2026)", () => {
  const cell = (inputs: string[]) => ({
    typeKey: DOC_CELL,
    defaultConfig: { [CELL_FRAME_INPUTS_CONFIG_KEY]: inputs },
  });
  beforeEach(() => {
    const p = twoChangeEdit();
    state.proposals[ids.CHANGE] = p;
    state.waiting = [p];
    state.document = atRevision(TWO.before, 3);
    state.named = false;
    state.cell = cell(["proposed", "proposed-edit"]);
  });

  it("opens by itself on the waiting change, in the editor's place, one bar", () => {
    const html = render();
    expect(html).toContain('data-reader="fill"');
    expect(html).toContain("data-proposed-document-edit");
    expect(html.split(BAR)).toHaveLength(2);
  });

  it("an approval undone (a later revision, the same text) still opens in the editor", () => {
    state.document = atRevision(TWO.before, 5);
    const html = render();
    expect(html).toContain('data-reader="fill"');
    expect(html).toContain("data-proposed-document-edit");
  });

  it("an editor that declares no proposed-edit: the live page and its chip, nothing opened", () => {
    state.cell = cell(["proposed"]);
    const html = render();
    expect(html).toContain('data-proposed-changes="chip"');
    expect(html).not.toContain("data-proposed-change=");
    expect(html).not.toContain(BAR);
  });

  it("a text that drifted: nothing opens by itself", () => {
    state.document = atRevision("# Another text", 5);
    expect(render()).not.toContain("data-proposed-change=");
  });
});

describe("the bar sends the changes decided on the document", () => {
  const p = twoChangeEdit();
  const payload = (p.request as { data: unknown }).data;
  const review = (decisions: Record<string, HunkDecision>) => {
    const r = hunkReviewOf({
      payload,
      status: "pending",
      live: { content: TWO.before, revision: 3 },
      regions: documentChanges(payload)!,
    });
    if (r.kind !== "hunks") throw new Error(r.why);
    return {
      hunks: r.hunks,
      decisions,
      decide() {},
      counts: hunkCounts(r.hunks, decisions),
      plan: planHunkDecisions(TWO.before, r.hunks, decisions),
    };
  };
  const bar = (decisions: Record<string, HunkDecision>) =>
    renderToStaticMarkup(
      <DecisionBar
        proposal={p as unknown as ProposalReviewData}
        mode={{ kind: "plain" }}
        undo={null}
        onDecided={() => {}}
        hunks={review(decisions)}
      />
    );

  it("one approved, one rejected: the request cut down to it, then approved at that revision", async () => {
    const html = bar({ "hunk-0": "accept", "hunk-1": "reject" });
    expect(text(html)).toContain("Approve this change");
    expect(text(html)).toContain("1 to apply · 1 left out · 0 to decide");
    presses.get("approve-selected")!();
    expect(calls.revise).toEqual([
      {
        proposalId: ids.CHANGE,
        expectedRevision: 0,
        data: {
          data: {
            ...(payload as object),
            ops: [{ op: "replace_text", old: "A one.", new: "A uno." }],
            preview: [
              {
                sectionId: null,
                title: null,
                before: "A one.",
                after: "A uno.",
              },
            ],
          },
          // The decision outlives the revision: kept 1 of the request's 2.
          hunkReview: { kept: 1, of: 2 },
        },
      },
    ]);
    await vi.waitFor(() => expect(calls.approve).toHaveLength(1));
    expect(calls.approve[0]).toMatchObject({
      proposalId: ids.CHANGE,
      expectedRevision: 1,
    });
  });

  it("a change still undecided holds the partial approve: nothing is dropped", () => {
    const html = bar({ "hunk-0": "accept" });
    const selected = html.match(
      /<button[^>]*data-verb="approve-selected"[^>]*>/
    )?.[0];
    expect(selected).toContain("disabled");
    expect(text(html)).toContain(
      "Decide the other change first, or approve all."
    );
    expect(calls.revise).toHaveLength(0);
  });

  it("every change left out: the bar says Reject all closes it, before any press (dogfood)", () => {
    const html = bar({ "hunk-0": "reject", "hunk-1": "reject" });
    expect(text(html)).toContain("0 to apply · 2 left out · 0 to decide");
    expect(text(html)).toContain(
      "Every change is left out: reject all to close the request."
    );
    expect(html).not.toContain('data-verb="approve-selected"');
  });
});
