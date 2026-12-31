/**
 * A Synap view on a page people read: its title and nothing else. Its id and
 * its address stay out of the page, so no copy, download or PDF of the page
 * can carry them. The place is marked (`VIEW_SLOT`, the block's own name on
 * the page): a copy of the view's rows, kept with a share, is drawn there.
 */
import { esc } from "./escape.js";

export const VIEW_SLOT = "data-view-slot";

const OPEN = "<strong>";
const CLOSE = "</strong>";

export const viewSlotHtml = (
  block: string,
  title: string,
  words: string
): string =>
  `<div class="view" ${VIEW_SLOT}="${esc(block)}">${OPEN}${esc(title)}${CLOSE}<span>${esc(words)}</span></div>`;

const ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&amp;", "&"],
];

/** The titles of the views a stored page shows, in order: what whoever opens a copy of it reads. */
export function shownViews(html: string): string[] {
  const titles: string[] = [];
  const mark = ` ${VIEW_SLOT}="`;
  for (let at = html.indexOf(mark); at >= 0; at = html.indexOf(mark, at + 1)) {
    const from = html.indexOf(OPEN, at);
    const to = from < 0 ? -1 : html.indexOf(CLOSE, from);
    if (to < 0) break;
    titles.push(
      ENTITIES.reduce(
        (s, [said, is]) => s.split(said).join(is),
        html.slice(from + OPEN.length, Math.min(to, from + 2_000))
      )
    );
    at = to;
  }
  return titles;
}
