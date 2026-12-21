/**
 * An OUTSIDE AI's write mode inside the Synap AI turn it started (founder
 * decisions 4 and 5, 19 Dec 2026: the turn is bounded by both AIs; an AI's
 * limit becomes an ask, never silently widened).
 *
 * Governance inside the turn judges Synap AI (its posture, its rules). The
 * outside AI's own write mode ("Ask first" / "Creates only", a named posture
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
import { readAgentGovernance } from "@synap/database/agent-governance";
import {
  classifyFloorEntry,
  type AgentPostureName,
} from "@synap/governance-policy/postures";

/** Does this posture ask before this write (`<subject>.<action>`)? Pure. */
export function postureAsksFor(
  posture: AgentPostureName | null,
  eventKey: string
): boolean {
  if (!posture) return false;
  const kind = classifyFloorEntry(eventKey);
  // As `resolveAgentPosture`: ask-first asks for creates and every other
  // change; create-with-undo ("Creates only") for every change but creates.
  // The agent's own run bookkeeping and reads never ask.
  return posture === "ask-first"
    ? kind === "create" || kind === "write"
    : kind === "write";
}

/**
 * Must this write propose because the OUTSIDE AI that started the turn asks
 * first? False outside such a turn. The posture is read now (a change made
 * during the turn applies); the space's own posture, when that AI has one
 * there, outranks its pod posture, as it does for that AI's own writes. An
 * outside AI no longer found asks (fail closed to the review, never open).
 */
export async function outsideAgentWriteModeAsks(input: {
  subjectType: string;
  action: string;
  workspaceId: string | null | undefined;
}): Promise<boolean> {
  const agentUserId = getTurnCallerAgentUserId();
  if (!agentUserId) return false;
  const state = await readAgentGovernance({ db, agentUserId });
  if (!state) return true;
  const space = input.workspaceId
    ? state.spaces.find((s) => s.workspaceId === input.workspaceId)
    : undefined;
  return postureAsksFor(
    space?.posture ?? state.posture,
    `${input.subjectType}.${input.action}`
  );
}
