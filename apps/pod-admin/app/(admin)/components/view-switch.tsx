"use client";

/**
 * The list / gallery switch of a list page: two icon buttons, one pressed.
 * Not a filter (it changes how the rows are drawn, never which), so it sits
 * in the toolbar row's tabs slot (page-grammar §9). Where the choice is kept
 * is the page's business (Tools: this browser; Display: the person's
 * preferences); the words are the page's, given as `labels`.
 */
import { LayoutGrid, List } from "lucide-react";

export type ListLayout = "list" | "gallery";

export function ViewSwitch({
  view,
  onChange,
  labels,
}: {
  view: ListLayout;
  onChange: (v: ListLayout) => void;
  labels: { aria: string; list: string; gallery: string };
}) {
  const options = [
    { key: "list" as const, label: labels.list, Icon: List },
    { key: "gallery" as const, label: labels.gallery, Icon: LayoutGrid },
  ];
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
