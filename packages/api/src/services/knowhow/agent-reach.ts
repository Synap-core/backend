/**
 * WHAT REACHES AN AGENT — the skills and rules that reach one agent (in one
 * space, or none), each with where it comes from and how it reaches; and the
 * reverse, which agents one skill or rule reaches now (pod admin's Know-how
 * "Reaches now" and an agent's Knows tab).
 *
 * ── ONE DERIVATION, NEVER A SECOND ONE ─────────────────────────────────────
 * Nothing here decides what an agent receives. It CALLS the doors that do,
 * with the agent's own identity, and reports what they return:
 *
 *   An agent the pod runs (Managed by Synap: the person's Synap AI, the pod's
 *   own agents; `resolveAgentDirection` = `house`) gets its know-how in its
 *   TURN, built by the intelligence service from:
 *     - hub `skills.getSkills` (active, approved): the ONE row read the IS
 *       makes (`dynamic-skill-loader.ts` `fetchApprovedSkills`). Called here
 *       through the same router, as the agent's person, in the space;
 *     - the space brief's `mode: "always"` refs: `buildSpaceBrief`, the one
 *       builder orient serves the IS from;
 *     - the turn's personality: `resolveTurnPersonality`, the one resolution a
 *       chat turn's personality comes from (today: the space's; an agent's
 *       own default arrives with the personalities merge, lane W5a: see
 *       `personalitySlug` below);
 *     - then the IS places each row in a tier: `./turn-tiers.ts`, the one
 *       backend mirror of that placement (pinned to the IS source by
 *       `turn-tiers.is-mirror.tripwire.test.ts`).
 *
 *   An agent that connects from outside (`external`: a computer's agent, an
 *   MCP client) is SENT the standing rules when it starts work: the words of
 *   `readStandingForAgent` (`./standing-for-agent.ts`), the one read the
 *   delivery serves (`./standing-delivery.ts`), with the last send it stamped.
 *   No skill body is sent: it reads a skill only when it loads it
 *   (`synap_load_skill`), from `servableSkillsWhere` — the load door's own
 *   predicate, exported — and only by its slug. An every-turn skill is named
 *   to it at start.
 *
 * ── PRIVACY ─────────────────────────────────────────────────────────────────
 * The read runs AS THE AGENT'S PERSON. A viewer who is not that person never
 * sees the person's own (user-scope) skills: they are counted, not named
 * (`hiddenPersonal`). A space is read only when the viewer can read it.
 */

import { and, db, eq, inArray, skills } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { resolveAgentDirection } from "@synap-core/types/agents";
import {
  isRuleSkill,
  readRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { servableSkillsWhere } from "../capability-briefs/load-skill.js";
import {
  placeTurnSkills,
  type TurnPlacement,
  type TurnSkillRow,
  type TurnTier,
} from "./turn-tiers.js";
import type { ReachSentBy } from "./standing-delivery.js";

const logger = createLogger({ module: "knowhow/agent-reach" });

/**
 * What the IS asks the turn's skills read for (`fetchApprovedSkills`), pinned
 * by `turn-tiers.is-mirror.tripwire.test.ts`. A READ filter, never a write.
 */
export const TURN_SKILLS_READ = { status: "active", approved: true } as const;

/** Where a skill or rule comes from. */
export type ReachFrom =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string }
  | { kind: "person"; userId: string };

export type { ReachSentBy };

/** How an agent receives know-how. */
export type ReachDelivery = "turn" | "connects";

export interface ReachItem {
  /** The skill row (a generated space skill: `generated:<slug>:<space>`). */
  id: string;
  /** `rule` by the one rule predicate (`isRuleSkill`), else `skill`. */
  kind: "skill" | "rule";
  name: string;
  slug: string | null;
  from: ReachFrom;
  /**
   * The personality that loads it in full, when one does. Today a turn wears
   * the space's personality; the agent's own default joins in lane W5a.
   */
  fromPersonality: { slug: string; name: string } | null;
  /**
   * `always`: its words (a rule) or body (a skill) are in every turn;
   * `when-it-fits`: loaded when the work calls for it; `no`: it does not
   * reach this agent (`notBecause` says why).
   */
  reaches: "always" | "when-it-fits" | "no";
  /** A rule the turn names as skipped: over the tier alone, or no room left. */
  skipped?: "too-long" | "no-room";
  /** An always body over its budget, loaded on demand instead. */
  demoted?: true;
  /**
   * Why it does not reach: `agent-type` (it names other agent types),
   * `no-ref` (no slug, so an outside agent cannot load it).
   */
  notBecause?: "agent-type" | "no-ref";
  /**
   * A DRAFT rule (it has holes): never a standing rule, so the turn lists it
   * as a skill to load instead of pushing its words.
   */
  draft?: true;
  /**
   * An agent that connects: the pod sends it this rule's words, and when.
   * `session-start`: in the replies it gets when it starts work (K2 W1);
   * `prompt`: beside every prompt (the bridge); `run`: at each worker run.
   * A record of sending, never of a model following them.
   */
  sentBy?: ReachSentBy;
  /** With `sentBy`: the rule changed after the last words were sent. */
  editedSinceSent?: true;
  /** An every-turn skill: named to it at start, loaded on request. */
  namedAtStart?: true;
  /**
   * Rules only: the rule's FACT skill (the `documents` edge, `services/rules/
   * lineage.ts`) is turned off (not approved, or not active), so the know-how
   * the rule leans on reaches no agent. The rule's own words still reach as
   * `reaches` says: the IS pushes the rule row whatever its fact skill's state.
   */
  blockedBy?: "skill-off";
  /** Rules only, with `blockedBy`: the fact skill that is off. */
  factSkillId?: string;
  /** The turn tier (agents the pod runs only). */
  tier?: TurnTier;
  /** The agent types it is scoped to; null = every agent. */
  agentTypes: string[] | null;
  /** Rules only: guidance or must. */
  strength?: RuleStrength;
  /** Derived at read time from the space (never stored, never editable). */
  generated?: true;
}

export interface AgentReach {
  agent: {
    id: string;
    name: string | null;
    personUserId: string;
    delivery: ReachDelivery;
    agentType: string | null;
  };
  /** The space the read is for (an outside agent: its focus when none given). */
  workspaceId: string | null;
  personality: { slug: string; name: string } | null;
  /** An agent that connects: how standing rules get to it (see `ReachItem`). */
  sentBy?: ReachSentBy;
  /** An agent that connects: when standing rules were last sent to it (ISO). */
  lastSentAt?: string;
  /**
   * An agent that connects: its default personality's words can never be sent
   * to it (`personalityTooLong`, `./standing-delivery.ts`).
   */
  personalityTooLong?: true;
  skills: ReachItem[];
  rules: ReachItem[];
  /** The person's own skills and rules, counted for a viewer who is not them. */
  hiddenPersonal: number;
  /**
   * A read that FAILED, so the answer may be missing what it would add:
   * `space-brief` (the space's always skills), `personality`. Never the same
   * as "none".
   */
  unavailable: Array<"space-brief" | "personality">;
}

/** The row the reach reads: the turn row, plus who owns it. */
type ReachRow = TurnSkillRow & {
  scope?: "pod" | "user" | "workspace" | null;
  workspaceId?: string | null;
  userId?: string | null;
  agentUserId?: string | null;
  metadata?: Record<string, unknown> | null;
  updatedAt?: Date | string | null;
};

/** What the standing read sends an agent that connects, and what it last got. */
export interface ConnectsSends {
  /** The rows the read placed (a sent rule is listed even off the load lens). */
  rows: readonly ReachRow[];
  version: string;
  /** Ids of the rules whose words are sent. */
  rules: readonly string[];
  /** Rules left out of the words, and why. */
  skipped: ReadonlyArray<{ id: string; why: "too-long" | "no-room" }>;
  /** Ids of the every-turn skills named at start. */
  named: readonly string[];
  /** Parts of the read that failed. */
  unavailable: AgentReach["unavailable"];
  /** Its default personality's words can never be sent. */
  personalityTooLong: boolean;
  /** How it gets them, when it last did that way, and the versions sent. */
  sentBy: ReachSentBy;
  lastSentAt: Date | null;
  sentVersions: readonly string[];
}

export interface ReachAgentRow {
  id: string;
  name: string | null;
  createdByUserId: string | null;
  createdVia: string | null;
  isPersonalAgent: boolean | null;
  agentMetadata?: { agentType?: string | null } | null;
  agentType?: string | null;
}

/** How this agent receives know-how: `resolveAgentDirection`, the one rule. */
export function reachDelivery(agent: ReachAgentRow): ReachDelivery {
  return resolveAgentDirection({
    origin: agent.createdVia,
    isPersonalAgent: agent.isPersonalAgent,
  }) === "house"
    ? "turn"
    : "connects";
}

function fromOf(row: ReachRow, fallbackSpace: string | null): ReachFrom {
  if (String(row.id).startsWith("generated:") && fallbackSpace)
    return { kind: "space", workspaceId: fallbackSpace };
  if (row.scope === "workspace" && row.workspaceId)
    return { kind: "space", workspaceId: row.workspaceId };
  if (row.scope === "user") return { kind: "person", userId: row.userId ?? "" };
  return { kind: "pod" };
}

function item(
  row: ReachRow,
  workspaceId: string | null,
  reach: Pick<
    ReachItem,
    | "reaches"
    | "skipped"
    | "demoted"
    | "notBecause"
    | "tier"
    | "sentBy"
    | "editedSinceSent"
    | "namedAtStart"
  >,
  personality: { slug: string; name: string } | null
): ReachItem {
  const rule = isRuleSkill(row);
  return {
    id: row.id,
    kind: rule ? "rule" : "skill",
    name: row.name,
    slug: row.slug ?? null,
    from: fromOf(row, workspaceId),
    fromPersonality: personality,
    ...reach,
    agentTypes:
      Array.isArray(row.agentTypes) && row.agentTypes.length
        ? row.agentTypes
        : null,
    ...(rule ? { strength: readRuleStrength(row.metadata) } : {}),
    // A draft rule is no standing rule: the IS lists it as a skill to load.
    ...(rule &&
    (row.metadata?.rule as { draft?: unknown } | undefined)?.draft === true
      ? { draft: true as const }
      : {}),
    ...(String(row.id).startsWith("generated:")
      ? { generated: true as const }
      : {}),
  };
}

const fromPlacement = (
  p: TurnPlacement
): Pick<ReachItem, "reaches" | "skipped" | "demoted" | "tier"> => ({
  reaches: p.how,
  tier: p.tier,
  ...(p.skipped ? { skipped: p.skipped } : {}),
  ...(p.demoted ? { demoted: true as const } : {}),
});

/**
 * An agent that connects: what it is sent at start, else what it can load by
 * slug. The load door filters nothing by agent type.
 */
function connectsItems(
  rows: readonly ReachRow[],
  workspaceId: string | null,
  sends: ConnectsSends | null
): ReachItem[] {
  const sentRules = new Set(sends?.rules);
  const skipped = new Map(sends?.skipped.map((r) => [r.id, r.why]));
  const named = new Set(sends?.named);
  const byId = new Map(
    rows.filter((r) => r.kind === "instruction").map((r) => [r.id, r])
  );
  for (const r of sends?.rows ?? []) {
    if ((sentRules.has(r.id) || skipped.has(r.id)) && !byId.has(r.id))
      byId.set(r.id, r);
  }
  // Changed since the words last went out. A stamp of the CURRENT version
  // proves it has today's words, whatever else touched the row since.
  const lastSentAt = sends?.lastSentAt;
  const hasCurrent = sends?.sentVersions.includes(sends.version);
  const edited = (r: ReachRow): boolean =>
    !hasCurrent &&
    Boolean(lastSentAt && r.updatedAt) &&
    new Date(r.updatedAt!).getTime() > lastSentAt!.getTime();

  return [...byId.values()].map((r) => {
    const why = skipped.get(r.id);
    return item(
      r,
      workspaceId,
      sentRules.has(r.id)
        ? {
            reaches: "always",
            sentBy: sends!.sentBy,
            ...(edited(r) ? { editedSinceSent: true as const } : {}),
          }
        : why
          ? { reaches: "when-it-fits", skipped: why }
          : named.has(r.id)
            ? { reaches: "when-it-fits", namedAtStart: true }
            : r.slug
              ? { reaches: "when-it-fits" }
              : { reaches: "no", notBecause: "no-ref" },
      null
    );
  });
}

/**
 * The PURE half: rows + what the turn reads → items. Exported so a test can
 * drive it from real door output with nothing hand-built in between.
 */
export function reachItemsFor(input: {
  delivery: ReachDelivery;
  rows: readonly ReachRow[];
  workspaceId: string | null;
  agentType?: string;
  spaceAlwaysSlugs?: readonly string[];
  personality?: { slug: string; name: string; skills: string[] } | null;
  /** An agent that connects: what the standing read sends it. */
  sends?: ConnectsSends | null;
}): { items: ReachItem[]; rulesRoomUsed?: number } {
  const { rows, workspaceId } = input;
  if (input.delivery === "connects") {
    return { items: connectsItems(rows, workspaceId, input.sends ?? null) };
  }
  const tiers = placeTurnSkills({
    rows,
    ...(input.agentType ? { agentType: input.agentType } : {}),
    spaceAlwaysSlugs: input.spaceAlwaysSlugs ?? [],
    personality: input.personality ?? null,
  });
  const persona = input.personality
    ? { slug: input.personality.slug, name: input.personality.name }
    : null;
  const out: ReachItem[] = [];
  for (const r of rows) {
    const placed = tiers.placed.get(r.id);
    const byPersonality = tiers.personality.has(r.id) ? persona : null;
    if (placed) {
      out.push(item(r, workspaceId, fromPlacement(placed), byPersonality));
    } else if (tiers.otherAgentTypes.has(r.id)) {
      out.push(
        item(r, workspaceId, { reaches: "no", notBecause: "agent-type" }, null)
      );
    }
    // A code skill no personality names is a tool, not know-how: left out.
  }
  return { items: out, rulesRoomUsed: tiers.rulesRoomUsed };
}

/**
 * Mark each rule whose fact skill is turned off, from the REAL turn-on state:
 * the fact skill's `approved` and `status` (what the IS's read filters on,
 * {@link TURN_SKILLS_READ}). Membership from the edge, never the JSONB copy.
 * Only the state and the id are read: never the skill's name.
 */
export async function markRulesWhoseSkillIsOff(
  items: Array<Pick<ReachItem, "id" | "kind" | "blockedBy" | "factSkillId">>
): Promise<void> {
  const rules = items.filter((it) => it.kind === "rule");
  if (rules.length === 0) return;
  const { readRuleFactSkillIdsBulk } = await import("../rules/lineage.js");
  const facts = await readRuleFactSkillIdsBulk(rules.map((r) => r.id));
  if (facts.size === 0) return;
  const states = await db
    .select({
      id: skills.id,
      approved: skills.approved,
      status: skills.status,
    })
    .from(skills)
    .where(inArray(skills.id, [...new Set(facts.values())]));
  const off = new Set(
    states
      .filter(
        (s) =>
          s.approved !== TURN_SKILLS_READ.approved ||
          s.status !== TURN_SKILLS_READ.status
      )
      .map((s) => s.id)
  );
  for (const rule of rules) {
    const factId = facts.get(rule.id);
    if (factId && off.has(factId)) {
      rule.blockedBy = "skill-off";
      rule.factSkillId = factId;
    }
  }
}

/** The agent-reach doors' failures, as the router maps them. */
export class ReachNotFound extends Error {}

/**
 * The agent, through THE roster floor (`queryAgentUsers`): an agent the
 * viewer cannot list is not found. Also the standing delivery's read of the
 * calling agent (`standing-delivery.ts`).
 */
export async function loadAgent(
  viewerUserId: string,
  agentUserId: string
): Promise<ReachAgentRow | null> {
  const { queryAgentUsers } = await import("../../routers/agent-users.js");
  const roster = (await queryAgentUsers({ userId: viewerUserId }, [], {
    includeComputers: false,
    ids: [agentUserId],
  })) as unknown as ReachAgentRow[];
  return roster.find((a) => a.id === agentUserId) ?? null;
}

/**
 * The turn's row read and space refs, through the IS's own doors, as the
 * agent's person: the same for every agent of that person in that space.
 * Under a key grant (`runWithGrant`), the row read applies it itself (hub
 * `skills.getSkills`, EXECUTABLE_SKILLS): the standing read runs it there.
 */
async function readTurnRows(
  personUserId: string,
  workspaceId: string | null
): Promise<{
  rows: ReachRow[];
  spaceAlwaysSlugs: string[];
  unavailable: AgentReach["unavailable"];
}> {
  const unavailable: AgentReach["unavailable"] = [];
  const { createHubProtocolCallerContext } =
    await import("../../routers/hub-protocol/utils.js");
  const ctx = await createHubProtocolCallerContext(
    personUserId,
    ["hub-protocol.read"],
    workspaceId
  );

  // THE row read of an agent turn: hub `skills.getSkills` with what the IS
  // passes (`fetchApprovedSkills`: `status: "active"`, `approved: true`, the
  // space). A failure throws: with no rows there is no answer, never an empty
  // one.
  const rowsRead = (async () => {
    const { skillsRouter: hubSkills } =
      await import("../../routers/hub-protocol/skills.js");
    return (await hubSkills.createCaller(ctx as never).getSkills({
      userId: personUserId,
      ...(workspaceId ? { workspaceId } : {}),
      ...TURN_SKILLS_READ,
    })) as unknown as ReachRow[];
  })();

  // The space's `always` refs, from the one brief builder orient serves the
  // IS from (`buildSpaceBrief`, what `fetchSpaceAlwaysSkillSlugs` reads).
  const briefRead = workspaceId
    ? (async () => {
        const [{ hubProtocolRouter }, { buildSpaceBrief }] = await Promise.all([
          import("../../routers/hub-protocol/index.js"),
          import("../discover/space-brief.js"),
        ]);
        const brief = await buildSpaceBrief({
          caller: hubProtocolRouter.createCaller(ctx as never),
          userId: personUserId,
          scopes: ["hub-protocol.read"],
          workspaceId,
        });
        if (!brief || "status" in brief) {
          unavailable.push("space-brief");
          return [];
        }
        return (brief.skills ?? [])
          .filter((s) => s.mode === "always")
          .map((s) => s.slug);
      })().catch(() => {
        unavailable.push("space-brief");
        return [] as string[];
      })
    : Promise.resolve([] as string[]);

  const [rows, spaceAlwaysSlugs] = await Promise.all([rowsRead, briefRead]);
  return { rows, spaceAlwaysSlugs, unavailable };
}

/** What a turn, or a connected agent, takes from the personality it wears. */
export type WornPersonality = {
  slug: string;
  name: string;
  skills: string[];
  instructions: string;
  contextRefs: { kind: string; id: string }[];
  toolEmphasis: string[];
};

/**
 * Who wears the personality:
 *   - `agentUserId`: an agent that connects. Outside a hand it wears ITS OWN
 *     default personality (`users.agent_role`), or none, never the space's
 *     (founder decision k2-persona-outside-hand, 25 Dec 2026);
 *   - `worn`: a turn whose door already resolved it (a pick, the channel's),
 *     or that wears none (a playbook run): nothing is read;
 *   - null: a chat turn with no pick and no channel.
 */
export type PersonalityWearer =
  { agentUserId: string } | { worn: WornPersonality | null } | null;

/** The personality a turn wears ({@link PersonalityWearer}). */
async function readWornPersonality(
  personUserId: string,
  workspaceId: string | null,
  wearer: PersonalityWearer
): Promise<{
  personality: WornPersonality | null;
  unavailable: AgentReach["unavailable"];
  missingPersonality?: string;
}> {
  if (wearer && "worn" in wearer)
    return { personality: wearer.worn, unavailable: [] };
  try {
    const { resolveTurnPersonality, agentDefaultPersonality } =
      await import("../personalities/personalities.js");
    let worn: WornPersonality | null;
    let missing: string | undefined;
    if (wearer) {
      worn = await agentDefaultPersonality(wearer.agentUserId, personUserId);
    } else {
      const res = await resolveTurnPersonality({
        userId: personUserId,
        workspaceId,
      });
      worn = res.ok ? res.personality : null;
      missing = res.ok ? res.missing : undefined;
    }
    return {
      personality: worn
        ? {
            slug: worn.slug,
            name: worn.name,
            skills: worn.skills,
            instructions: worn.instructions,
            contextRefs: worn.contextRefs,
            toolEmphasis: worn.toolEmphasis,
          }
        : null,
      unavailable: [],
      ...(missing ? { missingPersonality: missing } : {}),
    };
  } catch {
    return { personality: null, unavailable: ["personality"] };
  }
}

/**
 * A turn's inputs: the rows and space refs, and the personality worn.
 *
 * @param turnRows the rows, when the caller already reads them (one request).
 */
export async function readTurnInputs(
  personUserId: string,
  workspaceId: string | null,
  wearer: PersonalityWearer = null,
  turnRows?: ReturnType<typeof readTurnRows>
): Promise<{
  rows: ReachRow[];
  spaceAlwaysSlugs: string[];
  personality: WornPersonality | null;
  unavailable: AgentReach["unavailable"];
  /** A chosen personality the person can no longer wear: read, and not found. */
  missingPersonality?: string;
}> {
  const [turn, worn] = await Promise.all([
    turnRows ?? readTurnRows(personUserId, workspaceId),
    readWornPersonality(personUserId, workspaceId, wearer),
  ]);
  return {
    rows: turn.rows,
    spaceAlwaysSlugs: turn.spaceAlwaysSlugs,
    personality: worn.personality,
    unavailable: [...turn.unavailable, ...worn.unavailable],
    ...(worn.missingPersonality
      ? { missingPersonality: worn.missingPersonality }
      : {}),
  };
}

/** What an outside agent can load: the load door's predicate, its lens. */
async function readConnectsRows(
  personUserId: string,
  workspaceId: string | null
): Promise<ReachRow[]> {
  return (await db
    .select()
    .from(skills)
    .where(
      servableSkillsWhere(
        personUserId,
        workspaceId ? { workspaceId } : undefined
      )
    )) as unknown as ReachRow[];
}

/**
 * What reaches one agent, in one space (or none).
 *
 * @throws ReachNotFound when the viewer cannot list the agent or read the space.
 */
export async function readAgentReach(input: {
  viewerUserId: string;
  agentUserId: string;
  workspaceId?: string | null;
}): Promise<AgentReach> {
  const agent = await loadAgent(input.viewerUserId, input.agentUserId);
  if (!agent) throw new ReachNotFound("Agent not found");
  return readReachForAgent({ ...input, agent });
}

/**
 * What the pod sends an agent that connects, in one space (or none): THE
 * standing read and the served stamps. No key grant: this is what is sent to
 * the agent, not what one of its keys may read now.
 */
async function readConnectsSends(
  agent: ReachAgentRow,
  personUserId: string,
  workspaceId: string | null,
  turnRows: ReturnType<typeof readTurnRows>
): Promise<ConnectsSends | null> {
  const [
    { readStandingForAgent },
    { readStandingSent, personalityTooLong, STANDING_SKILLS_NAMED },
  ] = await Promise.all([
    import("./standing-for-agent.js"),
    import("./standing-delivery.js"),
  ]);
  const inputs = readTurnInputs(
    personUserId,
    workspaceId,
    { agentUserId: agent.id },
    turnRows
  );
  const [read, turn, sent] = await Promise.all([
    readStandingForAgent({
      agent,
      workspaceId,
      grant: null,
      keyPersonUserId: personUserId,
      readInputs: () => inputs,
    }),
    inputs,
    readStandingSent(agent.id),
  ]);
  if (!read.served) return null;
  const { standing } = read;
  return {
    rows: turn.rows,
    version: standing.version,
    rules: standing.rules.map((r) => r.id),
    skipped: standing.skipped,
    named: standing.everyTurnSkills
      .slice(0, STANDING_SKILLS_NAMED)
      .map((s) => s.id),
    unavailable: standing.unavailable,
    personalityTooLong: personalityTooLong(standing),
    ...sent,
  };
}

/**
 * One request's reads. A turn's inputs depend on the PERSON and the SPACE
 * only, never on which of that person's agents asks, so each pair is read once
 * however many agents (and, for the overview, skills) are answered from it.
 */
export function createReachReads(viewerUserId: string) {
  const once = <T>(read: (...key: string[]) => Promise<T>) => {
    const held = new Map<string, Promise<T>>();
    return (...key: string[]): Promise<T> => {
      const k = key.join("|");
      let hit = held.get(k);
      if (!hit) {
        hit = read(...key);
        held.set(k, hit);
      }
      return hit;
    };
  };
  const turnRows = once((person, space) =>
    readTurnRows(person!, space || null)
  );
  const sends = new Map<string, Promise<ConnectsSends | null>>();
  return {
    viewerUserId,
    turn: once((person, space) =>
      readTurnInputs(person!, space || null, null, turnRows(person!, space!))
    ),
    /** What the standing read sends one connected agent (null: nothing). */
    sends: (
      agent: ReachAgentRow,
      person: string,
      space: string
    ): Promise<ConnectsSends | null> => {
      const key = `${agent.id}|${space}`;
      let hit = sends.get(key);
      if (!hit) {
        hit = readConnectsSends(
          agent,
          person,
          space || null,
          turnRows(person, space)
        );
        sends.set(key, hit);
      }
      return hit;
    },
    connects: once((person, space) => readConnectsRows(person!, space || null)),
    canReadSpace: once(async (space) => {
      const { canRead, userPrincipal } = await import("../../access/door.js");
      return canRead(userPrincipal(viewerUserId), { workspace: space! });
    }),
    /** The load door's lens with no explicit space: the agent's declared focus. */
    focus: once(async (agentId) => {
      const { getAgentFocusWorkspaceId } =
        await import("../agent-identity-service.js");
      return (await getAgentFocusWorkspaceId(agentId!)) ?? null;
    }),
  };
}

export type ReachReads = ReturnType<typeof createReachReads>;

/**
 * Whether a connected agent's default personality can never be sent to it, in
 * its focus space: `AgentReach.personalityTooLong`, for a caller that lists
 * agents (`personalities.usedBy`). A read that fails marks nothing.
 */
export async function readPersonalityTooLong(
  viewerUserId: string,
  agent: ReachAgentRow
): Promise<boolean> {
  const reads = createReachReads(viewerUserId);
  try {
    const sends = await reads.sends(
      agent,
      agent.createdByUserId ?? agent.id,
      (await reads.focus(agent.id)) ?? ""
    );
    return sends?.personalityTooLong ?? false;
  } catch (err) {
    logger.warn({ err, agentUserId: agent.id }, "standing read failed");
    return false;
  }
}

/**
 * What one agent receives, before the rule marks and the privacy floor.
 * THE per-agent derivation: the agent page, "Reaches now" and the Know-how
 * overview all answer from it.
 */
async function computeReach(
  reads: ReachReads,
  agent: ReachAgentRow,
  requestedWorkspaceId: string | null
) {
  const personUserId = agent.createdByUserId ?? agent.id;
  const delivery = reachDelivery(agent);
  const agentType = agent.agentType ?? agent.agentMetadata?.agentType ?? null;

  let workspaceId = requestedWorkspaceId;
  if (!workspaceId && delivery === "connects") {
    workspaceId = await reads.focus(agent.id);
  }
  if (workspaceId && !(await reads.canReadSpace(workspaceId))) {
    throw new ReachNotFound("Space not found");
  }

  let reached: ReturnType<typeof reachItemsFor>;
  let personality: AgentReach["personality"] = null;
  let unavailable: AgentReach["unavailable"] = [];
  let lastSentAt: string | undefined;
  let tooLong = false;
  let sentBy: ReachSentBy | undefined;
  if (delivery === "turn") {
    const turn = await reads.turn(personUserId, workspaceId ?? "");
    unavailable = turn.unavailable;
    personality = turn.personality
      ? { slug: turn.personality.slug, name: turn.personality.name }
      : null;
    reached = reachItemsFor({
      delivery,
      rows: turn.rows,
      workspaceId,
      ...(agentType ? { agentType } : {}),
      spaceAlwaysSlugs: turn.spaceAlwaysSlugs,
      personality: turn.personality,
    });
  } else {
    const [rows, sends] = await Promise.all([
      reads.connects(personUserId, workspaceId ?? ""),
      reads.sends(agent, personUserId, workspaceId ?? ""),
    ]);
    // A part of the standing read that failed may hide an every-turn skill.
    unavailable = sends?.unavailable ?? [];
    lastSentAt = sends?.lastSentAt?.toISOString();
    tooLong = sends?.personalityTooLong ?? false;
    sentBy = sends?.sentBy;
    reached = reachItemsFor({ delivery, rows, workspaceId, sends });
  }
  return {
    personUserId,
    delivery,
    agentType,
    workspaceId,
    personality,
    unavailable,
    ...(sentBy ? { sentBy } : {}),
    ...(lastSentAt ? { lastSentAt } : {}),
    ...(tooLong ? { personalityTooLong: true as const } : {}),
    ...reached,
  };
}

/** PRIVACY: the person's own rows, named only to the person. */
function namedTo(
  viewerUserId: string,
  personUserId: string,
  items: ReachItem[]
): ReachItem[] {
  return viewerUserId === personUserId
    ? items
    : items.filter((it) => it.from.kind !== "person");
}

async function readReachForAgent(input: {
  viewerUserId: string;
  agent: ReachAgentRow;
  workspaceId?: string | null;
}): Promise<AgentReach> {
  const { agent } = input;
  const reach = await computeReach(
    createReachReads(input.viewerUserId),
    agent,
    input.workspaceId ?? null
  );
  await markRulesWhoseSkillIsOff(reach.items);
  const visible = namedTo(input.viewerUserId, reach.personUserId, reach.items);
  return {
    agent: {
      id: agent.id,
      name: agent.name,
      personUserId: reach.personUserId,
      delivery: reach.delivery,
      agentType: reach.agentType,
    },
    workspaceId: reach.workspaceId,
    personality: reach.personality,
    ...(reach.sentBy ? { sentBy: reach.sentBy } : {}),
    ...(reach.lastSentAt ? { lastSentAt: reach.lastSentAt } : {}),
    ...(reach.personalityTooLong ? { personalityTooLong: true as const } : {}),
    skills: visible.filter((it) => it.kind === "skill"),
    rules: visible.filter((it) => it.kind === "rule"),
    hiddenPersonal: reach.items.length - visible.length,
    unavailable: reach.unavailable,
  };
}

/** Where a stored skill or rule applies. */
export function appliesIn(row: {
  scope?: string | null;
  workspaceId?: string | null;
  userId: string;
}): ReachesNow["spaces"] {
  return row.scope === "workspace" && row.workspaceId
    ? { kind: "space", workspaceId: row.workspaceId }
    : row.scope === "user"
      ? { kind: "person", userId: row.userId }
      : { kind: "everywhere" };
}

/** The agents the viewer can list. */
export async function readRoster(
  viewerUserId: string
): Promise<ReachAgentRow[]> {
  const { queryAgentUsers } = await import("../../routers/agent-users.js");
  return (await queryAgentUsers({ userId: viewerUserId }, [], {
    includeComputers: false,
  })) as unknown as ReachAgentRow[];
}

/** Where one agent's turn put one row (its tier included). */
export type TurnHit = Pick<
  ReachItem,
  "reaches" | "tier" | "skipped" | "demoted"
>;

/**
 * For each skill or rule: the agents of `agents` it reaches in one space (or
 * none), each read once. `unread` names the agents whose read failed.
 *
 * `turnHits`, `rulesRoomUsed` and `unavailable` come from the same reads, for
 * the agents the pod runs only: where each turn put each row, how full each
 * turn's rules tier is, and the parts of a turn that could not be read.
 */
export async function collectReach(
  reads: ReachReads,
  agents: readonly ReachAgentRow[],
  workspaceId: string | null
): Promise<{
  hits: Map<string, ReachesNow["agents"]>;
  unread: Set<string>;
  turnHits: Map<string, TurnHit[]>;
  rulesRoomUsed: number[];
  unavailable: Set<AgentReach["unavailable"][number]>;
}> {
  const unread = new Set<string>();
  const rulesRoomUsed: number[] = [];
  const unavailable = new Set<AgentReach["unavailable"][number]>();
  const read: Array<{
    agent: ReachAgentRow;
    delivery: ReachDelivery;
    items: ReachItem[];
    lastSentAt?: string | undefined;
  }> = [];
  for (const agent of agents) {
    try {
      const reach = await computeReach(reads, agent, workspaceId);
      if (reach.rulesRoomUsed !== undefined)
        rulesRoomUsed.push(reach.rulesRoomUsed);
      reach.unavailable.forEach((u) => unavailable.add(u));
      // A personal skill is visible only to its person, so only its person
      // reads this; for their own agents it is not hidden.
      read.push({
        agent,
        delivery: reach.delivery,
        items: namedTo(reads.viewerUserId, reach.personUserId, reach.items),
        lastSentAt: reach.lastSentAt,
      });
    } catch {
      unread.add(agent.id);
    }
  }
  await markRulesWhoseSkillIsOff(read.flatMap((r) => r.items));

  const hits = new Map<string, ReachesNow["agents"]>();
  const turnHits = new Map<string, TurnHit[]>();
  for (const { agent, delivery, items, lastSentAt } of read) {
    for (const hit of items) {
      if (hit.reaches === "no") continue;
      if (delivery === "turn")
        turnHits.set(hit.id, [...(turnHits.get(hit.id) ?? []), hit]);
      const list = hits.get(hit.id) ?? [];
      hits.set(hit.id, list);
      list.push({
        agentUserId: agent.id,
        name: agent.name,
        ...(agent.isPersonalAgent ? { synapAi: true as const } : {}),
        delivery,
        reaches: hit.reaches,
        ...(hit.skipped ? { skipped: hit.skipped } : {}),
        ...(hit.demoted ? { demoted: true as const } : {}),
        ...(hit.sentBy ? { sentBy: hit.sentBy } : {}),
        ...(hit.sentBy && lastSentAt ? { lastSentAt } : {}),
        ...(hit.editedSinceSent ? { editedSinceSent: true as const } : {}),
        ...(hit.namedAtStart ? { namedAtStart: true as const } : {}),
        ...(hit.blockedBy
          ? { blockedBy: hit.blockedBy, factSkillId: hit.factSkillId }
          : {}),
      });
    }
  }
  return { hits, unread, turnHits, rulesRoomUsed, unavailable };
}

/** The most agents one "Reaches now" read walks. */
export const REACHES_NOW_AGENT_CAP = 50;

export interface ReachesNow {
  skillId: string;
  kind: "skill" | "rule";
  /**
   * The spaces it applies in: every space (a pod-wide one), its own space, or
   * only its person's work (a personal one, in every space they work in).
   */
  spaces:
    | { kind: "everywhere" }
    | { kind: "space"; workspaceId: string }
    | { kind: "person"; userId: string };
  /** Each agent it reaches now, read in that space (or none). */
  agents: Array<{
    agentUserId: string;
    name: string | null;
    /**
     * A person's own Synap AI (`isPersonalAgent`), drawn as the AI tile,
     * the way the Agents list draws it (one object, one look). Absent: any
     * other agent.
     */
    synapAi?: true;
    delivery: ReachDelivery;
    reaches: "always" | "when-it-fits";
    skipped?: "too-long" | "no-room";
    demoted?: true;
    /** See `ReachItem.sentBy`. */
    sentBy?: ReachSentBy;
    /** With `sentBy`: when standing rules were last sent to it (ISO). */
    lastSentAt?: string;
    editedSinceSent?: true;
    namedAtStart?: true;
    /** A rule whose fact skill is off (see `ReachItem.blockedBy`). */
    blockedBy?: "skill-off";
    factSkillId?: string;
  }>;
  /** True when the roster was longer than {@link REACHES_NOW_AGENT_CAP}. */
  capped: boolean;
  /** Agents whose read failed: never counted as "not reached". */
  unreadAgents: number;
}

/**
 * Which agents (and spaces) one skill or rule reaches now: every agent the
 * viewer can list, each read through {@link readAgentReach}'s own derivation
 * in the skill's space (or none, for a pod-wide or personal one).
 *
 * @throws ReachNotFound when the viewer cannot see the skill.
 */
export async function readReachesNow(input: {
  viewerUserId: string;
  skillId: string;
}): Promise<ReachesNow> {
  const [row] = await db
    .select({
      id: skills.id,
      name: skills.name,
      slug: skills.slug,
      category: skills.category,
      metadata: skills.metadata,
      scope: skills.scope,
      workspaceId: skills.workspaceId,
      userId: skills.userId,
    })
    .from(skills)
    .where(eq(skills.id, input.skillId))
    .limit(1);
  // The viewer's floor: the one skill predicate. OWNER-FACING, so an expired
  // rule is shown (it reaches no one). A space's skill is looked for in every
  // space the viewer can see (its own, or one it is shared with).
  const [seen] = row
    ? await db
        .select({ id: skills.id })
        .from(skills)
        .where(
          and(
            eq(skills.id, row.id),
            visibleSkillsWhere(input.viewerUserId, undefined, {
              includeExpired: true,
              ...(row.scope === "workspace" ? { allSpaces: true } : {}),
            })
          )
        )
        .limit(1)
    : [];
  if (!row || !seen) throw new ReachNotFound("Skill not found");

  const spaces = appliesIn(row);
  const lens = spaces.kind === "space" ? spaces.workspaceId : null;

  const roster = await readRoster(input.viewerUserId);
  const walked = roster.slice(0, REACHES_NOW_AGENT_CAP);
  const { hits, unread } = await collectReach(
    createReachReads(input.viewerUserId),
    walked,
    lens
  );
  return {
    skillId: row.id,
    kind: isRuleSkill(row) ? "rule" : "skill",
    spaces,
    agents: hits.get(row.id) ?? [],
    capped: roster.length > walked.length,
    unreadAgents: unread.size,
  };
}
