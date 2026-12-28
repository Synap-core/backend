/**
 * THE STANDING READ (K2 W0) — what an agent the pod does NOT run (Claude
 * Code, Codex, Hermes, any MCP client with a key) is served of the pod's
 * standing rules, and which every-turn skills it is told to load.
 *
 * ── ONE DERIVATION, NEVER A SECOND ONE ─────────────────────────────────────
 * Synap AI's turn gets its standing rules from the intelligence service's
 * skill block. This read builds the SAME block from the SAME inputs:
 *   - `readTurnInputs` (`./agent-reach.ts`): hub `skills.getSkills` (the row
 *     read a turn makes), the space brief's `always` refs, the personality;
 *   - `placeTurnSkills` (`./turn-tiers.ts`), the one mirror of the IS
 *     placement, with THIS agent's type;
 *   - its `standingText`: the IS header and rule lines, rendered there and
 *     only there (pinned to the IS source by the mirror tripwire).
 * So `text` is byte for byte the STANDING RULES section a pod-run turn of this
 * agent's type, person and space receives. Know-how's reach of a connected
 * agent reads it too (`./agent-reach.ts`, K2 W2).
 *
 * What differs from a turn, on purpose:
 *   - personality (founder decision k2-persona-outside-hand, 25 Dec 2026):
 *     outside a hand, a connected agent wears its OWN default
 *     (`users.agent_role`) or none, never the space's. Its words are served
 *     beside `text`, never inside it. A role handed with a piece of work wins
 *     over it for that work;
 *   - every-turn skills (the space's, core DNA, the personality's) are NAMES
 *     and load refs, never bodies: the budget is the 2,000-token rules tier,
 *     not the 6,000-token block. A seeded `system/*` always-on row is left
 *     out: the system reflexes reach a connected agent through its own doors.
 *
 * ── SECURITY (design k2 §2 C) ──────────────────────────────────────────────
 *   1. Served only when the key could read skills by its normal door: the
 *      `synap_load_skill` fence (LOAD_SKILL). Else refused: `grant`.
 *   2. The rows are read INSIDE the key's grant (`runWithGrant`), so the row
 *      door applies its own fence (EXECUTABLE_SKILLS): a space rule outside
 *      the grant's places is dropped, and a place no scope reaches is refused
 *      (`grant`), never answered with an empty list. No second fence is
 *      written here.
 *   3. Served only when the key's person IS the agent's person, else refused:
 *      `person`. The rows, the space brief and the personality are all read as
 *      the agent's person, so anything less would hand them to someone else.
 *   4. Never for an agent the pod runs (`house`): the IS already pushes these
 *      words into its turn; served again, they would arrive twice.
 *
 * NOT here: delivery (the `synap_standing` tool and the session/orient
 * replies) and the served stamp (`./standing-delivery.ts`), any UI.
 */

import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { runWithGrant, type KeyGrant } from "@synap/database";
import {
  readRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import {
  isFencedGrant,
  LOAD_SKILL,
  mcpToolAllowed,
} from "../../access/grant-door-fence.js";
import {
  reachDelivery,
  readTurnInputs,
  type AgentReach,
  type ReachAgentRow,
} from "./agent-reach.js";
import { placeTurnSkills, type TurnTier } from "./turn-tiers.js";

/** Why nothing is served. */
export type StandingRefusal = "house-agent" | "grant" | "person";

export interface Standing {
  /** A hash of every other field here: it moves when any of them does. */
  version: string;
  /** The STANDING RULES section, as the IS writes it ("" when none). */
  text: string;
  /** The rules whose words are in `text`. */
  rules: Array<{ id: string; name: string; strength: RuleStrength }>;
  /** Rules whose words did NOT fit the tier (the IS names them skipped). */
  skipped: Array<{ id: string; name: string; why: "too-long" | "no-room" }>;
  /**
   * The agent's OWN default personality, with its words; null when it has
   * none, or one its person can no longer wear (archived). HAND PRECEDENCE: a
   * role handed with a piece of work (`handedToYou` on orient, the session
   * roster) wins over this one for that work; this is how the agent works
   * outside a hand. A failed read is null AND `unavailable: personality`.
   */
  personality: { slug: string; name: string; instructions: string } | null;
  /** Skills a turn carries every time: named, loaded on request. */
  everyTurnSkills: Array<{
    id: string;
    name: string;
    /** Its `synap_load_skill` ref; null when it has none (a derived skill). */
    ref: string | null;
    why: "space" | "core" | "personality";
  }>;
  /** A part that could not be read: never the same as "none". */
  unavailable: AgentReach["unavailable"];
}

export type StandingRead =
  | { served: false; why: StandingRefusal }
  | { served: true; standing: Standing };

type EveryTurnTier = Standing["everyTurnSkills"][number]["why"];
const isEveryTurnTier = (t: TurnTier): t is EveryTurnTier =>
  t === "space" || t === "core" || t === "personality";

/**
 * What an agent that connects is served of the standing rules, in one space
 * (or none), for the key calling: exactly the bytes a pod-run turn of its
 * type receives, plus a version stamp. See the file head for the fences.
 *
 * @param grant the calling key's grant (null: no key grant).
 * @param keyPersonUserId the person the calling key acts for.
 * @param readInputs this agent's turn inputs, when the caller already reads
 *   them (`readTurnInputs` with this agent as the wearer): Know-how's reach.
 * @throws when the row read fails for another reason than the grant: with
 *   no rows there is no answer, never an empty one.
 */
export async function readStandingForAgent(input: {
  agent: ReachAgentRow;
  workspaceId: string | null;
  grant: KeyGrant | null;
  keyPersonUserId: string;
  readInputs?: () => ReturnType<typeof readTurnInputs>;
}): Promise<StandingRead> {
  const { agent, grant } = input;
  if (reachDelivery(agent) === "turn")
    return { served: false, why: "house-agent" };
  if (isFencedGrant(grant) && !mcpToolAllowed(LOAD_SKILL, grant!))
    return { served: false, why: "grant" };

  const personUserId = agent.createdByUserId ?? agent.id;
  if (input.keyPersonUserId !== personUserId)
    return { served: false, why: "person" };
  let inputs: Awaited<ReturnType<typeof readTurnInputs>>;
  try {
    inputs = await runWithGrant(
      grant,
      input.readInputs ??
        (() =>
          readTurnInputs(personUserId, input.workspaceId, {
            agentUserId: agent.id,
          }))
    );
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN")
      return { served: false, why: "grant" };
    throw err;
  }

  const { rows } = inputs;
  const agentType = agent.agentType ?? agent.agentMetadata?.agentType;
  const tiers = placeTurnSkills({
    rows,
    ...(agentType ? { agentType } : {}),
    spaceAlwaysSlugs: inputs.spaceAlwaysSlugs,
    personality: inputs.personality,
  });

  const rules: Standing["rules"] = [];
  const skipped: Standing["skipped"] = [];
  const everyTurnSkills: Standing["everyTurnSkills"] = [];
  for (const r of rows) {
    const placed = tiers.placed.get(r.id);
    if (!placed) continue;
    if (placed.tier === "rule") {
      if (placed.how === "always")
        rules.push({
          id: r.id,
          name: r.name,
          strength: readRuleStrength(r.metadata),
        });
      else if (placed.skipped)
        skipped.push({ id: r.id, name: r.name, why: placed.skipped });
    } else if (placed.how === "always" && isEveryTurnTier(placed.tier)) {
      everyTurnSkills.push({
        id: r.id,
        name: r.name,
        ref: String(r.id).startsWith("generated:") ? null : (r.slug ?? null),
        why: placed.tier,
      });
    }
  }

  const served: Omit<Standing, "version"> = {
    text: tiers.standingText,
    rules,
    skipped,
    personality: inputs.personality
      ? {
          slug: inputs.personality.slug,
          name: inputs.personality.name,
          instructions: inputs.personality.instructions,
        }
      : null,
    everyTurnSkills,
    // Filled as the reads fail, in no fixed order.
    unavailable: [...inputs.unavailable].sort(),
  };
  const version = createHash("sha256")
    .update(JSON.stringify(served))
    .digest("hex")
    .slice(0, 16);

  return { served: true, standing: { version, ...served } };
}
