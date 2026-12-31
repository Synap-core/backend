/**
 * May this person make a cell version live in this scope? The database half
 * of the rule in `cell-live-rule.ts`: an owner or admin of the space, a pod
 * admin for a pod-wide cell (`workspaceId` null). An acting agent never may:
 * it goes through a door that asks the permission check.
 *
 * Asked by every path that writes a cell live on a person's authority without
 * the install stamp: the `cell/define` approve executor (the approver), the
 * playbook-app approval (`utils/rule-loop-callers.ts`) and
 * `cells.versions.approve`. The direct doors ask the governance gate, which
 * requires `manage` (owner or admin) of a person for `cell/define`
 * (`utils/permission-check.ts`) and files a proposal for anyone else.
 */

import {
  db,
  getActingAgentUserId,
  getWorkspaceMembership,
} from "@synap/database";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  CELL_LIVE_REQUIRES_ADMIN,
  cellLiveRuleMessage,
  roleMakesCellLive,
} from "./cell-live-rule.js";

export interface CellLiveRefusal {
  ok: false;
  status: 403;
  code: typeof CELL_LIVE_REQUIRES_ADMIN;
  error: string;
}

/** Null = allowed. A failed read throws (never reads as allowed or refused). */
export async function cellLiveRefusal(
  userId: string,
  workspaceId: string | null
): Promise<CellLiveRefusal | null> {
  const refuse = (scope: "space" | "pod"): CellLiveRefusal => ({
    ok: false,
    status: 403,
    code: CELL_LIVE_REQUIRES_ADMIN,
    error: cellLiveRuleMessage(scope),
  });
  if (getActingAgentUserId()) return refuse(workspaceId ? "space" : "pod");
  if (!workspaceId) return (await isPodAdmin(userId)) ? null : refuse("pod");
  const membership = await getWorkspaceMembership(db, workspaceId, userId);
  return roleMakesCellLive(membership?.role) ? null : refuse("space");
}
