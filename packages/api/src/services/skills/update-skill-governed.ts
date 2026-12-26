/**
 * Update a skill by id OR slug through the ONE governed skill-update door —
 * `skillsRouter.update` (routers/skills.ts): `checkPermissionOrPropose`, the
 * owner/pod access floor, and the approval rule (`skill-edit-approval.ts`: an
 * AGENT's edit of an approved skill's `body`, or of what it runs or reaches,
 * stays proposed until a person approves it).
 *
 * Shared by the Hub REST `PATCH /agent-skills/:slug` door and the MCP
 * `synap_update_skill` tool. The REST door used to be a bare
 * `db.update(skills).where(slug)` behind a scope check: any `hub-protocol.write`
 * key could rewrite an APPROVED skill's body and it stayed live. Neither door
 * writes the table itself any more.
 *
 * A CODE skill's execution fields (`code`, `parameters`, `timeoutSeconds`,
 * `requiredTools`) ride the same door (ticket 01fc187c), so an edit to what a
 * skill runs is never live until a person approves it.
 *
 * `category` rides it too (decision D1, proposal 8d04d49e): `category: "rule"`
 * makes an instruction skill a rule, pushed into every piece of work in its
 * scope. Same gate as every other field; `skillCategoryChangeProblem` is the
 * one check, shared with `skills.update`.
 */
import { and, db, drizzleSql, eq, skills } from "@synap/database";
import { escapeLike } from "../../utils/term-match.js";
import { skillKindAfterUpdate, skillsRouter } from "../../routers/skills.js";
import {
  RULE_CATEGORY,
  ruleOverTierWarning,
  skillCategoryChangeProblem,
} from "../rules/index.js";
import { agentTypesWarning } from "../knowhow/agent-type-names.js";
import { resolveRequiredToolNames } from "./required-tool-names.js";
import { visibleSkillsWhere } from "./visibility.js";

export interface SkillUpdatePatch {
  name?: string;
  description?: string;
  body?: string;
  /** The new executable, whole (empty clears it: the skill becomes doc-only). */
  code?: string;
  parameters?: Record<string, unknown>;
  timeoutSeconds?: number;
  /** Tool NAMES, resolved under the skill's own workspace lens. The set
   *  REPLACES the declared one. */
  requiredTools?: string[];
  /** `"rule"` = a guideline pushed into every piece of work in its scope
   *  (instruction skills only); any other value is a free-form tag. */
  category?: string;
  /** The agent types the skill reaches; null = every agent. */
  agentTypes?: string[] | null;
  /** WHY this edit — shown to the reviewer when an agent's edit is proposed. */
  reasoning?: string;
}

export type UpdateSkillGovernedResult =
  /** `didYouMean`: full slugs ending in the slug that was sent (a stem). */
  | { status: "not_found"; didYouMean?: string[] }
  /** Refused before the gate, in words the caller can act on. */
  | { status: "invalid"; message: string }
  | { status: "updated"; skillId: string; warnings?: string[] }
  | {
      status: "proposed";
      skillId: string;
      proposalId: string;
      /** Present when an approved version stays in use meanwhile. */
      note?: string;
      warnings?: string[];
    };

export async function updateSkillGoverned(input: {
  /** A tRPC caller context for the acting person (e.g. createHubProtocolCallerContext). */
  callerCtx: unknown;
  userId: string;
  /** The acting agent, when an agent key made the call. Forwarded so the
   *  governed door applies the agent approval rule. */
  agentUserId?: string | null;
  /** `id` wins when both are given. */
  ref: { id?: string; slug?: string };
  patch: SkillUpdatePatch;
}): Promise<UpdateSkillGovernedResult> {
  const { id, slug } = input.ref;
  if (!id && !slug) return { status: "not_found" };

  // Owner-facing edit door: an expired rule must stay editable (renewable), so
  // expiry is waived here — this lookup feeds a write, never a prompt.
  const [row] = await db
    .select({
      id: skills.id,
      kind: skills.kind,
      workspaceId: skills.workspaceId,
      category: skills.category,
      metadata: skills.metadata,
      name: skills.name,
      body: skills.body,
    })
    .from(skills)
    .where(
      and(
        id ? eq(skills.id, id) : eq(skills.slug, slug!),
        visibleSkillsWhere(input.userId, undefined, {
          allSpaces: true,
          includeExpired: true,
        })
      )
    )
    .limit(1);
  if (!row) {
    // `load_skill` resolves a stem; this door is exact. Name the full slug(s)
    // so the caller retries with it; never write to a suffix match.
    if (id || !slug) return { status: "not_found" };
    const near = await db
      .select({ slug: skills.slug })
      .from(skills)
      .where(
        and(
          drizzleSql`${skills.slug} LIKE ${`%/${escapeLike(slug)}`} ESCAPE '\\'`,
          visibleSkillsWhere(input.userId, undefined, {
            allSpaces: true,
            includeExpired: true,
          })
        )
      )
      .limit(3);
    const slugs = near.flatMap((n) => (n.slug ? [n.slug] : []));
    return slugs.length > 0
      ? { status: "not_found", didYouMean: slugs }
      : { status: "not_found" };
  }

  const { requiredTools, ...patch } = input.patch;
  // A prose skill is not turned into a runnable one by an edit: the router
  // keeps its kind (`skillKindAfterUpdate`), so the code would sit under an
  // `instruction` label that every review reads as prose.
  if (patch.code?.trim() && row.kind === "instruction") {
    return {
      status: "invalid",
      message:
        "This skill is documentation only (an instruction skill): it carries no code. Create a code skill with synap_create_skill instead.",
    };
  }
  const categoryProblem = skillCategoryChangeProblem({
    nextCategory: patch.category,
    currentCategory: row.category,
    metadata: row.metadata,
    kind: skillKindAfterUpdate(patch, row.kind),
    currentKind: row.kind,
  });
  if (categoryProblem) return { status: "invalid", message: categoryProblem };
  let requiredToolIds: string[] | undefined;
  if (requiredTools !== undefined) {
    const resolved = await resolveRequiredToolNames({
      userId: input.userId,
      names: requiredTools,
      workspaceId: row.workspaceId,
    });
    if ("error" in resolved) {
      return { status: "invalid", message: resolved.error };
    }
    requiredToolIds = resolved.ids;
  }

  const caller = skillsRouter.createCaller(input.callerCtx as never);
  const result = await caller.update({
    id: row.id,
    ...patch,
    ...(requiredToolIds !== undefined ? { requiredToolIds } : {}),
    ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
  });
  // A rule's words go into every piece of work in its scope, inside a fixed
  // tier: say so when they cannot fit. A warning, never a refusal.
  const resultingCategory = patch.category ?? row.category;
  const overTier =
    resultingCategory === RULE_CATEGORY
      ? ruleOverTierWarning(patch.name ?? row.name, patch.body ?? row.body)
      : null;
  const said = [overTier, await agentTypesWarning(patch.agentTypes)].filter(
    (w): w is string => w !== null
  );
  const warnings = said.length ? { warnings: said } : {};
  if (result.status === "proposed") {
    return {
      status: "proposed",
      skillId: row.id,
      proposalId: result.proposalId,
      ...(result.note ? { note: result.note } : {}),
      ...warnings,
    };
  }
  return { status: "updated", skillId: row.id, ...warnings };
}
