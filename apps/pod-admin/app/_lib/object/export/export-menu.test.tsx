/**
 * The Export menu, driven through the REAL `ExportMenu` (its reads, the
 * model, the drawn menu) against a fake tRPC, with HeroUI's menu drawn open
 * and plain so its items, `disabledKeys` and `onAction` are visible:
 *   - the engine OFF disables "PDF on the pod" and the menu says why;
 *   - the engine ON enables it, and choosing it runs the ONE door
 *     (`documents.exportPdf`) for this document;
 *   - "Print or save as PDF" opens the print view and writes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  engine: "off" as string,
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
        useQuery: () => ({ data: { pdfEngine: h.engine }, error: null }),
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

import { ExportMenu } from "./export-menu";

const opened: unknown[][] = [];
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.engine = "off";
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
