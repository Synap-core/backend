/**
 * THE KNOW-HOW OVERVIEW — every skill and rule the viewer can see, each with
 * how it is delivered, why, and which agents it reaches now. One read for pod
 * admin's Know-how screens.
 *
 * ── NOTHING IS DERIVED HERE TWICE ──────────────────────────────────────────
 * Everything comes from `collectReach` (what `knowhow.reachesNow` answers
 * from), so a row's agents and its own "Reaches now" cannot differ. Its
 * delivery, `skipped` and `demoted`, and each lens's room, are read off the
 * turns of the agents the pod runs: never from a placement of this file's own,
 * which would describe a turn no agent has. So an item no such turn holds is
 * `when-it-fits`, with nothing skipped.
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
  type TurnSkillRow,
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
 * What one agent gets of one item.
 *   - `pushed`: in every turn, or (an agent that connects) sent at start.
 *   - `on-request`: loaded when the work calls for it, or when the agent asks.
 *   - `not-sent`: it applies, but the turn leaves its words out (no room).
 */
export type AgentDelivery = "pushed" | "on-request" | "not-sent";

export interface KnowhowItem {
  id: string;
  kind: "skill" | "rule";
  name: string;
  slug: string | null;
  /** The skill row's own description: what a search also matches. */
  description: string | null;
  /** When it is used: the space's "when" line, else its description. */
  when: string | null;
  /** A skill with neither: nothing tells an agent when to load it. */
  noTrigger?: true;
  appliesIn: ReachesNow["spaces"];
  delivery: KnowhowDelivery;
  /** Empty unless `delivery` is `every-turn`. */
  everyTurnBecause: EveryTurnCause[];
  /** Every turn it applies to leaves its words out: too long, or no room. */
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
   * own. `roomUsed`: the fullest rules tier among the turns read there, 0 to
   * 1; absent when no turn was read. `unavailable`: an agent's read failed
   * there, so this lens and its items may be missing what it would add.
   */
  lenses: Array<{
    workspaceId: string | null;
    roomUsed?: number;
    unavailable?: true;
  }>;
  /**
   * The live exceptions the viewer can see (`governanceRules.listAll`), and
   * how many of them carry each verdict (the Exceptions page's Type filter).
   */
  exceptions: {
    total: number;
    byVerdict: { auto: number; propose: number; deny: number };
  };
  /**
   * True when the roster was longer than the walk's cap: reach is then read
   * for the first `agents.length` of `agentsTotal` agents.
   */
  capped: boolean;
  /** Every agent of the viewer's roster, walked or not. */
  agentsTotal: number;
  unreadAgents: number;
  unavailable: AgentReach["unavailable"];
}

type Row = typeof skills.$inferSelect;

export async function readKnowhowOverview(input: {
  viewerUserId: string;
  access: AccessContext;
}): Promise<KnowhowOverview> {
  const { viewerUserId } = input;

  const [rows, spaces, personalities, roster, exceptionRows] =
    await Promise.all([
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
        .select({ verdict: governanceRules.verdict, total: count() })
        .from(governanceRules)
        .where(
          and(
            activeRulePredicate(),
            userVisibleWhere(governanceRules.workspaceId, viewerUserId)
          )
        )
        .groupBy(governanceRules.verdict),
    ]);
  const byVerdict = { auto: 0, propose: 0, deny: 0 };
  for (const r of exceptionRows) byVerdict[r.verdict] = Number(r.total);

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
  // A lens with no item of its own is read for its turns only.
  const inTurn = walked.filter((a) => reachDelivery(a) === "turn");
  const itemLenses = new Set(rows.map(homeOf));
  const reachByLens = new Map<
    string | null,
    Awaited<ReturnType<typeof collectReach>>
  >();

  // One lens at a time: each is a turn's worth of reads. A read that fails is
  // caught there (`unread`), so one space never fails the whole overview.
  for (const lens of lensIds) {
    reachByLens.set(
      lens,
      await collectReach(reads, itemLenses.has(lens) ? walked : inTurn, lens)
    );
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
    const turns = reachByLens.get(home)?.turnHits.get(row.id) ?? [];
    // Left out only when EVERY turn it applies to leaves it out.
    const skipped =
      turns.length && turns.every((t) => t.skipped)
        ? turns.some((t) => t.skipped === "too-long")
          ? "too-long"
          : "no-room"
        : undefined;
    const demoted = turns.length > 0 && turns.every((t) => t.demoted);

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
      // (A worn personality is its own cause, added below.)
      if (
        turns.some((t) => t.reaches === "always" && t.tier !== "personality")
      ) {
        because.push(
          home ? { kind: "space", workspaceId: home } : { kind: "pod" }
        );
      }
      // Spaces that declare a pod-wide skill "always".
      for (const [lens, { turnHits }] of reachByLens) {
        if (
          lens &&
          lens !== home &&
          turnHits.get(row.id)?.some((t) => t.tier === "space")
        )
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
      description: row.description?.trim() || null,
      when,
      ...(!rule && !when ? { noTrigger: true as const } : {}),
      appliesIn: appliesIn(row),
      delivery: inactive ?? (because.length ? "every-turn" : "when-it-fits"),
      everyTurnBecause: because,
      ...(!inactive && skipped ? { skipped } : {}),
      ...(!inactive && demoted ? { demoted: true as const } : {}),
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
    lenses: [...reachByLens].map(([workspaceId, r]) => ({
      workspaceId,
      ...(r.rulesRoomUsed.length
        ? { roomUsed: Math.round(Math.max(...r.rulesRoomUsed) * 100) / 100 }
        : {}),
      ...(r.unread.size ? { unavailable: true as const } : {}),
    })),
    exceptions: {
      total: byVerdict.auto + byVerdict.propose + byVerdict.deny,
      byVerdict,
    },
    capped: roster.length > walked.length,
    agentsTotal: roster.length,
    unreadAgents: new Set(
      [...reachByLens.values()].flatMap((r) => [...r.unread])
    ).size,
    unavailable: [
      ...new Set([...reachByLens.values()].flatMap((r) => [...r.unavailable])),
    ],
  };
}
