/**
 * Download a copy (the Share popover's second section), driven through the
 * REAL `useDocumentDownload` (its reads, the model, its runs) and the real
 * `DownloadSection` against a fake tRPC, with HeroUI's Listbox drawn plain
 * so its items, `disabledKeys` and `onAction` are visible:
 *   - ONE PDF item: the pod's PDF when the pod makes PDFs and the person may
 *     keep it (choosing it runs the ONE door `documents.exportPdf` for this
 *     document); the print view otherwise (engine off, down, a reader who
 *     may not add to the space), its line saying why;
 *   - Markdown (.md) reads `documents.get` in its `readable` format for this
 *     document and saves THAT text as a file named from the title;
 *   - Print opens the print view and writes nothing;
 *   - a web page: all three off, each with its reason; the list is described
 *     by the reasons (a disabled item cannot take focus);
 *   - the receipt marks' names start with what they show; a run's outcome is
 *     handed to the live region's words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  engine: "off" as string,
  keep: undefined as string | undefined,
  statusInputs: [] as unknown[],
  doc: { type: "markdown", mimeType: "text/markdown", title: "Q" } as Record<
    string,
    unknown
  >,
  list: {} as {
    disabledKeys?: string[];
    onAction?: (key: string) => void;
    describedBy?: string;
  },
  runs: [] as unknown[],
  fetches: [] as unknown[],
  readable: {
    document: { title: "Q/1: plan" },
    content: "# Q\n\n*A chart*",
  } as unknown,
  toasts: [] as { title: string }[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      documents: {
        get: {
          fetch: async (input: unknown) => {
            h.fetches.push(input);
            return h.readable;
          },
        },
      },
    }),
    documents: {
      get: {
        useQuery: () => ({
          data: { document: h.doc, content: "# Q" },
          error: null,
          isLoading: false,
        }),
      },
      exportStatus: {
        useQuery: (input: unknown) => {
          h.statusInputs.push(input);
          return {
            data: { pdfEngine: h.engine, keep: h.keep },
            error: null,
          };
        },
      },
      exportPdf: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.runs.push(input);
            return { status: "created", fileEntityId: "f1", title: "Q" };
          },
        }),
      },
    },
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Listbox = (props: Record<string, unknown>) => {
    h.list.disabledKeys = [...((props.disabledKeys as string[]) ?? [])];
    h.list.onAction = props.onAction as (key: string) => void;
    h.list.describedBy = props["aria-describedby"] as string | undefined;
    return createElement(
      "ul",
      { "data-list": "", "aria-describedby": props["aria-describedby"] },
      props.children as never
    );
  };
  const ListboxItem = (props: Record<string, unknown>) =>
    createElement(
      "li",
      { "data-item": props["data-download-item"] as string },
      props.children as never,
      " — ",
      props.description as never
    );
  return {
    ...real,
    Listbox,
    ListboxItem,
    addToast: (t: { title: string }) => {
      h.toasts.push(t);
      return "";
    },
  };
});

import {
  DownloadSection,
  downloadAnnouncement,
  useDocumentDownload,
} from "./download-section";
import { exportT } from "./copy";
import { downloadState } from "./export-model";

/** The real hook feeding the real section, as the Share popover does. */
function Harness({ documentId }: { documentId: string }) {
  const d = useDocumentDownload(documentId);
  return (
    <DownloadSection
      state={d.state}
      receipt={d.receipt}
      onAction={d.onAction}
    />
  );
}
const render = () => renderToStaticMarkup(<Harness documentId="d1" />);

const opened: unknown[][] = [];
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.engine = "off";
  h.keep = undefined;
  h.statusInputs.length = 0;
  h.doc = { type: "markdown", mimeType: "text/markdown", title: "Q" };
  h.list = {};
  h.runs.length = 0;
  h.fetches.length = 0;
  h.toasts.length = 0;
  h.readable = {
    document: { title: "Q/1: plan" },
    content: "# Q\n\n*A chart*",
  };
  opened.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const itemText = (html: string, key: string) =>
  new RegExp(`<li data-item="${key}">([^<]*)</li>`).exec(html)?.[1] ?? "";
/** A window only for the press (the render runs on the server path). */
const stubWindow = () =>
  vi.stubGlobal("window", {
    open: (...args: unknown[]) => opened.push(args),
  });

describe("Download a copy: its three items", () => {
  it("PDF, Markdown (.md) and Print, under 'Download a copy'", () => {
    const html = render();
    expect(html).toContain(">Download a copy</h2>");
    expect(itemText(html, "pdf")).toMatch(/^PDF — /);
    expect(itemText(html, "markdown")).toMatch(/^Markdown \(\.md\) — /);
    expect(itemText(html, "print")).toMatch(/^Print — /);
    // No second PDF item, no "Export" word.
    expect(html.match(/data-item="/g)).toHaveLength(3);
    expect(html).not.toMatch(/export/i);
  });
});

describe("PDF: the pod when it can", () => {
  it("engine ON and kept: offered, and choosing it runs exportPdf for this document", async () => {
    h.engine = "ok";
    h.keep = "ok";
    const html = render();
    expect(h.list.disabledKeys).toEqual([]);
    expect(itemText(html, "pdf")).toContain("kept on the pod");
    stubWindow();
    h.list.onAction!("pdf");
    await vi.waitFor(() => expect(h.runs).toEqual([{ documentId: "d1" }]));
    expect(opened).toEqual([]);
  });
});

describe("PDF: the browser otherwise, saying why", () => {
  const cases: [string, string | undefined, RegExp][] = [
    ["off", undefined, /doesn’t make PDFs itself.*your browser/],
    ["down", undefined, /can’t make a PDF right now.*your browser/],
    [
      "ok",
      "read_only",
      /can read this document but can’t add to the space.*your browser/,
    ],
  ];
  for (const [engine, keep, words] of cases) {
    it(`engine ${engine}${keep ? `, ${keep} reader` : ""}: offered, says why, and opens the print view (nothing runs on the pod)`, () => {
      h.engine = engine;
      h.keep = keep;
      const html = render();
      expect(h.statusInputs.at(-1)).toEqual({ documentId: "d1" });
      expect(h.list.disabledKeys).toEqual([]);
      expect(itemText(html, "pdf")).toMatch(words);
      stubWindow();
      h.list.onAction!("pdf");
      expect(opened).toEqual([
        ["/open/document/d1?print=1", "_blank", "noopener"],
      ]);
      expect(h.runs).toEqual([]);
    });
  }
});

describe("Markdown (.md)", () => {
  it("reads THIS document's readable form and saves that text, named from its title", async () => {
    const saved: { name: string; href: string; clicked: boolean }[] = [];
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      blobs.push(b as Blob);
      return "blob:copy";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.stubGlobal("document", {
      createElement: () => {
        const a = {
          href: "",
          download: "",
          rel: "",
          click: () =>
            saved.push({ name: a.download, href: a.href, clicked: true }),
          remove: () => undefined,
        };
        return a;
      },
      body: { appendChild: () => undefined },
    });
    render();
    h.list.onAction!("markdown");
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(h.fetches).toEqual([{ documentId: "d1", format: "readable" }]);
    expect(saved[0]).toEqual({
      name: "Q 1 plan.md",
      href: "blob:copy",
      clicked: true,
    });
    expect(blobs[0]!.type).toBe("text/markdown;charset=utf-8");
    expect(await blobs[0]!.text()).toBe("# Q\n\n*A chart*");
    expect(h.runs).toEqual([]);
  });

  it("a failed read saves nothing and says so in words", async () => {
    h.readable = Promise.reject(new Error("BAD_REQUEST"));
    // Swallow the unhandled marker of the pre-built rejection.
    (h.readable as Promise<unknown>).catch(() => undefined);
    const created = vi.fn();
    vi.stubGlobal("document", { createElement: created });
    render();
    h.list.onAction!("markdown");
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]!.title).toBe("The Markdown copy couldn’t be made.");
    expect(created).not.toHaveBeenCalled();
  });
});

describe("Print", () => {
  it("opens the print view in a new tab and runs nothing on the pod", () => {
    h.engine = "ok";
    h.keep = "ok";
    render();
    stubWindow();
    h.list.onAction!("print");
    expect(opened).toEqual([
      ["/open/document/d1?print=1", "_blank", "noopener"],
    ]);
    expect(h.runs).toEqual([]);
  });
});

describe("an item that is off says why", () => {
  it("a web page: all three off, each saying so, and the list is described by the reasons", () => {
    h.engine = "ok";
    h.doc = { type: "html", mimeType: "text/html" };
    const html = render();
    expect(h.list.disabledKeys).toEqual(["pdf", "markdown", "print"]);
    for (const key of ["pdf", "markdown", "print"]) {
      expect(itemText(html, key)).toContain("A web page can’t be downloaded");
    }
    const id = h.list.describedBy;
    expect(id).toBeTruthy();
    const reasons = new RegExp(
      `<span id="${id!.replace(/[^\w:-]/g, "\\$&")}"[^>]*>([^<]*)<`
    ).exec(html)?.[1];
    expect(reasons).toContain("Markdown (.md): A web page can’t be downloaded");
  });

  it("a stored file (not text): all three off with that reason", () => {
    h.doc = { type: "text", mimeType: "application/octet-stream" };
    const html = render();
    expect(h.list.disabledKeys).toEqual(["pdf", "markdown", "print"]);
    expect(itemText(html, "print")).toContain(
      "Only a text document can be downloaded"
    );
  });

  it("everything offered: nothing describes the list", () => {
    h.engine = "ok";
    h.keep = "ok";
    render();
    expect(h.list.describedBy).toBeUndefined();
  });
});

describe("the outcome of the pod's PDF", () => {
  const view = (receipt: Parameters<typeof DownloadSection>[0]["receipt"]) =>
    renderToStaticMarkup(
      <DownloadSection
        state={downloadState({
          document: { state: "read", type: "markdown" },
          engine: "ok",
          running: false,
        })}
        receipt={receipt}
        onAction={() => undefined}
      />
    );
  const ariaOf = (html: string) =>
    /<a[^>]*aria-label="([^"]*)"/.exec(html)?.[1] ?? "";

  it("the receipt marks' names start with the text they show", () => {
    const ready = view({ kind: "ready", fileEntityId: "f1", title: "Q" });
    expect(ariaOf(ready)).toMatch(/^PDF ready\b/);
    expect(ready).toContain(">PDF ready<");
    const sent = view({ kind: "sent", proposalId: "p1" });
    expect(ariaOf(sent)).toMatch(/^Sent for review\b/);
  });

  it("what the live region says: the outcome; a failure is left to its toast", () => {
    const t = exportT();
    expect(
      downloadAnnouncement(t, { kind: "ready", fileEntityId: "f", title: "Q" })
    ).toBe("PDF ready: Q");
    expect(downloadAnnouncement(t, { kind: "sent", proposalId: null })).toBe(
      "Sent for review"
    );
    expect(
      downloadAnnouncement(t, {
        kind: "failed",
        words: "export.failed.notKept",
        detail: "",
      })
    ).toBe("");
  });
});

describe("in French", () => {
  it("the section and its items speak French", () => {
    setAmbientCatalogLocale("fr");
    try {
      const html = render();
      expect(html).toContain(">Télécharger une copie</h2>");
      expect(itemText(html, "print")).toMatch(/^Imprimer — /);
      expect(itemText(html, "pdf")).toContain("votre navigateur");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});
