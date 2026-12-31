/**
 * `/start/ai`: what the step says about the person's AI, and what its button
 * does. A FAILED count (null) is a different fact from "none connected": it
 * never reads as connected, and never as an empty pod either.
 */
import type { StepAction } from "../../_lib/step-actions";

export type AiConnection =
  | { kind: "connected"; count: number }
  | { kind: "none" }
  | { kind: "unmeasured" };

export function aiConnectionOf(agentsConnected: number | null): AiConnection {
  if (agentsConnected === null) return { kind: "unmeasured" };
  return agentsConnected > 0
    ? { kind: "connected", count: agentsConnected }
    : { kind: "none" };
}

/** Continue once an AI is connected; otherwise the step is skipped, not forced. */
export function aiStepAction(agentsConnected: number | null): StepAction {
  return aiConnectionOf(agentsConnected).kind === "connected"
    ? "continue"
    : "skip";
}
