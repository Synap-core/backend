/**
 * The Export menu, driven through the REAL `ExportMenu` (its reads, the
 * model, the drawn menu) against a fake tRPC, with HeroUI's menu drawn open
 * and plain so its items, `disabledKeys` and `onAction` are visible:
 *   - the engine OFF disables "PDF on the pod" and the menu says why;
 *   - the engine ON enables it, and choosing it runs the ONE door
 *     (`documents.exportPdf`) for this document;
 *   - a person who only reads the document's space: "PDF on the pod" is off
 *     WITH that reason (the status read for this document), Print stays;
 *   - "Print or save as PDF" opens the print view and writes nothing;
 *   - accessibility: the trigger's name follows "Making the PDF…", the
 *     receipt marks' names start with what they show, and a run's outcome is
 *     said in a polite live region.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  engine: "off" as string,
  keep: undefined as string | undefined,
  statusInputs: [] as unknown[],
  doc: { type: "markdown", mimeType: "text/markdown" } as Record<
    string,
    unknown
  >,
  menu: {} as {
    disabledKeys?: string[];
    onAction?: (key: string) => void;
  },
  runs: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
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
  const Pass = ({ children }: { children?: unknown }) =>
    createElement("div", null, children as never);
  const DropdownMenu = (props: Record<string, unknown>) => {
    h.menu.disabledKeys = [...((props.disabledKeys as string[]) ?? [])];
    h.menu.onAction = props.onAction as (key: string) => void;
    return createElement("ul", { "data-menu": "" }, props.children as never);
  };
  const DropdownItem = (props: Record<string, unknown>) =>
    createElement(
      "li",
      { "data-item": props["data-export-item"] as string },
      props.children as never,
      " — ",
      props.description as never
    );
  return {
    ...real,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu,
    DropdownItem,
    addToast: () => "",
  };
});

import { ExportMenu, ExportMenuView, exportAnnouncement } from "./export-menu";
import { exportT } from "./copy";
import { exportMenuState } from "./export-model";

const opened: unknown[][] = [];
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.engine = "off";
  h.keep = undefined;
  h.statusInputs.length = 0;
  h.doc = { type: "markdown", mimeType: "text/markdown" };
  h.menu = {};
  h.runs.length = 0;
  opened.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

const itemText = (html: string, key: string) =>
  new RegExp(`<li data-item="${key}">([^<]*)</li>`).exec(html)?.[1] ?? "";

describe("Export menu: PDF on the pod", () => {
  it("engine OFF: the pod item is disabled and says the engine is off", () => {
    const html = renderToStaticMarkup(<ExportMenu documentId="d1" />);
    expect(h.menu.disabledKeys).toEqual(["pod"]);
    expect(itemText(html, "pod")).toContain("PDF on the pod");
    expect(itemText(html, "pod")).toContain(
      "The PDF engine is off on this pod"
    );
    // Print stays offered.
    expect(itemText(html, "print")).toContain("Print or save as PDF");
  });

  it("engine ON: the pod item is enabled, and choosing it runs exportPdf for this document", async () => {
    h.engine = "ok";
    renderToStaticMarkup(<ExportMenu documentId="d1" />);
    expect(h.menu.disabledKeys).toEqual([]);
    h.menu.onAction!("pod");
    await vi.waitFor(() => expect(h.runs).toEqual([{ documentId: "d1" }]));
  });
});

describe("Export menu: a person who only reads the space", () => {
  it("the status is read for THIS document; read_only: the pod item is off WITH the reason, Print stays", () => {
    h.engine = "ok";
    h.keep = "read_only";
    const html = renderToStaticMarkup(<ExportMenu documentId="d1" />);
    expect(h.statusInputs.at(-1)).toEqual({ documentId: "d1" });
    expect(h.menu.disabledKeys).toEqual(["pod"]);
    expect(itemText(html, "pod")).toContain(
      "You can read this document but can’t add to the space it’s kept in"
    );
    expect(itemText(html, "print")).toContain("Print or save as PDF");
  });
});

describe("Export menu: accessibility", () => {
  const view = (props: Partial<Parameters<typeof ExportMenuView>[0]>) =>
    renderToStaticMarkup(
      <ExportMenuView
        state={exportMenuState({
          document: { state: "read", type: "markdown" },
          engine: "ok",
          running: false,
        })}
        receipt={null}
        onAction={() => undefined}
        {...props}
      />
    );
  const ariaOf = (html: string, tag: string) =>
    new RegExp(`<${tag}[^>]*aria-label="([^"]*)"`).exec(html)?.[1] ?? "";

  it("while it runs, the trigger's name is its visible label", () => {
    const html = view({
      state: exportMenuState({
        document: { state: "read", type: "markdown" },
        engine: "ok",
        running: true,
      }),
    });
    expect(ariaOf(html, "button")).toBe("Making the PDF…");
    expect(html).toContain("Making the PDF…");
  });

  it("the receipt marks' names start with the text they show", () => {
    const ready = view({
      receipt: { kind: "ready", fileEntityId: "f1", title: "Q" },
    });
    expect(ariaOf(ready, "a")).toMatch(/^PDF ready\b/);
    expect(ready).toContain(">PDF ready<");
    const sent = view({ receipt: { kind: "sent", proposalId: "p1" } });
    expect(ariaOf(sent, "a")).toMatch(/^Sent for review\b/);
  });

  it("a run's outcome is said in a polite live region; a failure is left to its toast", () => {
    const t = exportT();
    const said = exportAnnouncement(t, {
      kind: "ready",
      fileEntityId: "f",
      title: "Q",
    });
    expect(said).toBe("PDF ready: Q");
    expect(exportAnnouncement(t, { kind: "sent", proposalId: null })).toBe(
      "Sent for review"
    );
    expect(
      exportAnnouncement(t, {
        kind: "failed",
        words: "export.failed.notKept",
        detail: "",
      })
    ).toBe("");
    const html = view({ announcement: said });
    expect(html).toMatch(
      /<span role="status" aria-live="polite"[^>]*>PDF ready: Q</
    );
  });

  it("while the pod item is off, the trigger is described by its reason (a disabled item cannot take focus)", () => {
    const html = view({
      state: exportMenuState({
        document: { state: "read", type: "markdown" },
        engine: "ok",
        running: false,
        keep: "read_only",
      }),
    });
    const describedBy = /<button[^>]*aria-describedby="([^"]+)"/.exec(
      html
    )?.[1];
    expect(describedBy).toBeTruthy();
    const reason = new RegExp(
      `<span id="${describedBy!.replace(/[^\w:-]/g, "\\$&")}"[^>]*>([^<]*)<`
    ).exec(html)?.[1];
    expect(reason).toContain("can’t add to the space it’s kept in");
    // Offered: nothing to describe.
    expect(view({})).not.toMatch(/<button[^>]*aria-describedby=/);
  });
});

describe("Export menu: Print or save as PDF", () => {
  it("opens the print view in a new tab and runs nothing on the pod", () => {
    renderToStaticMarkup(<ExportMenu documentId="d1" />);
    // A window only for the press (the render runs on the server path).
    vi.stubGlobal("window", {
      open: (...args: unknown[]) => opened.push(args),
    });
    h.menu.onAction!("print");
    expect(opened).toEqual([
      ["/open/document/d1?print=1", "_blank", "noopener"],
    ]);
    expect(h.runs).toEqual([]);
  });

  it("a web page: both items off, and the menu says a frame cannot print", () => {
    h.engine = "ok";
    h.doc = { type: "html", mimeType: "text/html" };
    const html = renderToStaticMarkup(<ExportMenu documentId="d1" />);
    expect(h.menu.disabledKeys).toEqual(["pod", "print"]);
    expect(itemText(html, "print")).toContain("sandboxed frame");
  });
});
