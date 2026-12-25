/**
 * ACCESS REFUSED, as the blocked fact (decision ff90e1a7): an agent refused in
 * a session's work marks that session blocked, with the open request as its
 * fix; the person's decision on the request lifts it.
 *
 * The refusal record (`refusals.ts`) names the session and the request; it
 * takes no import of this module (realtime bundles it), so the raise is
 * registered. The lift is a built-in rule on `access_request.decided`, owed in
 * the decision's own transaction (`requests.ts`).
 */
import { db } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import { permissionLabel } from "@synap-core/types/grants";
import { resolveActionLabel } from "@synap-core/types/vocabulary";

import { openSessionBlock } from "../focus-sessions/session-blocks.js";
import { isAdminFloorPermission } from "./decider.js";
import {
  registerSessionRefusalBlocker,
  type SessionRefusal,
} from "./refusals.js";

export async function raiseAccessBlock(r: SessionRefusal): Promise<void> {
  const owed = await db.transaction((tx) =>
    openSessionBlock(tx, {
      sessionId: r.sessionId,
      agentUserId: r.agentUserId,
      block: {
        what: "access_refused",
        why: {
          reason: `Access refused: ${r.permissions.map(permissionLabel).join(", ")}.`,
        },
        fix: {
          door: "access-request:allow",
          label: resolveActionLabel("allow"),
          ref: r.requestId,
        },
        liftedBy: r.permissions.some(isAdminFloorPermission)
          ? "pod_admin"
          : "person",
      },
    })
  );
  if (owed) await dispatchOwed(owed);
}

let registered = false;

/**
 * Register the raise, in every process role. Idempotent. The lift is the
 * built-in rule `builtin:decided-access-lifts-block`
 * (`services/reactions/lift-access-block-effect.ts`).
 */
export function registerAccessBlockReactor(): void {
  if (registered) return;
  registered = true;
  registerSessionRefusalBlocker(raiseAccessBlock);
}
