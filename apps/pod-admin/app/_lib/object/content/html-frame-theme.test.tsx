/**
 * A page that wears the reader's theme is not painted white (founder, 7 Dec
 * 2026: "a lot of cells we generate are WHITE"; diagnosis
 * 906929e9-7620-4ad7-af76-7fca174cc56b, 3a).
 *
 * Driven from the console's real token read (`frameTokensCss` over the
 * document's stylesheets and the body's computed style, stubbed here with the
 * dark console's values) through `HtmlFrame` to the iframe element and its
 * srcdoc: nothing is hand-built between them. What it does NOT see: the
 * cascade itself (no browser here: that the author's own rules outrank the
 * zero-specificity base is CSS, held by the base's shape in the types test),
 * and how a real page looks (needs eyes, dark and light).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// `HtmlFrame` keeps a page's reads in the console's query cache
// (`kept-page-reads.ts`); the console always provides one.
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  const client = new actual.QueryClient();
  return { ...actual, useQueryClient: () => client };
});

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import { HtmlFrame, SandboxedFrame, frameBackdrop } from "./html-frame";

/** The dark console's tokens, as `frameTokensCss` reads them. */
const DARK: Record<string, string> = {
  "--synap-background": "#26211c",
  "--synap-color": "#f4ecdc",
  "--synap-foreground": "#f4ecdc",
};

function frameOf(markup: string): { tag: string; srcdoc: string } {
  const tag = /<iframe\b[^>]*>/i.exec(markup)?.[0] ?? "";
  const raw = /\ssrcdoc="([^"]*)"/i.exec(tag)?.[1] ?? "";
  return {
    tag,
    srcdoc: raw
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&amp;/g, "&"),
  };
}
const classOf = (tag: string) => /\sclass="([^"]*)"/i.exec(tag)?.[1] ?? "";

// The Person card as it is stored on the pod (generated:person-card).
const PERSON_CARD =
  '<!DOCTYPE html><html><head><style>body { background: transparent; color: var(--synap-foreground); } .card { background: var(--synap-background); } .av { background: var(--synap-primary); color: var(--synap-primary-foreground); }</style></head><body><div class="card"><div class="av">LM</div></div><script>SynapWidget.onInit(function(){});</script></body></html>';
// A report written for a plain white page: no token, its own body.
const PLAIN_REPORT =
  "<!doctype html><html><body><h1>Q3</h1><p>Plain text, browser default colours.</p></body></html>";

describe("the console hands its tokens in (the browser)", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      styleSheets: [{ cssRules: [{ style: Object.keys(DARK) }] }],
      body: {},
      // No theme file: the console wears its own look (`lib/theme-frame.ts`).
      getElementById: () => null,
    });
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (name: string) => DARK[name] ?? "",
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a card drawn with the tokens: no white under it, the themed base in the frame, no light palette after the dark tokens", () => {
    const { tag, srcdoc } = frameOf(
      renderToStaticMarkup(
        <HtmlFrame html={PERSON_CARD} workspaceId="ws-1" title="Léa" />
      )
    );
    expect(classOf(tag)).toContain("bg-transparent");
    expect(classOf(tag)).not.toContain("bg-white");
    expect(tag).toContain("data-frame-themed");
    expect(srcdoc).toContain("--synap-background:#26211c");
    expect(srcdoc).toContain("<style data-synap-base>");
    expect(srcdoc).not.toContain("--synap-background:#ffffff");
    expect(srcdoc).not.toContain("--synap-foreground:#26211c");
    // The card's own rules arrive untouched, after the base.
    const own = PERSON_CARD.slice("<!DOCTYPE html>".length);
    expect(srcdoc.endsWith(own)).toBe(true);
    expect(srcdoc.indexOf("data-synap-base")).toBeLessThan(srcdoc.indexOf(own));
  });

  it("a page that reads no token keeps the white page it was written for, and no base", () => {
    const { tag, srcdoc } = frameOf(
      renderToStaticMarkup(
        <HtmlFrame html={PLAIN_REPORT} workspaceId="ws-1" title="Q3" />
      )
    );
    expect(classOf(tag)).toContain("bg-white");
    expect(tag).not.toContain("data-frame-themed");
    expect(srcdoc).not.toContain("data-synap-base");
    expect(srcdoc.endsWith(PLAIN_REPORT.slice("<!doctype html>".length))).toBe(
      true
    );
  });
});

describe("no tokens to hand in (a server render)", () => {
  it("a card drawn with the tokens is framed as before: white, the light palette, no base", () => {
    const { tag, srcdoc } = frameOf(
      renderToStaticMarkup(
        <HtmlFrame html={PERSON_CARD} workspaceId="ws-1" title="Léa" />
      )
    );
    expect(classOf(tag)).toContain("bg-white");
    expect(srcdoc).toContain("--synap-background:#ffffff");
    expect(srcdoc).not.toContain("data-synap-base");
  });
});

describe("frameBackdrop and the frame element", () => {
  it("paints white only under a page that does not wear the theme", () => {
    expect(frameBackdrop(false)).toBe("bg-white");
    expect(frameBackdrop(true)).toBe("bg-transparent");
  });

  it("a themed frame keeps its isolation, inline and filled", () => {
    for (const fill of [false, true]) {
      const plain = /<iframe\b[^>]*>/.exec(
        renderToStaticMarkup(
          <SandboxedFrame srcDoc="<p>x</p>" title="Q3" fill={fill} />
        )
      )![0];
      const themed = /<iframe\b[^>]*>/.exec(
        renderToStaticMarkup(
          <SandboxedFrame srcDoc="<p>x</p>" title="Q3" fill={fill} themed />
        )
      )![0];
      for (const name of ["sandbox", "allow", "referrerpolicy", "title"]) {
        const value = (tag: string) =>
          new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag)?.[1];
        expect(value(themed)).toBe(value(plain));
      }
      expect(classOf(themed)).toBe(
        classOf(plain).replace("bg-white", "bg-transparent")
      );
    }
  });
});
