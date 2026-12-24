/**
 * orient's `startHere.owedByPerson` — what the PERSON owes, so the agent can
 * point them at it.
 *
 * Live, 2026-10-22: the founder asked "where are the decisions I was asked?".
 * Session 6fbc2b5c held three owed `decision` slots with a `choose` ask (Q4,
 * Q5, Q8, owed since 13:29Z) and 7a63ad72 a `form` slot. The agent looked in
 * `startHere.handedToYou` and found none of them — correctly, because that
 * section is the other direction: sessions the person handed TO THE AGENT. No
 * orient section said what the person owes, so the agent could not answer.
 *
 * ONE derivation, no fork: "needs-you" rows are `listNeedsYouOwed`
 * (`signals/needs-you-owed.ts`), THE predicate the Inbox count, its list and
 * the homes read — since the founder decision of 2026-10-22 it includes the
 * ASKS on an undecided agent draft. "proposed" rows are a draft's remaining
 * owed slots WITHOUT an ask (`listOwedSlots` `onlyDrafts`, minus the asks
 * already counted), which only the draft's one Proposed row stands for
 * (`needs-you-union.ts` `unionProposed`). A session with any needs-you slot is
 * a needs-you row. Each row says where the person finds it, so the agent can
 * send them to the right place instead of guessing.
 *
 * Folded ONE ROW PER SESSION (deduped), NEWEST owed slot first, capped.
 */

import {
  foldNeedsYouCounts,
  isNeedsYou,
  type NeedsYouFoldCounts,
} from "@synap-core/types/needs-you/rule";
import { newestOwedFirst } from "@synap-core/types/units";
import type { OwedSlot } from "../focus-sessions/owed-outputs.js";
import { owedSlotClassOf } from "../signals/needs-you-union.js";

/**
 * Owed slots LISTED per lens. The needs-you number is counted in SQL over
 * every owed ask (`readNeedsYouOwed`, decision a93a7086: one number with
 * `signals.count`) and its page holds the headline first; only the draft
 * lens, which no count reads, can still make `countIsLowerBound` true.
 */
export const OWED_BY_PERSON_READ_CAP = 500;
/** Session rows listed. */
export const OWED_BY_PERSON_ITEMS = 5;
/** Slot labels named per row. */
const LABELS_PER_ROW = 3;

/** Where the person finds a session's asks in their Inbox. */
export type OwedInbox = "needs-you" | "proposed";

export interface OwedByPerson {
  /**
   * The headline: asks that really need the person (THE needs-you rule,
   * `classifyOwedAsk`, decision E) plus a draft's ask-less slots (Proposed).
   * Every other owed ask is in {@link folds}, never dropped.
   */
  count: number;
  /**
   * Real asks owed for more than 7 days — the Review later fold, out of the
   * headline (the same class the needs-you count reads).
   */
  reviewLater: number;
  /**
   * Every needs-you owed ask by the rule's fold — the SAME classes
   * `signals.count` counts (`owedSlotClassOf`): `needsYou` (the headline asks),
   * Working, Stopped (+ its sessions), Review later, From the system.
   * `changesToReview` is 0 here: proposals are orient's `pendingReview`.
   */
  folds: NeedsYouFoldCounts;
  /** Sessions holding at least one. */
  sessions: number;
  /** True when a lens hit its read cap — "at least this many". */
  countIsLowerBound: boolean;
  /** The population, stated so it is never read as the agent's own work. */
  lens: "owed-by-person";
  items: Array<{
    sessionId: string;
    title: string | null;
    /** Owed slots on this session. */
    owed: number;
    /** Of those, how many carry an `ask` (answerable in one tap). */
    asks: number;
    /** The newest `owedSince` on this session — the row's order key. */
    newestOwedSince: string;
    /** Up to three slot labels, newest first. */
    labels: string[];
    inbox: OwedInbox;
    link: string;
  }>;
}

/**
 * Fold both lenses into session rows, newest first. Pure. A session appears in
 * one lens only (the triage predicate partitions sessions), so the dedup is a
 * group-by on `sessionId`.
 */
export function foldOwedByPerson(p: {
  needsYou: readonly OwedSlot[];
  proposed: readonly OwedSlot[];
  truncated: boolean;
  /**
   * THE needs-you owed count by class, counted in SQL (`countNeedsYouOwed`):
   * when present, the headline and folds are it, never the rows of a page.
   */
  owedFolds?: NeedsYouFoldCounts;
  link: (sessionId: string) => string;
  limit?: number;
  now?: Date;
}): OwedByPerson {
  const now = p.now ?? new Date();
  const classOf = (s: OwedSlot) => owedSlotClassOf(s, now);
  const folds =
    p.owedFolds ??
    foldNeedsYouCounts(
      p.needsYou.map((s) => ({
        needsYouClass: classOf(s),
        sessionId: s.sessionId,
      }))
    );
  const headline = p.needsYou.filter((s) =>
    isNeedsYou({ needsYouClass: classOf(s) })
  );
  const bySession = new Map<string, { slots: OwedSlot[]; inbox: OwedInbox }>();
  // Needs-you first: a session with any needs-you slot is a needs-you row.
  const add = (slots: readonly OwedSlot[], inbox: OwedInbox) => {
    for (const s of slots) {
      const row = bySession.get(s.sessionId);
      if (row) row.slots.push(s);
      else bySession.set(s.sessionId, { slots: [s], inbox });
    }
  };
  add(headline, "needs-you");
  add(p.proposed, "proposed");

  const rows = [...bySession].map(([sessionId, { slots, inbox }]) => {
    const sorted = [...slots].sort(newestOwedFirst);
    const head = sorted[0]!;
    return {
      sessionId,
      title: head.sessionTitle ?? head.sessionGoal ?? null,
      owed: sorted.length,
      asks: sorted.filter((s) => s.ask != null).length,
      newestOwedSince: head.owedSince,
      labels: sorted.slice(0, LABELS_PER_ROW).map((s) => s.label),
      inbox,
      link: p.link(sessionId),
    };
  });
  rows.sort((a, b) =>
    newestOwedFirst(
      { owedSince: a.newestOwedSince },
      { owedSince: b.newestOwedSince }
    )
  );
  return {
    count: folds.needsYou + p.proposed.length,
    reviewLater: folds.reviewLater,
    folds,
    sessions: rows.length,
    countIsLowerBound: p.truncated,
    lens: "owed-by-person",
    items: rows.slice(0, p.limit ?? OWED_BY_PERSON_ITEMS),
  };
}

/**
 * The two reads, at the person's full floor (no workspace lens — the explicit
 * `[]` suppresses the active-workspace default, as `asksYouSessionIds` does).
 * THROWS on a failed read; the caller reports `unavailable`, never zero.
 */
export async function readOwedByPersonSlots(userId: string): Promise<{
  needsYou: OwedSlot[];
  proposed: OwedSlot[];
  truncated: boolean;
  owedFolds: NeedsYouFoldCounts;
}> {
  const { listOwedSlots } = await import("../focus-sessions/owed-outputs.js");
  const { readNeedsYouOwed } = await import("../signals/needs-you-owed.js");
  const { resolveScope } = await import("../../utils/scope-filter.js");
  const scope = resolveScope({}, { workspaceId: [] });
  const [needsYou, onDrafts] = await Promise.all([
    readNeedsYouOwed({ userId, scope, limit: OWED_BY_PERSON_READ_CAP }),
    listOwedSlots({
      userId,
      scope,
      limit: OWED_BY_PERSON_READ_CAP,
      onlyDrafts: true,
    }),
  ]);
  return {
    needsYou: needsYou.slots,
    // A draft's asks are already in `needsYou`; never count a slot twice.
    proposed: onDrafts.filter((s) => s.ask == null),
    // The needs-you number is counted in SQL: only the draft page can cut.
    truncated: onDrafts.length >= OWED_BY_PERSON_READ_CAP,
    owedFolds: needsYou.counts.folds,
  };
}
