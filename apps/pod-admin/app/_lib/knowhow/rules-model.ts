/**
 * The Rules page's rules (founder, 19 Nov 2026, document b387ca45 §9), pure:
 * which skills are rules (`isRuleSkill`, the one predicate Tools and
 * Know-how › Skills read too), where each one is pushed (its scope, the
 * Where derivation of `knowhow-model.ts`), and how the one filter row narrows
 * them. A rule is a guideline pushed into every piece of work in its scope;
 * its "when" is that scope, never an event. A rule that came with an
 * automation (the rule loop) shows the automation as a second, linked object.
 *
 * Marks name the exception only (founder, 10 Dec 2026):
 * Ended, Off (not approved), Draft (it cannot fire), its skill is off, the
 * date it stops; Must in its own look. A rule with none of them draws none.
 */

import {
  isRuleSkill,
  readRuleStrength,
  type RuleSkillLike,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import {
  matchesKnowhowSearch,
  ruleFactsOf,
  scopeOf,
  whereKeyOf,
  type WhereScope,
} from "./knowhow-model";

/** The `skills.list` fields this page reads (structural). */
export interface RuleSourceLike extends RuleSkillLike {
  id: string;
  name: string;
  slug?: string | null;
  description?: string | null;
  approved: boolean;
  /** `pod` (everyone's) · `user` (one person's) · `workspace` (one space's). */
  scope?: string | null;
  workspaceId?: string | null;
}

export interface RuleRow {
  id: string;
  name: string;
  /** The ref agents load it by (`rules/ui-rules`), when it has one. */
  slug: string | null;
  description: string | null;
  scope: WhereScope;
  workspaceId: string | null;
  approved: boolean;
  /** It exists with holes and cannot fire. */
  draft: boolean;
  /** When it stops applying unless renewed (ISO), or null. */
  until: string | null;
  /** The skill it joins, or null. */
  factSkillId: string | null;
  /** Guidance (the default, never drawn) or Must (backend#1847). */
  strength: RuleStrength;
}

/** Every rule among the skills, in the read's order (newest first). */
export function rulesOf(skills: readonly RuleSourceLike[]): RuleRow[] {
  return skills.filter(isRuleSkill).map((s) => ({
    id: s.id,
    name: s.name,
    slug: s.slug?.trim() || null,
    description: s.description?.trim() || null,
    scope: scopeOf(s),
    workspaceId: s.workspaceId ?? null,
    approved: s.approved,
    ...ruleFactsOf(s.metadata),
    strength: readRuleStrength(s.metadata),
  }));
}

/** The scope filter's value of a row: "pod", "user", or the space's id. */
export function ruleScopeKey(row: Pick<RuleRow, "scope" | "workspaceId">) {
  return whereKeyOf(row);
}

/** Does the row match the search? Every word in its name, slug or description. */
export function ruleMatchesSearch(row: RuleRow, query: string): boolean {
  return matchesKnowhowSearch(row, query);
}

/**
 * The automations a rule came with, by rule id, from `skills.listRules`
 * (the `activates` edge, read by the pod). A rule with none is absent.
 */
export function automationsByRule(
  rules: ReadonlyArray<{ id: string; automationIds?: readonly string[] }>
): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const r of rules)
    if (r.automationIds && r.automationIds.length > 0)
      out.set(r.id, r.automationIds);
  return out;
}

/** Past its date: no agent gets it until it is renewed. */
export function ruleIsEnded(
  row: Pick<RuleRow, "until">,
  now: number = Date.now()
): boolean {
  return row.until !== null && Date.parse(row.until) <= now;
}

/**
 * A rule's one STATE mark, the exception it is: Ended, then Off (not
 * approved), then Draft (it cannot fire), then "Its skill is off" (it joins a
 * skill that is off: agents read the rule, not that skill). None for a rule in
 * effect. Its strength is not a state: Must is drawn apart (`isMust`), in its
 * own look, so Must and Draft never read as the same kind of mark.
 */
export type RuleMark = "ended" | "off" | "draft" | "skill-off";

export function ruleMarkOf(
  row: Pick<RuleRow, "approved" | "draft" | "until">,
  skillOff = false
): RuleMark | null {
  if (ruleIsEnded(row)) return "ended";
  if (!row.approved) return "off";
  if (row.draft) return "draft";
  return skillOff ? "skill-off" : null;
}

/** A hard line (backend#1847); Guidance, the default, is never drawn. */
export function isMust(row: Pick<RuleRow, "strength">): boolean {
  return row.strength === "must";
}

/**
 * Does the rule join a skill that is OFF? Read from the skills the reader can
 * see: a joined skill they cannot see, or none, is never "off" (unknown is
 * not a state). The pod's own answer for one rule is `knowhow.reachesNow`'s
 * `blockedBy: "skill-off"`; a list reads the rows it already holds.
 */
export function ruleSkillIsOff(
  row: Pick<RuleRow, "factSkillId">,
  approvedById: ReadonlyMap<string, boolean>
): boolean {
  return (
    row.factSkillId !== null && approvedById.get(row.factSkillId) === false
  );
}

/** Each skill's on/off by id, for `ruleSkillIsOff`. */
export function approvedByIdOf(
  skills: ReadonlyArray<{ id: string; approved: boolean }>
): Map<string, boolean> {
  return new Map(skills.map((s) => [s.id, s.approved] as const));
}
