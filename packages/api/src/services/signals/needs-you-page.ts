/**
 * Opt-in PAGING and LEAN rows for the needs-you read (`signals.needsYou`, Hub
 * `GET /needs-you`, MCP `synap_needs_you`; findings 40df8ee6, c918009d).
 *
 * WHY: the reply returns every fold at once (`rows: {fold: [...]}`), about
 * 1.8k characters a row, so the MCP reply cap (16k, `capReply`) could only say
 * "omitted": a nested, multi-list reply has no `nextOffset`. An agent that
 * needed the rest called once per session (~3000 calls, 429). Now a caller
 * asks for ONE fold (`fold`), pages it (`offset`), and may take the rows lean
 * (`detail: "lean"`); a call that sends none of the three is answered exactly
 * as it always was.
 *
 * One list of folds: the headline plus `NEEDS_YOU_FOLDS`, never a second copy.
 * One page shape: `pageSlice`'s (`total`, `offset`, `nextOffset` only while
 * another page exists), so the cap upgrades a still-too-big page to a correct
 * `nextOffset`.
 *
 * Paged by SIGNAL (one ask, one proposal cluster), the unit `limit` already
 * counts. A session that owes several asks is one card on a surface
 * (`needsYouRows`); its asks sit next to each other in the order, so a page
 * boundary can fall between them: the next page opens with the rest.
 */
import { NEEDS_YOU_FOLDS } from "@synap-core/types/needs-you/rule";
import type { Signal } from "./needs-you-union.js";

/** The headline and every fold beside it: the keys of the reply's `rows`. */
export const NEEDS_YOU_FOLD_KEYS = ["needs_you", ...NEEDS_YOU_FOLDS] as const;
export type NeedsYouFoldKey = (typeof NEEDS_YOU_FOLD_KEYS)[number];

/** `full` is the shape every caller has always read; `lean` is a triager's. */
export const NEEDS_YOU_DETAILS = ["lean", "full"] as const;
export type NeedsYouDetail = (typeof NEEDS_YOU_DETAILS)[number];

/** The page facts a folded read states (`pageSlice`'s shape, plus the fold). */
export interface NeedsYouPaging {
  fold: NeedsYouFoldKey;
  total: number;
  offset: number;
  /** Present ONLY while another page exists. */
  nextOffset?: number;
  /**
   * The fold's number in `count.folds` (what the badge says), when the page
   * holds fewer rows than it: the count is taken in SQL over EVERY owed ask,
   * the list is one scan page (`OWED_SCAN_LIMIT`) of them. `total` is what
   * can be paged; `unlisted` is the difference, not reachable by `offset`.
   */
  counted?: number;
  unlisted?: number;
}

/** What `offset` without `fold` says (it pages ONE fold). */
export const OFFSET_NEEDS_FOLD =
  "`offset` pages one fold: pass `fold` too (one of " +
  NEEDS_YOU_FOLD_KEYS.join(", ") +
  ").";

/** ONE page of one fold's rows, in `pageSlice`'s shape. */
export function pageFold(
  fold: NeedsYouFoldKey,
  list: readonly Signal[],
  offset: number,
  limit: number,
  counted?: number
): { page: Signal[]; paging: NeedsYouPaging } {
  const next = offset + limit;
  return {
    page: list.slice(offset, next),
    paging: {
      fold,
      total: list.length,
      offset,
      ...(next < list.length ? { nextOffset: next } : {}),
      ...(counted !== undefined && counted > list.length
        ? { counted, unlisted: counted - list.length }
        : {}),
    },
  };
}

/**
 * What a triager reads on a row, a plain object a `Signal` still is: who and
 * what (`id` carries the session and the slot, `groupKey` the session, `target`
 * its door), its title and why, its class, priority and wait, its age. The
 * rest (the ask's options and form, the blocked thing, the cause, proposal ids,
 * sources, deliverables) is one `detail: "full"` read away.
 */
const LEAN_FIELDS = [
  "id",
  "kind",
  "title",
  "count",
  "occurredAt",
  "target",
  "category",
  "groupKey",
  "ageBucket",
  "repeatCount",
  "needsYouClass",
  "priority",
  "waitKind",
  "blockedReason",
  "why",
  "sessionTitle",
  "slotKind",
  "reviewLater",
  "blocksOpenPr",
  "by",
  "goal",
] as const satisfies ReadonlyArray<keyof Signal>;

export function leanSignal(s: Signal): Signal {
  const out: Record<string, unknown> = {};
  for (const k of LEAN_FIELDS) {
    if (s[k] !== undefined) out[k] = s[k];
  }
  return out as unknown as Signal;
}

/**
 * The paged fold of a needs-you answer as a TOP-LEVEL list (`rows: Signal[]`),
 * the one shape the reply cap can page (`reply-cap.ts` `pagingOf` / `pageList`:
 * a top-level list with `paging.offset`). Pure: `answer` is not changed.
 */
export function hoistFold<
  A extends {
    rows: Record<NeedsYouFoldKey, Signal[]>;
    paging?: NeedsYouPaging;
  },
>(answer: A): Omit<A, "rows"> & { rows: Signal[] } {
  const { rows, paging, ...rest } = answer;
  return {
    ...rest,
    ...(paging ? { fold: paging.fold } : {}),
    rows: paging ? rows[paging.fold] : [],
    ...(paging ? { paging } : {}),
  } as Omit<A, "rows"> & { rows: Signal[] };
}
