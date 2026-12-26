/**
 * Know-how — what the work is told (founder, 10–11 Dec 2026): the INSTRUCTION
 * skills, the rules and the personalities. PURE: the pages read, this shapes;
 * every rule here is tested at the seam (`knowhow-model.test.ts`).
 *
 * One object, one home: a skill or a rule is a `skills` row and opens its own
 * page under Know-how (`/knowhow/skills/<id>`, `/knowhow/rules/<id>`, the
 * body `SkillObject` draws); a personality is a `personalities` row
 * (`/knowhow/personalities/<slug>`). A member's row opens the signed-in
 * `/open/skill/<id>` receiver instead (`objectHrefFor`), which re-checks.
 *
 * Which skill is which, decided once:
 *   • a RULE is `isRuleSkill` (`@synap-core/types/skill-rule`, the predicate
 *     Tools and the proposal titles read);
 *   • a SKILL here is any other row of kind `instruction`: know-how an agent
 *     reads, which runs nothing. Code, declarative and builtin skills run:
 *     their home stays Tools.
 *
 * The Skills list reads delivery from the pod (`knowhow.overview`, grouped
 * here by `skillGroupsOf`). The surfaces that still read `skills.list` (the
 * home, a skill's page and its edit form) say only what
 * the turn honours (`skillReach`): the skill's `metadata.autoLoad`, a seeded
 * `system/*` row's `alwaysOn`, or its space declaring it `always`, each only
 * while the skill is small enough to be sent. Nothing else is guessed.
 */

import { isRuleSkill } from "@synap-core/types/skill-rule";
import {
  alwaysSkillOverBudget,
  everyTurnSkillFits,
  isSpaceSkillMode,
  spaceSkillSlugCandidates,
  type SpaceBriefSkillRef,
} from "@synap-core/types/space-brief";
import { objectHrefFor, type NavAudience } from "../../../lib/console-nav";

/** The `skills.list` fields Know-how reads (structural). */
export interface KnowhowSkillSource {
  id: string;
  name: string;
  slug?: string | null;
  kind: string;
  description?: string | null;
  body?: string | null;
  approved: boolean;
  /** `pod` (everyone's) · `user` (one person's) · `workspace` (one space's). */
  scope?: string | null;
  workspaceId?: string | null;
  /** A seeded `system/*` row's flag; the turn ignores it on any other. */
  alwaysOn?: boolean | null;
  /** The agent types it applies to; null = every agent. */
  agentTypes?: readonly string[] | null;
  metadata?: unknown;
  category?: string | null;
}

/** The `workspaces.list` fields Know-how reads (structural). */
export interface KnowhowSpaceLike {
  id: string;
  name: string;
  settings?: unknown;
}

// ─── Where ──────────────────────────────────────────────────────────────────

export type WhereScope = "pod" | "user" | "workspace";

/** The scope as the pod stores it; a space id without a scope is the space's. */
export function scopeOf(row: {
  scope?: string | null;
  workspaceId?: string | null;
}): WhereScope {
  if (row.scope === "user" || row.scope === "workspace") return row.scope;
  return row.workspaceId ? "workspace" : "pod";
}

/**
 * The Where filter's value of a row: `"pod"`, `"user"`, or the space's id.
 * The ONE derivation, read by the Skills and Rules lists alike.
 */
export function whereKeyOf(row: {
  scope?: string | null;
  workspaceId?: string | null;
}): string {
  const scope = scopeOf(row);
  if (scope === "workspace" && row.workspaceId) return row.workspaceId;
  return scope === "user" ? "user" : "pod";
}

/** The words of each Where (the page's catalog supplies them). */
export interface WhereWords {
  everywhere: string;
  onlyYou: string;
  aSpace: string;
}

/** A Where key in words: Everywhere, Only me, or the space's name. */
export function whereLabel(
  key: string,
  spaceName: (id: string) => string | undefined,
  words: WhereWords
): string {
  if (key === "pod") return words.everywhere;
  if (key === "user") return words.onlyYou;
  return spaceName(key) ?? words.aSpace;
}

/** The Where chip's values: the scopes the rows are in, never a fixed list. */
export function whereOptions(
  rows: ReadonlyArray<{ where: string }>,
  label: (key: string) => string
): Array<{ id: string; label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.where, (counts.get(r.where) ?? 0) + 1);
  return [...counts].map(([id, count]) => ({ id, label: label(id), count }));
}

// ─── Skills ─────────────────────────────────────────────────────────────────

/** How a skill reaches an agent: on every turn, or when the work calls for it. */
export interface SkillReach {
  how: "every-turn" | "fits";
  /** Its space sends it every turn: that is set in the space, not on the skill. */
  bySpace: boolean;
  /** The space's "when" line for it, verbatim (content), when one is declared. */
  when: string | null;
}

/**
 * The skill refs a space declares (`settings.onboarding.skills`). Stored JSON
 * is data: a ref without a slug or with an unknown mode is dropped.
 */
export function declaredSkillRefs(settings: unknown): SpaceBriefSkillRef[] {
  if (!settings || typeof settings !== "object") return [];
  const brief = (settings as { onboarding?: unknown }).onboarding;
  if (!brief || typeof brief !== "object") return [];
  const skills = (brief as { skills?: unknown }).skills;
  if (!Array.isArray(skills)) return [];
  return skills.flatMap((raw): SpaceBriefSkillRef[] => {
    if (!raw || typeof raw !== "object") return [];
    const r = raw as Record<string, unknown>;
    if (typeof r.slug !== "string" || !r.slug.trim()) return [];
    if (!isSpaceSkillMode(r.mode)) return [];
    const when = typeof r.when === "string" && r.when.trim() ? r.when : null;
    return [{ slug: r.slug, mode: r.mode, ...(when ? { when } : {}) }];
  });
}

/** Does a declared ref name this skill (`spaceSkillSlugCandidates`, the one expansion)? */
export function refNamesSkill(refSlug: string, skillSlug: string): boolean {
  return spaceSkillSlugCandidates(refSlug).includes(skillSlug);
}

/** The skill's own delivery setting (`metadata.autoLoad`), as stored. */
export function everyTurnSetting(metadata: unknown): boolean {
  return (
    !!metadata &&
    typeof metadata === "object" &&
    (metadata as { autoLoad?: unknown }).autoLoad === true
  );
}

/**
 * How the skill reaches an agent, saying only what the turn honours: "every
 * turn" for its own setting (`metadata.autoLoad`) or a seeded `system/*`
 * row's `alwaysOn` while it fits the block (`everyTurnSkillFits`), and for
 * its space's `always` ref while it fits that budget. `alwaysOn` on any other
 * row is ignored by the turn, so it is ignored here. One agent's turn can
 * still squeeze a skill out; its page's "Reaches now" answers that.
 */
export function skillReach(
  skill: Pick<
    KnowhowSkillSource,
    | "name"
    | "description"
    | "body"
    | "alwaysOn"
    | "metadata"
    | "slug"
    | "scope"
    | "workspaceId"
  >,
  spaces: readonly KnowhowSpaceLike[]
): SkillReach {
  const slug = skill.slug?.trim();
  const own =
    scopeOf(skill) === "workspace" && skill.workspaceId
      ? spaces.find((s) => s.id === skill.workspaceId)
      : undefined;
  const ref =
    slug && own
      ? declaredSkillRefs(own.settings).find((r) => refNamesSkill(r.slug, slug))
      : undefined;
  const when = ref?.when ?? null;
  const bySpace =
    ref?.mode === "always" && alwaysSkillOverBudget(skill.body) === null;
  const ownSetting =
    everyTurnSetting(skill.metadata) ||
    (skill.alwaysOn === true && Boolean(slug?.startsWith("system/")));
  const everyTurn = bySpace || (ownSetting && everyTurnSkillFits(skill));
  return { how: everyTurn ? "every-turn" : "fits", bySpace, when };
}

/** One row of Know-how › Skills. */
export interface KnowhowSkillRow {
  id: string;
  name: string;
  slug: string | null;
  description: string | null;
  /** `whereKeyOf`. */
  where: string;
  on: boolean;
  reach: SkillReach;
  /** The agent types it is limited to; null = every agent. */
  agentTypes: string[] | null;
}

/** Is this row an instruction skill (Know-how's), not a rule and not code? */
export function isKnowhowSkill(
  s: Pick<KnowhowSkillSource, "kind" | "category" | "metadata" | "slug">
): boolean {
  return s.kind === "instruction" && !isRuleSkill(s);
}

/** Every instruction skill among the rows, in the read's order (newest first). */
export function knowhowSkillsOf(
  skills: readonly KnowhowSkillSource[],
  spaces: readonly KnowhowSpaceLike[]
): KnowhowSkillRow[] {
  return skills.filter(isKnowhowSkill).map((s) => ({
    id: s.id,
    name: s.name,
    slug: s.slug?.trim() || null,
    description: s.description?.trim() || null,
    where: whereKeyOf(s),
    on: s.approved,
    reach: skillReach(s, spaces),
    agentTypes:
      s.agentTypes && s.agentTypes.length > 0 ? [...s.agentTypes] : null,
  }));
}

/** Every word of the query in the row's name, slug or description (any case). */
export function matchesKnowhowSearch(
  row: { name: string; slug?: string | null; description?: string | null },
  query: string
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [row.name, row.slug ?? "", row.description ?? ""]
    .join("\n")
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

// ─── Skills, as the pod delivers them (`knowhow.overview`) ──────────────────

/** How the pod delivers an item (`KnowhowDelivery`). */
export type Delivery =
  "every-turn" | "when-it-fits" | "off" | "draft" | "ended";

/** A home row's delivery, from the reach it was derived with. */
export function deliveryOfRow(row: {
  on: boolean;
  reach: Pick<SkillReach, "how">;
}): Delivery {
  if (!row.on) return "off";
  return row.reach.how === "every-turn" ? "every-turn" : "when-it-fits";
}

/** Why a skill is in every turn (`EveryTurnCause`). */
export type EveryTurnCauseLike =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string }
  | { kind: "personality"; slug: string; name: string };

/** The `knowhow.overview` item fields the Skills list reads (structural). */
export interface OverviewItemLike {
  id: string;
  kind: "skill" | "rule";
  name: string;
  slug: string | null;
  description?: string | null;
  when: string | null;
  noTrigger?: true;
  appliesIn:
    | { kind: "everywhere" }
    | { kind: "space"; workspaceId: string }
    | { kind: "person"; userId: string };
  delivery: Delivery;
  everyTurnBecause: readonly EveryTurnCauseLike[];
  skipped?: "too-long" | "no-room";
  /** A rule whose fact skill is off (rules only, as the next four). */
  blockedBy?: "skill-off";
  factSkillId?: string;
  strength?: "guidance" | "must";
  expiresAt?: string;
  automationFailing?: true;
}

/** An overview item's Where, as `whereKeyOf` says it. */
export function whereOfApplies(at: OverviewItemLike["appliesIn"]): string {
  if (at.kind === "space") return at.workspaceId;
  return at.kind === "person" ? "user" : "pod";
}

/** One row of Know-how › Skills. */
export interface SkillListRow {
  id: string;
  name: string;
  slug: string | null;
  /** Its own description: searched, not drawn. */
  description: string | null;
  /** When it is used, as the pod says it. */
  when: string | null;
  /** `whereKeyOf`'s values: `"pod"`, `"user"`, or the space's id. */
  where: string;
  delivery: Delivery;
  causes: readonly EveryTurnCauseLike[];
  noTrigger: boolean;
  skipped: "too-long" | "no-room" | null;
}

/** The overview's skills (its rules live under Rules), in the read's order. */
export function skillListRowsOf(
  items: readonly OverviewItemLike[]
): SkillListRow[] {
  return items
    .filter((i) => i.kind === "skill")
    .map((i) => ({
      id: i.id,
      name: i.name,
      slug: i.slug,
      description: i.description ?? null,
      when: i.when,
      where: whereOfApplies(i.appliesIn),
      delivery: i.delivery,
      causes: i.everyTurnBecause,
      noTrigger: i.noTrigger === true,
      skipped: i.skipped ?? null,
    }));
}

/** The list's three groups. "Off" holds everything that delivers nothing. */
export function skillGroupsOf<T extends { delivery: Delivery }>(
  rows: readonly T[]
): { everyTurn: T[]; whenItFits: T[]; off: T[] } {
  return {
    everyTurn: rows.filter((r) => r.delivery === "every-turn"),
    whenItFits: rows.filter((r) => r.delivery === "when-it-fits"),
    off: rows.filter(
      (r) => r.delivery !== "every-turn" && r.delivery !== "when-it-fits"
    ),
  };
}

// ─── Rules (the rule half lives in `rules-model.ts`) ─────────────

/**
 * A rule's own facts from its row's `metadata.rule` (the rule loop's blob;
 * a prose rule has none). Stored JSON is data: a field of the wrong type
 * reads as absent, never as a value.
 */
export interface RuleFacts {
  /** It exists with holes and cannot fire (`metadata.rule.draft === true`). */
  draft: boolean;
  /** When it stops applying unless renewed (ISO), or null. */
  until: string | null;
  /** The skill it joins (its fact half), or null. The JSONB copy of the edge. */
  factSkillId: string | null;
}

export function ruleFactsOf(metadata: unknown): RuleFacts {
  const rule =
    metadata && typeof metadata === "object"
      ? (metadata as { rule?: unknown }).rule
      : undefined;
  if (!rule || typeof rule !== "object")
    return { draft: false, until: null, factSkillId: null };
  const r = rule as Record<string, unknown>;
  const until =
    typeof r.expiresAt === "string" && !Number.isNaN(Date.parse(r.expiresAt))
      ? r.expiresAt
      : null;
  return {
    draft: r.draft === true,
    until,
    factSkillId:
      typeof r.factSkillId === "string" && r.factSkillId ? r.factSkillId : null,
  };
}

/** The rules that join this skill (their fact half is it). */
export function rulesUsingSkill<T extends { factSkillId: string | null }>(
  rules: readonly T[],
  skillId: string
): T[] {
  return rules.filter((r) => r.factSkillId === skillId);
}

// ─── Personalities ──────────────────────────────────────────────────────────

/** The `personalities.list` fields Know-how reads (structural). */
export interface PersonalityLike {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  instructions: string;
  skills: readonly string[];
  contextRefs: ReadonlyArray<{ kind: string; id: string }>;
  toolEmphasis: readonly string[];
  modelTier: string | null;
  scope: "pod" | "person";
  archived: boolean;
}

/** A skill slug a personality names, resolved to the row it loads. */
export interface PersonalityPart {
  id: string;
  name: string;
  on: boolean;
}

/**
 * The row a personality's ref names, as the turn resolves it (IS
 * `resolveApprovedSkill`: slug, id or name, exact first, then any case), plus
 * the space spelling of a slug. A rule written by the rule loop has no slug
 * and is named by id.
 */
export function skillNamedBy<
  T extends Pick<KnowhowSkillSource, "id" | "slug" | "name">,
>(ref: string, skills: readonly T[]): T | undefined {
  const wanted = ref.trim();
  if (!wanted) return undefined;
  const lowered = wanted.toLowerCase();
  const candidates = spaceSkillSlugCandidates(wanted);
  return (
    skills.find(
      (s) => s.slug === wanted || s.id === wanted || s.name === wanted
    ) ??
    skills.find(
      (s) =>
        s.slug?.toLowerCase() === lowered || s.name.toLowerCase() === lowered
    ) ??
    skills.find((s) => !!s.slug && candidates.includes(s.slug.trim()))
  );
}

/**
 * What a personality carries, by kind: the skills it loads and the rules it
 * follows (both are refs on the row; a rule is `isRuleSkill`), and the refs no
 * row the reader can see answers (`unknown`: drawn as a count, never dropped
 * silently).
 */
export function personalityParts(
  personality: Pick<PersonalityLike, "skills">,
  skills: readonly KnowhowSkillSource[]
): { skills: PersonalityPart[]; rules: PersonalityPart[]; unknown: string[] } {
  const out = {
    skills: [] as PersonalityPart[],
    rules: [] as PersonalityPart[],
    unknown: [] as string[],
  };
  for (const ref of personality.skills) {
    const row = skillNamedBy(ref, skills);
    if (!row) {
      out.unknown.push(ref);
      continue;
    }
    const part = { id: row.id, name: row.name, on: row.approved };
    (isRuleSkill(row) ? out.rules : out.skills).push(part);
  }
  return out;
}

/** A personality's thinking tier, as the key its words sit under. */
export const TIER_KEY = {
  free: "tier.free",
  balanced: "tier.balanced",
  advanced: "tier.advanced",
  complex: "tier.complex",
} as const;

/** The words key of a stored tier, or null (none, or one this build lacks). */
export function tierKeyOf(tier: string | null | undefined) {
  return tier && Object.hasOwn(TIER_KEY, tier)
    ? TIER_KEY[tier as keyof typeof TIER_KEY]
    : null;
}

/** The personalities that load this skill. */
export function personalitiesLoading<T extends Pick<PersonalityLike, "skills">>(
  personalities: readonly T[],
  skill: Pick<KnowhowSkillSource, "id" | "slug" | "name">
): T[] {
  return personalities.filter((p) =>
    p.skills.some((ref) => skillNamedBy(ref, [skill]) !== undefined)
  );
}

/** The personalities a list shows: archived ones are never worn, never listed. */
export function livePersonalities<T extends Pick<PersonalityLike, "archived">>(
  personalities: readonly T[]
): T[] {
  return personalities.filter((p) => !p.archived);
}

// ─── Caps and doors ─────────────────────────────────────────────────────────

/** A capped section (`rules/ui-composition` §4): the first `cap`, and how many in all. */
export function capped<T>(
  rows: readonly T[],
  cap: number
): { shown: T[]; total: number; more: boolean } {
  return {
    shown: rows.slice(0, cap),
    total: rows.length,
    more: rows.length > cap,
  };
}

/** Where a Know-how object opens for this viewer: its home, or the receiver. */
export function knowhowHref(
  role: NavAudience,
  kind: "skill" | "rule",
  id: string
): string {
  const home =
    kind === "rule"
      ? `/knowhow/rules/${encodeURIComponent(id)}`
      : `/knowhow/skills/${encodeURIComponent(id)}`;
  return objectHrefFor(role, home, "skill", id);
}

/**
 * A skill's page with its "Read and turn on" confirmation open (`?turnOn=1`,
 * read once by `SkillObject`): the door every "it is off" band offers. The
 * words are still read whole in the confirmation; nothing turns on unasked.
 */
export const TURN_ON_PARAM = "turnOn";

export function turnOnHref(role: NavAudience, skillId: string): string {
  return `${knowhowHref(role, "skill", skillId)}?${TURN_ON_PARAM}=1`;
}

/** A personality's home (an admin page, keyed by its slug). */
export function personalityHref(slug: string): string {
  return `/knowhow/personalities/${encodeURIComponent(slug)}`;
}

/**
 * How the pod sends standing rules to an agent that connects
 * (`knowhow.agentReach` / `reachesNow`): when it starts work, with every
 * prompt, or at each run.
 */
export type ReachSentBy = "session-start" | "prompt" | "run";

/** The line an agent that connects is told, by how its rules reach it. */
export function connectsLineKey(sentBy: ReachSentBy | undefined) {
  return sentBy === "prompt"
    ? "agent.knows.connectsPrompt"
    : sentBy === "run"
      ? "agent.knows.connectsRun"
      : "agent.knows.connects";
}
