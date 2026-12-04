import { beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("../../../lib/trpc", () => ({
  POD_URL: "",
  trpc: {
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
      hostModules: { useQuery: () => loading() },
    },
    profiles: { getEffectiveRenderers: { useQuery: () => loading() } },
    // The editor cell's source: still loading (the frame is not run here).
    widgetDefinitions: { get: { useQuery: () => loading() } },
    documents: {
      get: {
        useQuery: () => ({
          data: answer,
          error: null,
          isLoading: false,
          refetch: () => {},
        }),
      },
    },
    workspaces: { list: { useQuery: () => ({ data: [] }) } },
    useUtils: () => ({ client: {} }),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import { DocumentView } from "./document-view";

// No bundle unless a test installs one, whatever the test before it did.
beforeEach(() => {
  renderers = { bundle: null, defaults: {}, installed: [] };
  waiting = [];
});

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

  it("the bar copies the link and says so, never 'Share' (it shares nothing until the Share menu)", () => {
    answer = doc("Just a note.", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    const bar = out.slice(0, out.indexOf("</header>"));
    expect(bar).toContain("Copy link");
    expect(bar).not.toMatch(/>Share</);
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

  it("a bundle with the document cell: no sentence about access in the header, Read · Source on the bar", () => {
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
      const bar = out.slice(0, out.indexOf("</header>"));
      expect(bar, String(canEdit)).toContain('role="radiogroup"');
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
      const out = renderToStaticMarkup(<DocumentView id="d1" />);
      expect(radios(out)).toEqual([
        ["Lire", true],
        ["Source", false],
      ]);
      expect(out).toContain("Copier le lien");
    } finally {
      setAmbientCatalogLocale("en");
    }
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
    expect(out).toContain("Open in app");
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
