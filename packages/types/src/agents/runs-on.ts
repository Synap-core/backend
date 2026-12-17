/**
 * How an agent RUNS — the one fact the Agents list groups by (founder, 10–11
 * Dec 2026, Agents list variant A): the pod's own AI service runs it, a
 * computer runs it, or it connects by itself. The words "internal" and
 * "external" never reach a person; this is what a person needs to know.
 *
 *  - `managed`  — Managed by Synap: the pod's own agents (the twin, the
 *                 capture agents, Intelligence personas, a person's Synap AI).
 *                 Nothing to set up.
 *  - `computer` — On a computer: a program on someone's computer that the pod
 *                 can start (it sits on a computer, or the pod would start it
 *                 through a computer's runner).
 *  - `self`     — Connects by itself: any AI app holding a key (an MCP
 *                 client, a terminal `synap init`, the Synap account seat).
 *                 The pod cannot start it.
 *
 * Decided from facts the pod already serves, never from names: the agent's
 * DIRECTION (`agentDirectionOf`, from its origin), the computer it sits on
 * (`agentUsers.list` → `hostComputer`) and how the pod would start it (the
 * roster's `wake.how`, `agentUsers.roster`). Pure.
 */
import type { AgentDirection } from "./index.js";
import type { AgentWakeHow } from "./wake.js";

export const AGENT_RUNS_ON = ["managed", "computer", "self"] as const;
export type AgentRunsOn = (typeof AGENT_RUNS_ON)[number];

export interface AgentRunsOnInput {
  /** `agentDirectionOf(row)`: `house` is the pod's own. */
  readonly direction: AgentDirection;
  /** It sits on a computer (`hostComputer` served). */
  readonly onComputer: boolean;
  /**
   * How the pod would start it (`wake.how`), when the roster's wake read
   * answered for it; `null`/absent when it did not (still loading, failed,
   * or the roster does not list it).
   */
  readonly wakeHow?: AgentWakeHow | null;
}

/**
 * The ONE rule:
 *  1. the pod's own (`house`) → Managed by Synap, wherever it is keyed;
 *  2. on a computer, or started through a computer's runner → On a computer
 *     (an installed template waiting for its computer is still one);
 *  3. anything else → Connects by itself (the pod cannot start it).
 */
export function resolveAgentRunsOn(input: AgentRunsOnInput): AgentRunsOn {
  if (input.direction === "house") return "managed";
  if (input.onComputer || input.wakeHow === "runner") return "computer";
  return "self";
}
