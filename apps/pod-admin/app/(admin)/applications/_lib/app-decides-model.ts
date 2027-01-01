/**
 * The "what is approved inside the app" section, decided apart from its
 * drawing: which choices and rows exist for the groups this pod can open,
 * what a switch does to the list, when the first step asks, and the line
 * under the rows. Pure.
 */
import {
  APP_DECIDES_GROUPS,
  type AppDecidesGroup,
} from "@synap-core/types/app-decides";
import { groupsOfLevel, levelOf, type AppDecidesLevel } from "./app-decides";

/** The groups that leave the pod or take something away: opening one asks first. */
const ASKED = ["sends", "deletions"] as const;

export type NamedLevel = Exclude<AppDecidesLevel, "custom">;

/** In the canonical order, only what the pod can open. */
export function drawnGroups(
  decidable: readonly AppDecidesGroup[]
): AppDecidesGroup[] {
  return APP_DECIDES_GROUPS.filter((g) => decidable.includes(g));
}

/**
 * The choices offered: "almost everything" only when the pod can open every
 * group, because that is what it stands for.
 */
export function drawnLevels(
  decidable: readonly AppDecidesGroup[]
): NamedLevel[] {
  return APP_DECIDES_GROUPS.every((g) => decidable.includes(g))
    ? ["none", "daily", "almost"]
    : ["none", "daily"];
}

/** The list after one switch, in the contract's order, kept to what is drawn. */
export function toggled(
  current: readonly AppDecidesGroup[],
  group: AppDecidesGroup,
  on: boolean,
  decidable: readonly AppDecidesGroup[]
): AppDecidesGroup[] {
  return drawnGroups(decidable).filter((g) =>
    g === group ? on : current.includes(g)
  );
}

/** The list after picking a level, kept to what the pod can open. */
export function atLevel(
  level: NamedLevel,
  decidable: readonly AppDecidesGroup[]
): AppDecidesGroup[] {
  return groupsOfLevel(level).filter((g) => decidable.includes(g));
}

/** The level to show as chosen: a list the choices do not name shows none. */
export function shownLevel(
  current: readonly AppDecidesGroup[],
  decidable: readonly AppDecidesGroup[]
): NamedLevel | null {
  const level = levelOf(current);
  if (level === "custom") return null;
  return drawnLevels(decidable).includes(level) ? level : null;
}

/** What opening asks first: the asked groups `next` adds to `current`. */
export function askedFor(
  current: readonly AppDecidesGroup[],
  next: readonly AppDecidesGroup[]
): ("sends" | "deletions")[] {
  return ASKED.filter((g) => next.includes(g) && !current.includes(g));
}

/** Which of the three first-step wordings a set of asked groups takes. */
export function askKind(
  asked: readonly ("sends" | "deletions")[]
): "sends" | "deletions" | "both" | null {
  const s = asked.includes("sends");
  const d = asked.includes("deletions");
  return s && d ? "both" : s ? "sends" : d ? "deletions" : null;
}

/** The line under the rows: "everything" when nothing is approved there. */
export function restLine(current: readonly AppDecidesGroup[]): "rest" | "all" {
  return current.length === 0 ? "all" : "rest";
}
