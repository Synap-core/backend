/**
 * Capability-execution gate — the API's door to `@synap/capability-gate`.
 *
 * The gate itself lives in `@synap/capability-gate` (a thin package depending
 * only on `@synap/database` + `@synap/governance-policy`) so that BOTH
 * `@synap/api` AND `@synap/jobs` can import the SAME full gate. `@synap/jobs`
 * cannot import `@synap/api` (api → jobs already = a cycle).
 *
 * ONE thing is added here, for every API caller (the run door, a message
 * send, `/connectors/tool-execute`, the skill run, an import, an inbound
 * source): the SESSION RULE. An agent's run inside a session that asks first
 * (the strictest rule of every session the request belongs to,
 * `readStrictestSessionRule`) is held as a proposal, an outward send
 * included, whatever an approval row or the owner bypass would say. It is
 * read HERE, once, so a new caller cannot forget it; the package cannot read
 * it (the request's sessions are the API's). A read (`readOnly`) runs.
 * Tighten-only.
 *
 * Part of the Playbooks & Capability Substrate (G4 — per-capability governance).
 */

import {
  gateCapabilityExecution as gateInPackage,
  type GateCapabilityExecutionInput,
  type GateCapabilityDecision,
} from "@synap/capability-gate";
import { readStrictestSessionRule } from "../../utils/session-governance.js";

export { CAPABILITY_RUN_PROPOSAL } from "@synap/capability-gate";
export type {
  CapabilityRunKind,
  GateToolRow,
  GateSkillRow,
  GateCapabilityExecutionInput,
  GateCapabilityDecision,
} from "@synap/capability-gate";

/** Is an agent's run held by the session rule? Reads are never held. */
export async function sessionHoldsRun(input: {
  agentUserId?: string | null;
  sessionId?: string | null;
  readOnly?: boolean;
}): Promise<boolean> {
  if (!input.agentUserId || input.readOnly === true) return false;
  return (await readStrictestSessionRule([input.sessionId])).forceProposeWrites;
}

export async function gateCapabilityExecution(
  input: GateCapabilityExecutionInput
): Promise<GateCapabilityDecision> {
  const sessionAsksFirst =
    input.sessionAsksFirst === true || (await sessionHoldsRun(input));
  return gateInPackage({ ...input, sessionAsksFirst });
}
