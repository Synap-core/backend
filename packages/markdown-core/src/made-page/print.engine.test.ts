/**
 * A made page through the REAL browser that prints it: the image pinned in
 * deploy/docker-compose.yml, as `.github/workflows/page-pdf.yml` runs it. The
 * other tests check what the browser is asked; this one, what comes out. It
 * exists because every made page printed with no design at all while every
 * other test was green (29 Dec 2026).
 *
 * Skipped without PAGE_PRINT_TEST_URL. Needs poppler (`pdfinfo`, `pdftotext`,
 * `pdffonts`).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { printRequest } from "./print.js";
import { defaultRecipe, parsePaper, type PageType } from "./recipe.js";
import { renderPage } from "./render.js";

const BROWSER = process.env.PAGE_PRINT_TEST_URL;
const OUT = process.env.PAGE_PRINT_TEST_OUT;
const TITLE = "Harbour repair review";
const TEXT = `Opening words.

## Where we are

The north pier is closed.

| Part | Cost |
| - | - |
| Beams | 1200 |

## What comes next

${"Finish the deck before the autumn storms, then open the pier to boats. ".repeat(90)}
`;

const post = (body: unknown) =>
  fetch(`${BROWSER}/pdf`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const made = (type: PageType, markdown = TEXT) =>
  renderPage({ title: TITLE, markdown, recipe: defaultRecipe(type) });

describe.skipIf(!BROWSER)("printed by the real browser", () => {
  let dir = "";
  const tool = (name: string, ...args: string[]) =>
    execFileSync(name, args, { encoding: "utf8" });
  async function print(name: string, body: unknown): Promise<string> {
    const res = await post(body);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(res.status, bytes.toString("utf8").slice(0, 300)).toBe(200);
    const file = join(dir, `${name}.pdf`);
    writeFileSync(file, bytes);
    return file;
  }
  const page = (file: string, n: number) =>
    tool("pdftotext", "-layout", "-f", `${n}`, "-l", `${n}`, file, "-");
  const pages = (file: string) =>
    Number(/Pages:\s+(\d+)/.exec(tool("pdfinfo", file))![1]);

  /** What a page would reach if it could. */
  let canary: Server;
  let hits: string[] = [];
  let reach = "";
  beforeAll(async () => {
    dir = OUT ?? mkdtempSync(join(tmpdir(), "print-"));
    mkdirSync(dir, { recursive: true });
    canary = createServer((req, res) => {
      hits.push(req.url ?? "");
      res.end("<p>reached</p>");
    });
    await new Promise<void>((ok) => canary.listen(0, "127.0.0.1", ok));
    reach = `http://127.0.0.1:${(canary.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    canary?.close();
  });

  it("a report: its fonts, its part numbers, its header on every page, on A4", async () => {
    const file = await print(
      "report",
      printRequest(made("page"), parsePaper({}), TITLE)
    );
    expect(tool("pdfinfo", file)).toMatch(/Page size:\s+59[45][.\d]* x 84[12]/);
    const count = pages(file);
    expect(count).toBeGreaterThan(1);
    const all = Array.from({ length: count }, (_, i) => page(file, i + 1));
    expect(all[0]).toMatch(/1\.\s+Where we are/);
    expect(all[0]).toMatch(/2\.\s+What comes next/);
    all.forEach((text, i) => {
      const [first] = text.split("\n").filter((line) => line.trim());
      expect(first).toMatch(new RegExp(`^\\s*${TITLE}\\s+${i + 1}\\s*$`));
    });
    // The header once, and the title once, on the first page.
    expect(all[0]!.split(TITLE)).toHaveLength(3);
    const fonts = tool("pdffonts", file);
    expect(fonts).toMatch(/Georgia|Gelasio|Times|LiberationSerif/);
    expect(fonts).toMatch(/Helvetica|Arial|LiberationSans/);
  }, 60_000);

  it("the bug of before, its styles dropped, would be seen here", async () => {
    const request = printRequest(made("page"), parsePaper({}), TITLE);
    const file = await print("no-styles", {
      ...request,
      html: request.html.replace(/<style>[\s\S]*?<\/style>/g, ""),
    });
    expect(page(file, 1)).toContain("Where we are");
    expect(page(file, 1)).not.toMatch(/1\.\s+Where we are/);
    // (The header is the browser's own: its font stays.)
    expect(tool("pdffonts", file)).not.toContain("Georgia");
  }, 60_000);

  it("a landscape sheet, with no header, is that", async () => {
    const file = await print(
      "landscape",
      printRequest(
        made("page"),
        parsePaper({ paper: "letter-landscape", header: "none" }),
        TITLE
      )
    );
    expect(tool("pdfinfo", file)).toMatch(/Page size:\s+792 x 612/);
    expect(page(file, 1).split(TITLE)).toHaveLength(2);
  }, 60_000);

  it("slides: one a page, each the slide's size", async () => {
    const html = made("slides", TEXT.slice(0, 260));
    const file = await print("slides", printRequest(html, null, TITLE));
    expect(pages(file)).toBe(html.match(/data-slide\b/g)!.length);
    expect(tool("pdfinfo", file)).toMatch(/Page size:\s+9(59|60)[.\d]* x 540/);
  }, 60_000);

  // Without the pod's frame policy, which it adds on top (`page-print.ts`):
  // scripts off and the refused requests hold on their own.
  /** What a hostile page may hold, each alone, so one cannot hide another. */
  const HOSTILE: Record<string, (reach: string) => string> = {
    script: (at) =>
      `<script>document.querySelector("p").textContent="RAN";fetch("${at}/fetch")</script>`,
    "event handler": (at) =>
      `<img src="${at}/img.png" onerror="document.body.textContent='RAN'">`,
    stylesheets: (at) =>
      `<link rel="stylesheet" href="${at}/link.css"><style>@import url("${at}/import.css");main{background:url("${at}/bg.png")}@font-face{font-family:x;src:url("${at}/font")}p{font-family:x}</style>`,
    "frame, address": (at) => `<iframe src="${at}/frame"></iframe>`,
    "frame, file": () => `<iframe src="file:///etc/passwd"></iframe>`,
    "object, file": () => `<object data="file:///etc/passwd"></object>`,
    "embed, file": () => `<embed src="file:///etc/passwd">`,
  };

  HOSTILE["all of them"] = (() => {
    const each = Object.values(HOSTILE);
    return (at) => each.map((piece) => piece(at)).join("");
  })();

  it.each(Object.keys(HOSTILE))(
    "hostile page, %s: prints its words, runs nothing, reaches nothing",
    async (name) => {
      hits = [];
      const html = `<!doctype html><html><body><main><p>Still here.</p>${HOSTILE[name]!(reach)}</main></body></html>`;
      const file = await print(
        `hostile-${name.replace(/\W+/g, "-")}`,
        printRequest(html, parsePaper({}), TITLE)
      );
      const text = tool("pdftotext", file, "-");
      expect(hits).toEqual([]);
      expect(text).not.toMatch(/RAN|root:|reached/);
      expect(text).toContain("Still here.");
    },
    60_000
  );

  it("a page that sends its reader away is printed or refused, and goes nowhere", async () => {
    hits = [];
    const html = `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=${reach}/go"></head><body><main><p>Still here.</p></main></body></html>`;
    const res = await post(printRequest(html, parsePaper({}), TITLE));
    // The refused address can win over the print: then there is no page left.
    expect([200, 400]).toContain(res.status);
    expect(hits).toEqual([]);
  }, 60_000);

  it("the address was there to reach: a plain request to this browser does", async () => {
    hits = [];
    await post({ url: `${reach}/open` });
    expect(hits).toContain("/open");
  }, 60_000);
});
