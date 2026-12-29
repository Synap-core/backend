/**
 * A made page as the pod's own browser is asked to print it: the body of
 * browserless' `POST /pdf` (Compose service `page-render`).
 *
 * The page is anybody's HTML, so it runs nothing and reaches nothing: scripts
 * off, a policy that loads only what the page carries (`data:`), and every
 * request that is not `data:`, `blob:` or `about:` aborted. The service has no
 * way out of its own network either.
 *
 * That browser (Chrome 121) does not draw CSS page margin boxes, so the
 * running header and the page numbers are Chrome's own header, placed where
 * the preview draws them.
 */

import { esc } from "./escape.js";
import { MARGIN, forPaper, hasNumbers, hasTitle } from "./render.js";
import type { PageSettings } from "./recipe.js";

const POLICY =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'\">";

/** The policy where the parser reads it first, after the doctype. */
function withPolicy(html: string): string {
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return doctype + POLICY + html.slice(doctype.length);
}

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
    html: withPolicy(
      forPaper(html, paper && { ...paper, header: "none" }, title)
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
