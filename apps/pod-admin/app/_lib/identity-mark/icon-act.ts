/**
 * Which place's icon an `act` just changed, from the frame's request and the
 * pod's answer, so the host refreshes what draws that place's mark. Pure.
 * Only an APPLIED icon action counts: a proposal or a refusal changed
 * nothing, so nothing is refreshed.
 */
import type {
  CellBridgeMutateResult,
  CellFrameWriteRequest,
} from "@synap-core/types/cell-bridge";

export type IconChanged = { kind: "workspace" | "project"; id: string };

export function iconChangedBy(
  request: CellFrameWriteRequest,
  result: CellBridgeMutateResult
): IconChanged | null {
  if (request.op !== "act" || result.status !== "approved") return null;
  const { action, subjectId } = request.payload;
  if (action === "set-space-icon") return { kind: "workspace", id: subjectId };
  if (action === "set-project-icon") return { kind: "project", id: subjectId };
  return null;
}
