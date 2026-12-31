/**
 * A Synap view, or an item, on a page people read: its title and nothing
 * else. Its id and its address stay out of the page, so no copy, download or
 * PDF of the page can carry them. The place is marked (`VIEW_SLOT`, the block's own name on
 * the page): a copy of the view's rows, kept with a share, is drawn there.
 */
import { esc } from "./escape.js";

export const VIEW_SLOT = "data-view-slot";
export const ITEM_SLOT = "data-item-slot";

const OPEN = "<strong>";
const CLOSE = "</strong>";

export const slotHtml = (
  kind: "view" | "item",
  block: string,
  title: string,
  words: string
): string =>
  `<div class="view" ${kind === "view" ? VIEW_SLOT : ITEM_SLOT}="${esc(block)}">${OPEN}${esc(title)}${CLOSE}<span>${esc(words)}</span></div>`;

const MARKS = new RegExp(` (?:${VIEW_SLOT}|${ITEM_SLOT})="`, "g");

const ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&amp;", "&"],
];

/**
 * The titles of the views and items a stored page shows, in order: what
 * whoever opens a copy of it reads.
 */
export function shownViews(html: string): string[] {
  const titles: string[] = [];
  let done = 0;
  for (const { index: at } of html.matchAll(MARKS)) {
    if (at < done) continue;
    const from = html.indexOf(OPEN, at);
    const to = from < 0 ? -1 : html.indexOf(CLOSE, from);
    if (to < 0) break;
    titles.push(
      ENTITIES.reduce(
        (s, [said, is]) => s.split(said).join(is),
        html.slice(from + OPEN.length, Math.min(to, from + 2_000))
      )
    );
    done = to;
  }
  return titles;
}
