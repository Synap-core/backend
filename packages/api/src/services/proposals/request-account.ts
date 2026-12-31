/**
 * WHOSE A REQUEST IS, READ — the one reading behind the stamp
 * `data.actsWithAccountOf` (`personal-proposal-targets.ts`, @synap/database),
 * for every door that writes or checks it: the filing door, a revision, the
 * page and the sweep (an unread request), and the apply door.
 *
 *  - a capability run: the person whose account the run uses
 *    (`run-account.ts`);
 *  - a request in no space about records only their owner reads: whose
 *    records they are (`own-records.ts`).
 *
 * Returns the person, `null` (read: nobody's alone), or `undefined` when the
 * request carries no such reading. A failed read throws.
 */

import { isRunRequest } from "@synap/database";
import type { db } from "@synap/database";

type Reader = Pick<typeof db, "select">;

export async function personWhoseAccountRequestUses(
  request: {
    workspaceId: string | null;
    targetType: string | null;
    proposalType: string | null;
    targetId: string;
    data: Record<string, unknown>;
    asUserId: string;
  },
  reader?: Reader
): Promise<string | null | undefined> {
  if (isRunRequest(request)) {
    const { personWhoseAccountRunUses } =
      await import("../capabilities/run-account.js");
    return personWhoseAccountRunUses(request, reader);
  }
  const { personWhoseOwnRecordsRequestTouches } =
    await import("./own-records.js");
  return personWhoseOwnRecordsRequestTouches(request, reader);
}
