import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

let answer: unknown = null;
/** `renderers.status`: no bundle unless a test installs one. */
let renderers: unknown = { bundle: null, defaults: {}, installed: [] };
const loading = () => ({
  data: undefined,
  error: null,
  isLoading: true,
  refetch: () => {},
});
/** The changes waiting on the document (`proposals.list`, pending). */
let waiting: unknown[] = [];
// The ⋯ menu has its own test (`document-more-menu.dom.test.tsx`).
vi.mock("../../_lib/object/document-delete/document-more-menu", () => ({
  DocumentMoreMenu: ({ documentId }: { documentId: string }) => (
    <i data-more-menu={documentId} />
  ),
}));
vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    shares: (
      await import("../../_lib/object/share/__tests__/shares-trpc-double")
    ).sharesTrpcDouble(),
    proposals: {
      list: {
        useQuery: () => ({
          data: { items: waiting, pagination: { hasMore: false } },
          isError: false,
          refetch: () => {},
        }),
      },
    },
    renderers: {
      status: {
        useQuery: () => ({
          data: renderers,
          error: null,
          isLoading: false,
          refetch: () => {},
        }),
      },
      hostModuleManifest: { useQuery: () => loading() },
    },
    profiles: { getEffectiveRenderers: { useQuery: () => loading() } },
    // The editor cell's source: still loading (the frame is not run here).
    widgetDefinitions: {
      get: { useQuery: () => loading() },
      // The header's renderer switch: the cells' names.
      listMeta: { useQuery: () => ({ data: [] }) },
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
          data: { madeFrom: pageMadeFrom },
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
        useQuery: () => ({
          data: answer,
          error: null,
          isLoading: false,
          refetch: () => {},
        }),
      },
      // Share → Download a copy: the engine is off on this pod.
      exportStatus: {
        useQuery: () => ({ data: { pdfEngine: "off" }, error: null }),
      },
      saveVersion: { useMutation: () => ({}) },
      exportPdf: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async () => ({}),
        }),
      },
    },
    users: { me: { useQuery: () => ({ data: { locale: "fr" } }) } },
    workspaces: { list: { useQuery: () => ({ data: [] }) } },
    useUtils: () => ({ client: {} }),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

/**
 * The page's mode state (`useState<DocumentMode>("read")`, the only state
 * born "read"): a test may force what it shows (`forcedMode`), and every
 * change asked of it is recorded (`modeAsks`). Every other state is React's.
 */
let forcedMode: string | null = null;
/** `documents.pageSource`'s `madeFrom`: a test may open a made page. */
let pageMadeFrom: unknown = null;
const modeAsks: unknown[] = [];
// The Page button goes on to the page it saved: no router is mounted here.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRouter: () => ({ push() {}, replace() {} }),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (init: unknown) => {
      const [value, set] = actual.useState(init);
      if (init !== "read") return [value, set];
      return [
        forcedMode ?? value,
        (next: unknown) => {
          modeAsks.push(next);
          set(next);
        },
      ];
    },
  };
});

import type { ReactElement, ReactNode } from "react";
import { CELL_FRAME_MAX_BYTES } from "@synap-core/types/cell-bridge";
import { addLeaveHold } from "../../_lib/object/content/leave-holds";
import { ProposedChangesDoor } from "../../_lib/object/proposed/proposed-changes";
import { ConsoleLocaleProvider } from "../../../lib/i18n/locale-provider";
import { DocumentView } from "./document-view";
import { OpenObject } from "../open-shell";
import { DocumentContentSection } from "../../_lib/object/content/content-block";
import { HtmlPageBody } from "../../_lib/object/content/html-frame";

// No bundle unless a test installs one, whatever the test before it did.
beforeEach(() => {
  renderers = { bundle: null, defaults: {}, installed: [] };
  waiting = [];
  forcedMode = null;
  modeAsks.length = 0;
});

/** The element tree `DocumentView` returns (rendered inside a probe, so its hooks run). */
function documentTree(): ReactNode {
  let tree: ReactNode = null;
  function Probe() {
    tree = DocumentView({ id: "d1" });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return tree;
}

/** The first element of `type` in a tree, through children and element props. */
function findElement(node: unknown, type: unknown): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.type === type) return el;
  for (const value of Object.values(el.props)) {
    const hit = findElement(value, type);
    if (hit) return hit;
  }
  return null;
}

const doc = (content: string, canEdit: boolean) => ({
  document: {
    id: "d1",
    title: "Q3 plan",
    type: "markdown",
    size: 10,
    workspaceId: null,
    updatedAt: null,
    storageKey: "k",
    storageUrl: null,
  },
  content,
  canEdit,
});
const LIVING = ':::synap-view{id="v1"}\nfallback\n:::\n';

/** Every sentence of the retired hint, in every locale (founder, 4 Dec 2026). */
const HINT =
  /read it here|edit it here|Edit it in the Synap app|copy to read|lire ici|modifier ici|Modifiez-le dans|copie à lire|Editing here comes with|L’édition ici/i;

describe("/open/document: the header", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a living document keeps its Live mark, and no sentence about where to read or edit it", () => {
    answer = doc(LIVING, false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain(">Live<");
    expect(out).not.toContain("This document is live in the Synap app");
    expect(out).not.toMatch(HINT);
  });

  it("a plain note has no Live mark and no hint, for a reader who may edit or not, in either locale", () => {
    for (const locale of ["en", "fr"] as const) {
      setAmbientCatalogLocale(locale);
      try {
        for (const canEdit of [true, false]) {
          answer = doc("Just a note.", canEdit);
          const out = renderToStaticMarkup(<DocumentView id="d1" />);
          expect(out, `${locale} ${canEdit}`).not.toContain(">Live<");
          expect(out, `${locale} ${canEdit}`).not.toMatch(HINT);
        }
      } finally {
        setAmbientCatalogLocale("en");
      }
    }
  });

  it("a text document's bar holds ONE Page button, where Share and Make a page were (founder, 26 Dec 2026)", () => {
    answer = doc("Just a note.", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar.match(/>Page<\/button>/g)).toHaveLength(1);
    // Nor anywhere else on the page.
    expect(out.match(/>Page<\/button>/g)).toHaveLength(1);
    expect(out).not.toMatch(/>(Share|Make a page|Copy link|Export)</);
  });

  it("an empty text document keeps its card, with the same one Page button", () => {
    answer = doc("", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out.match(/>Page<\/button>/g)).toHaveLength(1);
    expect(out).not.toContain(">Share</button>");
  });

  it("a stored page has nothing to make: Share, and no Page button", () => {
    answer = {
      ...doc("<p>x</p>", false),
      document: { ...doc("<p>x</p>", false).document, type: "html" },
    } as never;
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out.match(/>Share<\/button>/g)).toHaveLength(1);
    expect(out).not.toContain(">Page</button>");
  });

  it("a web page is shared as one, whoever wrote it; made from a document or not", () => {
    answer = {
      ...doc("<p>x</p>", false),
      document: { ...doc("<p>x</p>", false).document, type: "html" },
    } as never;
    const asPage = () =>
      (
        findElement(documentTree(), OpenObject)?.props as {
          shareWebPage?: boolean;
        }
      ).shareWebPage;
    expect(asPage()).toBe(true);
    // Its one Share stands in the bar at every width, never folded in ⋯.
    const written = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(written.match(/>Share<\/button>/g)).toHaveLength(1);
    expect(written).toMatch(/bg-primary[^>]*>Share<\/button>/);
    pageMadeFrom = {
      documentId: "d0",
      revision: 1,
      recipe: { type: "page", template: "report", settings: {} },
    };
    try {
      expect(asPage()).toBe(true);
      const out = renderToStaticMarkup(<DocumentView id="d1" />);
      expect(out.match(/>Share<\/button>/g)).toHaveLength(1);
      expect(out).toMatch(/bg-primary[^>]*>Share<\/button>/);
    } finally {
      pageMadeFrom = null;
    }
  });

  it("a living document's bar keeps ONE status chip: Page adds none", () => {
    answer = doc(LIVING, false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar.match(/font-medium tabular/g)).toHaveLength(1);
    expect(bar).toContain(">Live<");
    expect(bar).toContain(">Page</button>");
  });

  it("the bar speaks French: Page", () => {
    setAmbientCatalogLocale("fr");
    try {
      answer = doc("Just a note.", false);
      const out = renderToStaticMarkup(<DocumentView id="d1" />);
      const bar = out.slice(0, out.indexOf("</header>"));
      expect(bar).toContain(">Page</button>");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});

describe("/open/document: a text document and Synap's editor", () => {
  beforeEach(() => {
    setAmbientCatalogLocale("en");
    renderers = { bundle: null, defaults: {}, installed: [] };
  });

  // The probe of the reader: an empty document's one sentence (the static
  // body's text itself is drawn after mount).
  const READER = "Nothing written here yet.";

  it("no bundle: the reader, and no line about editing elsewhere", () => {
    answer = doc("  ", true);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain(READER);
    expect(out).not.toMatch(HINT);
  });

  it("a bundle without the document cell: the reader, no line", () => {
    renderers = {
      bundle: {
        slug: "synap",
        version: "1",
        setSha256: "s",
        reactVersion: "19",
      },
      defaults: {},
      installed: [
        {
          key: "cell:synap:board",
          runtime: "frame",
          contentKind: "collection",
          viewTypes: ["board"],
        },
      ],
    };
    answer = doc("  ", true);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain(READER);
    expect(out).not.toMatch(HINT);
  });

  it("a bundle with the document cell: the editor's page fills the reader, never the static body", () => {
    renderers = {
      bundle: {
        slug: "synap",
        version: "1",
        setSha256: "s",
        reactVersion: "19",
      },
      defaults: { document: "document" },
      installed: [
        {
          key: "cell:synap:document",
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
      ],
    };
    answer = doc("  ", true);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    // Even an empty document opens in the reader: the editor writes it. Its
    // frame draws the browser's document page, which fills the window.
    expect(out).toContain('data-reader="fill"');
    // The cell's code is loading: its skeleton, not the reader's sentence.
    expect(out).not.toContain(READER);
    expect(out).not.toMatch(HINT);
  });

  it("a bundle with the document cell: no sentence about access, and no Source (its edits go live, this page read the text once)", () => {
    renderers = {
      bundle: {
        slug: "synap",
        version: "1",
        setSha256: "s",
        reactVersion: "19",
      },
      defaults: { document: "document" },
      installed: [
        {
          key: "cell:synap:document",
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
      ],
    };
    for (const canEdit of [true, false]) {
      answer = doc("Just a note.", canEdit);
      const out = renderToStaticMarkup(<DocumentView id="d1" />);
      expect(out, String(canEdit)).not.toMatch(HINT);
      expect(out, String(canEdit)).toContain('data-reader="fill"');
      // Source would show the text as the page first read it, after edits.
      expect(out, String(canEdit)).not.toContain('role="radiogroup"');
      expect(out, String(canEdit)).not.toContain("data-document-source");
    }
  });
});

/** The bar's radio segments: [label, checked] in order. */
function radios(out: string): [string, boolean][] {
  const bar = out.slice(0, out.indexOf("</header>"));
  return [
    ...bar.matchAll(/<button[^>]*role="radio"[^>]*>(.*?)<\/button>/g),
  ].map((m) => [
    m[1]!.replace(/<[^>]+>/g, ""),
    /aria-checked="true"/.test(m[0]),
  ]);
}

const page = (html: string) => ({
  ...doc(html, false),
  document: { ...doc(html, false).document, type: "html" },
});
const PAGE = "<h1>Q3 report</h1><p>Numbers.</p>";

describe("/open/document: full size by default, Read · Source on the bar (founder, 4 Dec 2026)", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a stored HTML page fills the window by default: the full-size box, no Content row, no Full size, no Page tabs", () => {
    answer = page(PAGE);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain('data-reader="fill"');
    expect(out).not.toContain("max-w-6xl");
    // The frame sits in the full-size box, filling it, with no ring.
    expect(out).toContain("data-frame-fill");
    expect(out).toMatch(/<iframe[^>]*class="block h-full w-full bg-white"/);
    const body = out.slice(out.indexOf("<main"));
    expect(body).not.toContain(">Content<");
    expect(body).not.toContain("Full size");
    expect(body).not.toContain('role="tablist"');
    expect(body).not.toContain(">Page<");
  });

  it("the bar carries Read · Source as ONE radio group, Read chosen and marked by a check, not by colour alone", () => {
    answer = page(PAGE);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar).toMatch(
      /role="radiogroup"[^>]*aria-label="How to show this document"/
    );
    expect(radios(out)).toEqual([
      ["Read", true],
      ["Source", false],
    ]);
    // One tab stop: the chosen segment only.
    expect(bar.match(/role="radio"[^>]*tabindex="0"/g) ?? []).toHaveLength(1);
    // The chosen segment draws a check mark (an svg) before its word.
    expect(bar).toMatch(/aria-checked="true"[^>]*><svg[^>]*>.*?<\/svg>Read</);
    // Read is the page, running: the source is not drawn.
    expect(out).not.toContain("data-document-source");
  });

  it("a Markdown text has the switch too; plain text, an empty document and a file have none", () => {
    answer = doc("# Title\n\nJust a note.", false);
    expect(radios(renderToStaticMarkup(<DocumentView id="d1" />))).toEqual([
      ["Read", true],
      ["Source", false],
    ]);
    answer = {
      ...doc("Plain words.", false),
      document: { ...doc("", false).document, type: "text" },
    };
    expect(radios(renderToStaticMarkup(<DocumentView id="d1" />))).toEqual([]);
    answer = doc("   ", false);
    expect(renderToStaticMarkup(<DocumentView id="d1" />)).not.toContain(
      'role="radiogroup"'
    );
  });

  it("the words follow the locale", () => {
    setAmbientCatalogLocale("fr");
    try {
      answer = page(PAGE);
      // As the console mounts it: its language is the person's own.
      const out = renderToStaticMarkup(
        <ConsoleLocaleProvider>
          <DocumentView id="d1" />
        </ConsoleLocaleProvider>
      );
      expect(radios(out)).toEqual([
        ["Lire", true],
        ["Source", false],
      ]);
      expect(out).toContain(">Partager</button>");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });

  it("Source shows the stored source, and Read stays mounted under it, hidden (the page keeps its state)", () => {
    answer = page(PAGE);
    forcedMode = "source";
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(radios(out)).toEqual([
      ["Read", false],
      ["Source", true],
    ]);
    // The source, escaped, as text.
    const src = out.indexOf("data-document-source");
    expect(src).toBeGreaterThan(-1);
    expect(out.slice(src)).toContain("&lt;h1&gt;Q3 report&lt;/h1&gt;");
    // The running page is still there, in the hidden Read body.
    const read = out.indexOf('<div hidden="" data-document-read="">');
    expect(read).toBeGreaterThan(-1);
    const frame = out.indexOf("<iframe");
    expect(frame).toBeGreaterThan(read);
    expect(frame).toBeLessThan(src);
    // Read: the body is shown, the source is not drawn.
    forcedMode = null;
    const reading = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(reading).toContain('<div data-document-read="">');
    expect(reading).not.toContain("data-document-source");
  });

  describe("slides edited by hand (frame contract 66)", () => {
    const SLIDES_PACK = {
      bundle: {
        slug: "synap",
        version: "1",
        setSha256: "s",
        reactVersion: "19",
      },
      defaults: { slides: "slides" },
      installed: [
        {
          key: "cell:synap:slides",
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
      ],
    };
    const modesOf = () =>
      (
        documentTree() as ReactElement<{
          modes?: { options: { key: string }[] } | null;
        }>
      ).props.modes?.options.map((o) => o.key);
    const made = (type: string) => ({
      documentId: "d0",
      revision: 1,
      recipe: { type, template: "blank", settings: {} },
    });
    beforeEach(() => {
      answer = { ...page(PAGE), canEdit: true };
      renderers = SLIDES_PACK;
      pageMadeFrom = made("slides");
    });
    afterEach(() => {
      pageMadeFrom = null;
    });

    it("offers Edit between Read and Source, and reads until it is pressed", () => {
      expect(modesOf()).toEqual(["read", "edit", "source"]);
      const out = renderToStaticMarkup(<DocumentView id="d1" />);
      expect(out).toContain('<div data-document-read="">');
      expect(out).not.toContain("data-hand-edit");
    });

    it("offers no Edit without the pack's cell, without the right to edit, nor on another page", () => {
      renderers = { bundle: null, defaults: {}, installed: [] };
      expect(modesOf()).toEqual(["read", "source"]);
      renderers = SLIDES_PACK;
      answer = { ...page(PAGE), canEdit: false };
      expect(modesOf()).toEqual(["read", "source"]);
      answer = { ...page(PAGE), canEdit: true };
      pageMadeFrom = made("page");
      expect(modesOf()).toEqual(["read", "source"]);
    });

    it("a made page is edited in the pack's page cell, never in its slides cell", () => {
      const [cell] = SLIDES_PACK.installed;
      renderers = {
        ...SLIDES_PACK,
        defaults: { page: "page" },
        installed: [{ ...cell!, key: "cell:synap:page" }],
      };
      expect(modesOf()).toEqual(["read", "source"]);
      pageMadeFrom = made("page");
      expect(modesOf()).toEqual(["read", "edit", "source"]);
      pageMadeFrom = null;
      expect(modesOf()).toEqual(["read", "source"]);
    });

    const press = (key: string) =>
      (
        documentTree() as ReactElement<{
          modes: { onSelect: (k: string) => void };
        }>
      ).props.modes.onSelect(key);

    it("nothing unsaved: Edit to Read goes at once", () => {
      forcedMode = "edit";
      press("read");
      expect(modeAsks).toEqual(["read"]);
    });

    describe("with changes that are not saved", () => {
      /** Who was held, and how they go on. */
      let held: (() => void)[];
      let letGo: () => void;
      beforeEach(() => {
        held = [];
        letGo = addLeaveHold((go) => {
          held.push(go);
          return true;
        });
      });
      afterEach(() => letGo());

      it.each(["read", "source"])(
        "Edit to %s waits for the hold, then goes on",
        (key) => {
          forcedMode = "edit";
          press(key);
          expect(held).toHaveLength(1);
          expect(modeAsks).toEqual([]);
          held[0]!();
          expect(modeAsks).toEqual([key]);
        }
      );

      it("only leaving Edit is held: into it, and between Read and Source, is not", () => {
        press("source");
        press("edit");
        expect(held).toEqual([]);
        expect(modeAsks).toEqual(["source", "edit"]);
      });

      it("a waiting change opened in place of the slides is held too", () => {
        const { changes } = findElement(documentTree(), ProposedChangesDoor)!
          .props as Parameters<typeof ProposedChangesDoor>[0];
        changes.toggle();
        changes.pick("p1");
        expect(held).toHaveLength(2);
      });
    });
  });

  it("the bar's switch asks for the mode it names", () => {
    answer = page(PAGE);
    // The page returns its shell (`OpenObject`) with the bar's modes.
    const shell = documentTree() as ReactElement<{
      modes?: { onSelect: (k: string) => void } | null;
    }>;
    expect(shell.props.modes).toBeTruthy();
    shell.props.modes!.onSelect("source");
    shell.props.modes!.onSelect("read");
    expect(modeAsks).toEqual(["source", "read"]);
  });

  it("'View source' on a page too large to run flips the bar's switch to Source", () => {
    const big = `<p>${"x".repeat(CELL_FRAME_MAX_BYTES + 1)}</p>`;
    answer = page(big);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain("View source");
    expect(out.match(/<iframe\b/g) ?? []).toHaveLength(0);
    // Through the real chain: the page's body → the page body → its button.
    const section = findElement(documentTree(), DocumentContentSection);
    expect(section).not.toBeNull();
    const body = DocumentContentSection(
      section!.props as Parameters<typeof DocumentContentSection>[0]
    ) as ReactElement;
    expect(body.type).toBe(HtmlPageBody);
    const notRun = HtmlPageBody(
      body.props as Parameters<typeof HtmlPageBody>[0]
    ) as ReactElement<{ action: ReactElement<{ onPress: () => void }> }>;
    notRun.props.action.props.onPress();
    expect(modeAsks).toEqual(["source"]);
  });
});

describe("/open/document: a body that reads here opens in the reader", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a note reads in the whole window at the document frame, no card", () => {
    answer = doc("Just a note.", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain('data-reader="document"');
    expect(out).toContain("max-w-6xl");
    expect(out).toMatch(/<h1[^>]*>Q3 plan<\/h1>/);
    expect(out).not.toContain("Open in app");
    expect(out).not.toContain("min-h-screen");
    // The title is text, never a door: the only Home door is the mark.
    expect(out).not.toMatch(/<a[^>]*>[^<]*Q3 plan/);
  });

  it("an empty document keeps its card, where its one sentence reads", () => {
    answer = doc("   ", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).not.toContain("data-reader");
    expect(out).toContain("min-h-screen");
    expect(out).toContain("Nothing written here yet.");
  });
});

describe("/open/document: the changes waiting on it (wave 7 slice 4)", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("nothing waits: no chip, the document as it is", () => {
    answer = doc("Just a note.", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).not.toContain("data-proposed-changes");
    expect(out).toContain("data-reader");
  });

  it("one waits: '1 proposed change' over the document, closed", () => {
    answer = doc("Just a note.", false);
    waiting = [
      {
        id: "p1",
        createdAt: new Date().toISOString(),
        proposalType: "update",
        targetType: "document",
        targetId: "d1",
        request: { data: { documentId: "d1", content: "x" } },
      },
    ];
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain('data-proposed-changes="chip"');
    expect(out).toContain("1 proposed change");
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("data-reader");
  });
});
