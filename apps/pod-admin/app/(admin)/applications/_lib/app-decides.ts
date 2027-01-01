/**
 * The named choices of "what is approved inside the app" (none, the everyday
 * groups, every group), over the shared groups of
 * `@synap-core/types/app-decides`. Pure.
 */
import {
  APP_DECIDES_DEFAULT,
  APP_DECIDES_GROUPS,
  type AppDecidesGroup,
} from "@synap-core/types/app-decides";

export type AppDecidesLevel = "none" | "daily" | "almost" | "custom";

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((g) => b.includes(g));

/** The two named levels above none: the everyday groups, and every group. */
const DAILY = APP_DECIDES_DEFAULT;
const ALMOST: readonly AppDecidesGroup[] = APP_DECIDES_GROUPS;

/** Which named level a list is, or "custom" when it is none of them. */
export function levelOf(list: readonly AppDecidesGroup[]): AppDecidesLevel {
  if (list.length === 0) return "none";
  if (sameSet(list, DAILY)) return "daily";
  if (sameSet(list, ALMOST)) return "almost";
  return "custom";
}

/** The list a named level stands for, in the contract's order. */
export function groupsOfLevel(
  level: Exclude<AppDecidesLevel, "custom">
): AppDecidesGroup[] {
  const set = level === "none" ? [] : level === "daily" ? DAILY : ALMOST;
  return APP_DECIDES_GROUPS.filter((g) => set.includes(g));
}
