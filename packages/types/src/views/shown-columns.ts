/**
 * WHICH COLUMNS A TABLE OR LIST VIEW SHOWS, from its stored config and its
 * kinds' fields. Pure.
 *
 * The app's own rule lives in app-bases `packages/web/src/view-renderer`
 * (`shared/readTableViewConfig.ts`, `resolveTableViewColumns` in
 * `shared/effectiveTableColumns.ts`, `viewKnobsOf` in `utils/entityToItem.ts`).
 * The pod needs the same answer to send a copy of a view: a column shown here
 * and hidden there would leave the pod unseen. Until the app imports this
 * module, `shown-columns-parity.tripwire.test.ts` (packages/api) feeds both
 * the same views and fails when they differ.
 */

import { PRESENTATION_FIELD_CAPS } from "../presentation/index.js";

export interface ShownSort {
  /** `title`, a property slug, `createdAt` or `updatedAt`. */
  field: string;
  direction: "asc" | "desc";
}

export interface TableColumnsConfig {
  /** The columns the view names, in order; null: its kinds' fields. */
  columns: string[] | null;
  hidden: string[];
  /** The order of its kinds' fields when it names no columns. */
  order: string[] | null;
  sort: ShownSort | null;
}

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Bag) : {};
const word = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
/** `properties.stage` and `stage` name one column. */
const keyOf = (field: string) => field.trim().replace(/^properties\./, "");
const keysOf = (v: unknown): string[] | null => {
  const out = Array.isArray(v) ? v.filter(word).map(keyOf) : [];
  return out.length > 0 ? out : null;
};
const directionOf = (v: unknown): "asc" | "desc" =>
  typeof v === "string" && v.toLowerCase() === "desc" ? "desc" : "asc";

function sortOf(v: unknown): ShownSort | null {
  const first = bag(Array.isArray(v) ? v[0] : v);
  const field = first.field ?? first.property ?? first.column ?? first.id;
  return word(field)
    ? {
        field: keyOf(field),
        direction: directionOf(first.direction ?? first.order),
      }
    : null;
}

/** `columns`: slugs, or `{ id, field, visible, order }` rows (older views). */
function olderColumns(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const rows = v.flatMap((c, index) => {
    if (word(c)) return [{ key: keyOf(c), visible: true, order: index }];
    const { field, id, visible, order } = bag(c);
    const raw = word(field) ? field : id;
    return word(raw)
      ? [
          {
            key: keyOf(raw),
            visible: visible !== false,
            order: typeof order === "number" ? order : index,
          },
        ]
      : [];
  });
  const shown = rows
    .sort((a, b) => a.order - b.order)
    .filter((c) => c.visible)
    .map((c) => c.key);
  return shown.length > 0 ? shown : null;
}

/** Read a table view's stored config: today's keys first, then the older ones. */
export function readTableColumnsConfig(config: unknown): TableColumnsConfig {
  const c = bag(config);
  const named = keysOf(c.visibleColumns) ?? olderColumns(c.columns);
  return {
    columns: named && [...new Set(named)],
    hidden: keysOf(c.hiddenColumns) ?? [],
    order: keysOf(c.columnOrder),
    sort:
      sortOf(c.defaultSort) ??
      (word(c.sortColumn)
        ? {
            field: keyOf(c.sortColumn),
            direction: directionOf(c.sortDirection),
          }
        : null) ??
      sortOf(c.sort) ??
      sortOf(c.sortBy),
  };
}

/**
 * A table's column keys, in order. The title always leads, named, hidden or
 * not. `declared`: its kinds' field slugs, first kind first.
 */
export function tableColumnKeys(
  config: TableColumnsConfig,
  declared: readonly string[]
): string[] {
  const order = config.order ?? [];
  const keys = config.columns ?? [
    ...order.filter((k) => declared.includes(k)),
    ...declared.filter((k) => !order.includes(k)),
  ];
  const hidden = new Set(config.hidden);
  return [
    ...new Set([
      "title",
      ...keys.filter((k) => k === "title" || !hidden.has(k)),
    ]),
  ];
}

/** The fields a list view names for its rows, or null when it names none. */
export function listFieldChoice(config: unknown): string[] | null {
  const c = bag(config);
  const chosen = [c.cardFields, c.visibleColumns].find(
    (v): v is unknown[] => Array.isArray(v) && v.length > 0
  );
  return chosen ? chosen.filter(word) : null;
}

/** A list row's keys: its name, then the first fields a row has room for. */
export function listColumnKeys(fields: readonly string[]): string[] {
  const shown = fields
    .map(keyOf)
    .filter((f) => f !== "title" && f !== "name")
    .slice(0, PRESENTATION_FIELD_CAPS.row);
  return [...new Set(["title", ...shown])];
}
