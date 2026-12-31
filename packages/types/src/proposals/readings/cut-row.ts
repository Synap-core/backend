/**
 * A request as a LIST carries it, with what the list left out marked so (the
 * pod's `leanListRow`, `listOmitted`): the operations of a very large request,
 * and in a summary list every long text. Read as it stands, a text left out
 * looks like a field cleared, so each is put back as {@link LEFT_OUT}. Pure.
 */

import { asRecord } from "../../property-render/index.js";

/** Stands where a long text was left out: said as one, never as empty. */
export const LEFT_OUT = "\u2026[long text left out of the list]";

/** Whether a value holds a text the list left out: it cannot be compared. */
export const holdsLeftOut = (value: unknown): boolean =>
  (JSON.stringify(value ?? null) ?? "").includes(LEFT_OUT);

/** What a row says it left out (`ListOmitted`, `services/proposals/list-lean.ts`). */
export interface CutRow {
  data?: unknown;
  request?: unknown;
  review?: unknown;
  listOmitted?: unknown;
}

/** `value` with `mark` at `path` ("[0]", "items", …), or null when it is not there. */
function marked(value: unknown, path: readonly string[]): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return LEFT_OUT;
  if (Array.isArray(value)) {
    const at = Number(key);
    if (!(at in value)) return null;
    const inner = marked(value[at], rest);
    return inner === null ? null : value.map((v, i) => (i === at ? inner : v));
  }
  const bag = asRecord(value);
  if (!bag || (rest.length > 0 && !Object.hasOwn(bag, key))) return null;
  const inner = marked(bag[key], rest);
  return inner === null ? null : { ...bag, [key]: inner };
}

/**
 * The row with each text it left out marked, and how many operations are
 * missing. `whole: false`: parts of it are not here, so nothing may be counted
 * from it (`operations` missing, or a text whose place cannot be found).
 */
export function withLeftOut<R extends CutRow>(
  row: R
): { row: R; whole: boolean; parts: number | null } {
  const omitted = asRecord(row.listOmitted);
  const parts =
    typeof omitted?.operations === "number" ? omitted.operations : null;
  let out: unknown = row;
  let whole = parts === null;
  for (const path of Array.isArray(omitted?.texts) ? omitted.texts : []) {
    // `data.items[3].patch.title`, as the pod writes it.
    const keys = String(path)
      .split(/\.|\[|\]\.?/)
      .filter(Boolean);
    const next = marked(out, keys);
    if (next === null) whole = false;
    else out = next;
  }
  return { row: out as R, whole, parts };
}
