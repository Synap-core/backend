"use client";

/**
 * The write a picker's ONE act makes, and what it says after: ONE hook for
 * the pickers on the shared shell (the Home picker, `scope-home/`; the Look
 * picker, `look-picker/`). Each caller brings its own door (a mutation it
 * holds, so its pending flag is the door's) and its words; this hook runs the
 * write and keeps what to show:
 *
 *   applied    a receipt, the caller's re-read, then `onApplied`
 *   proposed   a receipt, the state `proposed`, then `onProposed` with the
 *              request's id (an agent's save, a member without the right)
 *   failed     a plain sentence for the caller; `refused` when the pod said no
 *              (FORBIDDEN, NOT_FOUND, BAD_REQUEST: the surface door's
 *              refusals), else a failure worth retrying; the detail is the
 *              error's message, for "Copy details" only
 *
 * A failure belongs to its try: `clearFailed` when the picker opens again.
 */

import { useState } from "react";
import { addToast } from "@heroui/react";
import { errorDetail } from "../copy-button";
import { lookWriteOutcome } from "../../(admin)/display/_lib/kind-looks/kind-looks-model";

export type PickerWriteState =
  | { kind: "idle" }
  | { kind: "proposed" }
  | { kind: "failed"; detail: string; refused?: true };

/** A caught write error → the failed state (refused when the pod said no). */
export function failedWriteState(err: unknown): PickerWriteState {
  const code = (err as { data?: { code?: unknown } } | null)?.data?.code;
  const refused =
    code === "FORBIDDEN" || code === "NOT_FOUND" || code === "BAD_REQUEST";
  return {
    kind: "failed",
    detail: errorDetail(err),
    ...(refused ? { refused: true as const } : {}),
  };
}

export function usePickerWrite() {
  const [state, setState] = useState<PickerWriteState>({ kind: "idle" });

  /** One write, one receipt: `write` answers the door's reply. */
  const run = async (
    write: () => Promise<{ status?: string; proposalId?: string | null }>,
    opts: {
      /** The receipt of an applied write (or of one that changed nothing). */
      applied: (res: { status?: string }) => string;
      proposed: string;
      /** What an applied write changed, read again. */
      reread: () => Promise<unknown>;
      onApplied?: () => void;
      onProposed?: (proposalId: string | null) => void;
    }
  ) => {
    try {
      const res = await write();
      const outcome = lookWriteOutcome(res);
      addToast({
        title:
          outcome.kind === "proposed" ? opts.proposed : opts.applied(res ?? {}),
        color: "default",
      });
      setState(
        outcome.kind === "proposed" ? { kind: "proposed" } : { kind: "idle" }
      );
      if (outcome.kind === "applied") {
        await opts.reread();
        opts.onApplied?.();
      } else {
        opts.onProposed?.(outcome.proposalId);
      }
    } catch (err) {
      setState(failedWriteState(err));
    }
  };

  const clearFailed = () => {
    if (state.kind === "failed") setState({ kind: "idle" });
  };

  return { state, run, clearFailed };
}
