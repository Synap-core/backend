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

/** The address params that open Add exception from another page. */
export const ADD_PARAM = "add";
export const FROM_RULE_PARAM = "fromRule";
export const SPACE_PARAM = "space";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the address asks of Add exception (Know-how's "Turn into an
 * exception" on a Must rule, lane W4: `?space=<id>&add=1&fromRule=<id>`):
 * open the form at once, its space preset, the rule named as the reason.
 * The person still picks the tool; how it holds starts at Asks first (the
 * caller's declared default), and they can change it. A malformed id is
 * dropped, never sent: the form opens without it.
 */
export function addFromAddress(params: { get(key: string): string | null }): {
  open: boolean;
  draft: ExceptionDraft;
  fromRule: string | null;
} {
  if (params.get(ADD_PARAM) !== "1")
    return { open: false, draft: EMPTY_EXCEPTION_DRAFT, fromRule: null };
  const space = params.get(SPACE_PARAM);
  const rule = params.get(FROM_RULE_PARAM);
  const spaceId = space && UUID.test(space) ? space : null;
  return {
    open: true,
    draft: {
      ...EMPTY_EXCEPTION_DRAFT,
      where: spaceId ? "space" : "pod",
      workspaceId: spaceId,
      mode: "ask",
    },
    fromRule: rule && UUID.test(rule) ? rule : null,
  };
}
