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
    widgetDefinitions: {
      get: { useQuery: () => loading() },
      // The header's renderer switch: the cells' names.
      listMeta: { useQuery: () => ({ data: [] }) },
    },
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

describe("/open/document: the header", () => {
  beforeEach(() => setAmbientCatalogLocale("en"));

  it("a living document wears a Live mark and says document, never page", () => {
    answer = doc(LIVING, false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain(">Live<");
    expect(out).toContain("This document is live in the Synap app");
    expect(out).not.toContain("This page is live");
  });

  it("a plain note has no Live mark and its summary comes from the catalog", () => {
    answer = doc("Just a note.", true);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).not.toContain(">Live<");
    expect(out).toContain("You can read it here. Edit it in the Synap app.");
  });

  it("the non-living summary follows the locale like the living one", () => {
    setAmbientCatalogLocale("fr");
    try {
      answer = doc("Just a note.", false);
      const out = renderToStaticMarkup(<DocumentView id="d1" />);
      expect(out).toContain("Vous pouvez le lire ici.");
      expect(out).not.toContain("You can read it here.");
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

  it("no bundle: the reader, and one line that editing comes with the renderers", () => {
    answer = doc("  ", true);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).toContain("Editing here comes with Synap’s renderers");
    expect(out).toContain(READER);
  });

  it("no bundle, a reader who cannot edit: no line", () => {
    answer = doc("Just a note.", false);
    const out = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(out).not.toContain("Editing here comes with");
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
    expect(out).not.toContain("Editing here comes with");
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
    expect(out).not.toContain("Editing here comes with");
  });

  it("a bundle with the document cell: the header says the editor's access, never 'edit it in the app'", () => {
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
    answer = doc("Just a note.", true);
    const editor = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(editor).toContain("You can edit it here.");
    expect(editor).not.toContain("Edit it in the Synap app");
    answer = doc("Just a note.", false);
    const reader = renderToStaticMarkup(<DocumentView id="d1" />);
    expect(reader).toContain("You can read it here.");
    expect(reader).not.toContain("You can edit it here.");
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
