/**
 * "Add exception" — the pure half: who (every agent, or one), what (document
 * edits, new cells, or one tool), where (everywhere, or one space) and how (Asks first ·
 * Goes ahead · Never), as the `governanceRules.create` input the page sends through its
 * proof of presence (`useCreateGovernanceRule`). The pod still decides: who
 * may, and whether the tool may ever go ahead (a public post always asks);
 * its refusal is shown as it said it.
 *
 * An AI's document edit or new cell is not a tool run: it is an action
 * (`document.update`, `cell.define`), so it is written as an action rule, not
 * a tool rule.
 */

import type { ActionRunMode } from "@synap-core/types/governance-rules";
import { isUuid } from "@synap-core/types/property-render";

/** What an exception can be about besides a tool: the event key the pod gates it on. */
const TARGET_ACTION = {
  documentEdits: "document.update",
  newCells: "cell.define",
} as const;
type ActionTargetKind = keyof typeof TARGET_ACTION;

/** What an exception is about. */
export type ExceptionTarget =
  | { kind: ActionTargetKind }
  /** `toolId`: the tool's container id (the catalog card's `id`). */
  | { kind: "tool"; toolId: string };

/**
 * The What select's keys (the form only, never sent). A tool's is prefixed,
 * so no tool id can be read as one of the others.
 */
export const DOCUMENT_EDITS_KEY = "document-edits";
export const NEW_CELLS_KEY = "new-cells";
const ACTION_TARGET_KEY: Record<ActionTargetKind, string> = {
  documentEdits: DOCUMENT_EDITS_KEY,
  newCells: NEW_CELLS_KEY,
};
const TOOL_KEY_PREFIX = "tool:";

export function targetKey(what: ExceptionTarget): string {
  return what.kind === "tool"
    ? `${TOOL_KEY_PREFIX}${what.toolId}`
    : ACTION_TARGET_KEY[what.kind];
}

export function targetFromKey(key: string | undefined): ExceptionTarget | null {
  if (key === DOCUMENT_EDITS_KEY) return { kind: "documentEdits" };
  if (key === NEW_CELLS_KEY) return { kind: "newCells" };
  return key?.startsWith(TOOL_KEY_PREFIX)
    ? { kind: "tool", toolId: key.slice(TOOL_KEY_PREFIX.length) }
    : null;
}

export interface ExceptionDraft {
  who: "any" | "agent";
  agentUserId: string | null;
  what: ExceptionTarget | null;
  where: "pod" | "space";
  workspaceId: string | null;
  mode: ActionRunMode | null;
}

export const EMPTY_EXCEPTION_DRAFT: ExceptionDraft = {
  who: "any",
  agentUserId: null,
  what: null,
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
  targetKind: "capability" | "action";
  targetPattern: string;
  verdict: "auto" | "propose" | "deny";
}

/** The create input, or null while a choice the draft needs is missing. */
export function createExceptionInput(
  d: ExceptionDraft
): CreateExceptionInput | null {
  if (!d.what || !d.mode) return null;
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
    ...(d.what.kind === "tool"
      ? { targetKind: "capability", targetPattern: d.what.toolId }
      : { targetKind: "action", targetPattern: TARGET_ACTION[d.what.kind] }),
    verdict: VERDICT[d.mode],
  };
}

/** The address params that open Add exception from another page. */
export const ADD_PARAM = "add";
export const FROM_RULE_PARAM = "fromRule";
export const SPACE_PARAM = "space";

/**
 * What the address asks of Add exception (Know-how's "Turn into an
 * exception" on a Must rule, lane W4: `?space=<id>&add=1&fromRule=<id>`):
 * open the form at once, its space preset, the rule named as the reason.
 * The person still picks what it is about; how it holds starts at Asks first
 * (the caller's declared default), and they can change it. A malformed id is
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
  const spaceId = isUuid(space) ? space : null;
  return {
    open: true,
    draft: {
      ...EMPTY_EXCEPTION_DRAFT,
      where: spaceId ? "space" : "pod",
      workspaceId: spaceId,
      mode: "ask",
    },
    fromRule: isUuid(rule) ? rule : null,
  };
}
