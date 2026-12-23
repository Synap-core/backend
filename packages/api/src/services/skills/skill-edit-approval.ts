/**
 * Which edits of an APPROVED skill or rule need a person's approval: the one
 * condition, asked by every door that rewrites a `skills` row (`skills.update`,
 * `skills.renewRule`, `updateRuleGoverned`, the capability applier).
 *
 * THE RULE (founder, 22 Dec 2026): when an AGENT's edit needs approval, the
 * edit stays in its proposal, under an auto rule too (`agentEditHold`), and the
 * approved version keeps serving until a person approves. Asked BEFORE the
 * gate, so the row is never written first and reviewed after.
 */
import { readRuleStrength } from "@synap-core/types/skill-rule";
import {
  allowedHostsChanged,
  boxDeclarationChanged,
  proposeOnlyLoosened,
  readOnlyWidened,
  skillExecFieldsChanged,
} from "../capabilities/skill-exec-fields.js";
import { canonicalJson } from "../capabilities/capability-drift.js";
import { readExpiresAt } from "../rules/expiry.js";

type Bag = Record<string, unknown>;

/** What the caller of a proposed edit reads: the row was not touched. */
export const APPROVED_VERSION_IN_USE_NOTE =
  "This edit is proposed, not live: the approved version stays in use until a person approves it.";

export const SKILL_EDIT_APPROVAL_AUTHORITY_MESSAGE =
  "Only a pod admin (the space's owner for a space skill) can approve a change to what this skill runs. Nothing was changed: the approved version stays in use.";

/**
 * Marks a caller context as the replay of an edit a PERSON approved as filed
 * (`skill/update`, a composite's `update_skill`): the approval IS the approval
 * of the new version. A Symbol: no HTTP body, header or JSON can carry it.
 */
export const PERSON_APPROVED_SKILL_EDIT: unique symbol = Symbol(
  "skills.personApprovedEdit"
);

export function isPersonApprovedSkillEdit(ctx: unknown): boolean {
  return (
    typeof ctx === "object" &&
    ctx !== null &&
    (ctx as Record<symbol, unknown>)[PERSON_APPROVED_SKILL_EDIT] === true
  );
}

/** The stored row, as far as the condition reads it. */
export interface SkillBeforeEdit {
  userId: string | null;
  scope: string | null;
  workspaceId: string | null;
  category: string | null;
  agentTypes: string[] | null;
  name: string;
  description: string | null;
  metadata: unknown;
}

export interface SkillEditToJudge {
  /** The columns as the UPDATE would write them (absent = left alone). */
  columns: Bag;
  /** The metadata patch, shallow-merged onto the live bag. */
  metadata?: Bag;
  /** The declared tools gain one the skill does not require yet. */
  requiredToolsWidened?: boolean;
}

/**
 * Does this edit need a person's approval again? `byAgent` adds what only an
 * agent is asked about: a rewritten body, and a wider reach.
 */
export async function skillEditNeedsApproval(input: {
  edit: SkillEditToJudge;
  existing: SkillBeforeEdit;
  userId: string;
  byAgent: boolean;
}): Promise<boolean> {
  const { edit, existing, userId, byAgent } = input;
  const { columns, metadata: patch } = edit;
  const bag = existing.metadata as Bag | null;
  return (
    skillExecFieldsChanged(columns, existing as unknown as Bag) ||
    // `body` is not executable, so it isn't in RE_APPROVAL_FIELDS, but an
    // `instruction` skill's body is injected verbatim into an agent's system
    // prompt. PRESENCE-based on purpose: an agent that submits a body is asked
    // about it even when the text is unchanged. The same holds for a PERSON
    // who is not the skill's author (F6): only the author's own edit keeps the
    // approval it had.
    (columns.body !== undefined && (byAgent || existing.userId !== userId)) ||
    // What an approved skill may do is also declared in `metadata`, a bag that
    // is merged, not spread, so the column check above cannot see it: its
    // egress list, `readOnly` (the gate auto-runs it), `proposeOnly`, its box.
    allowedHostsChanged(patch, bag) ||
    readOnlyWidened(patch, bag) ||
    proposeOnlyLoosened(patch, bag) ||
    boxDeclarationChanged(patch, bag) ||
    // A tool ADDED to `requires` is reach the person never approved.
    edit.requiredToolsWidened === true ||
    (byAgent && (await reachWidened(columns, patch, existing)))
  );
}

/**
 * What an agent's edit is asked about besides what the skill says or runs: who
 * reads it, and how hard it is pushed.
 */
async function reachWidened(
  columns: Bag,
  patch: Bag | undefined,
  existing: SkillBeforeEdit
): Promise<boolean> {
  const bag = existing.metadata as Bag | null;
  return (
    everyTurnWidened(patch, bag) ||
    scopeWidened(columns, existing) ||
    agentTypesWidened(
      columns.agentTypes as string[] | null | undefined,
      existing.agentTypes
    ) ||
    (await standingRuleWidened(
      { category: columns.category as string | undefined, metadata: patch },
      { category: existing.category, metadata: bag }
    )) ||
    (await everyTurnLabelChanged(columns, existing))
  );
}

/** Does this metadata patch turn "every turn" on where it was off? */
function everyTurnWidened(patch: Bag | undefined, existing: Bag | null) {
  return patch?.autoLoad === true && existing?.autoLoad !== true;
}

/** `user` < `workspace` < `pod`; no scope reads as the column default, pod. */
const SCOPE_REACH: Record<string, number> = { user: 0, workspace: 1, pod: 2 };
const scopeReach = (scope: unknown) => SCOPE_REACH[String(scope ?? "pod")] ?? 2;

/** Is the skill read by more people's agents, or by another space's? */
function scopeWidened(columns: Bag, existing: SkillBeforeEdit): boolean {
  const before = scopeReach(existing.scope);
  const after = scopeReach(columns.scope ?? existing.scope);
  if (after > before) return true;
  return (
    after === SCOPE_REACH.workspace &&
    columns.workspaceId !== undefined &&
    columns.workspaceId !== existing.workspaceId
  );
}

/**
 * The name and description of a skill whose words are in EVERY turn (a
 * standing rule, or `autoLoad`) are printed there beside its body
 * (`renderRule` / `renderBody`, `services/knowhow/turn-tiers.ts`). Everywhere
 * else they are a one-line catalog entry, so a harmless rewording of an
 * ordinary skill is not asked about.
 */
async function everyTurnLabelChanged(
  columns: Bag,
  existing: SkillBeforeEdit
): Promise<boolean> {
  const changed = (["name", "description"] as const).some(
    (k) =>
      columns[k] !== undefined && (columns[k] ?? "") !== (existing[k] ?? "")
  );
  if (!changed) return false;
  const bag = existing.metadata as Bag | null;
  return bag?.autoLoad === true || (await isStanding(existing.category, bag));
}

async function isStanding(category: string | null, metadata: Bag | null) {
  const { isStandingRuleRow } = await import("../knowhow/turn-tiers.js");
  return isStandingRuleRow({ category, metadata });
}

/** The parts of a skill row that decide whether it is a standing rule. */
type RuleReach = { category: string | null; metadata: Bag | null };

/**
 * Does this patch put more of the skill in front of every agent as a STANDING
 * RULE (`category: "rule"`, or a `metadata.rule` block that is not a draft)?
 *   - a skill that was not a standing rule becomes one;
 *   - a standing rule's block changes: its `intent` is the text every turn
 *     carries, so new content is judged like a new body;
 *   - its strength (guidance or must) changes;
 *   - a rule's review date is removed or moved later.
 * Leaving the rule state, returning to draft and an earlier review date narrow
 * it. Compared by VALUE on the row the update stores, so a form that sends the
 * same category or block again changes nothing.
 */
async function standingRuleWidened(
  patch: { category?: string; metadata: Bag | undefined },
  existing: RuleReach
): Promise<boolean> {
  if (
    patch.category === undefined &&
    !(
      patch.metadata &&
      ("rule" in patch.metadata || "strength" in patch.metadata)
    )
  )
    return false;
  const next: RuleReach = {
    category: patch.category ?? existing.category,
    metadata: { ...existing.metadata, ...patch.metadata },
  };
  const before = ruleBlockParts(existing.metadata);
  const after = ruleBlockParts(next.metadata);
  if (
    before.expiresAt !== undefined &&
    (after.expiresAt === undefined || after.expiresAt > before.expiresAt)
  )
    return true;
  if (!(await isStanding(next.category, next.metadata))) return false;
  return (
    !(await isStanding(existing.category, existing.metadata)) ||
    before.content !== after.content ||
    readRuleStrength(existing.metadata) !== readRuleStrength(next.metadata)
  );
}

/** A `metadata.rule` block as its review date and everything else. */
function ruleBlockParts(metadata: Bag | null): {
  expiresAt: string | undefined;
  content: string;
} {
  const block = metadata?.rule;
  if (!block || typeof block !== "object")
    return { expiresAt: undefined, content: canonicalJson(block ?? null) };
  const { expiresAt, ...content } = block as Bag;
  return {
    expiresAt: readExpiresAt(expiresAt),
    content: canonicalJson(content),
  };
}

/**
 * Does this patch give the skill to an agent type it did not reach? Null or an
 * empty list reaches every agent; dropping a type only narrows it.
 */
function agentTypesWidened(
  patch: readonly string[] | null | undefined,
  existing: readonly string[] | null
): boolean {
  if (patch === undefined || !existing?.length) return false;
  return !patch?.length || patch.some((type) => !existing.includes(type));
}

/**
 * The gate options that hold an agent's edit in its proposal, or `{}`: spread
 * into `checkPermissionOrPropose`. Only an APPROVED skill has an approved
 * version to keep serving.
 */
export function agentEditHold(input: {
  needsApproval: boolean;
  byAgent: boolean;
  approved: boolean;
}): { forcePropose?: true; forcedForMemberReason?: string } {
  return input.needsApproval && input.byAgent && input.approved
    ? { forcePropose: true, forcedForMemberReason: "APPROVED_SKILL_EDIT" }
    : {};
}
