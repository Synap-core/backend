"use client";

/**
 * The ONE range chip of "what happened" (page-grammar §9: one chip per
 * filter, the current value and a menu): a space's Happened section, its
 * history tab and an object's history. Bound to `?range=`, so "Show all"
 * lands on the same range and a link keeps it.
 *
 *   space   the named ranges and "On this day"; opens on the last 7 days
 *           (a space's events need a bound: the wide cap is a month)
 *   object  "All time" and the named ranges; opens on All time, so the
 *           history's count is the history line's N
 */

import { useT } from "../../../lib/i18n/locale-provider";
import { FilterChip } from "../../(admin)/components/filter-chip";
import {
  TIME_RANGE_PRESETS,
  type TimeRangePreset,
} from "@synap-core/types/time";
import { HAPPENED_CATALOGS } from "./copy";
import {
  DEFAULT_HAPPENED_RANGE,
  HAPPENED_RANGE_PARAM,
  HAPPENED_RANGES,
  type HappenedRange,
} from "./happened-model";

export function HappenedRangeChip({ value }: { value: HappenedRange }) {
  const t = useT(HAPPENED_CATALOGS);
  return (
    <FilterChip<HappenedRange>
      label={t("range.label")}
      options={HAPPENED_RANGES.map((id) => ({ id, label: t(`range.${id}`) }))}
      allLabel={null}
      value={value}
      defaultValue={DEFAULT_HAPPENED_RANGE}
      showCount={false}
      param={HAPPENED_RANGE_PARAM}
    />
  );
}

/** An object's history: All time (no bound, the default) or a named range. */
export function ObjectRangeChip({ value }: { value: TimeRangePreset | null }) {
  const t = useT(HAPPENED_CATALOGS);
  return (
    <FilterChip<TimeRangePreset>
      label={t("range.label")}
      options={TIME_RANGE_PRESETS.map((id) => ({
        id,
        label: t(`range.${id}`),
      }))}
      allLabel={t("range.all")}
      value={value}
      showCount={false}
      param={HAPPENED_RANGE_PARAM}
    />
  );
}
