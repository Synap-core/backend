"use client";

/**
 * The level control: a segmented radio group (arrow keys move, one tab stop),
 * named for its object. Moved here from the consent page (design 8a6437cb
 * §7.2) so the consent page and the Change dialog draw ONE control; the
 * consent page keeps its own levels and words (`oauth/consent/LevelControl`).
 *
 * The ring is `default-500` (5.0:1 dark, 4.6:1 light against the card); the
 * segments are 36px inside a 2px inset, so each target is 40px tall. A level
 * that gives something fills with the primary colour; the quiet one (Off,
 * None) fills neutral.
 *
 * `tick`: a computer's limit, drawn as a dashed tick after the level it
 * allows, with its words for assistive tech. Segments above it are offered or
 * left out by the caller (inapplicable, never disabled).
 */

import { Radio, RadioGroup } from "@heroui/react";
import { Fragment, type ReactNode } from "react";

export const LEVEL_GROUP = {
  // ml-auto: when a row wraps on a phone, the control stays on the right.
  base: "ml-auto shrink-0 gap-0",
  wrapper:
    "flex-nowrap gap-0.5 rounded-lg p-0.5 ring-1 ring-inset ring-default-500",
} as const;
const SEGMENT_BASE =
  "m-0 min-h-9 min-w-12 max-w-none justify-center rounded-md px-3 py-0 hover:bg-default-100 data-[focus-visible=true]:z-10 data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus";
export const LEVEL_SEGMENT = {
  base: `${SEGMENT_BASE} data-[selected=true]:bg-primary data-[selected=true]:hover:bg-primary`,
  wrapper: "hidden",
  labelWrapper: "m-0 ml-0",
  label:
    "text-sm text-foreground/80 group-data-[selected=true]:font-medium group-data-[selected=true]:text-primary-foreground",
} as const;
export const LEVEL_SEGMENT_OFF = {
  ...LEVEL_SEGMENT,
  base: `${SEGMENT_BASE} data-[selected=true]:bg-default-200 data-[selected=true]:hover:bg-default-200`,
  label:
    "text-sm text-foreground/80 group-data-[selected=true]:font-medium group-data-[selected=true]:text-foreground",
} as const;

export function SegmentedLevelControl<L extends string>({
  label,
  levels,
  level,
  words,
  quiet,
  isDisabled = false,
  disabled,
  tick,
  mark,
  onChange,
}: {
  /** The group's accessible name: what it sets, for which object. */
  label: string;
  levels: readonly L[];
  /** null: no single level (a mixed row); nothing is selected. */
  level: L | null;
  /** Each level's word on its segment. */
  words: Readonly<Record<L, string>>;
  /** The level that gives nothing (drawn neutral when selected). */
  quiet: L;
  isDisabled?: boolean;
  /** Options that cannot be picked here (a limit above this place). */
  disabled?: readonly L[];
  /** A ceiling: a tick after `after`, named `label` for assistive tech. */
  tick?: { after: L; label: string } | null;
  /** A mark drawn before each option's word (the access bars); aria-hidden. */
  mark?: (level: L) => ReactNode;
  onChange: (level: L) => void;
}) {
  return (
    <RadioGroup
      orientation="horizontal"
      aria-label={label}
      value={level ?? ""}
      isDisabled={isDisabled}
      onValueChange={(v) => onChange(v as L)}
      classNames={LEVEL_GROUP}
    >
      {levels.map((l) => (
        <Fragment key={l}>
          <Radio
            value={l}
            isDisabled={disabled?.includes(l)}
            classNames={l === quiet ? LEVEL_SEGMENT_OFF : LEVEL_SEGMENT}
          >
            {mark ? (
              <span className="inline-flex items-center gap-1.5">
                {mark(l)}
                {words[l]}
              </span>
            ) : (
              words[l]
            )}
          </Radio>
          {tick && tick.after === l && l !== levels[levels.length - 1] ? (
            <span
              role="img"
              aria-label={tick.label}
              title={tick.label}
              data-ceiling-tick=""
              className="mx-0.5 w-0 self-stretch border-l border-dashed border-foreground/50"
            />
          ) : null}
        </Fragment>
      ))}
    </RadioGroup>
  );
}
