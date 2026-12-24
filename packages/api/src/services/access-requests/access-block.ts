/**
 * ACCESS REFUSED, as the blocked fact (decision ff90e1a7): an agent refused in
 * a session's work marks that session blocked, with the open request as its
 * fix; the person's decision on the request lifts it.
 *
 * The refusal record (`refusals.ts`) names the session and the request; it
 * takes no import of this module (realtime bundles it), so the raise is
 * registered. The lift hears `access_request.decided`, owed in the decision's
 * own transaction (`requests.ts`). "Not now" lifts too: the door it offered is
 * gone, so the card must not keep offering it.
 */
import { db } from "@synap/database";
import {
  dispatchOwed,
  registerReactor,
  type OwedEvent,
  type Reactor,
} from "@synap/events";
import { permissionLabel } from "@synap-core/types/grants";
import { resolveActionLabel } from "@synap-core/types/vocabulary";

import {
  liftSessionBlocks,
  oweSessionBlocked,
} from "../focus-sessions/session-blocks.js";
import { isAdminFloorPermission } from "./decider.js";
import {
  registerSessionRefusalBlocker,
  type SessionRefusal,
} from "./refusals.js";

export async function raiseAccessBlock(r: SessionRefusal): Promise<void> {
  const owed = await db.transaction((tx) =>
    oweSessionBlocked(tx, {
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

interface AccessRequestDecided {
  requestId: string;
  status: "allowed" | "dismissed";
}

export const accessBlockReactor: Reactor = {
  id: "access-block-lift",
  match: (payload) =>
    payload.subjectType === "access_request" &&
    payload.action === "decided" &&
    payload.owedDelivery === "full",
  async handler(payload) {
    const fact = payload.data as unknown as AccessRequestDecided;
    const owed: OwedEvent[] = await db.transaction((tx) =>
      liftSessionBlocks(tx, {
        match: { what: ["access_refused"], refs: [fact.requestId] },
        cause: fact.status === "allowed" ? "door_used" : "cleared_by_fact",
      })
    );
    if (owed.length > 0) await dispatchOwed(owed);
  },
};

let registered = false;

/** Register the raise and the lift, in every process role. Idempotent. */
export function registerAccessBlockReactor(): void {
  if (registered) return;
  registered = true;
  registerSessionRefusalBlocker(raiseAccessBlock);
  registerReactor(accessBlockReactor);
}
