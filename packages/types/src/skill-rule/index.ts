/**
 * Is this skill a RULE? (founder, 19 Nov 2026, document b387ca45 §9). A rule
 * is a guideline, always / never, PUSHED into every piece of work in its
 * scope; a skill is know-how an agent PULLS when its task needs it. Both are
 * `skills` rows, so this one predicate decides what a row is called: Rule,
 * never Tool. Every surface that lists or names skills reads it (pod admin's
 * Tools list, its Rules page, a skill's own page, and the pod's proposal
 * titles), so a rule cannot be a "Tool" on one of them and a "Rule" on
 * another.
 *
 * Moved here from pod admin (`apps/pod-admin/lib/rule-skill.ts`, 27 Nov 2026):
 * a rule edit was filed as "Update Tool" (proposal 0a641510) because the pod's
 * proposal titles could not reach a predicate that lived only in pod admin.
 *
 * A skill is a rule when it carries ANY of:
 *   - `category: "rule"` — the store's mark (`services/rules`);
 *   - `metadata.rule` — a rule-loop rule or a reaction rule (its intent,
 *     scope and lineage);
 *   - a slug in the `rules/` namespace — the rules agents are held to
 *     (`rules/ui-rules`, rendered into `.claude/rules/`). These were written
 *     as plain instruction skills with no category, which is how
 *     `rules/ui-rules` came to be listed as a Tool.
 *
 * Pure and structural: any row with these optional fields fits.
 */

/** The slug namespace of the rules agents are held to. */
export const RULES_SLUG_PREFIX = "rules/";

/** The `skills.category` of a rule (decision D1: one store, `skills`). */
export const RULE_CATEGORY = "rule" as const;

export interface RuleSkillLike {
  category?: string | null;
  metadata?: unknown;
  slug?: string | null;
  /** `instruction` · `code` · `declarative` · `builtin`; absent = unknown. */
  kind?: string | null;
}

export function isRuleSkill(skill: RuleSkillLike): boolean {
  if (skill.category === RULE_CATEGORY) return true;
  const m = skill.metadata;
  if (
    typeof m === "object" &&
    m !== null &&
    (m as Record<string, unknown>).rule != null
  )
    return true;
  return (skill.slug ?? "").trim().startsWith(RULES_SLUG_PREFIX);
}

/** The object kinds a `skills` row is named as (registry kinds). */
export type SkillObjectKind = "rule" | "instruction_skill" | "skill";

/**
 * The object kind a skill row is named as, for the noun door
 * (`resolveObjectNoun`): `"rule"` ("Rule") for a rule; `"instruction_skill"`
 * ("Skill", Know-how's, founder 10–11 Dec 2026) for any other row of kind
 * `instruction`; else `"skill"` ("Tool", founder D2): code, declarative and
 * builtin skills run, and a row whose kind is not known keeps the umbrella
 * word rather than claim it is know-how.
 */
export function skillObjectKind(skill: RuleSkillLike): SkillObjectKind {
  if (isRuleSkill(skill)) return "rule";
  return skill.kind === "instruction" ? "instruction_skill" : "skill";
}

/**
 * The name a sentence quotes a skill by. A rule kept under `rules/<ref>` is
 * called by its ref (`work-units`), the name agents load it by and the one
 * its rendered file carries; its stored `name` is often a machine token
 * (`rules_work_units`) that the title door drops, which left the founder
 * reading a bare "Update Tool". Any other skill: its name.
 */
export function skillTitleName(
  skill: RuleSkillLike & { name?: string | null }
): string | undefined {
  const slug = (skill.slug ?? "").trim();
  if (slug.startsWith(RULES_SLUG_PREFIX)) {
    const ref = slug.slice(RULES_SLUG_PREFIX.length).trim();
    if (ref) return ref;
  }
  const name = (skill.name ?? "").trim();
  return name || undefined;
}

// ─── A rule's STRENGTH (founder, 11 Dec 2026: Know-how, Rules) ───────────────
// How hard a rule is meant: `guidance` (the agent reads it and weighs it) or
// `must` (a hard line for the agent). It is WORDS, never enforcement: a Must
// changes how the rule is shown and what the agent is told, and nothing the
// pod enforces. To have the pod hold the act itself, a person turns the rule
// into an exception (a `governance_rules` row, `governanceRules.create`).
//
// STORED at `skills.metadata.strength`, BESIDE the rule-loop blob
// (`metadata.rule`), never inside it: a PROSE rule has no blob (and adding one
// would turn it into a broken loop rule), and both forms take a strength.
// Stored only as `"must"`; `guidance` is the ABSENCE of the key, the same
// convention as `metadata.rule.draft`, so every rule written before strength
// existed reads as guidance with no backfill.

/** Every strength a rule may carry; the first is the default. */
export const RULE_STRENGTHS = ["guidance", "must"] as const;
export type RuleStrength = (typeof RULE_STRENGTHS)[number];

/** The `skills.metadata` key the strength is stored under. */
export const RULE_STRENGTH_KEY = "strength" as const;

/** True when `v` is a known strength. */
export function isRuleStrength(v: unknown): v is RuleStrength {
  return (
    typeof v === "string" && (RULE_STRENGTHS as readonly string[]).includes(v)
  );
}

/**
 * THE read of a rule's strength off its `skills.metadata` bag. Stored JSONB is
 * data: only a literal `"must"` is a Must; anything else (absent, `"MUST"`,
 * `true`) reads as guidance, so a malformed value can never harden a rule.
 */
export function readRuleStrength(metadata: unknown): RuleStrength {
  if (typeof metadata !== "object" || metadata === null) return "guidance";
  return (metadata as Record<string, unknown>)[RULE_STRENGTH_KEY] === "must"
    ? "must"
    : "guidance";
}

/**
 * The `skills.metadata` bag with `strength` set: `must` writes the key,
 * `guidance` REMOVES it (never a stored `"guidance"`, so guidance stays ONE
 * state whether a rule predates strength or was softened). Every other key is
 * carried through untouched. Pure.
 */
export function withRuleStrength(
  metadata: unknown,
  strength: RuleStrength
): Record<string, unknown> {
  const bag =
    typeof metadata === "object" &&
    metadata !== null &&
    !Array.isArray(metadata)
      ? { ...(metadata as Record<string, unknown>) }
      : {};
  if (strength === "must") bag[RULE_STRENGTH_KEY] = "must";
  else delete bag[RULE_STRENGTH_KEY];
  return bag;
}
