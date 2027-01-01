/**
 * What people may approve inside a trusted app, as the page reads it. The
 * groups, the default and the two helpers below mirror the shared contract
 * (`@synap-core/types`); this file is the page's own copy until the import
 * is swapped in. Pure.
 */

export const APP_DECIDES_GROUPS = [
  "changes",
  "followups",
  "imports",
  "sends",
  "deletions",
] as const;

export type AppDecidesGroup = (typeof APP_DECIDES_GROUPS)[number];

/** What a trusted app may settle with no other step. */
export const APP_DECIDES_DEFAULT: readonly AppDecidesGroup[] = [
  "changes",
  "followups",
  "imports",
];

/** The groups that reach outside the pod or cannot be taken back. */
export const APP_DECIDES_ASKED: readonly AppDecidesGroup[] = [
  "sends",
  "deletions",
];

export type AppDecidesLevel = "none" | "daily" | "almost" | "custom";

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((g) => b.includes(g));

/** The everyday groups, and the same plus sends: the two named levels above none. */
const DAILY = APP_DECIDES_DEFAULT;
const ALMOST = APP_DECIDES_GROUPS.filter((g) => g !== "deletions");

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

/** True when `next` lets the app settle a group `current` did not. */
export function opensMore(
  current: readonly AppDecidesGroup[],
  next: readonly AppDecidesGroup[]
): boolean {
  return next.some((g) => !current.includes(g));
}
