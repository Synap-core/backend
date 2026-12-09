/**
 * THE needs-you OWED predicate — one function for the count and "asks you".
 *
 * An owed slot needs YOU when it sits on one of the caller's OWN sessions (the
 * owner floor `listOwedSlots` applies) and either that session is not an
 * undecided agent draft, or the slot carries an ASK (founder decision
 * 2026-10-22, superseding the 2026-10-04 "drafts never count" rule for asks
 * only: a blocking question an agent asks is the person's to answer even on a
 * draft they have not accepted; the draft itself stays one Proposed row, and a
 * draft's ask-less slots and pending proposals stay out). One lens,
 * `needsYouLens` on `listOwedSlots`. The signals union's owed half counts `listNeedsYouOwed`; the
 * homes ask `asksYouSessionIds` which of their open sessions hold such a slot
 * — so a home's "asks you" can never disagree with the needs-you count
 * (homes review Q-S3: a draft, or another person's session a roster reader
 * sees, used to say "waits on you" while the count said 0).
 *
 * A service, not a router export: `services/lifecycle/homes.ts` reads it
 * without importing a router.
 */
import {
  countNeedsYouOwed,
  listOwedSlots,
  type ListOwedSlotsParams,
  type NeedsYouOwedCounts,
  type OwedSlot,
} from "../focus-sessions/owed-outputs.js";
import { resolveScope } from "../../utils/scope-filter.js";
import { isNeedsYou } from "@synap-core/types/needs-you/rule";
import { owedSlotClassOf } from "./needs-you-union.js";

/** The owed half of needs-you: the owner floor; on a draft, only its asks. */
export function listNeedsYouOwed(
  scope: Omit<
    ListOwedSlotsParams,
    "excludeDrafts" | "onlyDrafts" | "needsYouLens"
  >
) {
  return listOwedSlots({ ...scope, needsYouLens: true });
}

/**
 * THE needs-you owed read for a surface that shows a NUMBER beside a page:
 * the count in SQL over every owed ask (`countNeedsYouOwed`), then the page
 * with the headline's asks first (`leadSlotKeys`), at ONE clock and ONE
 * open-PR read (decision a93a7086). The signals union (`signals.count`,
 * `needsYou`, the MCP and Hub needs-you doors) and orient's `owedByPerson`
 * read it, so their numbers are one number. `slots` is still a page
 * (`limit`); `counts` is never capped. A failed read THROWS.
 */
export async function readNeedsYouOwed(
  scope: Omit<
    ListOwedSlotsParams,
    "excludeDrafts" | "onlyDrafts" | "needsYouLens" | "leadSlotKeys"
  >
): Promise<{ slots: OwedSlot[]; counts: NeedsYouOwedCounts }> {
  const now = scope.now ?? new Date();
  const counts = await countNeedsYouOwed({ ...scope, now });
  const slots = await listOwedSlots({
    ...scope,
    now,
    needsYouLens: true,
    leadSlotKeys: counts.headline,
    // The count read the PR fact over every owing session: the page's
    // sessions are among them, so it is never read twice.
    openPrRead: async (ids) =>
      new Set(ids.filter((id) => counts.openPrSessionIds.has(id))),
  });
  return { slots, counts };
}

/**
 * Which of `sessionIds` ASK YOU — hold a slot the needs-you HEADLINE counts
 * (THE rule's `needs_you` class, decision E: a stopped, working or machine
 * ask does not make a home say "waits on you"), at
 * the full floor (no workspace lens: the explicit `[]` suppresses the
 * active-workspace header default, as `floorLens` does for the union). A
 * failed read THROWS (the caller decides what unknown means).
 */
export async function asksYouSessionIds(
  userId: string,
  sessionIds: readonly string[]
): Promise<Set<string>> {
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return new Set();
  const slots = await listNeedsYouOwed({
    userId,
    scope: resolveScope({}, { workspaceId: [] }),
    sessionIds: ids,
    // Bounded by `sessionIds`; never cut a session's slots short.
    limit: Number.MAX_SAFE_INTEGER,
  });
  return new Set(
    slots
      .filter((s) => isNeedsYou({ needsYouClass: owedSlotClassOf(s) }))
      .map((s) => s.sessionId)
  );
}
