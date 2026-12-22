/**
 * The Records tab of a kind draws the kind's own SAVED views (founder, 22 Dec
 * 2026: "we already can use the synap-renderers table and board, no need to
 * duplicate"; board rule, decision a9ccf8c5): Table, Board and Grid are a
 * `table`, a `pipeline` or `kanban`, and a `gallery` view of the kind, found
 * (else made once) and drawn by the renderer bundle. PURE: which options a
 * kind offers, the view each one is, and which saved view is the kind's.
 *
 * A kind WITH a declared lifecycle boards as a `pipeline` (its stages are the
 * columns); one without boards as a `kanban` grouped by one of its CHOICE
 * fields; one with neither has no Board at all (absent, never disabled).
 */

export const RECORD_VIEW_KEYS = ["table", "board", "grid"] as const;
export type RecordViewKey = (typeof RECORD_VIEW_KEYS)[number];

/** The `?view=` value; anything else is the default, the table. */
export function recordViewFromParam(
  raw: string | null | undefined
): RecordViewKey {
  return (RECORD_VIEW_KEYS as readonly string[]).includes(raw ?? "")
    ? (raw as RecordViewKey)
    : "table";
}

export interface ChoiceField {
  slug: string;
  label: string;
}

/**
 * The fields a board can group by: the kind's single-choice fields (value
 * type enum or select, as the field list words them), never the lifecycle
 * (a kind with one boards as a pipeline).
 */
export function choiceFieldsOf(
  fields: ReadonlyArray<{
    slug: string;
    label: string;
    type: string;
    isLifecycle: boolean;
  }>
): ChoiceField[] {
  return fields
    .filter(
      (f) =>
        !f.isLifecycle &&
        ["enum", "select"].includes(f.type.trim().toLowerCase())
    )
    .map((f) => ({ slug: f.slug, label: f.label }));
}

export type RecordViewType = "table" | "pipeline" | "kanban" | "gallery";

/** One option of the switch: the saved view that draws it. */
export interface RecordViewSpec {
  key: RecordViewKey;
  type: RecordViewType;
  /** The view's `config` when it is made. */
  config: Record<string, unknown>;
}

export const GROUP_BY_PREFIX = "properties.";

export function recordViewsFor(kind: {
  slug: string;
  hasLifecycle: boolean;
  choiceFields: readonly ChoiceField[];
}): {
  /** The switch, in order; Board is absent when the kind cannot board. */
  options: RecordViewKey[];
  specs: Partial<Record<RecordViewKey, RecordViewSpec>>;
  /** The "Group by" choices: only a kanban board has them. */
  groupBy: readonly ChoiceField[];
} {
  const base = { profileSlug: kind.slug };
  const first = kind.choiceFields[0];
  const board: RecordViewSpec | null = kind.hasLifecycle
    ? { key: "board", type: "pipeline", config: base }
    : first
      ? {
          key: "board",
          type: "kanban",
          config: { ...base, groupByField: `${GROUP_BY_PREFIX}${first.slug}` },
        }
      : null;
  const specs: Partial<Record<RecordViewKey, RecordViewSpec>> = {
    table: { key: "table", type: "table", config: base },
    ...(board ? { board } : {}),
    grid: { key: "grid", type: "gallery", config: base },
  };
  return {
    options: RECORD_VIEW_KEYS.filter((k) => specs[k]),
    specs,
    groupBy: board?.type === "kanban" ? kind.choiceFields : [],
  };
}

/** A saved view as `views.list` returns it, as far as this reads it. */
export interface SavedViewLike {
  id: string;
  type?: string | null;
  config?: unknown;
}

const configOf = (v: SavedViewLike): Record<string, unknown> =>
  v.config && typeof v.config === "object"
    ? (v.config as Record<string, unknown>)
    : {};

/** The kind's own saved view of a type (the list is newest first). */
export function pickKindView<V extends SavedViewLike>(
  views: readonly V[],
  slug: string,
  type: RecordViewType
): V | null {
  return (
    views.find((v) => v.type === type && configOf(v).profileSlug === slug) ??
    null
  );
}

/** The field a saved kanban groups by ("properties.area" is "area"). */
export function groupedBy(view: SavedViewLike): string | null {
  const raw = configOf(view).groupByField;
  return typeof raw === "string" && raw.startsWith(GROUP_BY_PREFIX)
    ? raw.slice(GROUP_BY_PREFIX.length)
    : null;
}
