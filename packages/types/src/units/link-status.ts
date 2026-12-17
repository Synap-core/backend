/**
 * The LINK status declaration (`links.state`, migration 0495), in a leaf with
 * no runtime imports. A link is the SEVENTH transition subject (plan "Links
 * keep their history" L3, founder decision F2): its release and its void owe
 * a `link.transition.completed` through the same outbox, log, realtime and
 * reactions as every other status move. Which move is ALLOWED stays with the
 * link door (`releaseLinks`, a compare-and-set on `active`); this says only
 * what each state MEANS.
 *
 *   active    the relationship holds;
 *   done      released: it held and was let go (a dependency dropped, an
 *             assignment ended), the row kept with who, when and why;
 *   lost      voided: it was never true (a link made by mistake).
 *
 * Keyed by every stored state (`LINK_STATES` in @synap/database, mirrored as
 * `LINK_STATE_VALUES` here), so a new state stops the build.
 */
import type { LifecycleCategory } from "../lifecycle/option.js";
import { categoryOf } from "../lifecycle/category-sets.js";

/** The stored states of a link (mirrors `LINK_STATES`, `@synap/database`). */
export const LINK_STATE_VALUES = ["active", "released", "voided"] as const;
export type LinkStateValue = (typeof LINK_STATE_VALUES)[number];

export const LINK_STATUS_DECLARATION = {
  active: { category: "active" },
  released: { category: "done" },
  voided: { category: "lost" },
} as const satisfies Record<LinkStateValue, { category: LifecycleCategory }>;

/** The category of a link state; `null` for a value no state declares. */
export function linkStatusCategory(
  state: string | null | undefined
): LifecycleCategory | null {
  return categoryOf(LINK_STATUS_DECLARATION, state);
}

/**
 * The link types whose moves are transitions (founder decision F2: the types
 * reactions use). A release of any other type keeps its row and owes its
 * `link.release` fact, but no transition.
 */
export const TRANSITIONING_LINK_TYPES = [
  "blocked_by",
  "replaces",
  "assigned_to",
  "serves",
] as const;
export type TransitioningLinkType = (typeof TRANSITIONING_LINK_TYPES)[number];

export function isTransitioningLinkType(
  linkType: string
): linkType is TransitioningLinkType {
  return (TRANSITIONING_LINK_TYPES as readonly string[]).includes(linkType);
}
