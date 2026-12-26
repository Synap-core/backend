/**
 * Know-how's home, summarised from `knowhow.overview` (the one read; delivery
 * is the pod's, never worked out here). PURE: the Skills list's grouping, the
 * Rules list's grouping and needs-a-look, cut to what a lane shows.
 */

import {
  capped,
  skillGroupsOf,
  skillListRowsOf,
  type OverviewItemLike,
} from "./knowhow-model";
import {
  needsLookOf,
  roomOfWhere,
  ruleGroupsOf,
  ruleListRowsOf,
} from "./rules-model";

/** The rows each lane shows before its "Show all". */
export const LANE_ROWS = { everyTurn: 3, whenItFits: 2, where: 5 } as const;

export function knowhowHomeOf(
  overview: {
    items: readonly OverviewItemLike[];
    lenses: ReadonlyArray<{ workspaceId: string | null; roomUsed?: number }>;
  },
  whereName: (where: string) => string,
  now: number = Date.now()
) {
  const skills = skillListRowsOf(overview.items);
  const rules = ruleListRowsOf(overview.items);
  const groups = skillGroupsOf(skills);
  // A skill the turns leave out leads its group: it is what needs a look.
  const lane = <T extends { skipped: unknown }>(rows: T[], cap: number) => ({
    count: rows.length,
    shown: capped(
      [...rows].sort((a, b) => Number(!a.skipped) - Number(!b.skipped)),
      cap
    ).shown,
  });
  const rulesToSee = needsLookOf(rules, now).length;
  const toSee = rulesToSee + skills.filter((s) => s.skipped).length;
  return {
    skills: {
      total: skills.length,
      everyTurn: lane(groups.everyTurn, LANE_ROWS.everyTurn),
      whenItFits: lane(groups.whenItFits, LANE_ROWS.whenItFits),
      off: groups.off.length,
    },
    rules: {
      total: rules.length,
      groups: capped(ruleGroupsOf(rules, whereName), LANE_ROWS.where).shown.map(
        (g) => ({
          where: g.where,
          count: g.rows.length,
          room: roomOfWhere(overview.lenses, g.where),
        })
      ),
    },
    /**
     * Null when nothing needs the person. It opens the Rules page's strip,
     * or Skills when only a skill is left out.
     */
    needsLook:
      toSee > 0
        ? {
            count: toSee,
            page: rulesToSee > 0 ? ("rules" as const) : ("skills" as const),
          }
        : null,
  };
}
