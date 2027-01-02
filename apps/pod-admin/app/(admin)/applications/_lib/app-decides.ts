/**
 * The choices of "what is approved inside the app", over the shared groups of
 * `@synap-core/types/app-decides`: the two named ones (nothing, the everyday
 * things = every group), what a switch does to the list, and the line under
 * the rows. Pure.
 */
import {
  APP_DECIDES_GROUPS,
  type AppDecidesGroup,
} from "@synap-core/types/app-decides";

export type AppDecidesLevel = "none" | "daily";

/** The named choices, in the order they are drawn. */
export const APP_DECIDES_LEVELS: readonly AppDecidesLevel[] = ["none", "daily"];

/** The named choice a list is, or null when it is neither (some groups). */
export function levelOf(
  list: readonly AppDecidesGroup[]
): AppDecidesLevel | null {
  if (list.length === 0) return "none";
  return APP_DECIDES_GROUPS.every((g) => list.includes(g)) ? "daily" : null;
}

/** The list a named choice stands for, in the contract's order. */
export function atLevel(level: AppDecidesLevel): AppDecidesGroup[] {
  return level === "none" ? [] : [...APP_DECIDES_GROUPS];
}

/** The list after one switch, in the contract's order. */
export function toggled(
  current: readonly AppDecidesGroup[],
  group: AppDecidesGroup,
  on: boolean
): AppDecidesGroup[] {
  return APP_DECIDES_GROUPS.filter((g) =>
    g === group ? on : current.includes(g)
  );
}

/** The line under the rows: "everything" when nothing is approved there. */
export function restLine(current: readonly AppDecidesGroup[]): "rest" | "all" {
  return current.length === 0 ? "all" : "rest";
}
