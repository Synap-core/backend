/**
 * A `proposals.list` row, LEAN: the parts of a proposal that grow without
 * bound are left out of a LIST, and read once, whole, through `proposals.get`
 * when its review opens (rules/read-performance, "lean by default, full on
 * request"). Pure.
 *
 * WHY. One vault import (proposal f656542e, 17 Dec 2026: 2,471 operations,
 * 903 records, 1,531 links) made every list that held it carry the whole
 * graph: `/review?ids=f656542e` downloaded 7,280 KB per `proposals.list`
 * call, 3.9-6.2 s each, five times in 25 s (each live refresh read it again).
 * The rows of a list draw a heading, a requester, a verdict: none of them
 * reads a graph's operations or its links. The review body reads the
 * proposal itself (`proposals.get`).
 *
 * WHAT IS LEFT OUT, only past a bound, so every row of an ordinary size reads
 * exactly as before (the readers of a list on the desktop and the phone draw
 * small proposals from it):
 *   - the stored operations (`data.operations`, and their copy on
 *     `request.data`) past {@link LIST_LEAN_OPERATIONS_MAX};
 *   - the apply receipt, one entry per operation
 *     (`data.materialized.receipt`), past the same bound;
 *   - a removal's records (`entity/delete_pack`: `items`, and the outcome of
 *     each) past the same bound; its counts by kind stay, so its title does;
 *   - the review graph's links (`review.graph.relations`) past
 *     {@link LIST_LEAN_RELATIONS_MAX} (its `relationCount` stays).
 * What a list row reads stays: the summary, the review graph's records (a
 * capture's title counts them), the duplicate check, an import's counts.
 * A row that left something out says so (`listDetail: "lean"` and what it
 * left out, `listOmitted`), so a reader that needs the whole proposal knows
 * to read it; `detail: "full"` on the list returns every row whole.
 *
 * SUMMARY (`detail: "summary"`, asked for by a reader that draws only a
 * heading, a requester and a verdict, e.g. pod admin's Requests page): the
 * lean row, and also without any text longer than
 * {@link LIST_SUMMARY_TEXT_MAX} inside `data`, `request` or `review`, each
 * named in `listOmitted.texts`. WHY: one pending document edit (proposal
 * 23c77e7e, 19 Dec 2026) carried its document body three times (`data`,
 * the copy on `request.data`, the review's changes): 1.3 MB of the 5.0 MB
 * Requests page read, refetched on every refresh. Not the default: the
 * document editor's inline suggestions and the web review board read bodies
 * from list rows (finding 9b2f9d5f).
 */

import {
  isDeletePackData,
  readDeletePack,
} from "@synap-core/types/proposals/item-pack";

/** Operations a list row carries before it leaves them out. */
export const LIST_LEAN_OPERATIONS_MAX = 100;
/** Review-graph links a list row carries before it leaves them out. */
export const LIST_LEAN_RELATIONS_MAX = 100;

/**
 * A text a SUMMARY row carries before it leaves it out, in characters. A
 * heading, a name or a reason is far shorter (the median whole list row read
 * live is about 5 KB); a body is far longer (the bodies on the live Requests
 * page were 40 KB to 160 KB). A row of a summary list never draws a body.
 */
export const LIST_SUMMARY_TEXT_MAX = 16_384;

/**
 * What a lean row left out, by part: operations, receipt entries and links as counts, texts
 * as the paths they were read at (`data.data.ops[0].content`). A type
 * literal, not an interface: the list's output type spells it out where it
 * is read.
 */
export type ListOmitted = {
  operations?: number;
  receipt?: number;
  relations?: number;
  items?: number;
  texts?: string[];
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** How many items `value` holds past the bound a list row carries, else 0. */
function pastBound(value: unknown): number {
  return Array.isArray(value) && value.length > LIST_LEAN_OPERATIONS_MAX
    ? value.length
    : 0;
}

/** `data` without its operations, its receipt and its records to remove, each past the bound. */
function leanPayload(data: unknown): {
  data: unknown;
  operations: number;
  receipt: number;
  items: number;
} {
  if (!isObj(data)) return { data, operations: 0, receipt: 0, items: 0 };
  const removal = leanRemoval(data);
  if (removal) return { ...removal, operations: 0, receipt: 0 };
  let lean = data;
  const operations = pastBound(data.operations);
  if (operations) {
    const { operations: _left, ...rest } = lean;
    lean = rest;
  }
  const record = data.materialized;
  const receipt = isObj(record) ? pastBound(record.receipt) : 0;
  if (receipt) {
    const { receipt: _left, ...rest } = record as Obj;
    lean = { ...lean, materialized: rest };
  }
  return { data: lean, operations, receipt, items: 0 };
}

/** A removal of many records without them, or null when it is not a large one. */
export function leanRemoval(data: Obj): { data: Obj; items: number } | null {
  const pack = isDeletePackData(data) ? data : null;
  const inner = isDeletePackData(data.data) ? data.data : null;
  const items = pastBound((pack ?? inner)?.items);
  if (!items) return null;
  const { outcomes: _each, ...rest } = data;
  const read = readDeletePack(data)!;
  const without = (p: object) => ({
    ...p,
    total: read.total,
    kinds: read.kinds,
    items: undefined,
  });
  return {
    data: pack ? without(rest) : { ...rest, data: without(inner!) },
    items,
  };
}

/**
 * `value` without the texts longer than {@link LIST_SUMMARY_TEXT_MAX}: a key
 * holding one is left out of its object, an array item holding one becomes
 * `null` (the array keeps its order). Each path left out is pushed on `left`.
 * Copy on write: a part with no such text is returned as it was.
 */
function withoutLongTexts(
  value: unknown,
  path: string,
  left: string[]
): unknown {
  const tooLong = (v: unknown): boolean =>
    typeof v === "string" && v.length > LIST_SUMMARY_TEXT_MAX;
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    value.forEach((item, i) => {
      const at = `${path}[${i}]`;
      let next: unknown;
      if (tooLong(item)) {
        left.push(at);
        next = null;
      } else {
        next = withoutLongTexts(item, at, left);
      }
      if (next !== item) {
        out ??= value.slice();
        out[i] = next;
      }
    });
    return out ?? value;
  }
  if (isObj(value)) {
    let out: Obj | undefined;
    for (const [key, item] of Object.entries(value)) {
      const at = `${path}.${key}`;
      if (tooLong(item)) {
        left.push(at);
        out ??= { ...value };
        delete out[key];
        continue;
      }
      const next = withoutLongTexts(item, at, left);
      if (next !== item) {
        out ??= { ...value };
        out[key] = next;
      }
    }
    return out ?? value;
  }
  return value;
}

/**
 * The row as a list carries it: whole when it is of an ordinary size, else
 * without the parts past their bound, marked. `texts` (a summary list): also
 * without its long texts.
 */
export function leanListRow<
  R extends { data?: unknown; request?: unknown; review?: unknown },
>(
  row: R,
  /**
   * `whole` (`detail: "full"`): the row whole, whatever its size. `texts`
   * (`detail: "summary"`): also leave out every text past
   * {@link LIST_SUMMARY_TEXT_MAX}.
   */
  opts: { whole?: boolean; texts?: boolean } = {}
): R & {
  listDetail?: "lean";
  listOmitted?: {
    operations?: number;
    receipt?: number;
    relations?: number;
    items?: number;
    texts?: string[];
  };
} {
  if (opts.whole) return row;
  const omitted: ListOmitted = {};
  const data = leanPayload(row.data);
  if (data.operations) omitted.operations = data.operations;
  if (data.receipt) omitted.receipt = data.receipt;
  if (data.items) omitted.items = data.items;
  let request = row.request;
  if (isObj(request)) {
    const inner = leanPayload(request.data);
    if (inner.operations || inner.receipt || inner.items) {
      request = { ...request, data: inner.data };
    }
    if (inner.operations) {
      omitted.operations = Math.max(omitted.operations ?? 0, inner.operations);
    }
    if (inner.receipt) {
      omitted.receipt = Math.max(omitted.receipt ?? 0, inner.receipt);
    }
  }
  let review = row.review;
  if (isObj(review) && isObj(review.graph)) {
    const relations = review.graph.relations;
    if (
      Array.isArray(relations) &&
      relations.length > LIST_LEAN_RELATIONS_MAX
    ) {
      review = { ...review, graph: { ...review.graph, relations: [] } };
      omitted.relations = relations.length;
    }
  }
  let lean = data.data;
  if (opts.texts) {
    const texts: string[] = [];
    lean = withoutLongTexts(lean, "data", texts);
    request = withoutLongTexts(request, "request", texts);
    review = withoutLongTexts(review, "review", texts);
    if (texts.length > 0) omitted.texts = texts;
  }
  if (
    omitted.operations === undefined &&
    omitted.receipt === undefined &&
    omitted.relations === undefined &&
    omitted.items === undefined &&
    omitted.texts === undefined
  ) {
    return row;
  }
  return {
    ...row,
    data: lean,
    request,
    review,
    listDetail: "lean",
    listOmitted: omitted,
  } as R & { listDetail: "lean"; listOmitted: ListOmitted };
}

/**
 * A row of a list that answers with whole proposals (Hub `view=full`, MCP
 * `detail: "full"`), whole but for a large removal's records: thousands of ids
 * a caller reads through the proposal itself. Marked like a lean row.
 */
export function withoutRemovalItems<R extends Record<string, unknown>>(
  row: R
): R {
  const lean = isObj(row.data) ? leanRemoval(row.data) : null;
  if (!lean) return row;
  const request = isObj(row.request) ? row.request : null;
  const asked = request && isObj(request.data) ? request.data : null;
  return {
    ...row,
    data: lean.data,
    ...(asked
      ? { request: { ...request, data: leanRemoval(asked)?.data ?? asked } }
      : {}),
    listDetail: "lean",
    listOmitted: { items: lean.items },
  };
}
