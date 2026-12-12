/**
 * Download a copy (the Share popover's second section), driven through the
 * REAL `useDocumentDownload` (its reads, the model, its runs) and the real
 * `DownloadSection` against a fake tRPC, with HeroUI's Listbox drawn plain
 * so its items, `disabledKeys` and `onAction` are visible:
 *   - ONE PDF item: the pod's PDF (kept with the document, said so) when the
 *     pod makes PDFs and the person may keep it (choosing it runs the ONE
 *     door `documents.exportPdf` for this document, and its outcome is a
 *     toast); the print view otherwise (engine off, down, a reader who may
 *     not add to the space), its line saying why;
 *   - Markdown (.md) reads `documents.get` in its `readable` format for this
 *     document, FRESH (staleTime 0), and saves THAT text as a file named from
 *     the title; a body refused in that format is saved as stored;
 *   - Print opens the print view and writes nothing;
 *   - a web page or a stored file offers no item: one line says why;
 *   - an item that is off is described to the list (a disabled item cannot
 *     take focus); the receipt marks' names start with what they show.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

type Answer = { document: { title: string | null }; content: string };
const h = vi.hoisted(() => ({
  engine: "off" as string,
  keep: undefined as string | undefined,
  pending: false,
  statusInputs: [] as unknown[],
  doc: { type: "markdown", mimeType: "text/markdown" } as Record<
    string,
    unknown
  >,
  list: {} as {
    disabledKeys?: string[];
    onAction?: (key: string) => void;
    describedBy?: string;
  },
  runs: [] as unknown[],
  fetches: [] as { input: unknown; opts: unknown }[],
  /** The answer per format; an Error is thrown. */
  answers: {} as Record<string, Answer | Error>,
  pdfAnswer: { status: "created", fileEntityId: "f1", title: "Q" } as unknown,
  toasts: [] as { title: string; color?: string; description?: string }[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      documents: {
        get: {
          fetch: async (input: { format: string }, opts: unknown) => {
            h.fetches.push({ input, opts });
            const answer = h.answers[input.format];
            if (!answer || answer instanceof Error) {
              throw answer ?? new Error("no answer");
            }
            return answer;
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
          isPending: h.pending,
          mutateAsync: async (input: unknown) => {
            h.runs.push(input);
            return h.pdfAnswer;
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
  downloadOutcomeWords,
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
  h.pending = false;
  h.statusInputs.length = 0;
  h.doc = { type: "markdown", mimeType: "text/markdown" };
  h.list = {};
  h.runs.length = 0;
  h.fetches.length = 0;
  h.toasts.length = 0;
  h.answers = {
    readable: { document: { title: "Q/1: plan" }, content: "# Q\n\n*A chart*" },
    raw: {
      document: { title: "Q/1: plan" },
      content: '# Q\n\n:::synap-view{id="v1"}\n:::',
    },
  };
  h.pdfAnswer = { status: "created", fileEntityId: "f1", title: "Q" };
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
  it("engine ON and kept: says it KEEPS a PDF with the document (no download), runs exportPdf, and says the outcome in a toast", async () => {
    h.engine = "ok";
    h.keep = "ok";
    const html = render();
    expect(h.list.disabledKeys).toEqual([]);
    expect(itemText(html, "pdf")).toContain(
      "Makes a PDF and keeps it with this document, for anyone who can read it."
    );
    stubWindow();
    h.list.onAction!("pdf");
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.runs).toEqual([{ documentId: "d1" }]);
    expect(h.toasts[0]).toEqual({ title: "PDF ready: Q", color: "success" });
    expect(opened).toEqual([]);
  });

  it("sent for review: a toast says so; a refusal: a toast in its own words, with the detail", async () => {
    h.engine = "ok";
    h.keep = "ok";
    h.pdfAnswer = { status: "proposed", proposalId: "p1", reviewUrl: null };
    render();
    h.list.onAction!("pdf");
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]).toEqual({ title: "Sent for review", color: "default" });
    h.pdfAnswer = {
      status: "failed",
      code: "PDF_ENGINE_DOWN",
      detail: "engine timeout",
    };
    h.list.onAction!("pdf");
    await vi.waitFor(() => expect(h.toasts).toHaveLength(2));
    expect(h.toasts[1]).toEqual({
      title: "The PDF couldn’t be made right now. Try again in a few minutes.",
      description: "engine timeout",
      color: "danger",
    });
  });
});

describe("PDF: the print view otherwise, saying why", () => {
  const cases: [string, string | undefined, RegExp][] = [
    [
      "off",
      undefined,
      /^PDF — PDFs aren’t made here, so this opens a print view/,
    ],
    [
      "down",
      undefined,
      /^PDF — A PDF can’t be made here right now, so this opens a print view/,
    ],
    [
      "ok",
      "read_only",
      /can read this document but can’t add to the space.*opens a print view/,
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
      expect(itemText(html, "pdf")).toContain(
        "where your browser can save it as a PDF."
      );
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
  const capture = () => {
    const saved: { name: string; href: string }[] = [];
    const blobs: Blob[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      blobs.push(b as Blob);
      return "blob:copy";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => {
      revoked.push(u);
    });
    vi.stubGlobal("document", {
      createElement: () => {
        const a = {
          href: "",
          download: "",
          rel: "",
          click: () => saved.push({ name: a.download, href: a.href }),
          remove: () => undefined,
        };
        return a;
      },
      body: { appendChild: () => undefined },
    });
    return { saved, blobs, revoked };
  };

  it("reads THIS document's readable form FRESH and saves that text, named from its title", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const { saved, blobs, revoked } = capture();
      render();
      h.list.onAction!("markdown");
      // Microtasks only: the fake clock must not move before the revoke check.
      for (let i = 0; i < 20 && saved.length === 0; i++)
        await Promise.resolve();
      expect(saved).toHaveLength(1);
      expect(h.fetches).toEqual([
        {
          input: { documentId: "d1", format: "readable" },
          opts: { staleTime: 0 },
        },
      ]);
      expect(saved[0]).toEqual({ name: "Q 1 plan.md", href: "blob:copy" });
      expect(blobs[0]!.type).toBe("text/markdown;charset=utf-8");
      expect(await blobs[0]!.text()).toBe("# Q\n\n*A chart*");
      // The URL outlives the click: revoked only later.
      vi.advanceTimersByTime(500);
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(600);
      expect(revoked).toEqual(["blob:copy"]);
      expect(h.runs).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a body refused in the readable form (too large) is saved as stored, still fresh", async () => {
    h.answers.readable = new Error(
      "A markdown document has no readable markdown form."
    );
    const { saved, blobs } = capture();
    render();
    h.list.onAction!("markdown");
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(h.fetches.map((f) => f.input)).toEqual([
      { documentId: "d1", format: "readable" },
      { documentId: "d1", format: "raw" },
    ]);
    expect(
      h.fetches.every((f) => (f.opts as { staleTime: number }).staleTime === 0)
    ).toBe(true);
    expect(await blobs[0]!.text()).toBe('# Q\n\n:::synap-view{id="v1"}\n:::');
    expect(h.toasts).toEqual([]);
  });

  it("both reads failed: nothing saved, and it says so in words", async () => {
    h.answers.readable = new Error("BAD_REQUEST");
    h.answers.raw = new Error("offline");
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

describe("what cannot apply is absent; what is off says why", () => {
  it("a web page: no item at all, one line saying why", () => {
    h.engine = "ok";
    h.doc = { type: "html", mimeType: "text/html" };
    const html = render();
    expect(html).toContain(">Download a copy</h2>");
    expect(html).not.toContain("data-item=");
    expect(html).not.toContain("data-list");
    expect(html).toMatch(
      /data-download-unavailable="">A web page can’t be downloaded or printed from here yet\.</
    );
  });

  it("a stored file (not text): no item, one line saying why", () => {
    h.doc = { type: "text", mimeType: "application/octet-stream" };
    const html = render();
    expect(html).not.toContain("data-item=");
    expect(html).toContain("Only a text document can be downloaded");
  });

  it("a PDF being made: the PDF item is off and the list is described by its reason", () => {
    h.engine = "ok";
    h.keep = "ok";
    h.pending = true;
    const html = render();
    expect(h.list.disabledKeys).toEqual(["pdf"]);
    const id = h.list.describedBy;
    expect(id).toBeTruthy();
    const reasons = new RegExp(
      `<span id="${id!.replace(/[^\w:-]/g, "\\$&")}"[^>]*>([^<]*)<`
    ).exec(html)?.[1];
    expect(reasons).toBe("PDF: Making the PDF. It can take up to 3 minutes.");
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

  it("the toast's words for each outcome", () => {
    const t = exportT();
    expect(
      downloadOutcomeWords(t, { kind: "ready", fileEntityId: "f", title: "Q" })
    ).toBe("PDF ready: Q");
    expect(downloadOutcomeWords(t, { kind: "sent", proposalId: null })).toBe(
      "Sent for review"
    );
    expect(
      downloadOutcomeWords(t, {
        kind: "failed",
        words: "export.failed.notKept",
        detail: "",
      })
    ).toContain("can’t add to the space");
  });
});

describe("in French", () => {
  it("the section and its items speak French", () => {
    setAmbientCatalogLocale("fr");
    try {
      const html = render();
      expect(html).toContain(">Télécharger une copie</h2>");
      expect(itemText(html, "print")).toMatch(/^Imprimer — /);
      expect(itemText(html, "pdf")).toContain("une vue d’impression s’ouvre");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});
