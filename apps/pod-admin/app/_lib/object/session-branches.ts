/**
 * The branches tree's one row rule: a `focusSessions.browse` item as the same
 * `LineageRow` the Sub-sessions packet rows are (`lineageRow`, its status
 * mark), plus the agent that opened it (`sessionStarter`). No second
 * derivation of a session row or of who started it.
 */

import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  lineageRow,
  sessionStarter,
  type LineageRow,
  type SessionOriginFacts,
} from "./session-status";

/** The most rows one level draws before its "Show all". */
export const BRANCH_PAGE = 10;
/** The most rows one level reads when "Show all" is pressed (`browse`'s ceiling). */
export const BRANCH_ALL = 100;
/** Levels a row may disclose; deeper, a row is only a door to its own page. */
export const BRANCH_MAX_DEPTH = 6;

export interface BranchRow extends LineageRow {
  /** The agent that opened it; null when a person, an automation or unknown. */
  agent: string | null;
}

interface BrowseItemLike extends SessionOriginFacts {
  id: string;
  title?: string | null;
  goal?: string | null;
  status: string;
}

export function branchRow(
  item: BrowseItemLike,
  lane?: Pick<LineageRow, "forOutput" | "forOutputLabel"> | null
): BranchRow {
  const starter = sessionStarter(item);
  return {
    ...lineageRow({
      id: item.id,
      title: resolveSessionTitle(item),
      status: item.status,
      forOutput: lane?.forOutput ?? null,
      forOutputLabel: lane?.forOutputLabel ?? null,
    }),
    agent: starter?.by === "agent" ? starter.name : null,
  };
}
