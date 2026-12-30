/**
 * The words of what a person edits by hand (a deck, a page): runs of plain
 * text with marks, in lines. There is no field a tag could travel in. PURE:
 * every word is printed through `esc`, every link through `safeHref`.
 */

import { esc, safeHref } from "../made-page/escape.js";

export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

export const TEXT_MARKS = [
  "bold",
  "italic",
  "underline",
  "strike",
  "highlight",
  "code",
] as const;
export type TextMark = (typeof TEXT_MARKS)[number];

/** Words with the same marks. */
export type TextRun = { text: string; href?: string } & {
  [M in TextMark]?: true;
};

export const LINE_KINDS = ["p", "sub", "quote", "code", "ul", "ol"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/** One line (a paragraph, a list item, …). A break inside it is "\n". */
export interface TextLine {
  kind: LineKind;
  runs: TextRun[];
  /** How deep a list item sits (0 to 3). */
  level?: number;
  /** An item continued on a second paragraph carries no mark of its own. */
  bare?: true;
  /** A numbered item's number. */
  number?: number;
}

/** Where a text comes from in the document, found by name, never by place. */
export interface TextSource {
  /** The section it came from (`sourceKey`). */
  section: string;
  part: "title" | "body";
  /** Which text of that part, when a table splits it. */
  index: number;
  /** A person typed in it since: it says something else than that place now. */
  edited?: true;
}

/** A table's words: its first row is its head. */
export interface TableText {
  align: (TextAlign | null)[];
  rows: TextRun[][][];
}

/** The words of runs, with no marks. */
export const plainRuns = (runs: readonly TextRun[]): string =>
  runs.map((r) => r.text).join("");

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

/** A table of runs; its first row is its head. */
export function tableHtml(o: Pick<TableText, "rows" | "align">): string {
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

/** How the items of a list stand. Its host says what `--deck-muted` is. */
export const LINE_CSS = `[data-line=ul],[data-line=ol]{position:relative;padding-left:1.4em}
[data-line][data-level="1"]{margin-left:1.4em}[data-line][data-level="2"]{margin-left:2.8em}[data-line][data-level="3"]{margin-left:4.2em}
[data-line=ul]::before,[data-line=ol]::before{position:absolute;left:0;color:var(--deck-muted)}
[data-line=ul]::before{content:"\\2022"}[data-line=ol]::before{content:attr(data-mark)}[data-bare]::before{content:none!important}
`;
