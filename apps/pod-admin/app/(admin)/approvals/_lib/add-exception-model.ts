/**
 * "Add exception" — the pure half: who (every agent, or one), what (one
 * tool), where (everywhere, or one space) and how (Asks first · Goes ahead ·
 * Never), as the `governanceRules.create` input the page sends through its
 * proof of presence (`useCreateGovernanceRule`). The pod still decides: who
 * may, and whether the tool may ever go ahead (a public post always asks);
 * its refusal is shown as it said it.
 */

import type { ActionRunMode } from "@synap-core/types/governance-rules";

export interface ExceptionDraft {
  who: "any" | "agent";
  agentUserId: string | null;
  /** The tool's container id (the catalog card's `id`). */
  toolId: string | null;
  where: "pod" | "space";
  workspaceId: string | null;
  mode: ActionRunMode | null;
}

export const EMPTY_EXCEPTION_DRAFT: ExceptionDraft = {
  who: "any",
  agentUserId: null,
  toolId: null,
  where: "pod",
  workspaceId: null,
  // No default: the person picks how (a default only when one is declared).
  mode: null,
};

const VERDICT: Record<ActionRunMode, "auto" | "propose" | "deny"> = {
  auto: "auto",
  ask: "propose",
  never: "deny",
};

export interface CreateExceptionInput {
  principalKind: "any" | "agent";
  agentUserId?: string;
  scopeKind: "pod" | "workspace";
  workspaceId?: string;
  targetKind: "capability";
  targetPattern: string;
  verdict: "auto" | "propose" | "deny";
}

/** The create input, or null while a choice the draft needs is missing. */
export function createExceptionInput(
  d: ExceptionDraft
): CreateExceptionInput | null {
  if (!d.toolId || !d.mode) return null;
  if (d.who === "agent" && !d.agentUserId) return null;
  if (d.where === "space" && !d.workspaceId) return null;
  return {
    principalKind: d.who,
    ...(d.who === "agent" && d.agentUserId
      ? { agentUserId: d.agentUserId }
      : {}),
    scopeKind: d.where === "space" ? "workspace" : "pod",
    ...(d.where === "space" && d.workspaceId
      ? { workspaceId: d.workspaceId }
      : {}),
    targetKind: "capability",
    targetPattern: d.toolId,
    verdict: VERDICT[d.mode],
  };
}
