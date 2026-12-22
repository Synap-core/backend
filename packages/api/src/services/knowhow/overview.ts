/**
 * THE KNOW-HOW OVERVIEW — every skill and rule the viewer can see, each with
 * how it is delivered, why, and which agents it reaches now. One read for pod
 * admin's Know-how screens.
 *
 * ── NOTHING IS DERIVED HERE TWICE ──────────────────────────────────────────
 * Per-agent reach is `collectReach` (what `knowhow.reachesNow` answers from),
 * so a row's agents and its own "Reaches now" cannot differ. The pod-wide
 * delivery is the same turn placement (`placeTurnSkills`) over the viewer's
 * own turn reads, in the row's own space, without the agent-type filter: it
 * says how the row is delivered to an agent it applies to.
 *
 * `every-turn` by a personality means "while that personality is worn"; the
 * cause says so. Room is a ratio only: no size or count of words leaves here.
 */

import {
  and,
  count,
  db,
  desc,
  eq,
  governanceRules,
  skills,
  userVisibleWhere,
  workspaces,
} from "@synap/database";
import { isRuleSkill, type RuleStrength } from "@synap-core/types/skill-rule";
import {
  readSpaceBrief,
  spaceSkillSlugCandidates,
  type SpaceBriefSkillRef,
} from "@synap-core/types/space-brief";
import type { AccessContext } from "../../access/context.js";
import { activeRulePredicate } from "../../utils/governance-rule-reads.js";
import { listPersonalities } from "../personalities/personalities.js";
import { isRuleExpired, readExpiresAt } from "../rules/expiry.js";
import { readRuleHealthBulk } from "../rules/lineage.js";
import { readRuleView } from "../rules/index.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import {
  appliesIn,
  collectReach,
  createReachReads,
  markRulesWhoseSkillIsOff,
  readRoster,
  reachDelivery,
  REACHES_NOW_AGENT_CAP,
  TURN_SKILLS_READ,
  type AgentReach,
  type ReachDelivery,
  type ReachesNow,
} from "./agent-reach.js";
import {
  matchPersonalitySkill,
  PERSONALITY_MAX_SKILLS,
  placeTurnSkills,
  type TurnSkillRow,
  type TurnTiers,
} from "./turn-tiers.js";

/** How a skill or rule is delivered; the last three deliver nothing as such. */
export type KnowhowDelivery =
  "every-turn" | "when-it-fits" | "off" | "draft" | "ended";

/** Why it is in every turn. */
export type EveryTurnCause =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string }
  | { kind: "personality"; slug: string; name: string };

/**
 * What one agent gets of one item. An agent that connects from outside is
 * `on-request` today; sending it rules will make some of those `pushed`.
 *   - `pushed`: in every turn.
 *   - `on-request`: loaded when the work calls for it, or when the agent asks.
 *   - `not-sent`: it applies, but the turn leaves its words out (no room).
 */
export type AgentDelivery = "pushed" | "on-request" | "not-sent";

export interface KnowhowItem {
  id: string;
  kind: "skill" | "rule";
  name: string;
  slug: string | null;
  /** When it is used: the space's "when" line, else its description. */
  when: string | null;
  /** A skill with neither: nothing tells an agent when to load it. */
  noTrigger?: true;
  appliesIn: ReachesNow["spaces"];
  delivery: KnowhowDelivery;
  /** Empty unless `delivery` is `every-turn`. */
  everyTurnBecause: EveryTurnCause[];
  /** Its words are left out of the turn: over the limit alone, or no room. */
  skipped?: "too-long" | "no-room";
  /** A body over its budget, loaded on demand instead. */
  demoted?: true;
  /** A rule whose fact skill is off. */
  blockedBy?: "skill-off";
  factSkillId?: string;
  /** Rules only. */
  strength?: RuleStrength;
  /** When a rule stops applying unless renewed (ISO). Past = `ended`. */
  expiresAt?: string;
  /** A rule with an automation that is failing to run. */
  automationFailing?: true;
  agentTypes: string[] | null;
  /** The agents it reaches now; `reachCount` is their number. */
  reach: Array<{ agentUserId: string; delivery: AgentDelivery }>;
  reachCount: number;
}

export interface KnowhowOverview {
  items: KnowhowItem[];
  /** The agents `items[].reach` names. */
  agents: Array<{
    agentUserId: string;
    name: string | null;
    synapAi?: true;
    runs: ReachDelivery;
  }>;
  /**
   * Everywhere (`workspaceId: null`) and each space with something of its
   * own: how full the room for rules is, 0 to 1.
   */
  lenses: Array<{ workspaceId: string | null; roomUsed: number }>;
  /** The live exceptions the viewer can see (`governanceRules.listAll`). */
  exceptions: { total: number };
  /** True when the roster was longer than the walk's cap. */
  capped: boolean;
  unreadAgents: number;
  unavailable: AgentReach["unavailable"];
}

type Row = typeof skills.$inferSelect;

export async function readKnowhowOverview(input: {
  viewerUserId: string;
  access: AccessContext;
}): Promise<KnowhowOverview> {
  const { viewerUserId } = input;

  const [rows, spaces, personalities, roster, [exceptions]] = await Promise.all(
    [
      // OWNER-FACING: an ended or off row is listed, to renew or turn on.
      db
        .select()
        .from(skills)
        .where(
          and(
            eq(skills.kind, "instruction"),
            visibleSkillsWhere(viewerUserId, undefined, {
              allSpaces: true,
              includeExpired: true,
            })
          )
        )
        .orderBy(desc(skills.createdAt)),
      db
        .select({ id: workspaces.id, settings: workspaces.settings })
        .from(workspaces)
        .where(userVisibleWhere(workspaces.id, viewerUserId)),
      listPersonalities(input.access),
      readRoster(viewerUserId),
      db
        .select({ total: count() })
        .from(governanceRules)
        .where(
          and(
            activeRulePredicate(),
            userVisibleWhere(governanceRules.workspaceId, viewerUserId)
          )
        ),
    ]
  );

  const refs = new Map<string, SpaceBriefSkillRef[]>(
    spaces.map((s) => [s.id, readSpaceBrief(s.settings)?.skills ?? []])
  );
  const homeOf = (row: Row): string | null =>
    row.scope === "workspace" ? row.workspaceId : null;
  const lensIds: Array<string | null> = [
    ...new Set<string | null>([
      null,
      ...rows.map(homeOf),
      ...[...refs]
        .filter(([, list]) => list.some((r) => r.mode === "always"))
        .map(([id]) => id),
    ]),
  ];

  const reads = createReachReads(viewerUserId);
  const walked = roster.slice(0, REACHES_NOW_AGENT_CAP);
  const itemLenses = new Set(rows.map(homeOf));
  const placements = new Map<string | null, TurnTiers>();
  const reachByLens = new Map<
    string | null,
    Awaited<ReturnType<typeof collectReach>>
  >();
  const unavailable = new Set<AgentReach["unavailable"][number]>();

  // One lens at a time: each is a turn's worth of reads.
  for (const lens of lensIds) {
    const turn = await reads.turn(viewerUserId, lens ?? "");
    turn.unavailable.forEach((u) => unavailable.add(u));
    placements.set(
      lens,
      placeTurnSkills({
        rows: turn.rows.map((r) => ({ ...r, agentTypes: null })),
        spaceAlwaysSlugs: turn.spaceAlwaysSlugs,
      })
    );
    if (itemLenses.has(lens)) {
      reachByLens.set(lens, await collectReach(reads, walked, lens));
    }
  }

  const isOn = (row: Row): boolean =>
    row.approved === TURN_SKILLS_READ.approved &&
    row.status === TURN_SKILLS_READ.status;

  // Which personalities load which row, as the IS resolves their refs.
  const loadable = rows.filter(isOn) as unknown as TurnSkillRow[];
  const loadedBy = new Map<string, EveryTurnCause[]>();
  for (const p of personalities) {
    const named = new Set(
      p.skills
        .slice(0, PERSONALITY_MAX_SKILLS)
        .map((ref) => matchPersonalitySkill(loadable, ref)?.id)
    );
    for (const id of named) {
      if (!id) continue;
      const causes = loadedBy.get(id) ?? [];
      causes.push({ kind: "personality", slug: p.slug, name: p.name });
      loadedBy.set(id, causes);
    }
  }

  const health = await readRuleHealthBulk(
    rows.filter((r) => isRuleSkill(r)).map((r) => r.id)
  );

  const items = rows.map((row): KnowhowItem => {
    const rule = isRuleSkill(row);
    const home = homeOf(row);
    const view = rule ? readRuleView(row) : null;
    const expiresAt = rule
      ? readExpiresAt(
          (row.metadata as { rule?: { expiresAt?: unknown } } | null)?.rule
            ?.expiresAt
        )
      : undefined;
    const placed = placements.get(home)?.placed.get(row.id);

    const inactive: KnowhowDelivery | null = isRuleExpired(expiresAt)
      ? "ended"
      : !isOn(row)
        ? "off"
        : view?.rule.draft
          ? "draft"
          : null;

    const because: EveryTurnCause[] = [];
    if (!inactive) {
      // Its own space, or everywhere.
      if (placed?.how === "always") {
        because.push(
          home ? { kind: "space", workspaceId: home } : { kind: "pod" }
        );
      }
      // Spaces that declare a pod-wide skill "always".
      for (const [lens, tiers] of placements) {
        if (lens && lens !== home && tiers.placed.get(row.id)?.tier === "space")
          because.push({ kind: "space", workspaceId: lens });
      }
      because.push(...(loadedBy.get(row.id) ?? []));
    }

    const ref = home
      ? refs
          .get(home)
          ?.find((r) =>
            spaceSkillSlugCandidates(r.slug).includes(row.slug ?? "")
          )
      : undefined;
    const when = ref?.when?.trim() || row.description?.trim() || null;

    const reach = (reachByLens.get(home)?.hits.get(row.id) ?? []).map((a) => ({
      agentUserId: a.agentUserId,
      delivery: (a.skipped
        ? "not-sent"
        : a.reaches === "always"
          ? "pushed"
          : "on-request") as AgentDelivery,
    }));

    return {
      id: row.id,
      kind: rule ? "rule" : "skill",
      name: row.name,
      slug: row.slug ?? null,
      when,
      ...(!rule && !when ? { noTrigger: true as const } : {}),
      appliesIn: appliesIn(row),
      delivery: inactive ?? (because.length ? "every-turn" : "when-it-fits"),
      everyTurnBecause: because,
      ...(!inactive && placed?.skipped ? { skipped: placed.skipped } : {}),
      ...(!inactive && placed?.demoted ? { demoted: true as const } : {}),
      ...(view ? { strength: view.strength } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(health.get(row.id)?.worstStatus === "error"
        ? { automationFailing: true as const }
        : {}),
      agentTypes: row.agentTypes?.length ? row.agentTypes : null,
      reach,
      reachCount: reach.length,
    };
  });

  await markRulesWhoseSkillIsOff(items);

  return {
    items,
    agents: walked.map((a) => ({
      agentUserId: a.id,
      name: a.name,
      ...(a.isPersonalAgent ? { synapAi: true as const } : {}),
      runs: reachDelivery(a),
    })),
    lenses: lensIds.map((workspaceId) => ({
      workspaceId,
      roomUsed:
        Math.round((placements.get(workspaceId)?.rulesRoomUsed ?? 0) * 100) /
        100,
    })),
    exceptions: { total: Number(exceptions?.total ?? 0) },
    capped: roster.length > walked.length,
    unreadAgents: new Set(
      [...reachByLens.values()].flatMap((r) => [...r.unread])
    ).size,
    unavailable: [...unavailable],
  };
}
