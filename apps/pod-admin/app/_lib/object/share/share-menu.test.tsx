/**
 * Share (founder, 11 Dec 2026): ONE button whose popover holds Send a link
 * and, for a document, Download a copy. Driven through the REAL `ShareMenu`
 * (its link, its sections, the real Download hook) against a fake tRPC, with
 * HeroUI's popover drawn open and plain:
 *   - the trigger reads "Share" (the vocabulary's verb) and its name is that
 *     text; while a PDF is made it says "Making the PDF…";
 *   - Send a link: an honest audience line (only people who can already open
 *     it; never "anyone with the link", never a person by email), and Copy
 *     link, the popover's one filled action, copying THIS page's address (or
 *     the object's own page) and confirming "Link copied";
 *   - Download a copy only for a document; a page without one shares a link
 *     only;
 *   - the popover is a dialog named "Share"; the live region sits outside it;
 *   - French words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  copies: [] as Record<string, unknown>[],
  running: false,
}));

vi.mock("../../../../lib/trpc", async () => ({
  trpc: {
    shares: (await import("./__tests__/shares-trpc-double")).sharesTrpcDouble(),
    useUtils: () => ({ documents: { get: { fetch: async () => ({}) } } }),
    documents: {
      get: {
        useQuery: () => ({
          data: {
            document: { type: "markdown", mimeType: "text/markdown" },
            content: "# Q",
          },
          error: null,
          isLoading: false,
        }),
      },
      exportStatus: {
        useQuery: () => ({
          data: { pdfEngine: "ok", keep: "ok" },
          error: null,
        }),
      },
      exportPdf: {
        useMutation: () => ({
          isPending: h.running,
          mutateAsync: async () => ({ status: "failed", code: null }),
        }),
      },
    },
  },
}));

vi.mock("../../copy-button", () => ({
  CopyButton: (props: Record<string, unknown>) => {
    h.copies.push(props);
    return createElement(
      "button",
      { "data-copy": "", "data-color": props.color },
      props.label as string
    );
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: unknown }) =>
    createElement("div", null, children as never);
  const PopoverContent = (props: Record<string, unknown>) =>
    createElement(
      "div",
      { role: "dialog", "aria-label": props["aria-label"] },
      props.children as never
    );
  const Listbox = (props: Record<string, unknown>) =>
    createElement("ul", null, props.children as never);
  const ListboxItem = (props: Record<string, unknown>) =>
    createElement(
      "li",
      { "data-item": props["data-download-item"] as string },
      props.children as never
    );
  return {
    ...real,
    Popover: Pass,
    PopoverTrigger: Pass,
    PopoverContent,
    Listbox,
    ListboxItem,
  };
});

import { ShareMenu, shareLink } from "./share-menu";
import { en, fr } from "../export/copy";

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.copies.length = 0;
  h.running = false;
  vi.stubGlobal("window", {
    location: {
      href: "https://pod.example/open/document/d1?surface=v1",
      origin: "https://pod.example",
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The trigger: the first button, before the dialog. */
const trigger = (html: string) =>
  /<button[^>]*>[^]*?<\/button>/.exec(
    html.slice(0, html.indexOf('role="dialog"'))
  )?.[0] ?? "";
const dialog = (html: string) => html.slice(html.indexOf('role="dialog"'));
/** The trigger's own opening tag (a spinner inside may carry its own label). */
const openTag = (button: string) => /^<button[^>]*>/.exec(button)?.[0] ?? "";

describe("Share: the trigger", () => {
  it("reads 'Share' and its accessible name is that text (no aria-label to drift)", () => {
    const html = renderToStaticMarkup(<ShareMenu documentId="d1" />);
    const button = trigger(html);
    expect(button).toMatch(/>Share<\/button>$/);
    expect(openTag(button)).toMatch(/^<button/);
    expect(openTag(button)).not.toMatch(/aria-label=/);
  });

  it("while a PDF is being made, its text (and so its name) says so", () => {
    h.running = true;
    const button = trigger(renderToStaticMarkup(<ShareMenu documentId="d1" />));
    expect(button).toMatch(/>Making the PDF…<\/button>$/);
    expect(openTag(button)).not.toMatch(/aria-label=/);
  });
});

describe("Share: the link for people who already have access", () => {
  it("says honestly who can open it, and never promises a public link or a person by email", () => {
    const html = dialog(renderToStaticMarkup(<ShareMenu documentId="d1" />));
    // Send a link's own section (the Public copy section follows it).
    const out = html.slice(0, html.indexOf("data-public-section"));
    expect(out).toContain(">Link for people who already have access</h2>");
    expect(out).toContain(
      "Anyone who can already open this document can open the link."
    );
    expect(out).not.toMatch(/anyone with the link|email|publish/i);
  });

  it("Copy link is the ONE filled action, copies THIS page's address, and confirms 'Link copied'", () => {
    const out = renderToStaticMarkup(<ShareMenu documentId="d1" />);
    expect(h.copies).toHaveLength(1);
    expect(h.copies[0]).toMatchObject({
      text: "https://pod.example/open/document/d1?surface=v1",
      label: "Copy link",
      copiedLabel: "Link copied",
      color: "primary",
      variant: "solid",
    });
    expect(out.match(/data-color="primary"/g)).toHaveLength(1);
  });

  it("an object drawn elsewhere (an entity in the beside panel) copies ITS own page, on this pod", () => {
    renderToStaticMarkup(<ShareMenu documentId="d1" path="/open/entity/e1" />);
    expect(h.copies[0]!.text).toBe("https://pod.example/open/entity/e1");
    expect(
      shareLink("/open/entity/e 1", {
        href: "https://pod.example/x",
        origin: "https://pod.example",
      })
    ).toBe("https://pod.example/open/entity/e%201");
  });
});

describe("Share: Download a copy, for a document only", () => {
  it("a document: both sections, the three items under Download a copy", () => {
    const out = dialog(renderToStaticMarkup(<ShareMenu documentId="d1" />));
    expect(out).toContain(">Download a copy</h2>");
    expect(out.match(/data-item="/g)).toHaveLength(3);
  });

  it("a page with no document (a view): a link only, said for a page", () => {
    const out = dialog(renderToStaticMarkup(<ShareMenu />));
    expect(out).toContain(">Link for people who already have access</h2>");
    expect(out).toContain(
      "Anyone who can already open this page can open the link."
    );
    expect(out).not.toContain("Download a copy");
  });
});

describe("Share: Public link, for a document only", () => {
  it("a document: the section sits between the link and the download, behind the share right", () => {
    const out = dialog(renderToStaticMarkup(<ShareMenu documentId="d1" />));
    const link = out.indexOf(">Link for people who already have access</h2>");
    const pub = out.indexOf(">Public link</h2>");
    const download = out.indexOf(">Download a copy</h2>");
    expect(link).toBeGreaterThan(-1);
    expect(pub).toBeGreaterThan(link);
    expect(download).toBeGreaterThan(pub);
    // This mock's `documents.get` grants no share right: one line, no act.
    expect(out).toContain('data-public-section="notAllowed"');
    expect(out).toContain(
      "Only people who can edit this document can share it with a public link."
    );
  });

  it("a page with no document: no Public link section", () => {
    const out = dialog(renderToStaticMarkup(<ShareMenu />));
    expect(out).not.toContain("Public link");
    expect(out).not.toContain("data-public-section");
  });

  it("never promises a person by email or a list of who it is shared with", () => {
    const out = dialog(renderToStaticMarkup(<ShareMenu documentId="d1" />));
    expect(out).not.toMatch(/email|shared with/i);
  });
});

describe("Share: accessibility", () => {
  it("the popover is a dialog named Share; the live region sits outside it", () => {
    const html = renderToStaticMarkup(<ShareMenu documentId="d1" />);
    expect(html).toMatch(/role="dialog" aria-label="Share"/);
    const live = html.indexOf('aria-live="polite"');
    expect(live).toBeGreaterThan(-1);
    expect(live).toBeLessThan(html.indexOf('role="dialog"'));
  });
});

describe("Share: words", () => {
  it("every English key has its French, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });

  it("speaks French", () => {
    setAmbientCatalogLocale("fr");
    try {
      const html = renderToStaticMarkup(<ShareMenu documentId="d1" />);
      expect(trigger(html)).toMatch(/>Partager<\/button>$/);
      expect(html).toContain(
        ">Lien pour les personnes qui ont déjà accès</h2>"
      );
      expect(html).toContain(">Télécharger une copie</h2>");
      expect(h.copies[0]).toMatchObject({
        label: "Copier le lien",
        copiedLabel: "Lien copié",
      });
      expect(html).toContain(
        "Les personnes qui peuvent déjà ouvrir ce document peuvent ouvrir le lien."
      );
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});
