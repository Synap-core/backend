/**
 * The Display page's "Needs attention" strip: what a tab found that a person
 * should fix first, above the tabs, drawn ONLY when something needs it
 * (ui-composition: OMIT when nothing does). A source that could not be read
 * says so as its own item ("Couldn't check …"): a failed read is never
 * folded into "nothing needs attention".
 *
 * Sources are hooks listed in ONE place, `use-display-attention.ts`; each
 * tab brings its own (Renderers: a held update, a refused install). Pure
 * here, so the ordering is tested.
 */
import type { StatusKind } from "../../components/status-pill";
import type { DisplayPlaceKey } from "./display-tabs";

export type AttentionTone = Extract<StatusKind, "down" | "stale" | "unknown">;

export interface AttentionItem {
  /** Unique across sources: `<tab>.<what>`. */
  key: string;
  /** The place that fixes it (a tab, or a part of one): the item opens it. */
  tab: DisplayPlaceKey;
  /** The tab's query the item opens it with (a filter: `{ drawn: "no" }`). */
  query?: Record<string, string>;
  /** down = broken, stale = waits on a person, unknown = could not check. */
  tone: AttentionTone;
  /** The line, already in the person's language. */
  text: string;
  /** The pill's word. */
  mark: string;
}

const TONE_ORDER: Record<AttentionTone, number> = {
  down: 0,
  stale: 1,
  unknown: 2,
};

/**
 * The strip: every source's items, the broken first, then what waits on a
 * person, then what could not be checked; null when there is none (the
 * strip is omitted). Stable within a tone (source order).
 */
export function attentionStrip(
  items: readonly AttentionItem[]
): AttentionItem[] | null {
  if (items.length === 0) return null;
  return items
    .map((item, i) => ({ item, i }))
    .sort(
      (a, b) => TONE_ORDER[a.item.tone] - TONE_ORDER[b.item.tone] || a.i - b.i
    )
    .map(({ item }) => item);
}
