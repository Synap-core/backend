/**
 * The person's theme reaches every renderer frame (founder, 20 Dec 2026,
 * plan 958051ce option A1): a module frame (every renderer-bundle cell) and a
 * page frame (`HtmlFrame`) both write the theme the layout injected
 * (`<style id="pa-theme">`) between Synap's tokens and the project's brand,
 * through the one composer (`frameTokensWithBrand`). So on content with a
 * brand, the brand still wins; everywhere else the theme does.
 *
 * Driven from the layout's stylesheet (stubbed `document`) through the
 * components to the iframe's srcdoc. What it does NOT see: the cascade in a
 * browser (the rules' specificity is held by the types test) and how a
 * themed cell looks (needs eyes).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CellFrameHostModules } from "@synap-core/types/cell-bridge";

const context = vi.hoisted(() => ({ brand: null as null | { css: string } }));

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
    surfaces: {
      context: {
        useQuery: () => ({
          data: {
            anchor: null,
            workspaceId: null,
            projectId: null,
            goalId: null,
            filters: {},
            brand: context.brand
              ? { id: "brand-1", hash: "h1", ...context.brand }
              : null,
            locale: "en",
            theme: "light",
          },
        }),
      },
    },
  },
}));

import { ModuleFrame } from "./module-frame";
import { HtmlFrame } from "./html-frame";
import { THEME_STYLE_ID } from "../../../../lib/theme-frame";

/** What `compileTheme` writes for a theme that sets the primary colour. */
const COMPILED_THEME = [
  "/* pod-admin theme file, compiled: do not edit */",
  ":root:root {",
  "  --synap-font-heading: Georgia, serif;",
  "  --pa-radius-scale: 1.75;",
  "}",
  ":root.light {",
  "  --synap-primary: #1d1c19;",
  "  --heroui-primary: 40 7.41% 10.59%;",
  "}",
  ":root.dark {",
  "  --synap-primary: #f4ecdc;",
  "}",
  "",
].join("\n");
const THEME_LIGHT = '[data-theme="light"]{--synap-primary:#1d1c19}';
const BRAND = ":root{--synap-primary:#0a7}";
const HOST_TOKENS = ":root { --synap-primary: #a86e2e; }";

const MODULES: CellFrameHostModules = {
  react: "export default {}",
  reactDom: "export default {}",
  reactDomClient: "export function createRoot() {}",
  jsxRuntime: "export function jsx() {}",
  tokensCss: HOST_TOKENS,
};
const CARD = "export default function Card() { return null; }";
const ENTITY = "11111111-1111-4111-8111-111111111111";
const PAGE =
  '<!DOCTYPE html><html><body style="color: var(--synap-primary)">x</body></html>';

function srcdocOf(markup: string): string {
  const tag = /<iframe\b[^>]*>/i.exec(markup)?.[0] ?? "";
  return (/\ssrcdoc="([^"]*)"/i.exec(tag)?.[1] ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

const moduleSrcdoc = () =>
  srcdocOf(
    renderToStaticMarkup(
      <ModuleFrame
        code={CARD}
        hostModules={MODULES}
        identity={{ typeKey: "cell:acme:card", entityId: ENTITY }}
        workspaceId="ws-1"
        title="Card"
      />
    )
  );
const pageSrcdoc = () =>
  srcdocOf(
    renderToStaticMarkup(
      <HtmlFrame
        html={PAGE}
        workspaceId="ws-1"
        anchor={{ kind: "entity", id: ENTITY }}
        title="Page"
      />
    )
  );

describe("the console wears a theme", () => {
  beforeEach(() => {
    context.brand = null;
    vi.stubGlobal("document", {
      // The page frame reads the console's computed tokens (`frameTokensCss`).
      styleSheets: [{ cssRules: [{ style: ["--synap-primary"] }] }],
      body: {},
      getElementById: (id: string) =>
        id === THEME_STYLE_ID ? { textContent: COMPILED_THEME } : null,
    });
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (name: string) =>
        name === "--synap-primary" ? "#a86e2e" : "",
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    context.brand = null;
  });

  it("a module frame wears the theme after Synap's tokens, and none of the console's own tokens", () => {
    const srcdoc = moduleSrcdoc();
    expect(srcdoc).toContain(THEME_LIGHT);
    expect(srcdoc).toContain(":root{--synap-font-heading:Georgia, serif}");
    expect(srcdoc.indexOf(HOST_TOKENS)).toBeLessThan(
      srcdoc.indexOf(THEME_LIGHT)
    );
    expect(srcdoc).not.toContain("--heroui-");
    expect(srcdoc).not.toContain("--pa-radius-scale");
  });

  it("on branded content the brand comes after the theme in a module frame, so it wins", () => {
    context.brand = { css: BRAND };
    const srcdoc = moduleSrcdoc();
    expect(srcdoc).toContain(THEME_LIGHT);
    expect(srcdoc.indexOf(BRAND)).toBeGreaterThan(srcdoc.indexOf(THEME_LIGHT));
  });

  it("a page frame writes the same layers in the same order", () => {
    context.brand = { css: BRAND };
    const srcdoc = pageSrcdoc();
    const tokens =
      /<style data-synap-tokens>([\s\S]*?)<\/style>/.exec(srcdoc)?.[1] ?? "";
    expect(tokens.indexOf("--synap-primary:#a86e2e")).toBe(
      tokens.indexOf("--synap-primary")
    );
    expect(tokens).toContain(THEME_LIGHT);
    expect(tokens.indexOf(THEME_LIGHT)).toBeLessThan(tokens.indexOf(BRAND));
    expect(tokens.endsWith(BRAND)).toBe(true);
  });
});

describe("the console wears its own look", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a module frame gets Synap's tokens only", () => {
    vi.stubGlobal("document", { getElementById: () => null });
    const srcdoc = moduleSrcdoc();
    expect(srcdoc).toContain(HOST_TOKENS);
    expect(srcdoc).not.toContain('[data-theme="light"]{');
  });
});
