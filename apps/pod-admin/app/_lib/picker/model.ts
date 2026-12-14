/**
 * The picker shell's rules, pure (no React): which rows a list draws before
 * "Show all", when it gets a search field, and which step a phone shows. ONE
 * home for the pickers that choose a look for something (the Home picker,
 * `scope-home/`; the Look picker next). Each caller brings its own data,
 * caps and words.
 */

/** Which pane a phone shows: the list and the preview take turns. */
export type PickerStep = "list" | "preview";

/**
 * The rows a list draws, capped at `cap` until expanded, with the count of
 * what is behind "Show all". An active search shows every row it matched (the
 * search may be the pod's: `query` then only says one is active, and still
 * filters, for a caller that holds every row), and so does a selected row past
 * the cap (`selectedIndex`), so the selection is never hidden.
 */
export function capRows<T>(
  items: readonly T[],
  opts: {
    query: string;
    expanded: boolean;
    cap: number;
    /** The words a search matches in a row. */
    text: (item: T) => string;
    /** The selected row's index in `items` (-1 or absent: none). */
    selectedIndex?: number;
  }
): { rows: T[]; hidden: number } {
  const q = opts.query.trim().toLowerCase();
  const matched = q
    ? items.filter((item) => opts.text(item).toLowerCase().includes(q))
    : [...items];
  const expanded = opts.expanded || (opts.selectedIndex ?? -1) >= opts.cap;
  if (expanded || q) return { rows: matched, hidden: 0 };
  return {
    rows: matched.slice(0, opts.cap),
    hidden: Math.max(0, matched.length - opts.cap),
  };
}

/**
 * Whether the list shows its search field: above `min` rows, and while a
 * search is in progress, whatever it finds (a search that matched little
 * keeps its field).
 */
export function showsSearch(input: {
  search: string;
  total: number;
  min: number;
}): boolean {
  return input.search !== "" || input.total > input.min;
}

/**
 * The step a phone shows: the list while nothing is selected (there is no
 * preview to show, whatever step was asked), else the one the person moved
 * to, else the preview (a suggestion is a selection too).
 */
export function phoneStepOf(
  step: PickerStep | null,
  selected: string | null
): PickerStep {
  if (selected === null) return "list";
  return step ?? "preview";
}

/**
 * Where a key moves in the picker's radio group (`PickerList`): Down and
 * Right to the next row, Up and Left to the one before (each wrapping), Home
 * and End to the first and the last. Any other key: null (not ours).
 */
export function nextRadioIndex(
  key: string,
  from: number,
  count: number
): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return (from + 1) % count;
    case "ArrowUp":
    case "ArrowLeft":
      return (from - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
