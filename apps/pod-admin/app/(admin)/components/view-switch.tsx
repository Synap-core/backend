"use client";

/**
 * The list / gallery (/ map) switch of a list page: icon buttons, one
 * pressed. `layouts` names which ones the page offers (default list and
 * gallery; Kinds offers gallery and map, the map being a bundle cell).
 * Not a filter (it changes how the rows are drawn, never which), so it sits
 * in the toolbar row's tabs slot (page-grammar §9). Where the choice is kept
 * is the page's business (Tools: this browser; Display: the person's
 * preferences); the words are the page's, given as `labels`.
 */
import {
  Kanban,
  LayoutGrid,
  List,
  Network,
  Table2,
  type LucideIcon,
} from "lucide-react";

export type ListLayout = "list" | "gallery";
/**
 * Every layout a switch may offer: a list page's two, a map, and a record
 * view's Table / Board / Grid (a kind's Records tab).
 */
export type SwitchLayout = ListLayout | "map" | "table" | "board" | "grid";

const ICONS: Record<SwitchLayout, LucideIcon> = {
  list: List,
  gallery: LayoutGrid,
  map: Network,
  table: Table2,
  board: Kanban,
  grid: LayoutGrid,
};
const LIST_LAYOUTS: readonly ListLayout[] = ["list", "gallery"];

export function ViewSwitch<L extends SwitchLayout = ListLayout>({
  view,
  onChange,
  labels,
  layouts = LIST_LAYOUTS as readonly SwitchLayout[] as readonly L[],
}: {
  view: L;
  onChange: (v: L) => void;
  /** A label for each layout offered. */
  labels: { aria: string } & Partial<Record<L, string>>;
  /** The layouts offered, in order (default list and gallery). */
  layouts?: readonly L[];
}) {
  const named = labels as Partial<Record<SwitchLayout, string>>;
  const options = layouts.map(
    (key): { key: L; label: string; Icon: LucideIcon } => ({
      key,
      label: named[key] ?? key,
      Icon: ICONS[key as SwitchLayout],
    })
  );
  return (
    <div
      role="group"
      aria-label={labels.aria}
      className="inline-flex items-center gap-0.5 rounded-md bg-foreground/[0.04] p-0.5 ring-1 ring-inset ring-foreground/10"
    >
      {options.map(({ key, label, Icon }) => {
        const pressed = key === view;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={pressed}
            aria-label={label}
            title={label}
            onClick={() => onChange(key)}
            className={[
              "inline-flex h-7 w-8 items-center justify-center rounded-[5px] transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              pressed
                ? "bg-foreground/[0.08] text-foreground"
                : "text-foreground/55 hover:text-foreground",
            ].join(" ")}
          >
            <Icon size={14} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}
