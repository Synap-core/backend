/**
 * HONEST `completeOutput` — a door never reports a success that carries a
 * failure inside (control-plane ticket 3593f1b6).
 *
 * `completeOutput` that matched nothing (`no_match`) or was refused (the slot
 * is the human's) changes nothing on the row. The update door used to answer
 * `status: "updated"` with the verdict buried in `completeOutput.result`, which
 * an agent reads as done. This is the ONE decision, pure so it is tested
 * without a database:
 *
 *   - the claim landed (`completed` | `claimed`) or none was sent: `ok`;
 *   - the claim failed and the call changed nothing else: `error`, naming the
 *     output keys that exist;
 *   - the claim failed but other fields were applied: `partial`, the verdict
 *     stays visible and a nudge names the keys.
 */
import type { ExpectedOutput } from "@synap/playbooks";
import { deriveSlotKeys } from "../../../services/focus-sessions/slot-keys.js";
import type { CompleteOutputOutcome } from "../../../services/focus-sessions/update-session.js";

export type CompleteOutputHonesty =
  | { kind: "ok" }
  | { kind: "error"; error: string; outputKeys: string[] }
  | { kind: "partial"; nudge: string; outputKeys: string[] };

export function judgeCompleteOutput(input: {
  completeOutput: CompleteOutputOutcome | undefined;
  /** The session's declared outputs AFTER the write. */
  expectedOutputs: readonly ExpectedOutput[] | null | undefined;
  /** True when the call applied anything besides the claim. */
  appliedOtherChanges: boolean;
}): CompleteOutputHonesty {
  const co = input.completeOutput;
  if (!co || (co.result !== "no_match" && co.result !== "refused")) {
    return { kind: "ok" };
  }
  const slots = [...(input.expectedOutputs ?? [])];
  const keys = deriveSlotKeys(slots);
  const outputKeys = slots
    .map((_, i) => keys[i])
    .filter((k): k is string => !!k);
  const existing =
    outputKeys.length > 0
      ? `Output keys on this session: ${outputKeys.join(", ")}.`
      : "This session declares no outputs.";
  const why = co.message ?? `completeOutput "${co.label}" was ${co.result}.`;
  if (input.appliedOtherChanges) {
    return {
      kind: "partial",
      outputKeys,
      nudge: `completeOutput "${co.label}" was NOT applied (${co.result}); the other fields in this call were. ${why} ${existing}`,
    };
  }
  return {
    kind: "error",
    outputKeys,
    error: `completeOutput "${co.label}" changed nothing (${co.result}). ${why} ${existing}`,
  };
}

/**
 * Did the call apply anything besides the `completeOutput` claim? A `projectId`
 * equal to the one the session had BEFORE the write is the MCP URL lens, not a
 * filing (the update service drops it); a different one is a real change. The
 * comparison must use the PRIOR project: the row after the write already holds
 * the sent value.
 */
export function appliedOtherChanges(input: {
  args: Record<string, unknown>;
  editsLinks: boolean;
  priorProjectId: string | null | undefined;
  notAFieldUpdate: ReadonlySet<string>;
}): boolean {
  return (
    input.editsLinks ||
    Object.entries(input.args).some(
      ([k, v]) =>
        v !== undefined &&
        k !== "completeOutput" &&
        k !== "expectedStatus" &&
        k !== "expectedStage" &&
        !input.notAFieldUpdate.has(k) &&
        !(k === "projectId" && v === input.priorProjectId)
    )
  );
}
