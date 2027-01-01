/**
 * The entities table's frame, one for both readers: the admin list adds its
 * checkbox and delete act, a member's list draws the same header and rows
 * without them. Below `sm` only the name column (and a row's `trailing`)
 * shows; a row's `phoneLine` stands in for the hidden columns.
 */
import type { ReactNode } from "react";

const COLUMNS = {
  admin: "sm:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]",
  member: "sm:grid-cols-[2fr_1fr_1fr_1fr]",
} as const;

export type EntityTableColumns = keyof typeof COLUMNS;

export function EntityTableHeader({
  columns,
  lead,
  labels,
}: {
  columns: EntityTableColumns;
  /** The admin's "select all" box. */
  lead?: ReactNode;
  /** The column names, the first one the name's. */
  labels: readonly string[];
}) {
  const [name, ...rest] = labels;
  return (
    <div className="flex items-center gap-3 border-b border-foreground/[0.06] px-3 pb-2 pt-1">
      {lead}
      <div
        className={`grid flex-1 grid-cols-[1fr_auto] gap-3 type-label font-medium uppercase tracking-wider text-foreground/65 ${COLUMNS[columns]}`}
      >
        <span>{name}</span>
        {rest.map((label) => (
          <span key={label} className="hidden sm:block">
            {label}
          </span>
        ))}
        {columns === "admin" && <span className="hidden sm:block" />}
      </div>
    </div>
  );
}

export function EntityTableRowFrame({
  id,
  columns,
  lead,
  mark,
  name,
  phoneLine,
  cells,
  cellClassName,
  trailing,
}: {
  /** `data-row-id`, the ⌘K focus receiver's hook (`useFocusRow`). */
  id: string;
  columns: EntityTableColumns;
  lead?: ReactNode;
  /** The record's glyph, before its name. */
  mark: ReactNode;
  name: ReactNode;
  phoneLine?: ReactNode;
  cells: readonly ReactNode[];
  cellClassName: string;
  trailing?: ReactNode;
}) {
  return (
    <div
      data-row-id={id}
      className="group relative flex items-center gap-3 rounded-md px-3 py-2 hover:bg-content2/30"
    >
      {lead}
      <div
        className={`grid flex-1 grid-cols-[1fr_auto] items-center gap-3 ${COLUMNS[columns]}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {mark}
          {phoneLine ? (
            <div className="flex min-w-0 flex-col">
              {name}
              <span className="truncate type-label text-foreground/65 sm:hidden">
                {phoneLine}
              </span>
            </div>
          ) : (
            name
          )}
        </div>
        {cells.map((cell, i) => (
          <span key={i} className={`hidden truncate sm:block ${cellClassName}`}>
            {cell}
          </span>
        ))}
        {trailing}
      </div>
    </div>
  );
}
