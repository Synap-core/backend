/**
 * THE STANDING READ (K2 W0) — what an agent the pod does NOT run (Claude
 * Code, Codex, Hermes, any MCP client with a key) is served of the pod's
 * standing rules, and which every-turn skills it is told to load.
 *
 * ── ONE DERIVATION, NEVER A SECOND ONE ─────────────────────────────────────
 * This is one caller of the instruction pack (`./instruction-pack.ts`), for
 * the readers `connected-agent` and `coding-agent`: the pack reads the turn's rows, places them
 * and applies the fences; this file gives its answer the shape and the version
 * the connected agents already know. So `text` is byte for byte the STANDING
 * RULES section a pod-run turn of this agent's type, person and space
 * receives (an agent that writes code also gets the rules kept for those,
 * `CODING_AGENT_READER`, which no turn carries). Know-how's reach of a connected agent reads it too
 * (`./agent-reach.ts`, K2 W2).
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
 * The fences (who may be served, under which rights) are the pack's: see its
 * file head.
 *
 * NOT here: delivery (the `synap_standing` tool and the session/orient
 * replies) and the served stamp (`./standing-delivery.ts`), any UI.
 */

import type { KeyGrant } from "@synap/database";
import type {
  AgentReach,
  ReachAgentRow,
  readTurnInputs,
} from "./agent-reach.js";
import {
  connectedReaderOf,
  packSection,
  prepareInstructionPack,
  versionOf,
  type InstructionPack,
  type PackRefusal,
} from "./instruction-pack.js";

/** Why nothing is served. */
export type StandingRefusal = Exclude<PackRefusal, "outside-agent" | "space">;

export interface Standing {
  /** A hash of every other field here: it moves when any of them does. */
  version: string;
  /** The STANDING RULES section, as the IS writes it ("" when none). */
  text: string;
  /** The rules whose words are in `text`. */
  rules: InstructionPack["rules"];
  /** Rules whose words did NOT fit the tier (the IS names them skipped). */
  skipped: InstructionPack["skipped"];
  /**
   * The agent's OWN default personality, with its words; null when it has
   * none, or one its person can no longer wear (archived). HAND PRECEDENCE: a
   * role handed with a piece of work (`handedToYou` on orient, the session
   * roster) wins over this one for that work; this is how the agent works
   * outside a hand. A failed read is null AND `unavailable: personality`.
   */
  personality: { slug: string; name: string; instructions: string } | null;
  /** Skills a turn carries every time: named, loaded on request. */
  everyTurnSkills: InstructionPack["everyTurnSkills"];
  /** A part that could not be read: never the same as "none". */
  unavailable: AgentReach["unavailable"];
}

export type StandingRead =
  | { served: false; why: StandingRefusal }
  | { served: true; standing: Standing };

/**
 * What an agent that connects is served of the standing rules, in one space
 * (or none), for the key calling: exactly the bytes a pod-run turn of its
 * type receives, plus a version stamp. See the file head for the fences.
 *
 * @param grant the calling key's grant (null: no key grant).
 * @param keyPersonUserId the person the calling key acts for.
 * @param readInputs this agent's turn inputs, when the caller already reads
 *   them (`readTurnInputs` with this agent as the wearer): Know-how's reach.
 * @param author `me`: only the rules the person wrote (`./own-rules.ts`).
 * @throws when the row read fails for another reason than the grant: with
 *   no rows there is no answer, never an empty one.
 */
export async function readStandingForAgent(input: {
  agent: ReachAgentRow;
  workspaceId: string | null;
  grant: KeyGrant | null;
  keyPersonUserId: string;
  readInputs?: () => ReturnType<typeof readTurnInputs>;
  author?: "me";
}): Promise<StandingRead> {
  const answer = await prepareInstructionPack({
    ...input,
    reader: await connectedReaderOf(input.agent),
  });
  if (answer.status !== "prepared") {
    // No version is passed, so never `unchanged`; and the two others are a
    // turn's refusals only.
    if (
      answer.status === "refused" &&
      answer.why !== "outside-agent" &&
      answer.why !== "space"
    )
      return { served: false, why: answer.why };
    throw new Error(`Unexpected instruction pack answer: ${answer.status}`);
  }
  const { pack } = answer;
  // The order of these fields is part of the version agents already hold.
  const served: Omit<Standing, "version"> = {
    text: packSection(pack, "rules"),
    rules: pack.rules,
    skipped: pack.skipped,
    personality: pack.personality
      ? {
          ...pack.personality,
          instructions: packSection(pack, "personality"),
        }
      : null,
    everyTurnSkills: pack.everyTurnSkills,
    unavailable: pack.unavailable,
  };
  return {
    served: true,
    standing: { version: versionOf(served), ...served },
  };
}
