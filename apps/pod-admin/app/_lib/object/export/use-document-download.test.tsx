/**
 * Share › Download of a document, driven through the REAL
 * `useDocumentDownload` (its reads, the model, its runs) and the real rows
 * (`share/download-step.tsx`) against a fake tRPC, with HeroUI's buttons drawn
 * plain:
 *   - ONE PDF item: the pod's PDF (kept with the document, said so) when the
 *     pod makes PDFs and the person may keep it (choosing it runs the ONE
 *     door `documents.exportPdf` for this document, and its outcome is a
 *     toast); the print view otherwise (engine off, down, a reader who may
 *     not add to the space), its line saying why;
 *   - Markdown (.md) reads `documents.get` in its `readable` format for this
 *     document, FRESH (staleTime 0), and saves THAT text as a file named from
 *     the title; a body refused in that format is saved as stored;
 *   - Print opens the print view and writes nothing;
 *   - what is no text (a web page's body, a stored file) has no row at all, as
 *     nobody can download it here; a read under way, or failed, says so;
 *   - an item that is off is no button and says why; the names of the doors to
 *     what a run came to start with what the row shows.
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
  /** Each row's press, by its name. */
  rows: {} as Record<string, () => void>,
  engineUnasked: false,
  docError: null as unknown,
  docLoading: false,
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
          data:
            h.docError || h.docLoading
              ? undefined
              : { document: h.doc, content: "# Q" },
          error: h.docError,
          isLoading: h.docLoading,
        }),
      },
      exportStatus: {
        useQuery: (input: unknown) => {
          h.statusInputs.push(input);
          return {
            data: h.engineUnasked
              ? undefined
              : { pdfEngine: h.engine, keep: h.keep },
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
  const Button = (props: Record<string, unknown>) => {
    const row = props["data-share-row"] as string | undefined;
    if (row) h.rows[row] = props.onPress as () => void;
    return createElement(
      props.href ? "a" : "button",
      {
        href: props.href as string | undefined,
        "aria-label": props["aria-label"] as string | undefined,
        "data-share-row": row,
      },
      props.children as never
    );
  };
  return {
    ...real,
    Button,
    addToast: (t: { title: string }) => {
      h.toasts.push(t);
      return "";
    },
  };
});

import { DownloadRow, DownloadStep } from "../share/download-step";
import { exportT } from "./copy";
import { downloadState, type PdfExportReceipt } from "./export-model";
import {
  downloadOutcomeWords,
  useDocumentDownload,
} from "./use-document-download";

/** The real hook feeding the real rows, as Share does. */
function Harness({ documentId }: { documentId: string }) {
  const download = useDocumentDownload(documentId);
  return (
    <>
      <section id="list">
        <DownloadRow download={download} seen={null} onOpen={() => undefined} />
      </section>
      <section id="step">
        <DownloadStep download={download} seen={null} />
      </section>
    </>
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
  h.rows = {};
  h.engineUnasked = false;
  h.docError = null;
  h.docLoading = false;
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

/** What a part of it says, its marks aside: "PDF — Makes a PDF…". */
const words = (html: string) =>
  html
    .replace(/<svg[^]*?<\/svg>/g, "")
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .filter(Boolean)
    .join(" — ");
const part = (html: string, id: "list" | "step") =>
  html.split(`<section id="${id}">`)[1]!.split("</section>")[0]!;
/** A row of the step, pressed or not, by its name. */
const itemText = (html: string, key: string) => {
  const [, ...rows] = part(html, "step").split(
    /(?=data-share-(?:row|still)=")/
  );
  const row = rows.find((r) => new RegExp(`^[a-z-]+="${key}"`).test(r));
  return row ? words(`<i ${row}`.replace(/<[a-z]+[^>]*$/, "")) : "";
};
/** A window only for the press (the render runs on the server path). */
const stubWindow = () =>
  vi.stubGlobal("window", {
    open: (...args: unknown[]) => opened.push(args),
  });

describe("Download a copy: its three items", () => {
  it("PDF, Markdown (.md) and Print, one step past 'Download a copy'", () => {
    const html = render();
    expect(words(part(html, "list"))).toBe("Download a copy");
    expect(itemText(html, "pdf")).toMatch(/^PDF — /);
    expect(itemText(html, "markdown")).toMatch(/^Markdown \(\.md\) — /);
    expect(itemText(html, "print")).toMatch(/^Print — /);
    // No second PDF item, no "Export" word.
    expect(Object.keys(h.rows)).toEqual([
      "download",
      "pdf",
      "markdown",
      "print",
    ]);
    expect(html).not.toMatch(/export/i);
  });
});

describe("PDF: the pod when it can", () => {
  it("engine ON and kept: says it KEEPS a PDF with the document (no download), runs exportPdf, and says the outcome in a toast", async () => {
    h.engine = "ok";
    h.keep = "ok";
    const html = render();
    expect(itemText(html, "pdf")).toContain(
      "Makes a PDF and keeps it with this document, for anyone who can read it. From a session’s document, the PDF is only yours."
    );
    stubWindow();
    h.rows.pdf!();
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
    h.rows.pdf!();
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]).toEqual({ title: "Sent for review", color: "default" });
    h.pdfAnswer = {
      status: "failed",
      code: "PDF_ENGINE_DOWN",
      detail: "engine timeout",
    };
    h.rows.pdf!();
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
      expect(itemText(html, "pdf")).toMatch(words);
      expect(itemText(html, "pdf")).toContain(
        "where your browser can save it as a PDF."
      );
      stubWindow();
      h.rows.pdf!();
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
      h.rows.markdown!();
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
    h.rows.markdown!();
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
    h.rows.markdown!();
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
    h.rows.print!();
    expect(opened).toEqual([
      ["/open/document/d1?print=1", "_blank", "noopener"],
    ]);
    expect(h.runs).toEqual([]);
  });
});

describe("what cannot apply is absent; what is off says why", () => {
  it.each([
    ["a web page's body", { type: "html", mimeType: "text/html" }],
    ["a stored file", { type: "text", mimeType: "application/octet-stream" }],
  ])("%s: no row at all, nobody can download it here", (_, doc) => {
    h.engine = "ok";
    h.doc = doc;
    expect(words(render())).toBe("");
    expect(h.rows).toEqual({});
  });

  it("the document being read, or not readable: said on the row, which is no door", () => {
    h.docLoading = true;
    expect(words(part(render(), "list"))).toBe(
      "Download a copy — Reading the document…"
    );
    h.docLoading = false;
    h.docError = new Error("boom");
    expect(words(part(render(), "list"))).toBe(
      "Download a copy — Couldn’t read the document, so no copy can be made."
    );
    expect(h.rows).toEqual({});
  });

  it("a PDF being made: said on the list and on the step, where it can't be pressed twice", () => {
    h.engine = "ok";
    h.keep = "ok";
    h.pending = true;
    const html = render();
    expect(words(part(html, "list"))).toBe("Download a copy — Making the PDF…");
    expect(itemText(html, "pdf")).toContain("Making the PDF…");
    expect(h.rows.pdf).toBeUndefined();
    // The others are not in its way.
    expect(h.rows.markdown).toBeTruthy();
  });

  it("the pod has not answered yet: no press before it does, and the row says so", () => {
    h.engineUnasked = true;
    const html = render();
    expect(h.rows.pdf).toBeUndefined();
    expect(itemText(html, "pdf")).toContain(
      "Checking whether a PDF can be made"
    );
  });
});

describe("the outcome of the pod's PDF", () => {
  const view = (
    receipt: PdfExportReceipt,
    seen: PdfExportReceipt | null = null
  ) =>
    renderToStaticMarkup(
      <DownloadStep
        download={{
          state: downloadState({
            document: { state: "read", type: "markdown" },
            engine: "ok",
            keep: "ok",
            running: false,
          }),
          receipt,
          onOpen: () => undefined,
          onAction: () => undefined,
          makePdf: () => undefined,
        }}
        seen={seen}
      />
    );
  const ariaOf = (html: string) =>
    /<a[^>]*aria-label="([^"]*)"/.exec(html)?.[1] ?? "";

  it("its row says what it came to, and the door's name starts the same", () => {
    const done = { kind: "ready", fileEntityId: "f1", title: "Q" } as const;
    const ready = view(done);
    expect(ariaOf(ready)).toMatch(/^PDF ready\b/);
    expect(ready).toContain(">PDF ready<");
    expect(h.rows.pdf).toBeUndefined();
    const sent = view({ kind: "sent", proposalId: "p1" });
    expect(ariaOf(sent)).toMatch(/^Sent for review\b/);
    // Opened again later, it can be made again.
    expect(view(done, done)).not.toContain("PDF ready");
    expect(h.rows.pdf).toBeTruthy();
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
  it("the rows speak French", () => {
    setAmbientCatalogLocale("fr");
    try {
      const html = render();
      expect(words(part(html, "list"))).toBe("Télécharger une copie");
      expect(itemText(html, "print")).toMatch(/^Imprimer — /);
      expect(itemText(html, "pdf")).toContain("une vue d’impression s’ouvre");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});
