/**
 * WHOSE A REQUEST IS, READ — the one reading behind the stamp
 * `data.actsWithAccountOf` (`personal-proposal-targets.ts`, @synap/database),
 * for every door that writes or checks it: the filing door, a revision, the
 * page and the sweep (an unread request), and the apply door.
 *
 *  - a capability run, or a provider call: the person whose account the run
 *    uses, nobody's when the key it uses is shared on purpose with the
 *    request's space (`run-account.ts`);
 *  - a request in no space about records only their owner reads: whose
 *    records they are (`own-records.ts`).
 *
 * Returns the person, `null` (read: nobody's alone), or `undefined` when the
 * request carries no such reading. A failed read throws.
 */

import { isRunRequest, PROVIDER_CALL_REQUEST_TYPE } from "@synap/database";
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
  if (request.proposalType === PROVIDER_CALL_REQUEST_TYPE) {
    const { personWhoseAccountProviderCallUses } =
      await import("../capabilities/run-account.js");
    return personWhoseAccountProviderCallUses(request, reader);
  }
  if (isRunRequest(request)) {
    const { personWhoseAccountRunUses } =
      await import("../capabilities/run-account.js");
    return personWhoseAccountRunUses(request, reader);
  }
  const { personWhoseOwnRecordsRequestTouches } =
    await import("./own-records.js");
  return personWhoseOwnRecordsRequestTouches(request, reader);
}
