/**
 * What an "Approve all" pressed over these rows covers, for the one confirm
 * (`sweepConfirmOf`): the requests as the page read them, and what in scope
 * is never approvable in one press: an access asked outside a request, a
 * question, a notice, a request the page could not read. PURE.
 */

import type { SweepScopeInput } from "../../../_lib/object/views/sweep-confirm-model";
import type { SweepRow } from "../../../_lib/object/views/proposed-sweep";
import { itemCount, type ReviewRow } from "./review-rows";

export function sweepScopeOf(
  rows: readonly ReviewRow[],
  requests: readonly SweepRow[]
): SweepScopeInput {
  const byId = new Map(requests.map((r) => [r.id, r]));
  const taken: SweepRow[] = [];
  const access: Array<{ id: string; title: string }> = [];
  let questions = 0;
  let canWait = 0;
  let others = 0;
  let unread = 0;
  for (const row of rows) {
    if (row.detail?.kind === "proposal") {
      const request = byId.get(row.detail.proposalId);
      if (request) taken.push(request);
      else unread += row.count;
    } else if (row.group === "access")
      access.push({ id: row.key, title: row.title });
    else if (row.detail?.kind === "ask") {
      if (row.reviewLater) canWait += 1;
      else questions += 1;
    } else others += itemCount([row]);
  }
  return { requests: taken, access, questions, canWait, others, unread };
}
