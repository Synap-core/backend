/**
 * A page, printed: the HTML the pod stores at every save, and the very same
 * drawing the editor shows (`blockHtml` inside `LAYOUT_CSS`), so a page is
 * never drawn twice.
 *
 * PURE. Every word goes through `esc`, every link through `safeHref`. There is
 * no script and no address to load: a picture is its own bytes. No colour of
 * its own either, only the host's `--synap-*` tokens. Each section keeps the
 * mark a made page has (`data-block-id`), which the block list reads.
 *
 * On a narrow page the columns stand one under the other: a rule of the page's
 * own width, so the editor's phone preview is that rule and not a copy of it.
 */

import { esc, safeHref } from "../made-page/escape.js";
import { embedHtml, keptHtml } from "../structure/embed.js";
import { LINE_CSS, lineHtml, tableHtml } from "../structure/text.js";
import {
  PAGE_TEXT_STYLES,
  SECTION_WIDTHS,
  type PageBlock,
  type PageColumn,
  type PageLayout,
  type PageRow,
  type PageSection,
} from "./model.js";

/** Under this width the columns stand one under the other. */
export const PHONE_WIDTH = 600;

const linesHtml = (lines: Parameters<typeof lineHtml>[0][]) =>
  lines.map(lineHtml).join("");

/** `inside` in a link when the address is one a page may hold. */
function linked(href: string, cls: string, inside: string): string {
  const to = href ? safeHref(href) : null;
  const named = cls ? ` class="${cls}"` : "";
  return to === null
    ? `<span${named}>${inside}</span>`
    : `<a${named} href="${esc(to)}" rel="noopener noreferrer">${inside}</a>`;
}

/**
 * What stands inside a block's box. `data-field` names the words a person
 * writes in place. `editing` keeps the fields that are still empty, so there
 * is somewhere to write.
 */
export function blockBody(
  b: PageBlock,
  lang: PageLayout["lang"],
  editing = false
): string {
  const field = (name: string, words: string, tag = "div", cls = "") =>
    words || editing
      ? `<${tag}${cls ? ` class="${cls}"` : ""} data-field="${name}">${esc(words)}</${tag}>`
      : "";
  switch (b.kind) {
    case "text":
      return `<div data-field="lines">${linesHtml(b.lines)}</div>`;
    case "table":
      return `<div class="scroll">${tableHtml(b)}</div>`;
    case "picture": {
      if (!b.src) return editing ? `<div class="no-picture"></div>` : "";
      const img = `<img src="${esc(b.src)}" alt="${esc(b.alt)}" style="border-radius:${b.corner}px;${
        b.height === null ? "" : `height:${b.height}px;object-fit:${b.fit};`
      }">`;
      return `<figure>${linked(b.href, "", img)}${field("caption", b.caption, "figcaption")}</figure>`;
    }
    case "button":
      return b.words || editing
        ? linked(
            b.href,
            `go go-${b.look} c-${b.color}`,
            field("words", b.words, "span")
          )
        : "";
    case "divider":
      return `<hr style="border-top:${b.weight}px ${b.look} var(--page-line)">`;
    case "quote":
      return `<blockquote class="q-${b.look}"><div data-field="lines">${linesHtml(b.lines)}</div>${field("by", b.by, "footer")}</blockquote>`;
    case "card": {
      const inside = `${field("title", b.title, "div", "card-title")}<div data-field="lines">${linesHtml(b.lines)}</div>`;
      const to = b.href ? safeHref(b.href) : null;
      // The words of a card hold their own links: the card's own is its last line.
      return `<div class="card card-${b.look}">${inside}${
        to === null
          ? ""
          : `<a class="card-go" href="${esc(to)}" rel="noopener noreferrer">${esc(shown(to))}</a>`
      }</div>`;
    }
    case "view":
    case "item":
      return embedHtml(b.id, b, lang);
    case "unknown":
      return keptHtml(lang);
  }
}

/** An address as a person reads it. */
const shown = (href: string): string =>
  href.replace(/^(?:https?:\/\/(?:www\.)?|mailto:)/i, "").slice(0, 80);

export function blockClass(b: PageBlock): string {
  return (
    `b b-${b.kind}` +
    (b.kind === "text" ? ` t-${b.style} c-${b.color}` : "") +
    (b.width < 100 ? " b-part" : "")
  );
}

/** A block's box, as an inline style. */
export function blockStyle(b: PageBlock): string {
  return (
    `margin:${b.above}px ${b.place === "right" ? "0" : "auto"} ${b.below}px ${b.place === "left" ? "0" : "auto"};` +
    (b.width < 100 ? `width:${b.width}%;` : "") +
    ("size" in b ? `font-size:${b.size}px;` : "") +
    ("align" in b && typeof b.align === "string" && b.align !== "left"
      ? `text-align:${b.align};`
      : "")
  );
}

/** Only what `renderPage` names can be gone to: a page names nothing else for a script to trip on. */
const anchor = (id: string): string =>
  /^(?:top|section-\d{1,6})$/.test(id) ? ` id="${id}"` : "";

const blockHtml = (b: PageBlock, lang: PageLayout["lang"]): string => {
  const body = blockBody(b, lang);
  return body
    ? `<div class="${blockClass(b)}"${anchor(b.id)} style="${blockStyle(b)}">${body}</div>`
    : "";
};

export const columnClass = (c: Pick<PageColumn, "boxed">): string =>
  c.boxed ? "col boxed" : "col";
export const columnStyle = (c: Pick<PageColumn, "width">): string =>
  `flex:${c.width} 1 0;`;
export const rowClass = (r: Pick<PageRow, "align" | "columns">): string =>
  `row at-${r.align}${r.columns.length > 1 ? " many" : ""}`;
export const rowStyle = (r: Pick<PageRow, "gap">): string => `gap:${r.gap}px;`;
export const sectionClass = (s: Pick<PageSection, "fill" | "line">): string =>
  `sec fill-${s.fill}${s.line ? " line" : ""}`;
export const sectionStyle = (s: Pick<PageSection, "top" | "bottom">): string =>
  `padding-top:${s.top}px;padding-bottom:${s.bottom}px;`;
/** The measure of a section's content, on the box inside it. */
export function sectionMeasure(s: Pick<PageSection, "width">): string {
  const rem = SECTION_WIDTHS[s.width];
  return rem === null ? "" : `max-width:${rem}rem;`;
}

const sectionHtml = (s: PageSection, lang: PageLayout["lang"]): string =>
  `<section class="${sectionClass(s)}"${anchor(s.id)} data-block-id="${esc(s.id)}" style="${sectionStyle(s)}"><div class="in" style="${sectionMeasure(s)}">${s.rows
    .map(
      (r) =>
        `<div class="${rowClass(r)}" style="${rowStyle(r)}">${r.columns
          .map(
            (c) =>
              `<div class="${columnClass(c)}" style="${columnStyle(c)}">${c.blocks
                .map((b) => blockHtml(b, lang))
                .join("")}</div>`
          )
          .join("")}</div>`
    )
    .join("")}</div></section>`;

const leading = (style: keyof typeof PAGE_TEXT_STYLES) =>
  PAGE_TEXT_STYLES[style].leading;

/** Everything a `.page` needs, in the stored page and in the editor alike. */
export const LAYOUT_CSS = `
.page{container:page/inline-size;box-sizing:border-box;--page-ink:var(--synap-text);--page-paper:var(--synap-background);--page-line:var(--synap-border-color);--page-soft:var(--synap-background-surface);--page-tint:var(--synap-primary-light);--page-primary:var(--synap-primary);--page-button:var(--synap-primary-button,var(--synap-primary));--page-on-button:var(--synap-primary-button-text,var(--synap-background));--deck-muted:var(--synap-muted);color:var(--page-ink)}
.page *{box-sizing:border-box}
.page[data-theme=ink],.page .fill-ink{--page-ink:var(--synap-background);--page-paper:var(--synap-text);--page-primary:var(--synap-background);--page-button:var(--synap-background);--page-on-button:var(--synap-text);--page-line:color-mix(in srgb,var(--page-ink) 30%,transparent);--page-soft:color-mix(in srgb,var(--page-ink) 10%,transparent);--page-tint:color-mix(in srgb,var(--page-ink) 18%,transparent);--deck-muted:color-mix(in srgb,var(--page-ink) 72%,transparent);background:var(--page-paper);color:var(--page-ink)}
.page[data-theme=ink] .fill-ink{--page-ink:var(--synap-text);--page-paper:var(--synap-background);--page-primary:var(--synap-primary);--page-button:var(--synap-primary-button,var(--synap-primary));--page-on-button:var(--synap-primary-button-text,var(--synap-background))}
.page[data-numbered]{counter-reset:part}
.sec{position:relative}.fill-soft{background:var(--page-soft)}.fill-tint{background:var(--page-tint)}
.sec.line{border-top:1px solid var(--page-line)}
.in{margin:0 auto;padding:0 var(--synap-space-200,1rem)}
.row{display:flex;align-items:flex-start}.at-center{align-items:center}.at-bottom{align-items:flex-end}
.col{min-width:0}.boxed{align-self:stretch;margin-bottom:var(--synap-space-200,1rem);border:1px solid var(--page-line);border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem)}
.b{overflow-wrap:break-word;max-width:100%}
.c-text{color:inherit}.c-muted{color:var(--deck-muted)}.c-primary{color:var(--page-primary)}
.b [data-line]{white-space:pre-wrap}
.t-title,.t-heading,.t-sub,.card-title,.b [data-line=sub]{font-family:var(--synap-font-heading);font-weight:var(--synap-weight-semibold,600);text-wrap:balance}
.t-title{line-height:${leading("title")}}.t-heading{line-height:${leading("heading")}}.t-sub{line-height:${leading("sub")}}.t-text{line-height:${leading("text")}}.t-small{line-height:${leading("small")}}
.page[data-numbered] .t-heading{counter-increment:part}
.page[data-numbered] .t-heading [data-line]:first-child::before{content:counter(part) ". ";color:var(--deck-muted)}
.b [data-line]+[data-line]{margin-top:.6em}.b :is([data-line=ul],[data-line=ol])+:is([data-line=ul],[data-line=ol]){margin-top:.25em}
.b [data-line=sub]{font-size:1.15em}
.b [data-line=quote]{border-left:3px solid var(--page-line);padding-left:.8em;color:var(--deck-muted)}
.b [data-line=code],.b code{font-family:var(--synap-font-mono);font-size:.9em}
${LINE_CSS}.b a{color:var(--page-primary)}
.b mark{background:var(--page-tint);color:inherit}
.scroll{overflow-x:auto}
.b-table table{border-collapse:collapse;width:100%}
.b-table :is(th,td){border-bottom:1px solid var(--page-line);padding:.5em .75em;text-align:left;vertical-align:top}
.b-table th{font-weight:var(--synap-weight-semibold,600)}
.b figure{margin:0}.b img{display:block;width:100%;height:auto}
.b figcaption{margin-top:var(--synap-space-100,.5rem);color:var(--deck-muted);font-size:14px}
.b .go{display:inline-block;padding:.6em 1.1em;border-radius:var(--synap-radius-control,.5rem);border:1px solid transparent;line-height:1.3;text-decoration:none;font-weight:var(--synap-weight-medium,500)}
.b .go-filled.c-primary{background:var(--page-button);color:var(--page-on-button)}.b .go-filled.c-text{background:var(--page-ink);color:var(--page-paper)}.b .go-filled.c-muted{background:var(--page-tint);color:var(--page-ink)}
.b .go-plain.c-text,.b .go-outline.c-text{color:var(--page-ink)}.b .go-plain.c-muted,.b .go-outline.c-muted{color:var(--deck-muted)}
.b .go-outline{border-color:currentColor}.b .go-plain{padding-left:0;padding-right:0;text-decoration:underline}
.b hr{border:0;margin:0}
.b blockquote{margin:0}.q-line{border-left:3px solid var(--page-line);padding-left:var(--synap-space-200,1rem)}
.q-big{font-family:var(--synap-font-heading);font-size:1.5em;line-height:1.35}
.b blockquote footer{margin-top:.6em;color:var(--deck-muted);font-size:14px;font-family:var(--synap-font-body,inherit)}
.card{border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem)}.card-box{border:1px solid var(--page-line)}.card-soft{background:var(--page-soft)}.card-tint{background:var(--page-tint)}.card-plain{padding:0}
.card-title{font-size:18px;line-height:1.3;margin-bottom:.4em}.card-go{display:inline-block;margin-top:.8em}
.b .view{display:flex;flex-wrap:wrap;gap:var(--synap-space-100,.5rem) var(--synap-space-200,1rem);justify-content:space-between;border:1px solid var(--page-line);border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem);color:inherit}
.b .view span{color:var(--deck-muted)}
.b .kept{border:1px dashed var(--page-line);border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem);color:var(--deck-muted)}
@container page (max-width:${PHONE_WIDTH}px){.row{flex-direction:column;align-items:stretch}.row>.col{flex:none!important;width:100%}.row.many{gap:var(--synap-space-200,1rem)!important}.b-part{width:100%!important}.t-title{zoom:.76}.t-heading{zoom:.88}}
@media print{.row,.b-picture,.b-quote,.b-card{break-inside:avoid-page}.t-title,.t-heading,.t-sub{break-after:avoid-page}}
`;

/** The whole page, as one document that needs nothing else. */
export function renderLayout(page: PageLayout): string {
  const ink = page.theme === "ink";
  return (
    `<!doctype html>\n<html lang="${page.lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(page.title)}</title><style>body.ink{min-height:100vh;background:var(--synap-text)}${LAYOUT_CSS}</style></head>` +
    `<body${ink ? ' class="ink"' : ""}><main class="page"${ink ? ' data-theme="ink"' : ""}${page.numbered ? " data-numbered" : ""}>${page.sections
      .map((s) => sectionHtml(s, page.lang))
      .join("")}</main></body></html>\n`
  );
}
