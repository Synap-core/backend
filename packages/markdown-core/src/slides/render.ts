/**
 * A deck, printed: the HTML the pod stores at every save, and the very same
 * drawing the editor shows (`slideHtml` inside `DECK_CSS`), so a slide is
 * never drawn twice.
 *
 * PURE. Every word goes through `esc`, every link through `safeHref`; there is
 * no script, no address to load, no colour of its own (only the host's
 * `--synap-*` tokens). Each slide keeps the marks a made page has
 * (`data-slide`, `data-block-id`): the presenter and the block list read them.
 *
 * A length is written twice: plain pixels of a 960-wide slide, for a reader
 * that knows no container units (the PDF engine, on a sheet that wide), then
 * the same share of the slide's own width, so a slide scales with its frame
 * and needs no script.
 */

import { esc, safeHref } from "../made-page/escape.js";
import {
  SLIDE_HEIGHTS,
  SLIDE_WIDTH,
  TEXT_STYLES,
  type Deck,
  type Shape,
  type ShapeObject,
  type Slide,
  type SlideObject,
  type TextLine,
  type TextRun,
} from "./model.js";

const round = (n: number, digits = 2) => Number(n.toFixed(digits));

/** One length, both ways (see the header). */
const len = (property: string, value: number): string =>
  `${property}:${round(value)}px;${property}:${round((value / SLIDE_WIDTH) * 100, 4)}cqw;`;

const both = (value: number) =>
  [`${round(value)}px`, `${round((value / SLIDE_WIDTH) * 100, 4)}cqw`] as const;

export function runHtml(run: TextRun): string {
  // A break inside a line, and spaces, are kept by `white-space`.
  let html = esc(run.text);
  if (run.code) html = `<code>${html}</code>`;
  if (run.highlight) html = `<mark>${html}</mark>`;
  if (run.strike) html = `<del>${html}</del>`;
  if (run.underline) html = `<u>${html}</u>`;
  if (run.italic) html = `<em>${html}</em>`;
  if (run.bold) html = `<strong>${html}</strong>`;
  const href = run.href === undefined ? null : safeHref(run.href);
  return href === null
    ? html
    : `<a href="${esc(href)}" rel="noopener noreferrer">${html}</a>`;
}

const runsHtml = (runs: readonly TextRun[]) => runs.map(runHtml).join("");

/** One line, with what `readLines` in the editor reads back from the page. */
export function lineHtml(line: TextLine): string {
  const at =
    line.kind === "ul" || line.kind === "ol"
      ? ` data-level="${line.level ?? 0}"${line.bare ? " data-bare" : ""}`
      : "";
  const mark =
    line.kind === "ol" && !line.bare ? ` data-mark="${line.number ?? 1}."` : "";
  return `<div data-line="${line.kind}"${at}${mark}>${runsHtml(line.runs) || "<br>"}</div>`;
}

function tableHtml(o: Extract<SlideObject, { kind: "table" }>): string {
  const row = (tag: "th" | "td", cells: TextRun[][]) =>
    `<tr>${cells
      .map((c, i) => {
        const side = o.align[i];
        return `<${tag}${side ? ` style="text-align:${side}"` : ""}>${runsHtml(c)}</${tag}>`;
      })
      .join("")}</tr>`;
  const [head, ...body] = o.rows;
  return `<table>${head ? `<thead>${row("th", head)}</thead>` : ""}<tbody>${body
    .map((r) => row("td", r))
    .join("")}</tbody></table>`;
}

/** A shape's outline in its own box. */
function shapePath(shape: Shape, w: number, h: number): string {
  const n = (v: number) => round(v);
  switch (shape) {
    case "box":
      return `<rect width="${w}" height="${h}" rx="${n(Math.min(12, w / 4, h / 4))}"/>`;
    case "round":
      return `<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(w / 2)}" ry="${n(h / 2)}"/>`;
    case "triangle":
      return `<path d="M${n(w / 2)} 0L${w} ${h}H0z"/>`;
    case "line": {
      const thick = Math.min(4, h);
      return `<rect y="${n((h - thick) / 2)}" width="${w}" height="${thick}"/>`;
    }
    case "arrow": {
      const head = Math.min(w * 0.4, h * 0.9);
      return `<path d="M0 ${n(h * 0.32)}H${n(w - head)}V0L${w} ${n(h / 2)}L${n(w - head)} ${h}V${n(h * 0.68)}H0z"/>`;
    }
    case "star": {
      const points = Array.from({ length: 10 }, (_, i) => {
        const r = i % 2 ? 0.4 : 1;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        return `${n(w / 2 + (Math.cos(a) * r * w) / 2)} ${n(h / 2 + (Math.sin(a) * r * h) / 2)}`;
      });
      return `<path d="M${points.join("L")}z"/>`;
    }
  }
}

const shapeHtml = (o: ShapeObject) =>
  `<svg viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="none" aria-hidden="true">${shapePath(o.shape, o.w, o.h)}</svg>`;

/** What stands inside an object's box. */
export const objectBody = (o: SlideObject): string =>
  o.kind === "shape"
    ? shapeHtml(o)
    : o.kind === "table"
      ? tableHtml(o)
      : o.lines.map(lineHtml).join("");

export function objectClass(o: SlideObject): string {
  return `o o-${o.kind}${o.kind === "table" ? "" : ` c-${o.color}`}${
    o.kind === "text" ? ` t-${o.style}` : ""
  }`;
}

/** An object's box, as an inline style. */
export function objectStyle(o: SlideObject): string {
  return (
    len("left", o.x) +
    len("top", o.y) +
    len("width", o.w) +
    // Words that need more room take it; a shape is exactly its box.
    len(o.kind === "shape" ? "height" : "min-height", o.h) +
    (o.kind === "shape" ? "" : len("font-size", o.size)) +
    (o.kind === "text" && o.align !== "left" ? `text-align:${o.align};` : "") +
    (o.rot ? `transform:rotate(${o.rot}deg);` : "") +
    (o.opacity < 100 ? `opacity:${o.opacity / 100};` : "")
  );
}

/** One slide's inside. `data-object` lets the editor find what was pressed. */
export function slideHtml(slide: Pick<Slide, "objects">): string {
  return slide.objects
    .map(
      (o) =>
        `<div class="${objectClass(o)}" data-object="${esc(o.id)}" style="${objectStyle(o)}">${objectBody(o)}</div>`
    )
    .join("");
}

const [border, borderShare] = both(4);

/** Everything a `.stage` needs, in the page and in the editor alike. */
export const DECK_CSS = `
.stage{position:relative;overflow:hidden;container-type:inline-size;background:var(--synap-background);color:var(--synap-text);--deck-line:var(--synap-border-color);--deck-soft:var(--synap-primary-light);--deck-muted:var(--synap-muted);--deck-primary:var(--synap-primary)}
.stage[data-theme=ink]{background:var(--synap-text);color:var(--synap-background);--deck-line:color-mix(in srgb,currentColor 30%,transparent);--deck-soft:color-mix(in srgb,currentColor 16%,transparent);--deck-muted:currentColor;--deck-primary:currentColor}
.o{position:absolute;box-sizing:border-box;transform-origin:50% 50%;overflow-wrap:break-word;line-height:${TEXT_STYLES.text.leading}}
.o-text [data-line]{white-space:pre-wrap}
.t-title,.t-heading,.t-big{font-family:var(--synap-font-heading);font-weight:var(--synap-weight-semibold,600);text-wrap:balance}
.t-title{line-height:${TEXT_STYLES.title.leading}}.t-heading{line-height:${TEXT_STYLES.heading.leading}}.t-big{line-height:${TEXT_STYLES.big.leading}}
.c-text{color:inherit}.c-muted{color:var(--deck-muted)}.c-primary{color:var(--deck-primary)}.c-soft{color:var(--deck-soft)}
.o a{color:var(--deck-primary)}
.o svg{display:block;width:100%;height:100%;overflow:visible;fill:currentColor}
.t-text [data-line]+[data-line]{margin-top:.5em}.t-text :is([data-line=ul],[data-line=ol])+:is([data-line=ul],[data-line=ol]){margin-top:.2em}
[data-line=sub]{font-family:var(--synap-font-heading);font-weight:var(--synap-weight-semibold,600);font-size:1.15em}
[data-line=quote]{border-left:${border} solid var(--deck-line);border-left-width:${borderShare};padding-left:.8em;color:var(--deck-muted)}
[data-line=code],.o code{font-family:var(--synap-font-mono);font-size:.9em}
[data-line=ul],[data-line=ol]{position:relative;padding-left:1.4em}
[data-line][data-level="1"]{margin-left:1.4em}[data-line][data-level="2"]{margin-left:2.8em}[data-line][data-level="3"]{margin-left:4.2em}
[data-line=ul]::before,[data-line=ol]::before{position:absolute;left:0;color:var(--deck-muted)}
[data-line=ul]::before{content:"\\2022"}[data-line=ol]::before{content:attr(data-mark)}[data-bare]::before{content:none!important}
.o mark{background:var(--deck-soft);color:inherit}
.o-table table{border-collapse:collapse;width:100%}
.o-table :is(th,td){border-bottom:1px solid var(--deck-line);padding:.4em .6em;text-align:left;vertical-align:top}
.o-table th{font-weight:var(--synap-weight-semibold,600)}
`;

const pageCss = (deck: Deck) => {
  const height = SLIDE_HEIGHTS[deck.size];
  return `
*{box-sizing:border-box}
html{scroll-snap-type:y proximity}
section.slide{min-height:100vh;scroll-snap-align:start;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--synap-space-100,.5rem);padding:var(--synap-space-200,1rem)}
section.slide>.stage{width:min(100%,calc((100vh - 2rem)*${SLIDE_WIDTH}/${height}));aspect-ratio:${SLIDE_WIDTH}/${height};border:1px solid var(--synap-border-color);border-radius:var(--synap-radius-card)}
aside.notes{width:min(100%,60rem);color:var(--synap-muted);font-size:var(--synap-text-sm,.875rem);white-space:pre-wrap}
@media (max-width:40rem){section.slide{min-height:0}}
@page{size:${SLIDE_WIDTH}px ${height}px;margin:0}
@media print{section.slide{display:block;break-after:page;min-height:0;padding:0}section.slide>.stage{width:${SLIDE_WIDTH}px;height:${height}px;border:0;border-radius:0}aside.notes{break-before:page;padding:2rem}}
${DECK_CSS}`;
};

const NOTES = { en: "Notes", fr: "Notes" } as const;

/** The whole deck, as one page that needs nothing else. */
export function renderDeck(deck: Deck): string {
  const slides = deck.slides
    .map((slide) => {
      const notes =
        deck.showNotes && slide.notes.trim()
          ? `<aside class="notes" aria-label="${NOTES[deck.lang]}">${esc(slide.notes)}</aside>`
          : "";
      return `<section class="slide" data-slide data-block-id="${esc(slide.id)}"><div class="stage" data-theme="${deck.theme}">${slideHtml(slide)}</div>${notes}</section>`;
    })
    .join("");
  return (
    `<!doctype html>\n<html lang="${deck.lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(deck.title)}</title><style>${pageCss(deck)}</style></head>` +
    `<body>${slides}</body></html>\n`
  );
}
