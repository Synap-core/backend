/**
 * How the Display page draws its lists: a gallery (the default) or a list,
 * ONE choice for every tab (decision 284356a7), kept per PERSON in their
 * preferences (`uiPreferences.viewModes.display`, `preferences.getViewModes`
 * / `updateViewMode`), so it follows them to another computer. The pod
 * stores the gallery as `grid`, the word its other view modes use.
 *
 * Pure: the hook (`use-display-layout.ts`) reads and writes through it.
 */
import type { ListLayout } from "../../components/view-switch";

/** The `updateViewMode` context of the Display page. */
export const DISPLAY_VIEW_CONTEXT = "display" as const;

/** What the page draws before the person chose. */
export const DEFAULT_DISPLAY_LAYOUT: ListLayout = "gallery";

/**
 * The layout a `getViewModes` answer says. Anything it does not say (never
 * chosen, a read still loading or failed, a value this page does not know)
 * is the default: the choice is a convenience, never a reason to blank a page.
 */
export function displayLayoutOf(viewModes: unknown): ListLayout {
  const mode =
    viewModes && typeof viewModes === "object"
      ? (viewModes as Record<string, unknown>)[DISPLAY_VIEW_CONTEXT]
      : undefined;
  if (mode === "list" || mode === "table") return "list";
  if (mode === "grid") return "gallery";
  return DEFAULT_DISPLAY_LAYOUT;
}

/** The pod's word for a layout (`updateViewMode`'s `mode`). */
export function viewModeFor(layout: ListLayout): "grid" | "list" {
  return layout === "gallery" ? "grid" : "list";
}
