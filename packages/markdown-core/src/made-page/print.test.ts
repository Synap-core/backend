import { describe, expect, it } from "vitest";
import { printRequest } from "./print.js";
import {
  PAGE_TYPES,
  defaultRecipe,
  parsePaper,
  templatesOf,
} from "./recipe.js";
import { forPaper, renderPage } from "./render.js";

const paper = (over: Record<string, string> = {}) => parsePaper(over)!;
const PAGE =
  "<!doctype html>\n<html><head><style>h1{color:red}</style></head><body><main><h1>Plan</h1></main></body></html>";

describe("a page as the pod's browser prints it", () => {
  it("keeps its design, and has a value for everything it draws with", () => {
    for (const type of PAGE_TYPES) {
      for (const template of templatesOf(type)) {
        const html = renderPage({
          title: "T",
          markdown: "## A\n\n> q\n\n`c`\n",
          recipe: { ...defaultRecipe(type), template },
        });
        const printed = forPaper(html, type === "page" ? paper() : null, "T");
        const given = new Set(printed.match(/--synap-[a-z0-9-]+(?=:)/g));
        const drawn = new Set(
          [...printed.matchAll(/var\((--synap-[a-z0-9-]+)/g)].map((m) => m[1]!)
        );
        expect(drawn.size).toBeGreaterThan(10);
        expect([...drawn].filter((name) => !given.has(name))).toEqual([]);
      }
    }
    expect(printRequest(PAGE, paper(), "T").html).toContain("h1{color:red}");
  });

  it("runs nothing and loads nothing", () => {
    const request = printRequest(PAGE, paper(), "T");
    expect(request.setJavaScriptEnabled).toBe(false);
    // The policy is read before anything the page wrote.
    expect(request.html).toMatch(
      /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'/
    );
    const refused = new RegExp(request.rejectRequestPattern[0]!);
    for (const url of [
      "http://a",
      "https://a",
      "file:///etc/passwd",
      "ws://a",
    ]) {
      expect(url).toMatch(refused);
    }
    for (const url of ["data:image/png,", "about:blank"]) {
      expect(url).not.toMatch(refused);
    }
  });

  it("the header is the browser's, escaped, and drawn once", () => {
    const { html, options } = printRequest(PAGE, paper(), "<b>Plan</b>");
    expect(options.displayHeaderFooter).toBe(true);
    expect(options.headerTemplate).toContain("&lt;b&gt;Plan&lt;/b&gt;");
    expect(options.headerTemplate).toContain('class="pageNumber"');
    expect(html).toContain("@top-left{content:none}@top-right{content:none}");
    expect(html).not.toContain('class="running"');
    const long = printRequest(PAGE, paper(), "x".repeat(5000));
    expect(long.options.headerTemplate!.length).toBeLessThan(1000);
    const numbers = printRequest(PAGE, paper({ header: "numbers" }), "Plan");
    expect(numbers.options.headerTemplate).not.toContain("Plan");
    for (const none of [paper({ header: "none" }), null]) {
      expect(printRequest(PAGE, none, "Plan").options.displayHeaderFooter).toBe(
        false
      );
    }
  });
});
