"use client";

/**
 * A consent row's level control: the shared segmented control
 * (`app/_lib/access/level-control`, so the consent page and the Change
 * dialog draw ONE control) with the consent page's levels, each in the
 * access words every access screen says (None · See · Change · Full,
 * `levelWords`). The styles are re-exported for the consent page's other
 * controls.
 */

import { SegmentedLevelControl } from "../../_lib/access/level-control";
import { levelWords, type AccessLevel } from "./consent-model";

export {
  LEVEL_GROUP,
  LEVEL_SEGMENT,
  LEVEL_SEGMENT_OFF,
} from "../../_lib/access/level-control";

/**
 * Every checkbox of the consent: a 40px row to tap with no two rows' hit
 * areas overlapping (HeroUI's base is `p-2 -m-2`), and an unticked box drawn
 * in `default-500` (HeroUI's own border is the card's colour: an empty box
 * all but vanished). Against the card: 5.0:1 dark, 4.6:1 light.
 */
export const CONSENT_CHECKBOX = {
  base: "my-0 min-h-10 py-0",
  wrapper: "before:border-default-500",
} as const;

/**
 * Every radio of the consent (In's Spaces / Projects): its unselected ring in
 * `default-500`, as `CONSENT_CHECKBOX` (HeroUI's own ring is near the card's
 * colour in light: under WCAG 1.4.11's 3:1). 5.0:1 dark, 4.6:1 light.
 */
export const CONSENT_RADIO = {
  wrapper: "border-default-500",
} as const;

export function LevelControl({
  label,
  levels,
  level,
  isDisabled = false,
  onChange,
}: {
  /** The group's accessible name: what it sets, for which object. */
  label: string;
  levels: readonly AccessLevel[];
  /** null: no single level (a mixed F4 row); nothing is selected. */
  level: AccessLevel | null;
  isDisabled?: boolean;
  onChange: (level: AccessLevel) => void;
}) {
  return (
    <SegmentedLevelControl
      label={label}
      levels={levels}
      level={level}
      words={levelWords()}
      quiet="off"
      isDisabled={isDisabled}
      onChange={onChange}
    />
  );
}
