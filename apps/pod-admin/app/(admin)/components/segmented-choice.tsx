"use client";

/**
 * A choice between a few peers that is NOT a filter: how the review queue is
 * grouped, a package's layout, the console's language. One pressed segment.
 *
 * A filter (it narrows a list: an "All", a count per value) is a
 * `FilterChip` instead (page-grammar §9); that is why this has neither a
 * count nor a URL binding, and `__tripwires__/one-chip-per-filter.test.ts`
 * fails on a `SegmentedChoice` fed a filter's values.
 *
 * `radio`: the choice is how one thing is shown, exactly one always on (a
 * kind page's parts): a radio group, one tab stop, the arrow
 * keys (and Home / End) move the choice, and the chosen segment carries a
 * check mark as well as its fill, so it never reads by colour alone.
 */

import { useRef, type KeyboardEvent } from "react";
import { Check } from "lucide-react";

export interface SegmentedOption<K extends string> {
  key: K;
  label: string;
}

/** The option the key moves to from `index`, or null for any other key. */
export function radioKeyTarget(
  key: string,
  index: number,
  count: number
): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export function SegmentedChoice<K extends string>({
  options,
  active,
  onSelect,
  ariaLabel,
  className = "",
  radio = false,
  disabled = false,
  tall = false,
}: {
  options: readonly SegmentedOption<K>[];
  active: K;
  onSelect: (key: K) => void;
  ariaLabel: string;
  className?: string;
  /** A radio group (one always chosen) instead of pressed buttons. */
  radio?: boolean;
  /** While a choice is being saved. */
  disabled?: boolean;
  /** 40 px targets, for a choice people set on a phone. */
  tall?: boolean;
}) {
  // With nothing chosen yet, the group is still one tab stop: its first option.
  const chosen = options.some((o) => o.key === active);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = radioKeyTarget(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    const option = options[next];
    if (!option) return;
    onSelect(option.key);
    buttons.current[next]?.focus();
  };
  return (
    <div
      role={radio ? "radiogroup" : "group"}
      aria-label={ariaLabel}
      className={`${className} flex flex-wrap items-center gap-2`}
    >
      {options.map((o, i) => {
        const pressed = o.key === active;
        return (
          <button
            key={o.key}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            disabled={disabled}
            {...(radio
              ? {
                  role: "radio",
                  "aria-checked": pressed,
                  tabIndex: pressed || (!chosen && i === 0) ? 0 : -1,
                  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) =>
                    onKeyDown(e, i),
                }
              : { "aria-pressed": pressed })}
            onClick={() => onSelect(o.key)}
            className={[
              `inline-flex ${tall ? "min-h-10 px-3" : "min-h-8 px-2.5"} items-center gap-1.5 rounded-md py-1`,
              "type-meta font-medium tracking-tight transition-colors motion-reduce:transition-none",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              pressed
                ? "bg-foreground/[0.08] text-foreground ring-1 ring-inset ring-foreground/15"
                : "text-foreground/65 hover:bg-content2/50 hover:text-foreground",
            ].join(" ")}
          >
            {radio && pressed && (
              <Check aria-hidden size={14} className="shrink-0" />
            )}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
