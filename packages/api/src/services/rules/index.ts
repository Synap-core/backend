/**
 * The RULE object — the memory that links a rule's two halves.
 *
 * ── PERSISTENCE DECISION (NS1-A): COMPOSITION, ZERO MIGRATION ───────────────
 * A rule is NOT a new table. It is a `skills` row with `kind: "instruction"`,
 * carrying its rule payload in the free-form `skills.metadata` JSONB, plus
 * `links` edges to its behaviour half.
 *
 * WHY `skills` and not a `rules` table:
 *   - The FACT half of a rule IS an instruction skill by the task's own
 *     framing ("what the agent should KNOW while reasoning"). A rule's `intent`
 *     is exactly that text, so the rule row is the fact row — no duplication,
 *     no join to read the thing the agent has to read.
 *   - `skills.scope` is ALREADY the exact `pod | user | workspace` enum the
 *     rule contract names, alongside `workspaceId` and `userId` ownership.
 *   - `skills` already has a governed create door (`insertSkillGoverned` →
 *     `checkPermissionOrPropose`), an approve executor, visibility rules, and
 *     an `approved` gate. A `rules` table would have to re-earn all of it.
 *   - `skills.metadata` is untyped JSONB with a default — `intent`, `expiresAt`,
 *     the project lens, the fact/behaviour lineage and the divergence snapshot
 *     ride there with no DDL at all.
 *
 * WHY NOT `links` alone: an edge has no identity, so it cannot hold `intent`,
 * an expiry, or a divergence snapshot. Links carry the lineage, not the rule.
 *
 * WHY NOT `capabilities` (the repo's other container): a capability is "the
 * tool" in the Configuration-over-Code triptych, it has no `user` scope, and
 * it is surfaced in the capability catalogue + marketplace — putting rules
 * there pollutes shipped UI with objects that are not capabilities.
 *
 * LINK VOCABULARY: only EXISTING `LinkEndpointType` / `LinkType` members are
 * used (`skill`, `automation`; `activates`, `documents`), so no union widens
 * and the two lock-step tripwires
 * (`links-endpoint-type-ssot`, `linktype-unions-in-lockstep`) stay green
 * without touching `@synap/playbooks`.
 *
 *   skill(rule)  --activates-->  automation(behaviour)
 *   skill(fact)  --documents-->  skill(rule)      (only when factRef given)
 */

import { createHash } from "node:crypto";
import { db, automations, links, and, eq, inArray } from "@synap/database";
import {
  commitLinkWrite,
  createLinks,
  releaseLinks,
} from "../links/links-service.js";
import type { RuleShape } from "../knowledge/classify-intent.js";
import { normalizeExpiresAt, readExpiresAt } from "./expiry.js";
import {
  RULE_CATEGORY,
  readRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";

/** Marker written into `skills.metadata` — what makes a skill row a RULE. */
export const RULE_METADATA_KEY = "rule" as const;
/**
 * `skills.category` value used so a rule is filterable without a JSONB scan.
 * Declared once, beside the rule predicate (`@synap-core/types/skill-rule`).
 */
export { RULE_CATEGORY };

export interface RuleBehaviourRecord {
  /**
   * The KEY the snapshot below is stored under — NOT the membership store.
   * A rule's automations are resolved from the `skill --activates-->
   * automation` edge (`./lineage.ts`); reading this array as "the rule's
   * automations" is the divergence that made the edge decorative.
   */
  automationId: string;
  /**
   * DIVERGENCE SNAPSHOT: hash of the automation's `flowDefinition` AS THE RULE
   * PRODUCED IT. The rule is the SOURCE; the automation is DERIVED. Editing the
   * produced automation directly must not silently rewrite the rule — so we
   * store what the rule asked for and let a reader COMPARE. Detection only.
   */
  flowHash: string;
}

/**
 * What `classifyRuleIntent` concluded about this rule's text, recorded AT
 * CREATION.
 *
 * WHY IT IS STORED: the classifier is a pure function of the intent, so this is
 * reproducible — but it is not free, and more importantly a reader (and a human
 * reviewing an agent-authored rule) must be able to see WHY the rule routed the
 * way it did without re-running a heuristic that may have been retuned since.
 * `cues` is the literal evidence; an unexplained classification is not
 * reviewable.
 *
 * It is DESCRIPTIVE, never authoritative: nothing branches on it, and a rule
 * whose shape says "behaviour" with `behaviours: []` is still a valid rule —
 * see `needsBehaviour` on `CreateRuleGovernedResult`.
 */
export interface RuleRouting {
  /** The lead shape — `IntentRoute.primary`. */
  shape: RuleShape;
  /** 0–1 confidence of the primary shape. */
  confidence: number;
  /** True when the text reads as a one-off ask rather than a standing rule. */
  oneShot: boolean;
  /** The literal cues that fired for the primary shape. */
  cues: string[];
}

/**
 * WHERE a rule applies.
 *
 * `kind` is the `skills.scope` enum verbatim — it is the COLUMN, and it is what
 * `visibleSkillsWhere` reads. `projectId` is the cross-cutting dimension that
 * composes with it (workspace = domain lens, project = cross-cutting lens);
 * `skills` has no `project_id` column and this change ships no migration, so it
 * lives in the same JSONB blob as `expiresAt`. Absent = not project-scoped.
 */
export interface RuleScope {
  kind: "pod" | "workspace" | "user";
  workspaceId?: string;
  /** Cross-cutting project lens. Absent = the rule is not project-scoped. */
  projectId?: string;
}

export interface RuleMetadata {
  v: 1;
  intent: string;
  scope: RuleScope;
  /**
   * ISO-8601 UTC instant after which this rule stops influencing anything —
   * ENFORCED by `ruleNotExpiredWhere()` inside `visibleSkillsWhere`, the one
   * predicate every rule read door inherits. Absent = no expiry, NEVER
   * "expired" (mirrors `governance_rules.expires_at`). See `./expiry.ts`.
   */
  expiresAt?: string;
  /**
   * DRAFT — this rule EXISTS, with visible holes, and CANNOT FIRE.
   *
   * ── WHY THE DRAFT STATE IS AN ABSENCE, NOT A FLAG ──────────────────────
   * The obvious shape — compile the sentence and leave the automation
   * `status: "draft"` — is the WRONG one here, and dangerously so. Three of the
   * nine WHERE operators (`UNEVALUABLE_CONDITION_OPERATORS`:
   * `contains` / `starts_with` / `changed_to`) have no runtime equivalent, and
   * `toBackendTrigger` folds with `if (compiled !== undefined)` — so an
   * unresolved predicate is DROPPED, which WIDENS the rule rather than
   * narrowing it. A draft automation carrying a widened filter is one
   * `status → active` flip away from firing on everything its author had just
   * excluded, and that flip is reachable from `automations.update` and from any
   * UI toggle, none of which recompile.
   *
   * So a draft rule compiles NOTHING and materializes NO automation. Its
   * inertness is the ABSENCE OF THE ARTIFACT, not a flag on one — there is no
   * row for `automation-trigger-matcher.ts` to select (every candidate query
   * there ANDs `status = 'active'`), and no status a later edit could flip.
   * Activation is therefore not a flip either: it RE-READS the stored sentence
   * and RE-RUNS `compileRuleSentence`, so a hole is refused by clause at the
   * moment someone tries to make the rule real. See `services/rules/update.ts`.
   *
   * Stored as `true` or ABSENT, never `false` — same convention as
   * `expiresAt`, so a rule written before drafts existed reads as
   * "not a draft" with no backfill.
   */
  draft?: boolean;
  /** Set only when the fact half is a SEPARATE skill row. */
  factSkillId?: string;
  behaviours: RuleBehaviourRecord[];
  /**
   * Optional because rows written before the classifier was wired into the
   * write door carry none. Absent ⇒ "never classified", not "classified as
   * nothing".
   */
  routing?: RuleRouting;
  /**
   * The structured WHEN/WHERE/THEN sentence this rule was authored from, stored
   * VERBATIM as it arrived off the wire.
   *
   * ── WHY IT IS PERSISTED ────────────────────────────────────────────────
   * `skills.dryRunRule` REQUIRES a sentence to replay a trigger against real
   * history. The sentence was written into the rule's PROPOSAL payload and
   * nowhere else, so a rule was replayable while it was still proposed and
   * never again once approved — you could preview a rule you had not trusted
   * yet, and not the one that had been running for a month. That is backwards
   * for a feature whose whole point is "show me what this actually does".
   *
   * Rebuilding it from the compiled automation (`flowToSentenceValue`) is NOT
   * equivalent: that path is lossy by construction, which is precisely why
   * `canRepresentAsSentence` has to exist. Storing the authored form keeps the
   * original intent instead of a best-effort reconstruction of it.
   *
   * `unknown` on purpose — this is the untrusted-payload boundary, exactly as
   * in the proposal payload. The sentence's own schema
   * (`services/rules/sentence-schema.ts`) is what parses it, at the point of
   * use. Never trust the stored shape without re-parsing.
   *
   * Absent for every rule written before this landed, and for a prose-only
   * rule that never had a sentence — absent means "cannot replay", never
   * "matched nothing".
   */
  sentence?: unknown;
  /**
   * TEMPLATE PROVENANCE — present only on a rule a space's template installed
   * (package `rules[]`). The three-way marker the template-rule reconcile
   * compares (`./template-rules.ts`): `hash` is the hash of exactly the fields
   * the applier wrote (`intent` + `sentence`), so a stored rule whose fields
   * still hash to it is untouched and may take a template update, and one that
   * does not was edited by its owner and is never overwritten.
   */
  seed?: RuleSeed;
  /**
   * A REACTION's rule (decision D1): the row that makes a rule the reactions
   * reactor applies (a built-in one, or one a relation declares) visible and
   * pausable in the ONE rule list. It has no automation half: the reactor runs
   * it, never the matcher. Draft = paused. Seeded by the compile pass
   * (`services/reactions/reaction-rules-compile.ts`).
   */
  reaction?: RuleReaction;
  createdAt: string;
}

/** See {@link RuleMetadata.reaction}. */
export interface RuleReaction {
  /** The reaction's stable id (`builtin:…`, `declared:rollup:…`). */
  id: string;
}

/** Re-validate a stored reaction blob — stored JSONB is data. */
export function readRuleReaction(raw: unknown): RuleReaction | null {
  if (!raw || typeof raw !== "object") return null;
  const id = (raw as { id?: unknown }).id;
  return typeof id === "string" && id ? { id } : null;
}

/** See {@link RuleMetadata.seed}. */
export interface RuleSeed {
  /** The template (package slug) that installed the rule. */
  template: string;
  /** The template's stable key for the rule (`SpaceTemplateRule.key`). */
  key: string;
  /** Hash of the applier-written fields when last written. */
  hash: string;
}

/** Re-validate a stored seed blob — stored JSONB is data. */
export function readRuleSeed(raw: unknown): RuleSeed | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<RuleSeed>;
  if (
    typeof r.template !== "string" ||
    typeof r.key !== "string" ||
    typeof r.hash !== "string"
  )
    return null;
  return { template: r.template, key: r.key, hash: r.hash };
}

/**
 * Stable hash of a flow definition. Key order is normalised so a re-serialised
 * but semantically identical flow does not read as divergence.
 */
export function hashFlowDefinition(flow: unknown): string {
  return createHash("sha256").update(stableStringify(flow)).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/** Read the rule payload off a skills row, or null if the row is not a rule. */
export function readRuleMetadata(
  metadata: Record<string, unknown> | null | undefined
): RuleMetadata | null {
  const raw = metadata?.[RULE_METADATA_KEY];
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<RuleMetadata>;
  if (typeof candidate.intent !== "string") return null;
  const routing = readRuleRouting(candidate.routing);
  // `trust` was stored by rules written before it was dropped. It is IGNORED,
  // never surfaced — reading an old blob must not crash and must not resurrect
  // a field that granted nothing.
  const expiresAt = readExpiresAt(candidate.expiresAt);
  return {
    v: 1,
    intent: candidate.intent,
    scope: readRuleScope(candidate.scope),
    ...(expiresAt ? { expiresAt } : {}),
    // Only a literal `true` is a draft. A stored blob is DATA, so a truthy
    // non-boolean (`"yes"`, `1`) must NOT quietly make a live rule inert — and
    // the reverse (a draft read as live) is impossible because it would take a
    // stored `true` to be ignored.
    ...(candidate.draft === true ? { draft: true } : {}),
    ...(candidate.factSkillId ? { factSkillId: candidate.factSkillId } : {}),
    behaviours: Array.isArray(candidate.behaviours) ? candidate.behaviours : [],
    ...(routing ? { routing } : {}),
    // Projected as `unknown` and NOT parsed here: this reader is the
    // untrusted-stored-blob boundary, and the sentence's own schema is what
    // validates it at the point of replay. Parsing eagerly here would make one
    // malformed stored sentence turn the WHOLE rule unreadable — the rule's
    // prose is what agents need, and it must survive a bad sentence.
    ...(candidate.sentence !== undefined && candidate.sentence !== null
      ? { sentence: candidate.sentence }
      : {}),
    ...(readRuleSeed(candidate.seed)
      ? { seed: readRuleSeed(candidate.seed)! }
      : {}),
    ...(readRuleReaction(candidate.reaction)
      ? { reaction: readRuleReaction(candidate.reaction)! }
      : {}),
    createdAt: candidate.createdAt ?? new Date(0).toISOString(),
  };
}

/**
 * How a rule row is held (decision D1, founder, 20 Nov 2026, proposal
 * 8d04d49e: a rule is a guideline PUSHED into every piece of work in its
 * scope; one store, `skills`, `category: "rule"`).
 *
 *   - `loop`  — written by the rule loop (`createRuleGoverned`): `metadata.rule`
 *     carries intent, scope, lineage, and maybe a sentence it compiled into an
 *     automation, a seed, a reaction.
 *   - `prose` — a skill marked `category: "rule"` with NO `metadata.rule`
 *     (`rules/start-here`, `rules/ui-rules`…): its words are its body, its scope
 *     is the row's own `scope` / `workspaceId`. It has no automation, no
 *     reaction, no seed and no worker, so the rule-loop readers that compile,
 *     activate or run rules skip it; the list and read doors show it as a rule.
 *
 * Every reader of `category: "rule"` is classified in
 * `__tripwires__/prose-rule-readers.test.ts`.
 */
export type RuleForm = "loop" | "prose";

/** The columns a rule reader needs to tell the two forms apart. */
export interface RuleRowLike {
  category: string | null;
  metadata: unknown;
  name: string;
  body?: string | null;
  description?: string | null;
  scope: "pod" | "user" | "workspace";
  workspaceId: string | null;
  createdAt?: Date | string | null;
}

/**
 * A PROSE rule: `category: "rule"` and no `metadata.rule` key at all. A row
 * whose `metadata.rule` is present but malformed is a broken LOOP rule, never a
 * prose one: it stays unreadable (`readRuleMetadata` → null), as before.
 */
export function isProseRule(
  row: Pick<RuleRowLike, "category" | "metadata">
): boolean {
  if (row.category !== RULE_CATEGORY) return false;
  const bag = row.metadata as Record<string, unknown> | null | undefined;
  const blob = bag?.[RULE_METADATA_KEY];
  return blob === undefined || blob === null;
}

/**
 * THE read of a rule row for a door that LISTS or SHOWS rules: the loop blob
 * when there is one, else the prose rule's view (its words, its scope, no
 * behaviour). Null for a row that is not a rule, or a loop rule whose blob
 * does not parse. A door that compiles, activates or runs rules reads
 * `readRuleMetadata` instead, which a prose rule never satisfies.
 */
export function readRuleView(row: RuleRowLike): {
  form: RuleForm;
  rule: RuleMetadata;
  /**
   * Guidance or Must (`@synap-core/types/skill-rule`), read off the row's
   * `metadata.strength`, beside the loop blob, so both forms carry one.
   */
  strength: RuleStrength;
} | null {
  const strength = readRuleStrength(row.metadata);
  if (isProseRule(row)) {
    const intent =
      row.body?.trim() || row.description?.trim() || row.name.trim();
    const createdAt =
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? new Date(0).toISOString());
    return {
      form: "prose",
      strength,
      rule: {
        v: 1,
        intent,
        scope: {
          kind: row.scope,
          ...(row.scope === "workspace" && row.workspaceId
            ? { workspaceId: row.workspaceId }
            : {}),
        },
        behaviours: [],
        createdAt,
      },
    };
  }
  const loop = readRuleMetadata(
    row.metadata as Record<string, unknown> | null | undefined
  );
  return loop ? { form: "loop", rule: loop, strength } : null;
}

/**
 * What a rule-loop edit door answers for a prose rule: its words are its skill
 * body, and it has no review date, automation or draft state to change.
 */
export const PROSE_RULE_EDIT_MESSAGE =
  "This is a prose rule: its words are its skill body, and it has no review date, automation or draft state. Change its words with synap_update_skill.";

/**
 * Why a `category` change on a skill is refused, or null when it is fine. One
 * rule for every door that writes `skills.category` (tRPC `skills.update`, and
 * `updateSkillGoverned` behind MCP `synap_update_skill`):
 *   - a rule is a guideline in words, so only an `instruction` skill becomes
 *     one (a code skill is never pushed into an agent's context);
 *   - a LOOP rule keeps its category: dropping it would hide the rule from
 *     every rule door while its automation keeps running.
 */
export function skillCategoryChangeProblem(input: {
  /** The category the write sends; undefined = left alone. */
  nextCategory: string | undefined;
  currentCategory: string | null;
  metadata: unknown;
  /** The kind the write leaves the skill with. */
  kind: string;
  currentKind: string;
}): string | null {
  const { nextCategory, currentCategory } = input;
  const categoryChanges =
    nextCategory !== undefined && nextCategory !== currentCategory;
  if (!categoryChanges && input.kind === input.currentKind) return null;
  if (
    (nextCategory ?? currentCategory) === RULE_CATEGORY &&
    input.kind !== "instruction"
  ) {
    return "Only a documentation skill (kind instruction) can be a rule: a rule is a guideline in words, pushed into the work in its scope.";
  }
  if (
    categoryChanges &&
    currentCategory === RULE_CATEGORY &&
    !isProseRule({ category: currentCategory, metadata: input.metadata })
  ) {
    return "This rule was made by the rule loop (it carries an intent and may run an automation), so its category stays 'rule'. Change it with synap_update_rule.";
  }
  return null;
}

/**
 * The IS STANDING RULES tier, in tokens: MIRROR of
 * `DEFAULT_SKILL_BLOCK_TOKENS.RULES` (synap-intelligence-service
 * `apps/intelligence-hub/src/tools/dynamic-skill-loader.ts`), pinned there by
 * `dynamic-skill-loader.budget-mirror.tripwire.test.ts`. A rule over it is
 * never pushed whole: the IS skips it and names it. Authoring only WARNS.
 */
export const STANDING_RULES_TIER_TOKENS = 2_000;

/**
 * The warning for a rule whose words are over the tier, or null when it fits.
 * Same estimate the IS budgets with (`estimateSkillTokens`, ceil(chars / 4)).
 */
export function ruleOverTierWarning(
  name: string,
  words: string | null | undefined
): string | null {
  const tokens = Math.ceil((words ?? "").length / 4);
  if (tokens <= STANDING_RULES_TIER_TOKENS) return null;
  return `The rule "${name}" is ~${tokens} tokens, over the ~${STANDING_RULES_TIER_TOKENS}-token standing-rules tier: agents will see it named as skipped, not its words. Shorten it, or split it into smaller rules.`;
}

/**
 * Re-validate a stored scope blob. Same contract as `readRuleRouting`: stored
 * JSONB is DATA, so an unrecognised `kind` degrades to the narrowest honest
 * answer (`pod` — what the row already defaulted to before `projectId`
 * existed) rather than being trusted.
 */
export function readRuleScope(raw: unknown): RuleScope {
  if (!raw || typeof raw !== "object") return { kind: "pod" };
  const r = raw as Partial<RuleScope>;
  const kind =
    r.kind === "workspace" || r.kind === "user" || r.kind === "pod"
      ? r.kind
      : "pod";
  return {
    kind,
    ...(typeof r.workspaceId === "string"
      ? { workspaceId: r.workspaceId }
      : {}),
    ...(typeof r.projectId === "string" ? { projectId: r.projectId } : {}),
  };
}

/**
 * Re-validate a stored routing blob. Stored JSONB is DATA, not a contract: a
 * partial or hand-edited blob reads as absent rather than as a half-trusted
 * shape.
 */
export function readRuleRouting(raw: unknown): RuleRouting | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<RuleRouting>;
  if (typeof r.shape !== "string") return null;
  return {
    shape: r.shape,
    confidence: typeof r.confidence === "number" ? r.confidence : 0,
    oneShot: r.oneShot === true,
    cues: Array.isArray(r.cues)
      ? r.cues.filter((c) => typeof c === "string")
      : [],
  };
}

/** Build the metadata blob a rule row stores. Pure — unit-testable. */
export function buildRuleMetadata(input: {
  intent: string;
  scope: RuleScope;
  /** Normalised to canonical ISO-8601 UTC; throws on a non-instant. */
  expiresAt?: string | Date;
  /** True ⇒ the rule is stored with holes and compiles nothing. */
  draft?: boolean;
  factSkillId?: string;
  behaviours: RuleBehaviourRecord[];
  routing?: RuleRouting;
  /** The authored sentence, stored so the rule stays replayable. */
  sentence?: unknown;
  /** Template provenance + three-way marker (template-installed rules only). */
  seed?: RuleSeed;
  /** The reaction this rule makes visible and pausable (no automation). */
  reaction?: RuleReaction;
  now?: Date;
}): RuleMetadata {
  const expiresAt = normalizeExpiresAt(input.expiresAt);
  return {
    v: 1,
    intent: input.intent,
    scope: input.scope,
    ...(expiresAt ? { expiresAt } : {}),
    // `true` or absent — never a stored `false`, so "not a draft" is ONE state
    // whether the rule predates drafts or was activated out of one.
    ...(input.draft ? { draft: true } : {}),
    ...(input.factSkillId ? { factSkillId: input.factSkillId } : {}),
    behaviours: input.behaviours,
    ...(input.routing ? { routing: input.routing } : {}),
    // `undefined` is absent, but `null` and `{}` are not — only skip the key
    // when there is genuinely nothing, so "authored with no sentence" and
    // "written before sentences were stored" stay the same single state.
    ...(input.sentence !== undefined && input.sentence !== null
      ? { sentence: input.sentence }
      : {}),
    ...(input.seed ? { seed: input.seed } : {}),
    ...(input.reaction ? { reaction: input.reaction } : {}),
    createdAt: (input.now ?? new Date()).toISOString(),
  };
}

/**
 * A rule's name is derived from its intent — an object the user recognises in
 * a list without having to name it twice (create-then-configure).
 */
export function ruleNameFromIntent(intent: string): string {
  const line = intent.trim().split("\n")[0]?.trim() ?? "";
  const clipped = line.length > 80 ? `${line.slice(0, 77)}…` : line;
  return clipped || "Untitled rule";
}

export interface DivergedBehaviour {
  automationId: string;
  /**
   * The hash the rule RECORDED for this behaviour, or `null` when the edge
   * names an automation the rule took no snapshot of — see `"unsnapshotted"`.
   */
  flowHash: string | null;
  /** Hash of the automation's flowDefinition RIGHT NOW. */
  currentFlowHash: string | null;
  /**
   * `missing`      — the edge names an automation row that is gone.
   * `unsnapshotted` — the edge exists but `behaviours[]` holds no hash for it,
   *                   so there is nothing to compare against. Reported, never
   *                   silently treated as a match: the membership store (the
   *                   edge) and the snapshot store (the JSONB) are written in
   *                   the same call, so this is a real anomaly.
   */
  status: "matches" | "diverged" | "missing" | "unsnapshotted";
}

/**
 * DIVERGENCE DETECTION (detection ONLY — no reconciliation).
 *
 * MEMBERSHIP comes from the CALLER, which resolved it from the
 * `skill --activates--> automation` edge (`./lineage.ts`) — NOT from
 * `metadata.behaviours[].automationId`. The edge is the store; `behaviours[]`
 * keeps only the `flowHash` snapshot, keyed by automation id.
 *
 * For each behaviour the rule activates, compare the flow hash the rule
 * recorded at creation against the automation's flow hash today. A reader can
 * then say "this automation no longer matches its rule" without the rule ever
 * having tried to own the automation's current content.
 */
export async function detectRuleDivergence(
  automationIds: string[],
  metadata: RuleMetadata,
  database: typeof db = db
): Promise<{ diverged: boolean; behaviours: DivergedBehaviour[] }> {
  if (automationIds.length === 0) {
    return { diverged: false, behaviours: [] };
  }
  const rows = await database
    .select({
      id: automations.id,
      flowDefinition: automations.flowDefinition,
    })
    .from(automations)
    .where(inArray(automations.id, automationIds));
  const byId = new Map(rows.map((r) => [r.id, r.flowDefinition]));
  const snapshotById = new Map(
    metadata.behaviours.map((b) => [b.automationId, b.flowHash])
  );
  const behaviours = automationIds.map((automationId): DivergedBehaviour => {
    const flowHash = snapshotById.get(automationId) ?? null;
    const live = byId.get(automationId);
    if (live === undefined) {
      return {
        automationId,
        flowHash,
        currentFlowHash: null,
        status: "missing",
      };
    }
    const currentFlowHash = hashFlowDefinition(live);
    if (flowHash === null) {
      return {
        automationId,
        flowHash,
        currentFlowHash,
        status: "unsnapshotted",
      };
    }
    return {
      automationId,
      flowHash,
      currentFlowHash,
      status: currentFlowHash === flowHash ? "matches" : "diverged",
    };
  });
  return {
    diverged: behaviours.some((b) => b.status !== "matches"),
    behaviours,
  };
}

/**
 * Write the lineage edges for a materialized rule. Idempotent (the links
 * unique edge absorbs a replay).
 *
 * ⚠️ NOT best-effort. The `skill --activates--> automation` edge IS the rule's
 * membership store — `./lineage.ts` is the reader, and divergence detection +
 * `skills.dryRunRule` resolve a rule's automations from it. A rule row whose
 * edges failed to write is a rule that has silently lost its behaviour, so
 * `createRuleGoverned` COMPENSATES (archives the automation it created, deletes
 * the rule row) and rethrows. It used to log a warning and keep the rule; that
 * was tolerable only while nothing read the edge.
 */
export async function linkRuleHalves(input: {
  ruleSkillId: string;
  factSkillId?: string;
  automationIds: string[];
  workspaceId: string | null;
}): Promise<void> {
  const edges = [
    ...input.automationIds.map((automationId) => ({
      workspaceId: input.workspaceId,
      fromType: "skill" as const,
      fromId: input.ruleSkillId,
      toType: "automation" as const,
      toId: automationId,
      linkType: "activates" as const,
    })),
    ...(input.factSkillId
      ? [
          {
            workspaceId: input.workspaceId,
            fromType: "skill" as const,
            fromId: input.factSkillId,
            toType: "skill" as const,
            toId: input.ruleSkillId,
            linkType: "documents" as const,
          },
        ]
      : []),
  ];
  if (edges.length === 0) return;
  await createLinks(edges);
}

/**
 * End the `skill(rule) --activates--> automation` edges this rule holds for
 * the given automations. The mirror of {@link linkRuleHalves}'s behaviour half.
 * RELEASED through THE link door, never deleted (links plan L8, decision
 * 0180ee35): the row stays with who, when and why, and every reader of the
 * edge reads live links only (`./lineage.ts`).
 *
 * ⚠️ The edge IS the membership store (`./lineage.ts` is the reader), so this is
 * how a rule STOPS owning a behaviour. Leaving the edge behind while archiving
 * the automation would make `getRule` report the behaviour as `"missing"`
 * forever — a permanent phantom divergence on a rule that is actually fine.
 *
 * CALLER-GATED, exactly like `linkRuleHalves`: it authorizes nothing of its own.
 * Its only caller (`./update.ts`) has already resolved the rule row through
 * `visibleSkillsWhere` and passed the governance gate.
 */
export async function unlinkRuleBehaviours(input: {
  ruleSkillId: string;
  automationIds: string[];
  /** The person the release is recorded for. */
  userId: string;
  database?: typeof db;
}): Promise<void> {
  if (input.automationIds.length === 0) return;
  await commitLinkWrite(
    (tx) =>
      releaseLinks(
        tx,
        {
          where: and(
            eq(links.fromType, "skill"),
            eq(links.fromId, input.ruleSkillId),
            eq(links.toType, "automation"),
            eq(links.linkType, "activates"),
            inArray(links.toId, input.automationIds)
          )!,
        },
        {
          actor: { userId: input.userId },
          reason: "The rule no longer owns this automation",
        }
      ),
    input.database ?? db
  );
}
