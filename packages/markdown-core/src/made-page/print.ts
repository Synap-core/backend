/**
 * A made page as the pod's own browser is asked to print it: the body of
 * browserless' `POST /pdf` (Compose service `page-render`).
 *
 * The page is anybody's HTML, so it runs nothing and reaches nothing: scripts
 * off, and every request that is not `data:`, `blob:` or `about:` aborted. The
 * pod adds its one frame policy (`page-print.ts`), and the service has no way
 * out of its own network.
 *
 * That browser (Chrome 121) does not draw CSS page margin boxes, so the
 * running header and the page numbers are Chrome's own header, placed where
 * the preview draws them.
 */

import { esc } from "./escape.js";
import { MARGIN, forPaper, hasNumbers, hasTitle } from "./render.js";
import type { PageSettings } from "./recipe.js";

/**
 * `tag` where the parser reads it first: after the doctype, before anything
 * else. Only what HTML itself passes over may come before a doctype: any other
 * character opens the body, and a policy in the body is ignored.
 */
export function afterDoctype(html: string, tag: string): string {
  const page = html.replace(/^\uFEFF/, "");
  const doctype = /^[\t\n\f\r ]*<!doctype[^>]*>/i.exec(page)?.[0] ?? "";
  return doctype + tag + page.slice(doctype.length);
}

/**
 * Every `<meta>` made a `<link>` that links nothing. Paper needs none of them,
 * and one that sends the reader elsewhere leaves an empty page to print. A
 * `<link>` is allowed wherever a `<meta>` is, so nothing else moves.
 */
const withoutMeta = (html: string) =>
  html.replace(/<meta(?=[\s/>])/gi, "<link");

/** One line of a header holds less; the rest is only weight on every page. */
const HEADER_TITLE_MAX = 200;

/** Chrome's header has its own 4 mm above it, and no style of the page's. */
function headerTemplate(paper: PageSettings, title: string): string {
  const margin = MARGIN[String(paper.margins)]!;
  const cell = "overflow:hidden;white-space:nowrap;text-overflow:ellipsis";
  return (
    `<div style="box-sizing:border-box;width:100%;padding:calc(${margin}/3 - 4mm) ${margin} 0;display:flex;justify-content:space-between;gap:16px;font:9.75px Helvetica,Arial,'Liberation Sans',sans-serif;color:#685f54;-webkit-print-color-adjust:exact">` +
    `<span style="${cell}">${hasTitle(paper) ? esc(title.slice(0, HEADER_TITLE_MAX)) : ""}</span>` +
    `<span${hasNumbers(paper) ? ' class="pageNumber"' : ""}></span></div>`
  );
}

/** `paper` null: slides, each its own sheet (the page says its size). */
export function printRequest(
  html: string,
  paper: PageSettings | null,
  title: string
) {
  const header = paper !== null && paper.header !== "none";
  return {
    // The page's own header boxes are put out: Chrome's is the one drawn.
    html: forPaper(
      withoutMeta(html),
      paper && { ...paper, header: "none" },
      title
    ),
    setJavaScriptEnabled: false,
    rejectRequestPattern: ["^(?!(data|blob|about):)"],
    gotoOptions: { waitUntil: "load", timeout: 10_000 },
    options: {
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: header,
      ...(header
        ? {
            headerTemplate: headerTemplate(paper, title),
            footerTemplate: "<span></span>",
          }
        : {}),
    },
  };
}
