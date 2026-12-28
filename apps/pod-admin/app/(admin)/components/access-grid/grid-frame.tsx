"use client";

/**
 * `GridFrame` — the console's ONE rows × columns grid (`role="grid"`), drawn
 * once for every matrix: Approvals › By work (agent × work, `MatrixGrid`) and
 * Access › Who can do what (holder × area, `AccessGrid`).
 *
 *   rows     groups that collapse, and the rows under them (indent = level)
 *   columns  optionally grouped under one header row (a space's processes)
 *   keys     arrows move · Home / End (Ctrl/⌘: corners) · Enter = why (on a
 *            row's own header: open it, or expand a group) · Space = expand /
 *            collapse a group (model: `gridKeyAction`)
 *
 * Header row and first column are sticky; once the grid scrolls sideways
 * the first column casts a fade over the cells passing under it, so it reads
 * as the edge that stays (`firstColumnFades`). A group's row sits on a
 * surface tone. One cell holds the tab stop (roving tabindex). Every decision
 * is a caller's view-model; this file only draws the frame and moves the
 * focus.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

/** Does the sticky first column cast its fade? Only once cells pass under it. */
export function firstColumnFades(scrollLeft: number): boolean {
  return scrollLeft > 1;
}
import {
  gridKeyAction,
  type GridPos,
} from "../../../../lib/agent-matrix/matrix-view-model";

export interface GridFrameRow {
  readonly key: string;
  /** A group row: Space / Enter / a click on its header toggle it. */
  readonly isGroup: boolean;
  /** Groups only. */
  readonly expanded?: boolean;
}

export interface GridFrameColumn {
  readonly id: string;
}

export interface GridFrameCell {
  /** What a screen reader hears: the cell's whole answer. */
  readonly ariaLabel: string;
  readonly content: ReactNode;
  readonly className?: string;
  /** Nothing to open or change here: no pointer, no hover. */
  readonly inert?: boolean;
}

export interface GridFrameProps<
  R extends GridFrameRow,
  C extends GridFrameColumn,
> {
  ariaLabel: string;
  /** The corner header (above the row headers). */
  corner: ReactNode;
  columns: readonly C[];
  /** A header row of column groups above the columns (spans add up). */
  columnGroups?: readonly {
    readonly key: string;
    readonly label: ReactNode;
    readonly span: number;
  }[];
  columnHeader: (column: C) => ReactNode;
  rows: readonly R[];
  rowHeader: (row: R) => ReactNode;
  /** null = an empty cell (still a stop for the arrows). */
  cell: (row: R, column: C) => GridFrameCell | null;
  onToggle: (rowKey: string) => void;
  onWhy: (row: R, column: C) => void;
  /** Enter on a row's own header (not a group): open the row's object. */
  onOpenRow?: (row: R) => void;
}

export function GridFrame<R extends GridFrameRow, C extends GridFrameColumn>({
  ariaLabel,
  corner,
  columns,
  columnGroups,
  columnHeader,
  rows,
  rowHeader,
  cell,
  onToggle,
  onWhy,
  onOpenRow,
}: GridFrameProps<R, C>) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [focus, setFocus] = useState<GridPos>({ row: 0, col: 0 });
  const [pendingFocus, setPendingFocus] = useState(false);
  const size = { rows: rows.length, cols: columns.length + 1 };
  const grouped = !!columnGroups && columnGroups.length > 0;

  // Rows come and go as groups toggle: keep the tab stop on a real cell.
  const pos: GridPos = {
    row: Math.min(focus.row, Math.max(0, size.rows - 1)),
    col: Math.min(focus.col, size.cols - 1),
  };

  useEffect(() => {
    if (!pendingFocus) return;
    setPendingFocus(false);
    tableRef.current
      ?.querySelector<HTMLElement>(`[data-pos="${pos.row}:${pos.col}"]`)
      ?.focus();
  }, [pendingFocus, pos.row, pos.col]);

  function act(at: GridPos, kind: "why" | "toggle") {
    const row = rows[at.row];
    if (!row) return;
    if (kind === "toggle") {
      if (row.isGroup) onToggle(row.key);
      return;
    }
    const column = columns[at.col - 1];
    if (column) onWhy(row, column);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTableElement>) {
    const raw = (e.target as HTMLElement).closest<HTMLElement>("[data-pos]")
      ?.dataset.pos;
    if (!raw) return;
    const [r, c] = raw.split(":").map(Number) as [number, number];
    const here = { row: r, col: c };
    const row = rows[r];
    const action = gridKeyAction(
      e.key,
      here,
      size,
      !!row?.isGroup,
      e.ctrlKey || e.metaKey
    );
    if (!action) {
      if (e.key === "Enter" && c === 0 && row && !row.isGroup && onOpenRow) {
        e.preventDefault();
        onOpenRow(row);
      }
      return;
    }
    e.preventDefault();
    if (action.type === "move") {
      setFocus(action.to);
      setPendingFocus(true);
    } else {
      setFocus(action.at);
      act(action.at, action.type);
    }
  }

  const cellProps = (r: number, c: number) => ({
    "data-pos": `${r}:${c}`,
    tabIndex: r === pos.row && c === pos.col ? 0 : -1,
    onFocus: () => setFocus({ row: r, col: c }),
  });

  return (
    <div
      className="max-h-[70vh] overflow-auto rounded-lg ring-1 ring-inset ring-foreground/10"
      onScroll={(e) =>
        setScrolled(firstColumnFades(e.currentTarget.scrollLeft))
      }
    >
      <table
        ref={tableRef}
        role="grid"
        aria-label={ariaLabel}
        aria-rowcount={rows.length + (grouped ? 2 : 1)}
        aria-colcount={columns.length + 1}
        onKeyDown={onKeyDown}
        className="border-separate border-spacing-0 type-meta"
      >
        <thead>
          <tr role="row">
            <th
              role="columnheader"
              rowSpan={grouped ? 2 : 1}
              scope="col"
              className={[
                "sticky left-0 top-0 z-30 min-w-[220px] border-b border-r border-foreground/[0.08] bg-background px-3 text-left align-bottom font-medium text-foreground/65",
                scrolled
                  ? "after:pointer-events-none after:absolute after:inset-y-0 after:-right-3 after:w-3 after:bg-gradient-to-r after:from-foreground/[0.08] after:to-transparent"
                  : "",
              ].join(" ")}
            >
              <span className="block pb-2">{corner}</span>
            </th>
            {grouped
              ? columnGroups!.map((g) => (
                  <th
                    key={g.key}
                    role="columnheader"
                    scope="colgroup"
                    colSpan={g.span}
                    className="sticky top-0 z-20 h-8 border-b border-l border-foreground/[0.06] bg-background px-3 text-left font-medium text-foreground/80"
                  >
                    {g.label}
                  </th>
                ))
              : columns.map((column) => (
                  <ColumnHeader key={column.id} top="top-0">
                    {columnHeader(column)}
                  </ColumnHeader>
                ))}
          </tr>
          {grouped && (
            <tr role="row">
              {columns.map((column) => (
                <ColumnHeader key={column.id} top="top-8">
                  {columnHeader(column)}
                </ColumnHeader>
              ))}
            </tr>
          )}
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.key} role="row" className="group/row">
              <th
                role="rowheader"
                scope="row"
                aria-expanded={row.isGroup ? row.expanded : undefined}
                {...cellProps(r, 0)}
                onClick={() => row.isGroup && onToggle(row.key)}
                className={[
                  "sticky left-0 z-10 h-10 border-b border-r border-foreground/[0.06] px-3 text-left font-normal",
                  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                  row.isGroup ? "cursor-pointer bg-content2" : "bg-background",
                  scrolled
                    ? "after:pointer-events-none after:absolute after:inset-y-0 after:-right-3 after:w-3 after:bg-gradient-to-r after:from-foreground/[0.08] after:to-transparent"
                    : "",
                ].join(" ")}
              >
                {rowHeader(row)}
              </th>
              {columns.map((column, i) => {
                const c = cell(row, column);
                if (!c)
                  return (
                    <td
                      key={column.id}
                      role="gridcell"
                      {...cellProps(r, i + 1)}
                      className={[
                        "border-b border-foreground/[0.06]",
                        row.isGroup ? "bg-content2" : "",
                      ].join(" ")}
                    />
                  );
                return (
                  <td
                    key={column.id}
                    role="gridcell"
                    aria-label={c.ariaLabel}
                    {...cellProps(r, i + 1)}
                    onClick={() => {
                      setFocus({ row: r, col: i + 1 });
                      onWhy(row, column);
                    }}
                    className={[
                      "h-10 border-b border-l border-foreground/[0.06] px-3 text-left",
                      "outline-none transition-colors",
                      c.inert
                        ? ""
                        : "cursor-pointer hover:bg-foreground/[0.04]",
                      "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                      row.isGroup ? "bg-content2" : "",
                      c.className ?? "",
                    ].join(" ")}
                  >
                    {c.content}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ColumnHeader({
  top,
  children,
}: {
  top: "top-0" | "top-8";
  children: ReactNode;
}) {
  return (
    <th
      role="columnheader"
      scope="col"
      className={[
        "sticky z-20 min-w-[104px] max-w-[160px] border-b border-l border-foreground/[0.08] bg-background px-3 py-2 text-left align-bottom font-normal text-foreground/65",
        top,
      ].join(" ")}
    >
      {children}
    </th>
  );
}
