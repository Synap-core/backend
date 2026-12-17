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
 *   - the review graph's links (`review.graph.relations`) past
 *     {@link LIST_LEAN_RELATIONS_MAX} (its `relationCount` stays).
 * What a list row reads stays: the summary, the review graph's records (a
 * capture's title counts them), the duplicate check, an import's counts.
 * A row that left something out says so (`listDetail: "lean"` and what it
 * left out, `listOmitted`), so a reader that needs the whole proposal knows
 * to read it; `detail: "full"` on the list returns every row whole.
 */

/** Operations a list row carries before it leaves them out. */
export const LIST_LEAN_OPERATIONS_MAX = 100;
/** Review-graph links a list row carries before it leaves them out. */
export const LIST_LEAN_RELATIONS_MAX = 100;

/**
 * What a lean row left out, by part (each a count). A type literal, not an
 * interface: the list's output type spells it out where it is read.
 */
export type ListOmitted = {
  operations?: number;
  relations?: number;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** `data` without its operations, when it holds more than the bound. */
function leanPayload(data: unknown): { data: unknown; operations: number } {
  if (!isObj(data) || !Array.isArray(data.operations)) {
    return { data, operations: 0 };
  }
  const n = data.operations.length;
  if (n <= LIST_LEAN_OPERATIONS_MAX) return { data, operations: 0 };
  const { operations: _left, ...rest } = data;
  return { data: rest, operations: n };
}

/**
 * The row as a list carries it: whole when it is of an ordinary size, else
 * without the parts past their bound, marked.
 */
export function leanListRow<
  R extends { data?: unknown; request?: unknown; review?: unknown },
>(
  row: R,
  /** `detail: "full"`: the row whole, whatever its size. */
  opts: { whole?: boolean } = {}
): R & {
  listDetail?: "lean";
  listOmitted?: { operations?: number; relations?: number };
} {
  if (opts.whole) return row;
  const omitted: ListOmitted = {};
  const data = leanPayload(row.data);
  if (data.operations) omitted.operations = data.operations;
  let request = row.request;
  if (isObj(request)) {
    const inner = leanPayload(request.data);
    if (inner.operations) {
      request = { ...request, data: inner.data };
      omitted.operations = Math.max(omitted.operations ?? 0, inner.operations);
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
  if (omitted.operations === undefined && omitted.relations === undefined) {
    return row;
  }
  return {
    ...row,
    data: data.data,
    request,
    review,
    listDetail: "lean",
    listOmitted: omitted,
  } as R & { listDetail: "lean"; listOmitted: ListOmitted };
}
