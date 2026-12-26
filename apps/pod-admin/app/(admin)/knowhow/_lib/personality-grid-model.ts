/**
 * Know-how › Personalities as a grid: personalities × agents. PURE: the page
 * reads `personalities.usedBy` per personality and the agent list once; this
 * shapes the cells.
 */

import type { Hold } from "../../../_lib/knowhow/agent-personality-writes";

/** The `personalities.usedBy` agent fields the grid reads. */
export interface PersonalityHolder {
  agentUserId: string;
  isDefault: boolean;
}

export function holdOf(
  holders: readonly PersonalityHolder[],
  agentUserId: string
): Hold {
  const held = holders.find((h) => h.agentUserId === agentUserId);
  if (!held) return "none";
  return held.isDefault ? "default" : "also";
}

/**
 * One row per personality, one cell per agent, in the columns' order. A
 * personality whose holders are not read (loading, failed) has `null` cells:
 * unknown, never drawn or offered as "none".
 */
export function personalityCells(
  slugs: readonly string[],
  agentIds: readonly string[],
  holdersBySlug: ReadonlyMap<string, readonly PersonalityHolder[] | undefined>
): Array<{ slug: string; cells: Array<Hold | null> }> {
  return slugs.map((slug) => {
    const holders = holdersBySlug.get(slug);
    return {
      slug,
      cells: agentIds.map((id) => (holders ? holdOf(holders, id) : null)),
    };
  });
}
