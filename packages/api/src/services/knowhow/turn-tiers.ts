/**
 * WHERE each skill row lands in an agent turn's prompt — the MIRROR of the
 * intelligence service's instruction-skill block
 * (synap-intelligence-service `apps/intelligence-hub/src/tools/
 * dynamic-skill-loader.ts`, `loadInstructionSkillsContent`, and the
 * personality loader `agents/base/stored-personality.ts`
 * `loadPersonalitySkills` → `resolveApprovedSkill`).
 *
 * ── WHY A MIRROR AND NOT AN IMPORT ─────────────────────────────────────────
 * The IS is another repo and pins a PUBLISHED `@synap-core/types`, so neither
 * side can import the other's code (the same reason `SPACE_ALWAYS_SKILL_
 * BUDGET_TOKENS` and `STANDING_RULES_TIER_TOKENS` are mirrored). This file is
 * the ONE backend copy of that derivation; `turn-tiers.is-mirror.tripwire.
 * test.ts` reads the IS source (when the sibling checkout is present) and
 * fails when a rule here stops matching a rule there. Everything ELSE the
 * reach read needs — which rows the turn gets, which skills the space
 * declares `always`, which personality the turn wears — is not mirrored: the
 * read CALLS the doors the IS calls (`./agent-reach.ts`).
 *
 * Pure: rows in, placements out.
 *
 * ── WHAT IS NOT MIRRORED (measured, said here so nobody assumes it) ────────
 *   - The IS reads each budget from an env override (`SKILLS_BLOCK_*_TOKENS`);
 *     this uses the defaults. A pod whose IS overrides them sees other cut-offs.
 *   - Catalog lines over the catalog budget are left UNLISTED by the IS. Both
 *     listed and unlisted lines load on demand (`load_skill`, `suggest_skill`),
 *     so both read "when it fits" in `placed`; `sections` says which is listed.
 *   - A personality skill's body is capped at 24 000 characters by the IS
 *     (`MAX_INSTRUCTION_SKILL_CHARS`); it still reaches, truncated.
 *   - The system-skill loader's own always-on budget and its bundled
 *     role scoping: an `alwaysOn` system row reads "always" here.
 */

import {
  SPACE_ALWAYS_SKILL_BUDGET_TOKENS,
  estimateSkillTokens,
  spaceSkillSlugCandidates,
} from "@synap-core/types/space-brief";
import { STANDING_RULES_TIER_TOKENS } from "../rules/index.js";

/**
 * The IS's `DEFAULT_SKILL_BLOCK_TOKENS`, by tier. RULES and SPACE_ALWAYS_EACH
 * are the two numbers the backend already owns (and the IS pins); the others
 * are mirrored literals, pinned by the tripwire.
 */
export const TURN_SKILL_BLOCK_TOKENS = {
  TOTAL: 6_000,
  RULES: STANDING_RULES_TIER_TOKENS,
  SPACE_ALWAYS: 3_000,
  SPACE_ALWAYS_EACH: SPACE_ALWAYS_SKILL_BUDGET_TOKENS,
  CATALOG_FLOOR: 1_000,
} as const;

/** The slice of a skill row the IS reads (the hub `skills.getSkills` row). */
export interface TurnSkillRow {
  id: string;
  slug?: string | null;
  name: string;
  description?: string | null;
  body?: string | null;
  code?: string | null;
  kind?: string | null;
  category?: string | null;
  metadata?: Record<string, unknown> | null;
  agentTypes?: string[] | null;
  /** A seeded `system/*` row's core-reflex flag (the system-skill loader). */
  alwaysOn?: boolean | null;
  /** ISO string or Date (the IS receives the JSON string). */
  createdAt: string | Date;
}

/**
 * Where a row lands:
 *   - `rule`    — STANDING RULES, its words in every turn (or skipped);
 *   - `space`   — THIS SPACE'S SKILLS, its body in every turn here;
 *   - `core`    — core DNA (`metadata.autoLoad`), its body in every turn;
 *   - `catalog` — a line in AVAILABLE SKILLS (or the system catalog), its
 *                 body loaded when the work calls for it;
 *   - `system`  — a seeded `system/*` skill, delivered by the IS's system-skill
 *                 loader (`skills/skill-loader.ts`): its body in every turn
 *                 when the row is `alwaysOn`, else a system-catalog line;
 *   - `personality` — loaded in full because the turn's personality names it.
 */
export type TurnTier =
  "rule" | "space" | "core" | "catalog" | "system" | "personality";

export interface TurnPlacement {
  tier: TurnTier;
  /** Its words or body are in the prompt (`always`), or loaded on demand. */
  how: "always" | "when-it-fits";
  /**
   * A standing rule whose words are NOT in the prompt (the IS names it as
   * skipped): `too-long` = over the whole rules tier on its own; `no-room` =
   * it fits alone, but the newer rules already spent the tier.
   */
  skipped?: "too-long" | "no-room";
  /** An `always` body over its budget: the IS demotes it to the catalog. */
  demoted?: true;
}

export interface TurnTiers {
  /** Every row the agent's type admits, by id. */
  placed: Map<string, TurnPlacement>;
  /**
   * The STANDING RULES section, the exact text the IS puts in the prompt:
   * its header, then each kept rule's line, newest first ("" when no rule is
   * kept). The standing read (`./standing-for-agent.ts`) serves THESE bytes
   * to an agent the pod does not run, so a second rendering never exists.
   */
  standingText: string;
  /**
   * The rest of the block, the exact text the IS writes under the rules, one
   * string per section ("" when it is absent): the instruction pack
   * (`./instruction-pack.ts`) serves these. The IS puts one blank line between
   * two sections.
   */
  sections: { space: string; core: string; index: string; leftOut: string };
  /**
   * With `generated: "apart"`: the text of the skills the pod writes at read
   * time ("How we work here"), which moves about once a minute.
   */
  movingText: string;
  /** Instruction rows scoped by `agentTypes` to other agent types. */
  otherAgentTypes: Set<string>;
  /** Rows the turn's personality names, and which personality slug. */
  personality: Map<string, string>;
  /** The share of the standing-rules tier the turn's rules fill, 0 to 1. */
  rulesRoomUsed: number;
}

/** IS `isInstruction`: the `kind` column, else the legacy `metadata.skillType`. */
export function isInstructionRow(row: TurnSkillRow): boolean {
  if (row.kind) return row.kind === "instruction";
  return row.metadata?.skillType === "instruction";
}

/** IS `isForAgent`: null or empty `agentTypes` = every agent. */
export function isForAgentType(
  row: TurnSkillRow,
  agentType: string | undefined
): boolean {
  const types = row.agentTypes;
  if (!Array.isArray(types) || types.length === 0) return true;
  return agentType !== undefined && types.includes(agentType);
}

/**
 * What a row's `agentTypes` may name besides an agent type: the READER "an
 * agent that writes code", whatever program it is. No agent the pod runs has
 * this type, so the IS (which only knows types) leaves such a row out of every
 * turn with no change of its own.
 */
export const CODING_AGENT_READER = "coding-agent";

/** IS `isRule`: `category: "rule"` or a `metadata.rule` blob. */
export function isRuleRow(
  row: Pick<TurnSkillRow, "category" | "metadata">
): boolean {
  return row.category === "rule" || row.metadata?.rule != null;
}

/** IS `isStandingRule`: a rule that is not a draft. */
export function isStandingRuleRow(
  row: Pick<TurnSkillRow, "category" | "metadata">
): boolean {
  const meta = row.metadata?.rule as { draft?: unknown } | undefined;
  return isRuleRow(row) && meta?.draft !== true;
}

/**
 * IS `isReaction`: the pod's own automation, kept as a rule row so a person can
 * see and pause it (`metadata.rule.reaction`). The reactor runs it; no agent
 * acts on it, so it is in no turn: not a standing rule, not a catalog line.
 */
const isReactionRow = (row: TurnSkillRow): boolean =>
  (row.metadata?.rule as { reaction?: unknown } | undefined)?.reaction != null;

const isAutoLoad = (row: TurnSkillRow): boolean =>
  row.metadata?.autoLoad === true;

/** IS `isGenerated`: written at read time, stored nowhere. */
const isGeneratedRow = (row: TurnSkillRow): boolean =>
  row.metadata?.generated === true;

const skillRef = (row: TurnSkillRow): string => row.slug || row.id;

const isSystemRow = (row: TurnSkillRow): boolean =>
  (row.slug ?? "").startsWith("system/");

const iso = (v: string | Date): string =>
  v instanceof Date ? v.toISOString() : String(v);

/** IS `renderBody`. */
function renderBody(row: TurnSkillRow): string {
  return `## ${row.name}\n${row.description ? `*${row.description}*\n\n` : ""}${row.body || row.code}`;
}

/**
 * The IS's STANDING RULES header (`loadInstructionSkillsContent`), pinned to
 * the IS source by `turn-tiers.is-mirror.tripwire.test.ts`.
 */
const STANDING_RULES_HEADER =
  "## STANDING RULES — the user's own rules, always in effect\n" +
  "Follow these on every turn unless the user says otherwise.\n\n";

/** IS `renderRule`. */
function renderRule(row: TurnSkillRow): string {
  const meta = row.metadata?.rule as { intent?: unknown } | undefined;
  const intent = (
    typeof meta?.intent === "string" ? meta.intent : row.body || ""
  ).trim();
  const stem = row.name.replace(/…$/, "").trim();
  return stem && !intent.startsWith(stem)
    ? `- **${row.name}** — ${intent}`
    : `- ${intent}`;
}

/** IS `renderCatalogLine`. */
function renderCatalogLine(row: TurnSkillRow): string {
  return `- \`${skillRef(row)}\` — **${row.name}**: ${row.description || "(no description)"}`;
}

/** IS `nameList`: the first few moved items, then a count. */
function nameList(rows: readonly TurnSkillRow[], max = 10): string {
  const shown = rows.slice(0, max).map((r) => `${r.name} (\`${skillRef(r)}\`)`);
  const more = rows.length - shown.length;
  return more > 0 ? `${shown.join(", ")}, +${more} more` : shown.join(", ");
}

/** The most characters one skill a personality loads may take (IS cap). */
const LOADED_SKILL_MAX_CHARS = 24_000;

/**
 * IS `loadForcedSkillContent`, over the skills a personality names, in its
 * order: each whole under its heading, cut at the cap ("" when none resolves).
 */
export function personalitySkillsText(
  rows: readonly TurnSkillRow[],
  refs: readonly string[]
): string {
  return [...new Set(refs)]
    .slice(0, PERSONALITY_MAX_SKILLS)
    .map((ref) => matchPersonalitySkill(rows, ref))
    .filter((r): r is TurnSkillRow => r !== null)
    .map((r) => {
      const text = `## LOADED SKILL: ${r.name}\n${r.description ? `*${r.description}*\n\n` : ""}${r.body || r.code}`;
      // The IS measures the text with the blank line it puts before it.
      const cap = LOADED_SKILL_MAX_CHARS - 2;
      return text.length > cap
        ? `${text.slice(0, cap)}\n\n[...skill content truncated to fit context window...]`
        : text;
    })
    .join("\n\n");
}

/** IS `ruleCreatedAt`. */
function ruleCreatedAt(row: TurnSkillRow): string {
  const meta = row.metadata?.rule as { createdAt?: unknown } | undefined;
  return typeof meta?.createdAt === "string"
    ? meta.createdAt
    : iso(row.createdAt);
}

/** IS `admitSmallestFirst`. */
function admitSmallestFirst(
  candidates: TurnSkillRow[],
  budget: number,
  perItemCap = Number.POSITIVE_INFINITY
): { admitted: TurnSkillRow[]; demoted: TurnSkillRow[]; spent: number } {
  const sized = candidates.map((s, i) => ({
    s,
    i,
    tokens: estimateSkillTokens(renderBody(s)),
  }));
  const bySize = [...sized].sort(
    (a, b) => a.tokens - b.tokens || skillRef(a.s).localeCompare(skillRef(b.s))
  );
  const keep = new Set<number>();
  let spent = 0;
  for (const c of bySize) {
    if (c.tokens > perItemCap || spent + c.tokens > budget) continue;
    keep.add(c.i);
    spent += c.tokens;
  }
  return {
    admitted: sized.filter((c) => keep.has(c.i)).map((c) => c.s),
    demoted: sized.filter((c) => !keep.has(c.i)).map((c) => c.s),
    spent,
  };
}

/**
 * IS `resolveApprovedSkill`: a personality names a skill by slug, row id or
 * display name, exact first, then case-insensitive. Over EVERY row of the
 * turn's read (instruction or code, any agent type), as the IS does.
 */
export function matchPersonalitySkill(
  rows: readonly TurnSkillRow[],
  ref: string
): TurnSkillRow | null {
  const wanted = ref.trim();
  if (!wanted) return null;
  const lowered = wanted.toLowerCase();
  return (
    rows.find(
      (s) => s.slug === wanted || s.id === wanted || s.name === wanted
    ) ??
    rows.find(
      (s) =>
        s.slug?.toLowerCase() === lowered || s.name.toLowerCase() === lowered
    ) ??
    null
  );
}

/** IS `PERSONALITY_MAX_LIST`: a personality loads at most 20 skills. */
export const PERSONALITY_MAX_SKILLS = 20;

/**
 * Place every row of one turn's skills read, as the IS builds the block.
 *
 * @param rows        the hub `skills.getSkills` result (active, approved).
 * @param agentType   the turn's agent type (`agentTypes` scoping).
 * @param codes       the reader is an agent that connects and writes code: rows
 *   kept for {@link CODING_AGENT_READER} are for it too.
 * @param spaceAlwaysSlugs the space brief's `mode: "always"` refs.
 * @param personality the turn's personality (slug + the skill refs it loads).
 * @param generated   where the skills written at read time go: `inline`, in
 *   the block and its budget; `apart`, out of both ({@link TurnTiers.movingText}),
 *   as the IS does for a turn a person waits on.
 */
export function placeTurnSkills(input: {
  rows: readonly TurnSkillRow[];
  agentType?: string;
  codes?: boolean;
  spaceAlwaysSlugs?: readonly string[];
  personality?: { slug: string; skills: readonly string[] } | null;
  generated?: "inline" | "apart";
}): TurnTiers {
  const placed = new Map<string, TurnPlacement>();
  const otherAgentTypes = new Set<string>();
  const personality = new Map<string, string>();

  const instruction = input.rows.filter(
    (r) => isInstructionRow(r) && !isReactionRow(r)
  );
  const isForReader = (r: TurnSkillRow): boolean =>
    isForAgentType(r, input.agentType) ||
    (input.codes === true && isForAgentType(r, CODING_AGENT_READER));
  for (const r of instruction) if (!isForReader(r)) otherAgentTypes.add(r.id);
  // Before any budget: a row for another reader never takes room from this one.
  const allForAgent = instruction.filter(isForReader);
  const moving =
    input.generated === "apart" ? allForAgent.filter(isGeneratedRow) : [];
  const forAgent = allForAgent.filter((r) => !moving.includes(r));
  // Sent whole, beside the block.
  for (const r of moving) placed.set(r.id, { tier: "core", how: "always" });

  const alwaysSlugs = input.spaceAlwaysSlugs ?? [];
  const isAlwaysForSpace = (r: TurnSkillRow): boolean =>
    alwaysSlugs.some((slug) =>
      spaceSkillSlugCandidates(slug).includes(r.slug ?? "")
    );
  const rules = forAgent.filter(isStandingRuleRow);
  const nonRules = forAgent.filter((r) => !isStandingRuleRow(r));
  const always = nonRules.filter(isAlwaysForSpace);
  const rest = nonRules.filter((r) => !isAlwaysForSpace(r));
  const core = rest.filter(isAutoLoad);
  const onDemand = rest.filter((r) => !isAutoLoad(r));

  const T = TURN_SKILL_BLOCK_TOKENS;

  // 1. STANDING RULES — newest first, whole rules only, a rule over what is
  //    left is skipped ALONE.
  const newestFirst = [...rules].sort((a, b) =>
    ruleCreatedAt(b).localeCompare(ruleCreatedAt(a))
  );
  let rulesSpent = 0;
  const keptRules: string[] = [];
  const skippedRules: TurnSkillRow[] = [];
  for (const r of newestFirst) {
    const line = renderRule(r);
    const t = estimateSkillTokens(line);
    if (rulesSpent + t > T.RULES) {
      placed.set(r.id, {
        tier: "rule",
        how: "when-it-fits",
        skipped: t > T.RULES ? "too-long" : "no-room",
      });
      skippedRules.push(r);
      continue;
    }
    rulesSpent += t;
    keptRules.push(line);
    placed.set(r.id, { tier: "rule", how: "always" });
  }
  const standingText =
    keptRules.length > 0 ? STANDING_RULES_HEADER + keptRules.join("\n") : "";

  // 2. The space's own skills.
  const spaceTier = admitSmallestFirst(
    always,
    T.SPACE_ALWAYS,
    T.SPACE_ALWAYS_EACH
  );
  for (const r of spaceTier.admitted)
    placed.set(r.id, { tier: "space", how: "always" });
  for (const r of spaceTier.demoted)
    placed.set(r.id, { tier: "catalog", how: "when-it-fits", demoted: true });

  // 3. Core DNA, in what remains after the catalog floor.
  const coreBudget = Math.max(
    0,
    T.TOTAL - rulesSpent - spaceTier.spent - T.CATALOG_FLOOR
  );
  const coreTier = admitSmallestFirst(core, coreBudget);
  for (const r of coreTier.admitted)
    placed.set(r.id, { tier: "core", how: "always" });
  for (const r of coreTier.demoted)
    placed.set(r.id, { tier: "catalog", how: "when-it-fits", demoted: true });

  // 4. Catalog — on demand. A seeded `system/*` row is left out of this
  //    catalog: the system-skill loader delivers it, its body in every turn
  //    when the row is `alwaysOn`, else as a line of the system catalog.
  for (const r of onDemand) {
    placed.set(
      r.id,
      isSystemRow(r) && r.alwaysOn === true
        ? { tier: "system", how: "always" }
        : { tier: isSystemRow(r) ? "system" : "catalog", how: "when-it-fits" }
    );
  }

  // The words of tiers 2 to 4, and the note that names what moved.
  const demoted = [...spaceTier.demoted, ...coreTier.demoted];
  const indexBudget = Math.max(
    0,
    T.TOTAL - rulesSpent - spaceTier.spent - coreTier.spent
  );
  const indexLines: string[] = [];
  let unlisted = 0;
  let indexSpent = 0;
  for (const r of [...demoted, ...onDemand.filter((r) => !isSystemRow(r))]) {
    const line = renderCatalogLine(r);
    const t = estimateSkillTokens(line);
    if (indexSpent + t > indexBudget) {
      unlisted += 1;
      continue;
    }
    indexLines.push(line);
    indexSpent += t;
  }
  const moved = [
    demoted.length > 0
      ? `${demoted.length} skills load on demand: ${nameList(demoted)}.`
      : "",
    skippedRules.length > 0
      ? `${skippedRules.length} standing rules were SKIPPED: they did not fit the ${T.RULES}-token rules budget, so their words are not in this prompt: ${nameList(skippedRules)}.`
      : "",
    unlisted > 0
      ? `${unlisted} more skills are not listed — find them with \`suggest_skill\`.`
      : "",
  ].filter(Boolean);
  const bodies = (rows: readonly TurnSkillRow[]) =>
    rows.map(renderBody).join("\n\n---\n\n");
  const sections: TurnTiers["sections"] = {
    space:
      spaceTier.admitted.length > 0
        ? "## THIS SPACE'S SKILLS — always in effect here\n" +
          "The space you are working in declares these as always relevant. " +
          "Apply them without being asked.\n\n" +
          bodies(spaceTier.admitted)
        : "",
    core: bodies(coreTier.admitted),
    index:
      indexLines.length > 0
        ? "## AVAILABLE SKILLS\n" +
          "These skills are available but NOT pre-loaded. When a task calls " +
          'for one, call `load_skill("<ref>")` with the ref in backticks first ' +
          "to read its full instructions — then apply them.\n\n" +
          indexLines.join("\n")
        : "",
    leftOut: moved.length > 0 ? `*Skill budget: ${moved.join(" ")}*` : "",
  };

  // 0b''. The personality's skills, loaded in full (ahead of the block).
  if (input.personality) {
    const refs = [...new Set(input.personality.skills)].slice(
      0,
      PERSONALITY_MAX_SKILLS
    );
    for (const ref of refs) {
      const row = matchPersonalitySkill(input.rows, ref);
      if (!row) continue;
      personality.set(row.id, input.personality.slug);
      const before = placed.get(row.id);
      // A row already in the prompt keeps its tier; anything else is loaded
      // whole by the personality.
      if (!before || before.how !== "always")
        placed.set(row.id, { tier: "personality", how: "always" });
    }
  }

  return {
    placed,
    standingText,
    sections,
    movingText: moving.map(renderBody).join("\n\n"),
    otherAgentTypes,
    personality,
    rulesRoomUsed: rulesSpent / T.RULES,
  };
}
