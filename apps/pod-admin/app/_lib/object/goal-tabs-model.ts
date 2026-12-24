/**
 * Which of a goal's two pages shows (founder, 22 Dec 2026, concept 3adcbe61):
 * its Home, or Progress (the standard goal page). ONE derivation. PURE.
 *
 *   no Home            Progress, and no tabs: the page as it always was
 *   a Home             the Home, even when something waits on the person (the
 *                      header above both tabs says so)
 *   a closed goal      Progress first: what the promise came to
 *   an unread Home     the tabs, opening on the failure: never "no Home"
 *
 * The address names the tab (`?tab=home` / `?tab=progress`), so a link and
 * Back land on it; with none, the goal opens as above.
 */
import type { HomeState } from "../scope-home/model";

export type GoalTab = "home" | "progress";
export const GOAL_TABS: readonly GoalTab[] = ["home", "progress"];

export interface GoalTabsView {
  /** Draw the two tabs (and the filled button above them, in the header). */
  tabs: boolean;
  /** `wait`: whether the goal has a Home is still being read. */
  shown: GoalTab | "wait";
}

/**
 * What ⋯ offers about the goal's Home: give it one, change the one it has, or
 * nothing. Unread is nothing ("Give it a Home" would say it has none), and a
 * Home this pod cannot draw carries its own act.
 */
export function goalHomeAct(
  home: HomeState["state"]
): "give" | "change" | null {
  if (home === "unbound") return "give";
  return home === "cell" || home === "surface" ? "change" : null;
}

export function goalTabs(input: {
  home: HomeState["state"];
  closed: boolean;
  /** The address's tab, as written. */
  asked: string | null | undefined;
}): GoalTabsView {
  if (input.home === "unbound") return { tabs: false, shown: "progress" };
  const asked = GOAL_TABS.find((t) => t === input.asked) ?? null;
  const shown = asked ?? (input.closed ? "progress" : "home");
  if (input.home === "loading") {
    // Progress does not depend on the answer: it never waits for it.
    return { tabs: false, shown: shown === "progress" ? "progress" : "wait" };
  }
  return { tabs: true, shown };
}
