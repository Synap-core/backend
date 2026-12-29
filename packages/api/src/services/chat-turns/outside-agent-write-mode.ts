/**
 * An OUTSIDE AI's write mode inside the Synap AI turn it started (founder
 * decisions 4 and 5, 19 Dec 2026: the turn is bounded by both AIs; an AI's
 * limit becomes an ask, never silently widened).
 *
 * Governance inside the turn judges Synap AI (its posture, its rules). The
 * outside AI's own write mode ("Checks with you" / "Creates only", a named posture
 * stored on that agent) would be skipped, so an Ask-first AI could get its
 * writes applied directly by asking Synap AI to make them. The write gate
 * reads the outside AI here (`caller_agent` on the turn's delegation, set by
 * the pod, never by a body) and makes a write that would APPLY propose when
 * that AI's write mode asks for it: the stricter of the two. Tighten only: it
 * turns `execute` into `propose`, never a refusal into anything.
 */
import { db } from "@synap/database";
// Through the hook's subpath: the write gate calls this on every agent write,
// and a test that mocks the `@synap/database` barrel still gets the real one.
import { getTurnCallerAgentUserId } from "@synap/database/grant-read-hook";
import {
  readAgentGovernance,
  readEffectiveAgentWriteMode,
} from "@synap/database/agent-governance";
import { classifyFloorEntry } from "@synap/governance-policy/postures";
import {
  AGENT_WRITE_MODES,
  resolveAgentWriteMode,
  type AgentWriteMode,
} from "@synap-core/types/agents";

/** Does this write mode ask before this write (`<subject>.<action>`)? Pure. */
export function writeModeAsksFor(
  mode: AgentWriteMode,
  eventKey: string
): boolean {
  const kind = classifyFloorEntry(eventKey);
  // `ask-first` asks for creates and every other change; `create-with-undo`
  // ("Creates only") for every change but creates. The agent's own run
  // bookkeeping and reads never ask.
  return mode === "ask-first"
    ? kind === "create" || kind === "write"
    : mode === "create-with-undo"
      ? kind === "write"
      : false;
}

const stricter = (a: AgentWriteMode, b: AgentWriteMode): AgentWriteMode =>
  AGENT_WRITE_MODES.indexOf(a) >= AGENT_WRITE_MODES.indexOf(b) ? a : b;

/**
 * Must this write propose because the OUTSIDE AI that started the turn asks
 * first? False outside such a turn. The mode is that AI's EFFECTIVE write mode
 * (`readEffectiveAgentWriteMode`, the one derivation: its posture, the pod's
 * default, the legacy flag, the stricter of its computer's), read now (a
 * change made during the turn applies). The space's own posture, when that AI
 * has one there, counts too: the stricter of the two. An outside AI no longer
 * found asks (fail closed to the review, never open).
 */
export async function outsideAgentWriteModeAsks(input: {
  subjectType: string;
  action: string;
  workspaceId: string | null | undefined;
}): Promise<boolean> {
  const agentUserId = getTurnCallerAgentUserId();
  if (!agentUserId) return false;
  const effective = await readEffectiveAgentWriteMode({ db, agentUserId });
  if (!effective) return true;
  let mode = effective.writeMode;
  if (input.workspaceId) {
    const state = await readAgentGovernance({ db, agentUserId });
    const space = state?.spaces.find(
      (s) => s.workspaceId === input.workspaceId
    );
    if (space?.posture) {
      mode = stricter(
        mode,
        resolveAgentWriteMode({
          posture: space.posture,
          podDefaultEnabled: true,
          writesRequireProposal: false,
        })
      );
    }
  }
  return writeModeAsksFor(mode, `${input.subjectType}.${input.action}`);
}
