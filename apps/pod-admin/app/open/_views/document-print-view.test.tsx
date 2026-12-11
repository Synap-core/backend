/**
 * The print view (`/open/document/:id?print=1`): an A4 page of the
 * document's READABLE form, and never an iframe.
 *   - a text document: the body is the readable text (`format: "readable"`,
 *     every embed as prose), not the stored source with its directives;
 *   - a stored web page: no frame at all (a sandboxed frame cannot print),
 *     and the page says it cannot be printed from here;
 *   - the A4 stylesheet is on the page; the screen bar never prints.
 * The markdown body itself is drawn after mount (lazy), so the static
 * markup holds its loading state: the text is checked on the element tree.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  raw: null as unknown,
  readable: null as unknown,
  asked: [] as string[],
}));

vi.mock("../../../lib/trpc", () => ({
  POD_URL: "",
  trpc: {
    documents: {
      get: {
        useQuery: (input: { format: string }, opts?: { enabled?: boolean }) => {
          if (opts?.enabled === false) {
            return { data: undefined, error: null, isLoading: false };
          }
          h.asked.push(input.format);
          return {
            data: input.format === "readable" ? h.readable : h.raw,
            error: null,
            isLoading: false,
            refetch: () => {},
          };
        },
      },
    },
    // Whatever the body's renderer reads, never drawn here.
    renderers: { status: { useQuery: () => ({ isLoading: true }) } },
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    useUtils: () => ({ client: {} }),
  },
}));

import { DocumentPrintView } from "./document-print-view";
import { ContentBlock } from "../../_lib/object/content/content-block";

const RAW =
  'Intro.\n\n:::synap-cell{cellKey="chart-bar"}\n```json\n{}\n```\n\nTasks pile up.\n:::\n';
const READABLE = "Intro.\n\nTasks pile up.\n";

const docOf = (type: string, content: string) => ({
  document: {
    id: "d1",
    title: "Quote 12",
    type,
    mimeType: type === "html" ? "text/html" : "text/markdown",
    size: content.length,
    workspaceId: null,
  },
  content,
});

function tree(): ReactNode {
  let out: ReactNode = null;
  function Probe() {
    out = DocumentPrintView({ id: "d1" });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return out;
}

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

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.asked.length = 0;
});

describe("print view: a text document", () => {
  it("prints its READABLE form (embeds as prose), on an A4 page, with no iframe", () => {
    h.raw = docOf("markdown", RAW);
    h.readable = { ...docOf("markdown", READABLE), format: "readable" };
    const html = renderToStaticMarkup(<DocumentPrintView id="d1" />);
    expect(html).not.toMatch(/<iframe\b/);
    expect(html).toContain("size: A4");
    expect(html).toContain("Quote 12");
    expect(h.asked).toContain("readable");
    const body = findElement(tree(), ContentBlock);
    expect(body, "the body is drawn by ContentBlock").not.toBeNull();
    const prepared = (body!.props as { prepared: { text: string } }).prepared;
    expect(prepared.text).toBe(READABLE);
    expect(prepared.text).not.toContain(":::synap");
  });

  it("the screen bar (Back, Print) is marked never to print", () => {
    h.raw = docOf("markdown", RAW);
    h.readable = docOf("markdown", READABLE);
    const html = renderToStaticMarkup(<DocumentPrintView id="d1" />);
    const bar = /<nav[^>]*data-print-chrome=""[^>]*>[\s\S]*?<\/nav>/.exec(html);
    expect(bar?.[0]).toContain("Back to the document");
    expect(bar?.[0]).toContain("Print");
  });
});

describe("print view: a stored web page", () => {
  it("draws no frame and says a web page cannot be printed from here", () => {
    h.raw = docOf(
      "html",
      "<!doctype html><html><body><script>1</script>Page</body></html>"
    );
    h.readable = null;
    const html = renderToStaticMarkup(<DocumentPrintView id="d1" />);
    expect(html.match(/<iframe\b/g) ?? []).toHaveLength(0);
    expect(html).toContain(
      "A web page can’t be downloaded or printed from here yet."
    );
    // The readable form is never asked of a page (the pod refuses it).
    expect(h.asked).not.toContain("readable");
  });
});
