/**
 * The Rules page's rules (founder, 19 Nov 2026, document b387ca45 §9), pure:
 * which skills are rules (`isRuleSkill`, the one predicate Tools and
 * Know-how › Skills read too), where each one is pushed (its scope, the
 * Where derivation of `knowhow-model.ts`), and how the one filter row narrows
 * them. A rule is a guideline pushed into every piece of work in its scope;
 * its "when" is that scope, never an event. A rule that came with an
 * automation (the rule loop) shows the automation as a second, linked object.
 *
 * Marks name the exception only (founder, 10 Dec 2026): Off (not approved),
 * Draft (it cannot fire), a review date. A rule with none of them draws none.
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
} from "../../_lib/knowhow-model";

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
  reviewBy: string | null;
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

/**
 * A rule's one mark, the exception it is: Off, then Draft, then Must.
 * None for a guidance rule in effect (the default is never drawn).
 */
export type RuleMark = "off" | "draft" | "must";

export function ruleMarkOf(
  row: Pick<RuleRow, "approved" | "draft" | "strength">
): RuleMark | null {
  if (!row.approved) return "off";
  if (row.draft) return "draft";
  return row.strength === "must" ? "must" : null;
}
