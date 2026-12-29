import { createElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/* The signed-in reader (`lib/viewer-id`): a request whose `reviewedBy` is
   this id was decided by the reader, and reads "you". */
const VIEWER_ID = "e4180000-0000-4000-8000-00000000a11e";
vi.mock("../../../lib/viewer-id", () => ({
  useViewerId: () => "e4180000-0000-4000-8000-00000000a11e",
}));

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => state.role,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

/* The queue behind this proposal: one other proposal waits (Review's row). */
vi.mock("../../(admin)/review/_lib/review-rows", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../(admin)/review/_lib/review-rows")
  >()),
  reviewRows: () => [
    {
      id: "next-row",
      title: "Edit section in Document Roadmap",
      detail: {
        kind: "proposal",
        proposalId: "99999999-9999-4999-8999-999999999999",
      },
    },
  ],
}));

/* next/dynamic needs the Next runtime: its one use here (content-block's
   markdown view) draws the real markdown view directly, so the real content
   renderer (the one a document's own page uses) is what is drawn. */
vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});

const { state, presses, approveCalls, revertCalls, docQueries, ids } =
  vi.hoisted(() => ({
    state: {
      proposal: null as unknown,
      defs: [] as unknown[],
      role: "admin" as "admin" | "member",
      /** What `documents.get` answers (the live document a page update reads). */
      document: (() => ({
        data: undefined,
        isLoading: false,
        error: null,
      })) as () => unknown,
      /** `renderers.status`: no bundle unless a test installs one. */
      renderers: { bundle: null, defaults: {}, installed: [] } as unknown,
      /** The document cell's installed definition (`widgetDefinitions.get`). */
      cell: undefined as unknown,
      /** The bundle's host-module manifest (`renderers.hostModuleManifest`). */
      modules: undefined as unknown,
    },
    docQueries: [] as { input: unknown; enabled: boolean | undefined }[],
    presses: new Map<string, () => void>(),
    approveCalls: [] as unknown[],
    revertCalls: [] as unknown[],
    ids: {
      PROPOSAL: "11111111-1111-4111-8111-111111111111",
      NEW: "22222222-2222-4222-8222-222222222222",
      NEXT: "99999999-9999-4999-8999-999999999999",
      TWIN: "33333333-3333-4333-8333-333333333333",
      TWIN_2: "44444444-4444-4444-8444-444444444444",
      AGENT: "55555555-5555-4555-8555-555555555555",
      DOC: "66666666-6666-4666-8666-666666666666",
    },
  }));

/* Record each button's press under a stable key — a verb button's
   `data-verb`, else its text — and render the real HeroUI button. */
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
  // Undo's receipt is a toast: none to draw in a static render.
  return { ...real, Button, addToast: () => "", closeToast() {} };
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    // Undo refreshes the request and what waits (`useUndoDecision`).
    useUtils: () => ({
      proposals: { invalidate() {} },
      signals: { invalidate() {} },
    }),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useQueries: () => [],
    proposals: {
      get: {
        useQuery: () => ({
          data: state.proposal,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      source: {
        useQuery: () => ({
          data: {
            targets: [{ kind: "agent", id: ids.AGENT, label: "Claude-code" }],
          },
        }),
      },
      approve: {
        useMutation: () => ({
          mutate: (input: unknown) => approveCalls.push(input),
          mutateAsync: async (input: unknown) => approveCalls.push(input),
          isPending: false,
        }),
      },
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      // Undo of an approve (`useUndoDecision`): the change is taken back.
      revert: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            revertCalls.push(input);
            return { success: true };
          },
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
      // Nothing is applying in the background (`approval-progress`).
      // What work can start once it applied: none here.
      offers: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      approvalProgress: {
        useQuery: () => ({
          data: null,
          isError: false,
          isFetching: false,
          refetch() {},
        }),
      },
    },
    profiles: {
      get: {
        useQuery: (_input: unknown, opts: { enabled?: boolean }) => ({
          data: opts?.enabled ? { effectiveProperties: state.defs } : undefined,
        }),
      },
      getEffectiveRenderers: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
    // Which renderer draws a document (`useObjectRenderer`), its cell and
    // the bundle's host modules (`RenderedObject`).
    renderers: {
      status: {
        useQuery: () => ({
          data: state.renderers,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      hostModuleManifest: {
        useQuery: () => ({
          data: state.modules,
          isLoading: state.modules === undefined,
          error: null,
          refetch() {},
        }),
      },
    },
    widgetDefinitions: {
      get: {
        useQuery: () => ({
          data: state.cell,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
    },
    entities: { get: { useQuery: () => ({ data: undefined }) } },
    documents: {
      get: {
        useQuery: (input: unknown, opts?: { enabled?: boolean }) => {
          docQueries.push({ input, enabled: opts?.enabled });
          return opts?.enabled === false
            ? { data: undefined, isLoading: false, error: null }
            : state.document();
        },
      },
    },
    // A decided (or expired) proposal's page offers the next door from
    // Review's rows: nothing waits here.
    signals: {
      needsYou: {
        // The request story's context read (`useRequestContext`): no row
        // stands for this proposal, so its story has no Before or Next.
        useQuery: () => ({
          data: {
            rows: { needs_you: [] },
            context: { timelineItems: 4, sessions: {}, rows: {} },
          },
          isError: false,
          refetch() {},
        }),
      },
      list: {
        useQuery: () => ({
          data: { signals: [{ id: "next-row" }] },
          isLoading: false,
          error: null,
        }),
      },
    },
    workspaces: { get: { useQuery: () => ({ data: undefined }) } },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";
import { ProposedDocumentBody } from "./ProposedDocumentBody";
import { UpdatedDoor } from "./UpdatedDoor";
import { READS_WIDE_ATTR } from "../../_lib/receiver-shell";
import { forgetHostModules } from "../../_lib/object/content/use-host-modules";
import { installHostModulesForTest } from "../../_lib/object/content/host-modules-fixture";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** A markdown body: a heading, a list, then ~5,000 characters of paragraphs. */
const TAIL_MARKER = "THE-LAST-SENTENCE-OF-THE-DOCUMENT";
function longBody(): string {
  const paragraphs = Array.from(
    { length: 40 },
    (_, i) => `Paragraph ${i + 1}: ${"lorem ipsum dolor ".repeat(7).trim()}.`
  );
  return [
    "# Launch plan",
    "- first point\n- second point",
    ...paragraphs,
    `${TAIL_MARKER}.`,
  ].join("\n\n");
}

function documentCreate(status: string, content: string) {
  const data = { id: ids.NEW, title: "Launch plan", type: "markdown", content };
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "document",
    targetId: ids.NEW,
    targetName: null,
    proposalType: "create",
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3 * 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: { data, changeType: "create", targetType: "document" },
    request: {
      targetType: "document",
      targetId: ids.NEW,
      changeType: "create",
      data,
    },
    review: {
      changes: [
        {
          path: "title",
          label: "Title",
          operation: "create",
          after: "Launch plan",
        },
        {
          path: "content",
          label: "Content",
          operation: "create",
          after: content,
        },
      ],
    },
  };
}

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" details />
  );

beforeEach(() => {
  presses.clear();
  approveCalls.length = 0;
  revertCalls.length = 0;
  docQueries.length = 0;
  state.defs = [];
  state.role = "admin";
  state.document = () => ({ data: undefined, isLoading: false, error: null });
  state.renderers = { bundle: null, defaults: {}, installed: [] };
  state.cell = undefined;
  state.modules = undefined;
  forgetHostModules();
});

describe("a Create document request, pending", () => {
  it("names it once in the header, with the document's glyph, and draws the body as markdown inline", () => {
    const content = longBody();
    expect(content.length).toBeGreaterThan(5000);
    state.proposal = documentCreate("pending", content);
    const html = render();
    // The header: the document's glyph with an add badge, the verb and the
    // name; never the kind written beside the name (founder, 29 Nov 2026).
    expect(html).toContain('data-proposal-mark="document"');
    expect(html).toContain('data-change-badge="add"');
    expect(
      text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>")))
    ).toContain('Create "Launch plan"');
    // One object: on the page's own surface, no box and no second heading.
    const card = html.slice(html.indexOf("data-proposed-record"));
    expect(card).toContain("data-record-inline");
    expect(card).not.toContain("data-record-kind");
    expect(card).not.toMatch(/<h2[^>]*>Launch plan<\/h2>/);
    // The preview is rendered markdown: a heading element and list items.
    const body = card.slice(
      card.indexOf('data-proposed-document-body="preview"')
    );
    expect(body).toMatch(/<h\d[^>]*>Launch plan<\/h\d>/);
    expect(body).toMatch(/<li[^>]*>(<p>)?first point/);
    expect(body).not.toContain("# Launch plan");
    // Only the start is drawn; the rest is one press away.
    expect(text(card)).not.toContain(TAIL_MARKER);
    expect(text(card)).toContain("Read the whole document");
    expect(presses.has("Read the whole document")).toBe(true);
  });

  it("a short document is drawn whole and offers no extra control", () => {
    state.proposal = documentCreate("pending", "# Note\n\nTwo lines.\n\nDone.");
    const out = text(render());
    expect(out).toContain("Done.");
    expect(out).not.toContain("Read the whole document");
  });

  /* Proposal 70fc80c4 (founder, 2026-11-03): the review of a document opens
     at the document page's width. The receiver card widens on this mark. */
  it("reads at the document's width, long or short", () => {
    state.proposal = documentCreate("pending", longBody());
    expect(render()).toContain(`${READS_WIDE_ATTR}=""`);
    state.proposal = documentCreate("pending", "# Note\n\nTwo lines.");
    expect(render()).toContain(`${READS_WIDE_ATTR}=""`);
  });
});

describe("ProposedDocumentBody — the whole document is readable", () => {
  it("opened, a 5,000+ character body is drawn to its last sentence, as markdown", () => {
    const content = longBody();
    const out = renderToStaticMarkup(
      <ProposedDocumentBody content={content} defaultOpen />
    );
    expect(out).toContain('data-proposed-document-body="whole"');
    expect(text(out)).toContain(TAIL_MARKER);
    expect(text(out)).toContain("Paragraph 40:");
    expect(out).toMatch(/<h\d[^>]*>Launch plan<\/h\d>/);
    expect(text(out)).toContain("Show less");
  });
});

/** What the read row carries once the create applied (`landed`). */
function approvedCreate() {
  return {
    ...documentCreate("approved", "# Note\n\nBody."),
    landed: [
      {
        id: ids.NEW,
        kind: "document",
        name: "Launch plan",
        role: "created",
        next: null,
      },
    ],
  };
}

describe("an approved Create document", () => {
  it("opens what was created from the outcome, never a Made row repeating the title", () => {
    // Founder, 29 Nov 2026: the header names it; "What it made" said it again.
    state.proposal = approvedCreate();
    const html = render();
    expect(html).not.toContain("data-made-object");
    const door = html.slice(html.indexOf("data-outcome-open"));
    expect(door).toContain(`href="/open/document/${ids.NEW}"`);
  });

  it("labels the next proposal as the queue's, apart from this one", () => {
    state.proposal = approvedCreate();
    const html = render();
    const queue = html.slice(html.indexOf("data-review-queue"));
    expect(text(queue)).toContain("Next in your queue");
    expect(queue).toContain(`href="/proposal/${ids.NEXT}"`);
    expect(text(queue)).toContain("Edit section in Document Roadmap");
    expect(text(html)).not.toContain("Next: ");
    // The created document's row comes first, the queue after it.
    expect(html.indexOf("data-made-object")).toBeLessThan(
      html.indexOf("data-review-queue")
    );
  });

  it("a pending one has made nothing yet", () => {
    state.proposal = documentCreate("pending", "# Note\n\nBody.");
    expect(render()).not.toContain("data-made-object");
  });
});

/* ── A document UPDATE: the pages, and the way into the object ────────────────
   Shaped like the real proposal (19780cd3, 14 Nov 2026): the op replaces the
   whole body with the COMPLETE page, while `preview` holds cut regions that
   begin inside the stylesheet (the head is missing), which is what the old
   text reading drew as struck-through source. */
const HEAD = "<!doctype html><html><head><style>:root{--a:1}</style></head>";
const PAGE_BEFORE = `${HEAD}<body><h1>OLD-HEADLINE</h1><p>shared</p></body></html>`;
const PAGE_AFTER = `${HEAD}<body><h1>NEW-HEADLINE</h1><p>shared</p></body></html>`;
const cut = (page: string) => page.slice(HEAD.length - 1);

function documentUpdate(
  status: string,
  over: {
    ops?: unknown[];
    stamped?: boolean;
    targetType?: string;
    action?: string;
    preview?: unknown[];
    /** The document revision the edit was drafted on. */
    baseRevision?: number;
  } = {}
) {
  const data = {
    id: ids.DOC,
    title: "Lean report",
    documentId: ids.DOC,
    ops: over.ops ?? [{ op: "replace_all", content: PAGE_AFTER }],
    preview: over.preview ?? [
      {
        sectionId: null,
        title: null,
        before: cut(PAGE_BEFORE),
        after: cut(PAGE_AFTER),
      },
    ],
    baseVersion: 1,
    ...(over.baseRevision === undefined
      ? {}
      : { baseRevision: over.baseRevision }),
  };
  const action = over.action ?? "update";
  const targetType = over.targetType ?? "document";
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType,
    targetId: ids.DOC,
    targetName: "Lean report",
    proposalType: action,
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3 * 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: {
      data,
      changeType: action,
      targetType,
      ...(over.stamped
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
    request: { targetType, targetId: ids.DOC, changeType: action, data },
    review: { changes: [{ path: "ops", label: "Ops", operation: "update" }] },
  };
}

/** The live document as the viewer reads it. */
const liveDocument = (type: string, content: string) => () => ({
  data: { document: { type, workspaceId: null }, content },
  isLoading: false,
  error: null,
});

const iframes = (html: string) => html.match(/<iframe\b[^>]*>/g) ?? [];

describe("an Update document request whose document is an HTML page", () => {
  it("draws the new page, whole, not its struck-through source", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    const html = render();
    const panel = html.slice(html.indexOf("data-html-update"));
    expect(iframes(panel)).toHaveLength(1);
    expect(iframes(panel)[0]).toContain('sandbox="allow-scripts"');
    // The NEW page, and the head the cut preview never had: it is the whole page.
    expect(panel).toContain("NEW-HEADLINE");
    expect(panel).toContain(":root{--a:1}");
    expect(panel).not.toContain("OLD-HEADLINE");
    // The old reading is not drawn for an HTML page.
    expect(html).not.toContain("data-text-diff");
  });

  it("the request page draws it in the same one frame, Before / After a toggle on it", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    const html = render();
    const panel = html.slice(html.indexOf("data-html-update"));
    // The page frame's own panel (the one the object's page draws), opening
    // on After, inline here (the object's page draws it full size).
    expect(html).toContain('data-html-side="after"');
    expect(panel).toContain('aria-label="Read this change as"');
    const out = text(panel);
    expect(out).toContain("Before");
    expect(out).toContain("After");
    expect(out).toContain("Lines");
    // The preview tabs are gone: no Result, no two boxes side by side.
    expect(out).not.toContain("Result");
    expect(out).not.toContain("Before | After");
    expect(html).not.toContain("data-html-preview");
    expect(iframes(panel)).toHaveLength(1);
    expect(html).not.toContain("data-frame-fill");
  });

  it("reads the document by its id, in its raw form", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    render();
    expect(docQueries).toContainEqual({
      input: { documentId: ids.DOC, format: "raw" },
      enabled: true,
    });
  });

  it("an approved change with a stamped edit knows the page as it was", () => {
    state.proposal = documentUpdate("approved", { stamped: true });
    // The document is now the AFTER: it must not be taken for the "before".
    state.document = liveDocument("html", PAGE_AFTER);
    const html = render();
    expect(html).toContain('aria-label="Read this change as"');
    expect(text(html)).not.toContain("only the new page is shown");
  });

  it("an approved change with nothing stamped shows the result and says why not more", () => {
    state.proposal = documentUpdate("approved");
    state.document = liveDocument("html", PAGE_AFTER);
    const html = render();
    const out = text(html);
    expect(out).toContain("only the new page is shown");
    expect(html).not.toContain('aria-label="Read this change as"');
    expect(iframes(html.slice(html.indexOf("data-html-update")))).toHaveLength(
      1
    );
  });
});

describe("an Update document request that is not an HTML page", () => {
  it("a Markdown document keeps its text reading and draws no frame", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("markdown", "# Old");
    const html = render();
    expect(html).toContain("data-text-diff");
    expect(html).not.toContain("data-html-update");
    expect(iframes(html)).toHaveLength(0);
  });

  it("a patch (not a whole-body replacement) is never drawn as a page", () => {
    state.proposal = documentUpdate("pending", {
      ops: [{ op: "replace_section", sectionId: "s1", content: "<p>x</p>" }],
    });
    state.document = liveDocument("html", PAGE_BEFORE);
    const html = render();
    expect(html).toContain("data-text-diff");
    expect(html).not.toContain("data-html-update");
    expect(iframes(html)).toHaveLength(0);
    // The document is read (wave 7: the whole text the regions are placed
    // in), on the viewer's own floor, raw: never an admin door.
    expect(docQueries).toContainEqual({
      input: { documentId: ids.DOC, format: "raw" },
      enabled: true,
    });
  });

  it("while the document is read, says so and draws neither reading", () => {
    state.proposal = documentUpdate("pending");
    state.document = () => ({ data: undefined, isLoading: true, error: null });
    const html = render();
    expect(text(html)).toContain("Reading the page…");
    expect(html).not.toContain("data-text-diff");
    expect(iframes(html)).toHaveLength(0);
  });

  it("a failed read is said, and the change stays readable as text", () => {
    state.proposal = documentUpdate("pending");
    state.document = () => ({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    });
    const html = render();
    expect(text(html)).toContain("couldn’t be read");
    expect(html).toContain("data-text-diff");
    expect(iframes(html)).toHaveLength(0);
    expect(html).not.toContain("boom");
  });
});

describe("the door to the object an update changes", () => {
  /** The door alone: from its mark to the span that closes it. */
  const doorOf = (html: string) => {
    const at = html.indexOf("data-updated-object");
    return html.slice(at, html.indexOf("</span>", at));
  };

  it("a pending update is a door to the document's page, named by what it is", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    const door = doorOf(render());
    // The page opens in review, on this very change.
    expect(door).toContain(
      `href="/open/document/${ids.DOC}?change=${ids.PROPOSAL}"`
    );
    expect(text(door)).toContain("Open document");
    // The change's title is the heading's, said once there — not here.
    expect(text(door)).not.toContain("Lean report");
  });

  it("an approved one opens the document from the outcome", () => {
    state.proposal = {
      ...documentUpdate("approved", { stamped: true }),
      landed: [
        {
          id: ids.DOC,
          kind: "document",
          name: "Lean report",
          role: "updated",
          next: null,
        },
      ],
    };
    state.document = liveDocument("html", PAGE_AFTER);
    const html = render();
    expect(html).not.toContain("data-updated-object");
    expect(html).not.toContain("data-made-object");
    const door = html.slice(html.indexOf("data-outcome-open"));
    expect(door).toContain(`href="/open/document/${ids.DOC}"`);
  });

  it("an entity update is named by its profile's noun, never its table", () => {
    const door = renderToStaticMarkup(
      createElement(UpdatedDoor, {
        updated: { kind: "entity", id: ids.DOC },
        kind: "finding",
      })
    );
    expect(text(door)).toContain("Open finding");
    expect(text(door)).not.toMatch(/Open entity/);
    // The door still opens the object where the pod hosts it.
    expect(door).toContain(`href="/open/entity/${ids.DOC}"`);
  });

  it("comes before the change it is about", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    const html = render();
    expect(html.indexOf("data-updated-object")).toBeLessThan(
      html.indexOf("data-html-update")
    );
  });

  it("a create has no object yet: no update door", () => {
    state.proposal = documentCreate("pending", "# Note\n\nBody.");
    expect(render()).not.toContain("data-updated-object");
  });

  it("a pending delete opens what it would remove; an applied one names nothing", () => {
    state.proposal = documentUpdate("pending", { action: "delete" });
    expect(doorOf(render())).toContain(`href="/open/document/${ids.DOC}"`);
    state.proposal = documentUpdate("approved", { action: "delete" });
    expect(render()).not.toContain("data-updated-object");
  });
});

/* ── Wave 7 slice 1: the document drawn with its proposed change ON it ────────
   Design fe9803a4 (founder-validated, 30 Nov 2026): a request shows the
   document itself in a proposed frame, an edit is the whole document with its
   changes in place, and a decided one is one line, never the request's verb. */

/** The page's h1, as text. */
const headingOf = (html: string) =>
  text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>"))).trim();

describe("a Create document request, drawn as the document in a proposed frame", () => {
  it("frames the document with the corner mark, and no 'Content' label over a box", () => {
    state.proposal = documentCreate("pending", "# Note\n\nTwo lines.");
    const html = render();
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(html).toContain('data-proposed-frame="proposed"');
    expect(frame).toContain('data-proposed-mark="create"');
    expect(text(frame)).toContain("Proposed · New");
    // The document is inside the frame, as the page body.
    expect(frame).toContain("data-proposed-document");
    expect(text(frame)).toContain("Two lines.");
    // The request's plumbing label is gone (copy key `doc.content`).
    expect(html).not.toMatch(/>\s*Content\s*</);
    // Still to decide: no decided line.
    expect(html).not.toContain("data-decided-line");
  });
});

/* Time-dimension plan 3c716c27 P1 (founder, 4 Dec 2026): a proposed
   document opens as the real document, drawn by the document's own renderer
   (frame contract 11: the cell is handed the proposed body), never a card. */
const DOC_CELL = "cell:synap-renderers:document";
const WITH_DOCUMENT_CELL = {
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
/** The bundle's host modules, read through its manifest (decision a2e3315c). */
const MODULES = {
  react: "r",
  reactDom: "rd",
  reactDomClient: "rdc",
  jsxRuntime: "jsx",
  tokensCss: ":root{}",
};
const documentCell = (config?: unknown) => ({
  typeKey: DOC_CELL,
  rendererType: "frame",
  rendererSource: "export default function Doc() { return null; }",
  workspaceId: null,
  ...(config === undefined ? {} : { defaultConfig: config }),
});

describe("a Create document request, drawn by the document's own renderer", () => {
  beforeEach(async () => {
    state.renderers = WITH_DOCUMENT_CELL;
    state.modules = await installHostModulesForTest(MODULES);
  });

  it("pending: a document cell that declared the proposed input draws it, in the frame, instead of the preview", () => {
    state.cell = documentCell({ inputs: ["proposed"] });
    state.proposal = documentCreate("pending", longBody());
    const html = render();
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(frame).toContain("data-proposed-document-rendered");
    expect(iframes(frame)).toHaveLength(1);
    // The page's own preview is not drawn beside it: one document, not two.
    expect(frame).not.toContain("data-proposed-document-body");
    expect(text(frame)).not.toContain("Read the whole document");
    // Deciding stays this page's bar, around the frame.
    expect(text(html)).toContain("Approve");
  });

  it("a document cell that did not declare it never runs: the page's preview", () => {
    state.cell = documentCell();
    state.proposal = documentCreate("pending", longBody());
    const html = render();
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(iframes(frame)).toHaveLength(0);
    expect(frame).toContain('data-proposed-document-body="preview"');
    expect(text(frame)).toContain("Read the whole document");
  });

  it("no bundle on the pod: the page's preview, as before", () => {
    state.renderers = { bundle: null, defaults: {}, installed: [] };
    state.cell = documentCell({ inputs: ["proposed"] });
    state.proposal = documentCreate("pending", longBody());
    const html = render();
    expect(iframes(html)).toHaveLength(0);
    expect(html).toContain('data-proposed-document-body="preview"');
  });

  it("a whole HTML page never goes to a cell, declared or not: its preview reads nothing", () => {
    state.cell = documentCell({ inputs: ["proposed"] });
    state.proposal = documentCreate(
      "pending",
      "<!doctype html><html><body>REPORT</body></html>"
    );
    const html = render();
    expect(html).not.toContain("data-proposed-document-rendered");
  });

  it("approved: the landed document is drawn by the same renderer, live, its change folded", () => {
    state.cell = documentCell({ inputs: ["proposed"] });
    state.proposal = decidedCreate("approved");
    state.document = liveDocument("markdown", "# Note\n\nBody as it is now.");
    const html = render();
    const live = html.slice(
      html.indexOf("data-live-object"),
      html.indexOf("data-what-changed")
    );
    expect(iframes(live)).toHaveLength(1);
    // The fold keeps the request as it was asked, never a second cell.
    const fold = html.slice(html.indexOf("data-what-changed"));
    expect(fold).not.toContain("data-proposed-document-rendered");
    expect(text(fold)).toContain("Body as approved.");
  });
});

/** The live Markdown document an edit is placed in. */
const GUIDE = [
  "# Onboarding guide",
  "## Welcome",
  "Paragraph one.",
  "Paragraph two.",
  "Paragraph three.",
  "Paragraph four.",
  "Invite your team by email from Settings.",
  "## Billing",
  "LAST-PARAGRAPH pay monthly.",
].join("\n\n");
const REGION = {
  sectionId: null,
  title: null,
  before: "Invite your team by email from Settings.",
  after: "Invite your team from Settings and Members.",
};
const markdownEdit = (status: string, preview: unknown[] = [REGION]) => ({
  ...documentUpdate(status, {
    ops: [{ op: "replace_section", sectionId: "s1", content: "x" }],
    preview,
  }),
  approverName: "Grace Hopper",
  reviewedBy: VIEWER_ID,
  reviewedAt: new Date(),
});

describe("an Update document request on a Markdown document: the whole document, changes inline", () => {
  it("places the change inside the whole live document, unchanged parts folded, never dropped", () => {
    state.proposal = markdownEdit("pending");
    state.document = liveDocument("markdown", GUIDE);
    const html = render();
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(frame).toContain('data-proposed-mark="update"');
    expect(text(frame)).toContain("Proposed · 1 change");
    const inline = frame.slice(frame.indexOf("data-document-inline"));
    // The edit, word by word, where it happens.
    expect(inline).toMatch(/<del[^>]*>.*email/);
    expect(inline).toMatch(/<ins[^>]*>.*Members/);
    // The far unchanged paragraphs fold into one row; the last one, next to
    // the change, is drawn: this is the whole document, not the region.
    expect(text(inline)).toContain("Show 5 unchanged paragraphs");
    expect(text(inline)).toContain("LAST-PARAGRAPH");
    // Not the old "What changes" section over a region list.
    expect(text(html)).not.toContain("What changes");
    expect(html).not.toContain("data-drift-mark");
  });

  it("an added word is underlined and carries a + / ✎ glyph, never colour alone", () => {
    state.proposal = markdownEdit("pending");
    state.document = liveDocument("markdown", GUIDE);
    const html = render();
    const ins = html.match(/<ins\b[^>]*>/)?.[0] ?? "";
    expect(ins).toContain("underline");
    expect(ins).not.toContain("no-underline");
    expect(html).toContain('data-change-gutter="change"');
  });

  it("a region whose text changed since it was asked is marked so and drawn on its own", () => {
    state.proposal = markdownEdit("pending", [
      { ...REGION, before: "Invite your team by phone." },
    ]);
    state.document = liveDocument("markdown", GUIDE);
    const html = render();
    expect(html).toContain("data-drift-mark");
    expect(text(html)).toContain("Changed since asked");
    const drifted = html.slice(html.indexOf("data-region-drift"));
    expect(drifted).toMatch(/<del[^>]*>.*phone/);
  });

  it("the document was written to since the draft: said once, over the current text", () => {
    const edit = (preview: unknown[], baseRevision: number) =>
      documentUpdate("pending", {
        ops: [{ op: "replace_section", sectionId: "s1", content: "x" }],
        preview,
        baseRevision,
      });
    state.document = () => ({
      data: {
        document: { type: "markdown", workspaceId: null, contentRevision: 5 },
        content: GUIDE,
      },
      isLoading: false,
      error: null,
    });
    const line = "The page changed since this draft";
    state.proposal = edit([REGION], 5);
    expect(text(render())).not.toContain(line);
    state.proposal = edit([REGION], 4);
    expect(text(render())).toContain(line);
    // A part that moved too: the same one line, never two.
    state.proposal = edit(
      [{ ...REGION, before: "Invite your team by phone." }],
      4
    );
    const html = render();
    expect(text(html)).toContain(line);
    expect(html).not.toContain("data-drift-mark");
    expect(html).toContain("data-region-drift");
  });

  it("a viewer who cannot open the document is told so, and sees only the changed parts", () => {
    state.proposal = markdownEdit("pending");
    state.document = () => ({
      data: undefined,
      isLoading: false,
      error: { data: { code: "FORBIDDEN" } },
    });
    const html = render();
    expect(text(html)).toContain("You can’t open this document");
    expect(html).toContain("data-text-diff");
    expect(text(html)).not.toContain("LAST-PARAGRAPH");
    // A refusal is not a failure to retry.
    expect(presses.has("Try again")).toBe(false);
  });

  it("a failed read is said with Try again, never as 'nothing changed'", () => {
    state.proposal = markdownEdit("pending");
    state.document = () => ({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    });
    const html = render();
    expect(text(html)).toContain("The document couldn’t be read");
    expect(presses.has("Try again")).toBe(true);
    expect(html).toMatch(/<ins[^>]*>.*Members/);
    expect(html).not.toContain("boom");
  });

  it("applied: the document as it is now, what landed marked, one decided line", () => {
    state.proposal = {
      ...markdownEdit("approved"),
      landed: [
        {
          id: ids.DOC,
          kind: "document",
          name: "Lean report",
          role: "updated",
          next: null,
        },
      ],
    };
    state.document = liveDocument(
      "markdown",
      GUIDE.replace(REGION.before, REGION.after)
    );
    const html = render();
    expect(html).toContain('data-proposed-frame="applied"');
    expect(html).not.toContain("data-proposed-mark");
    expect(html).toMatch(/<ins[^>]*>.*Members/);
    const line = text(html.slice(html.indexOf("data-decided-line")));
    expect(line).toContain("Approved by you");
    expect(headingOf(html)).toBe("Lean report");
  });
});

describe("an Update document request on an HTML page, inside the frame", () => {
  it("the pages sit in the proposed frame and still never mount a bridge", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    const html = render();
    const frameAt = html.indexOf('data-proposed-frame="proposed"');
    expect(frameAt).toBeGreaterThan(-1);
    expect(frameAt).toBeLessThan(html.indexOf("data-html-update"));
    expect(html).toContain('data-proposed-mark="replace"');
    for (const f of iframes(html)) {
      expect(f).toContain('sandbox="allow-scripts"');
      expect(f).not.toContain("allow-same-origin");
    }
  });
});

/** A decided create, decided by `approverName` some time `agoMs` ago. */
function decidedCreate(
  status: string,
  over: { approverName?: string; revertable?: boolean; agoMs?: number } = {}
) {
  return {
    ...documentCreate(status, "# Note\n\nBody as approved."),
    approverName: over.approverName ?? "Grace Hopper",
    // The reader decided it unless someone else is named.
    reviewedBy: over.approverName ? null : VIEWER_ID,
    revertable: over.revertable ?? true,
    reviewedAt: new Date(Date.now() - (over.agoMs ?? 5 * 60_000)),
    landed:
      status === "approved"
        ? [
            {
              id: ids.NEW,
              kind: "document",
              name: "Launch plan",
              role: "created",
              next: null,
            },
          ]
        : [],
  };
}

describe("a decided Create document: the document as it is, one line", () => {
  it("names the document, never 'Create…', and says who approved it and when, with Undo and Open", () => {
    state.proposal = decidedCreate("approved");
    state.document = liveDocument("markdown", "# Note\n\nBody as it is now.");
    const html = render();
    expect(headingOf(html)).toBe("Launch plan");
    expect(headingOf(html)).not.toContain("Create");
    const line = html.slice(html.indexOf("data-decided-line"));
    expect(line.startsWith('data-decided-line="approved"')).toBe(true);
    expect(text(line)).toContain("Approved by you");
    expect(text(line)).toContain("5m ago");
    expect(presses.has("undo")).toBe(true);
    expect(line).toContain(`href="/open/document/${ids.NEW}"`);
    // The document as it is now (a live read), what was approved folded
    // under it, with no outline left.
    const live = html.slice(
      html.indexOf("data-live-object"),
      html.indexOf("data-what-changed")
    );
    expect(html.indexOf("data-live-object")).toBeGreaterThan(-1);
    expect(text(live)).toContain("Body as it is now.");
    expect(text(live)).not.toContain("Body as approved.");
    const fold = html.slice(html.indexOf("data-what-changed"));
    expect(fold).toContain('data-proposed-frame="applied"');
    expect(text(fold)).toContain("Body as approved.");
    // The old outcome block is not drawn a second time.
    expect(text(html)).not.toContain("it’s now in your pod");
  });

  it("Undo takes the change back through proposals.revert, reopening the request", async () => {
    state.proposal = decidedCreate("approved", { agoMs: 1_000 });
    render();
    presses.get("undo")!();
    await Promise.resolve();
    expect(revertCalls).toEqual([{ proposalId: ids.PROPOSAL, reopen: true }]);
  });

  it("offers no Undo when the pod cannot take it back", () => {
    state.proposal = decidedCreate("approved", { revertable: false });
    const html = render();
    expect(html).toContain("data-decided-line");
    expect(presses.has("undo")).toBe(false);
  });

  it("names someone else's decision by their name", () => {
    state.proposal = decidedCreate("approved", {
      approverName: "Ada Lovelace",
    });
    const line = text(render().split("data-decided-line")[1] ?? "");
    expect(line).toContain("Approved by Ada Lovelace");
  });

  it("a document that cannot be read now is said so in one line, what was approved folded", () => {
    state.proposal = decidedCreate("approved");
    state.document = () => ({
      data: undefined,
      isLoading: false,
      error: { data: { code: "NOT_FOUND" } },
    });
    const html = render();
    expect(html).toContain('data-live-object="hidden"');
    expect(text(html)).toContain(
      "You can’t open this document, so it isn’t shown here."
    );
    expect(text(html.slice(html.indexOf("data-what-changed")))).toContain(
      "Body as approved."
    );
  });

  it("rejected: the request stays as it was asked, set aside, with no Undo", () => {
    state.proposal = decidedCreate("rejected");
    const html = render();
    expect(html).toContain('data-proposed-frame="set-aside"');
    expect(text(html.slice(html.indexOf("data-decided-line")))).toContain(
      "Rejected by you"
    );
    expect(presses.has("undo")).toBe(false);
    // It never happened: the heading still says what it asked.
    expect(headingOf(html)).toContain('Create "Launch plan"');
  });
});

/* ── Slice 1b: a rule's or a skill's text, drawn as a Markdown document ─────
   Shaped like proposal f6cfb602 (an edit of the rule "ui-start"): one change,
   path `body`, label "Body", the whole instruction on each side; the pod
   sends `before` only while the request is to decide. */
const SKILL_ID = "77777777-7777-4777-8777-777777777777";
const RULE = (line: string) =>
  [
    "---",
    "paths:",
    '  - "**/*.tsx"',
    "---",
    "",
    "# UI start",
    "",
    "FIRST-INTRO paragraph.",
    "",
    "Second intro paragraph.",
    "",
    line,
    "",
    "Never HeroUI outside pod admin.",
    "",
    "Keep the tokens.",
    "",
    "Marks are never colour alone.",
    "",
    "LAST-RULE of the text.",
  ].join("\n");
const RULE_BEFORE = RULE("Build pages from spatial-ui components.");
const RULE_AFTER = RULE(
  "Build pages from spatial-ui components, and explore a design in HTML."
);

function skillText(
  status: string,
  over: {
    action?: "create" | "update";
    before?: string;
    after?: string;
    landed?: boolean;
  } = {}
) {
  const action = over.action ?? "update";
  const after = over.after ?? RULE_AFTER;
  const data = { id: SKILL_ID, body: after };
  const title = action === "create" ? "Create rule" : 'Update Rule "ui-start"';
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "skill",
    targetId: SKILL_ID,
    targetName: "ui-start",
    proposalType: action,
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3 * 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    approverName: "Grace Hopper",
    reviewedBy: VIEWER_ID,
    reviewedAt: new Date(Date.now() - 5 * 60_000),
    revertable: false,
    data: { data, changeType: action, targetType: "skill", summary: title },
    request: {
      targetType: "skill",
      targetId: SKILL_ID,
      changeType: action,
      summary: title,
      data,
    },
    landed: over.landed
      ? [
          {
            id: SKILL_ID,
            kind: "skill",
            name: "ui-start",
            role: action === "create" ? "created" : "updated",
            next: null,
          },
        ]
      : [],
    review: {
      changes: [
        {
          path: "body",
          label: "Body",
          operation: action,
          ...(over.before !== undefined ? { before: over.before } : {}),
          after,
          valueType: "string",
        },
      ],
    },
  };
}

/** No field label over the text: the request's "Body" plumbing is gone. */
const noBodyLabel = (html: string) => {
  expect(html).not.toMatch(/>\s*Body\s*</);
  expect(html).not.toContain('data-record-field="body"');
};

describe("a rule or skill edit, drawn as its text in the proposed frame (slice 1b)", () => {
  it("the instruction itself, its change inline: an underlined addition and a struck removal", () => {
    state.proposal = skillText("pending", { before: RULE_BEFORE });
    const html = render();
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(html).toContain('data-proposed-frame="proposed"');
    expect(frame).toContain('data-proposed-mark="update"');
    expect(text(frame)).toContain("Proposed · 1 change");
    const inline = frame.slice(frame.indexOf('data-object-text="change"'));
    expect(frame).toContain('data-object-text="change"');
    // The addition underlined, the removal struck, each with its glyph.
    const ins = inline.match(/<ins\b[^>]*>/)?.[0] ?? "";
    expect(ins).toContain("underline");
    expect(inline).toMatch(/<ins[^>]*>.*explore/);
    expect(inline).toMatch(/<del\b/);
    expect(inline).toMatch(/data-change-gutter="(change|add)"/);
    // The text around it is there; far unchanged paragraphs are folded.
    expect(text(inline)).toContain("Never HeroUI outside pod admin.");
    expect(text(inline)).toMatch(/Show \d+ unchanged paragraphs/);
    expect(text(inline)).not.toContain("LAST-RULE");
    noBodyLabel(html);
    // Still to decide: no decided line; read at a document's width.
    expect(html).not.toContain("data-decided-line");
    expect(html).toContain(`${READS_WIDE_ATTR}=""`);
  });

  it("a skill create is its text whole in the frame, the front matter as code", () => {
    state.proposal = skillText("pending", {
      action: "create",
      after: RULE_BEFORE,
    });
    const html = render();
    const frame = html.slice(html.indexOf('data-proposed-frame="proposed"'));
    expect(frame).toContain('data-proposed-mark="create"');
    expect(text(frame)).toContain("Proposed · New");
    expect(frame).toContain('data-proposed-document-body="whole"');
    expect(text(frame)).toContain("FIRST-INTRO");
    expect(text(frame)).toContain("LAST-RULE");
    expect(frame).toMatch(/<code[^>]*>[^<]*paths:/);
    expect(frame).not.toMatch(/<hr\b/);
    noBodyLabel(html);
  });

  it("decided: the decided line and the skill's name, never the request's verb", () => {
    // Applied, the pod sends only the new text (proposal f6cfb602).
    state.proposal = skillText("approved", { landed: true });
    const html = render();
    expect(headingOf(html)).toBe("ui-start");
    const line = html.slice(html.indexOf("data-decided-line"));
    expect(line.startsWith('data-decided-line="approved"')).toBe(true);
    expect(text(line)).toContain("Approved by you");
    expect(line).toContain(`data-outcome-open="${SKILL_ID}"`);
    // The pod cannot take it back: no Undo.
    expect(presses.has("undo")).toBe(false);
    expect(html).toContain('data-proposed-frame="applied"');
    expect(html).not.toContain("data-proposed-mark");
    // The text as approved, whole; the outcome block is not drawn again.
    expect(text(html)).toContain("LAST-RULE");
    expect(text(html)).not.toContain("it’s now in your pod");
    noBodyLabel(html);
  });

  it("rejected: set aside, the decided line, the request's title kept", () => {
    state.proposal = skillText("rejected", { before: RULE_BEFORE });
    const html = render();
    expect(html).toContain('data-proposed-frame="set-aside"');
    expect(text(html.slice(html.indexOf("data-decided-line")))).toContain(
      "Rejected by you"
    );
    expect(headingOf(html)).not.toBe("ui-start");
  });
});

/* ── Wave 7 slice 2: a decided request IS the object it landed on ─────────────
   Founder, 30 Nov 2026: "when I approved, we should switch into the real
   entity", with "a link to the current entity after that". Approved and
   landed, the page draws the document LIVE through the renderer its own page
   uses (an HTML page with its reads answered by the frame read door), the
   decided line on top, the change folded under it. */

/** What landed: the document the request updated. */
const landedDoc = [
  {
    id: ids.DOC,
    kind: "document",
    name: "Lean report",
    role: "updated",
    next: null,
  },
];

/** The fold's opening tag, and everything from it on. */
const foldTag = (html: string) =>
  html.match(/<details\b[^>]*data-what-changed[^>]*>/)?.[0] ?? "";
const foldOf = (html: string) => html.slice(html.indexOf("data-what-changed"));
/** The live object: from its mark to the fold. */
const liveOf = (html: string) =>
  html.slice(
    html.indexOf("data-live-object"),
    html.indexOf("data-what-changed")
  );

describe("a decided request whose change landed: the object itself, live", () => {
  it("approved HTML update: the page runs with its read door, decided line on top, the change folded", () => {
    state.proposal = {
      ...documentUpdate("approved", { stamped: true }),
      approverName: "Grace Hopper",
      reviewedBy: VIEWER_ID,
      reviewedAt: new Date(),
      landed: landedDoc,
    };
    state.document = liveDocument("html", PAGE_AFTER);
    const html = render();
    // The live page: one frame, sandboxed, its reads answered as the document.
    const live = liveOf(html);
    expect(html.indexOf("data-live-object")).toBeGreaterThan(-1);
    expect(iframes(live)).toHaveLength(1);
    expect(iframes(live)[0]).toContain('sandbox="allow-scripts"');
    expect(iframes(live)[0]).not.toContain("allow-same-origin");
    expect(iframes(live)[0]).toContain(
      `data-frame-reads="document:${ids.DOC}"`
    );
    expect(live).toContain("NEW-HEADLINE");
    // No "reads nothing until approved" anywhere: it was approved.
    expect(text(html)).not.toContain("until approved");
    // The decided line leads, carrying the one door to the document.
    const lineAt = html.indexOf("data-decided-line");
    expect(lineAt).toBeGreaterThan(-1);
    expect(lineAt).toBeLessThan(html.indexOf("data-live-object"));
    const line = html.slice(lineAt, html.indexOf("data-live-object"));
    expect(text(line)).toContain("Approved by you");
    expect(line).toContain(`href="/open/document/${ids.DOC}"`);
    expect(html.match(/href="\/open\/document\//g)).toHaveLength(1);
    // What changed: closed by default, holding the pages as they were asked.
    expect(foldTag(html)).not.toBe("");
    expect(foldTag(html)).not.toMatch(/\sopen/);
    const fold = foldOf(html);
    expect(text(fold)).toContain("What changed");
    expect(fold).toContain("data-html-update");
    expect(fold).toContain('aria-label="Read this change as"');
    expect(text(fold)).toContain("The change as it was asked.");
    // A preview in the fold still reads nothing.
    expect(iframes(fold).length).toBeGreaterThan(0);
    for (const f of iframes(fold)) {
      expect(f).toContain('data-frame-reads="none"');
    }
  });

  it("pending HTML update: still the proposed frame and the no-read preview", () => {
    state.proposal = documentUpdate("pending");
    state.document = liveDocument("html", PAGE_BEFORE);
    const html = render();
    expect(html).not.toContain("data-live-object");
    expect(html).not.toContain("data-what-changed");
    expect(html).toContain('data-proposed-frame="proposed"');
    expect(text(html)).toContain(
      "Not approved yet: this page reads none of your data."
    );
    expect(iframes(html).length).toBeGreaterThan(0);
    for (const f of iframes(html)) {
      expect(f).toContain('data-frame-reads="none"');
    }
  });

  it("approved Markdown update: the live document, decided line, the change folded", () => {
    state.proposal = { ...markdownEdit("approved"), landed: landedDoc };
    state.document = liveDocument(
      "markdown",
      GUIDE.replace(REGION.before, REGION.after)
    );
    const html = render();
    const live = liveOf(html);
    expect(live.startsWith('data-live-object="content"')).toBe(true);
    // The whole document as it reads now, drawn as the document.
    expect(text(live)).toContain("Onboarding guide");
    expect(text(live)).toContain("Invite your team from Settings and Members.");
    expect(text(live)).toContain("LAST-PARAGRAPH");
    expect(live).not.toContain("<ins");
    expect(iframes(live)).toHaveLength(0);
    expect(html.indexOf("data-decided-line")).toBeLessThan(
      html.indexOf("data-live-object")
    );
    expect(foldTag(html)).not.toMatch(/\sopen/);
    const fold = foldOf(html);
    expect(fold).toContain("data-document-inline");
    expect(fold).toMatch(/<ins[^>]*>.*Members/);
  });

  it("a viewer who cannot read it: the decided line and one sentence, no frame", () => {
    state.proposal = {
      ...documentUpdate("approved", { stamped: true }),
      approverName: "Grace Hopper",
      reviewedBy: VIEWER_ID,
      reviewedAt: new Date(),
      landed: landedDoc,
    };
    state.document = () => ({
      data: undefined,
      isLoading: false,
      error: { data: { code: "FORBIDDEN" } },
    });
    const html = render();
    expect(html).toContain("data-decided-line");
    expect(html).toContain('data-live-object="hidden"');
    const live = liveOf(html);
    expect(text(live)).toContain(
      "You can’t open this document, so it isn’t shown here."
    );
    expect(iframes(live)).toHaveLength(0);
    expect(html).not.toContain(`data-frame-reads="document:`);
    expect(text(html)).not.toContain("Nothing written here yet.");
  });

  it("a failed read of the live document says so, with Try again", () => {
    state.proposal = { ...markdownEdit("approved"), landed: landedDoc };
    state.document = () => ({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    });
    const html = render();
    expect(text(liveOf(html))).toContain("The content couldn’t be loaded.");
    expect(presses.has("Try again")).toBe(true);
    expect(html).not.toContain("boom");
  });

  it("the live document's one door is the decided line's, never a 'What it made' row too", () => {
    // A create read before its id was the target: the landed row is not the
    // target, yet it is the document drawn live (wave 7 slice 3).
    state.proposal = { ...decidedCreate("approved"), targetId: null };
    state.document = liveDocument("markdown", "# Note\n\nBody as it is now.");
    const html = render();
    expect(html).toContain("data-live-object");
    expect(html).not.toContain("data-made-object");
    expect(html.match(/data-outcome-open=/g)).toHaveLength(1);
  });

  it("rejected: unchanged, the request as it was asked, nothing live", () => {
    state.proposal = { ...decidedCreate("rejected"), landed: [] };
    state.document = liveDocument("markdown", "# Note\n\nBody as it is now.");
    const html = render();
    expect(html).not.toContain("data-live-object");
    expect(html).not.toContain("data-what-changed");
    expect(html).toContain('data-proposed-frame="set-aside"');
    expect(text(html)).toContain("Body as approved.");
    expect(text(html)).not.toContain("Body as it is now.");
  });
});
