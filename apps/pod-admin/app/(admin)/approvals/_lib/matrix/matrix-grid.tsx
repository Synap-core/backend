"use client";

/**
 * `MatrixGrid` — the agent × work matrix as a real table (`role="grid"`).
 *
 *   rows     type → computer → agent (groups collapse; a collapsed row shows
 *            ◐ + its split, never one member's verdict)
 *   columns  grouped under their space; the floors column is locked
 *   keys     arrows move · Home / End (Ctrl/⌘: corners) · Enter = why ·
 *            Space = expand / collapse a group (model: `gridKeyAction`)
 *
 * The frame (sticky headers, roving tabindex, the keyboard model) is the
 * console's one grid, `GridFrame`, shared with Access › Who can do what;
 * every decision is the pure view-model's
 * (`lib/agent-matrix/matrix-view-model.ts`), this file only draws its marks.
 */

import { ChevronRight, Lock, Pause } from "lucide-react";
import { useMemo } from "react";
import {
  MATRIX_MARKS,
  MATRIX_VERDICTS,
  type AgentMatrix,
  type MatrixCell,
  type MatrixColumn,
} from "@synap-core/types/agent-matrix";
import {
  cellAriaLabel,
  columnGroups,
  markView,
  type MatrixRow,
} from "../../../../../lib/agent-matrix/matrix-view-model";
import { matrixT } from "./copy";
import { GridFrame } from "./grid-frame";
import { toneTextClass } from "./mark-tone";

export interface MatrixGridProps {
  matrix: AgentMatrix;
  rows: MatrixRow[];
  onToggle: (rowKey: string) => void;
  onWhy: (row: MatrixRow, column: MatrixColumn) => void;
}

type FrameRow = MatrixRow & { readonly isGroup: boolean };

export function MatrixGrid({ matrix, rows, onToggle, onWhy }: MatrixGridProps) {
  const t = matrixT();
  const { columns } = matrix;
  const groups = useMemo(() => columnGroups(columns), [columns]);
  const frameRows = useMemo<FrameRow[]>(
    () => rows.map((r) => ({ ...r, isGroup: r.kind !== "agent" })),
    [rows]
  );

  return (
    <GridFrame<FrameRow, MatrixColumn>
      ariaLabel={t("grid.aria")}
      corner={t("grid.agent")}
      columns={columns}
      columnGroups={groups.map((g) => ({
        key: g.key,
        label: g.label ?? "Platform",
        span: g.columns.length,
      }))}
      columnHeader={(column) => (
        <span className="flex items-center gap-1.5">
          {column.kind === "floors" && (
            <Lock className="h-3 w-3 shrink-0" aria-label={t("grid.locked")} />
          )}
          <span className="line-clamp-2">{column.label}</span>
        </span>
      )}
      rows={frameRows}
      rowHeader={(row) => <RowLabel row={row} />}
      cell={(row, column) => {
        const cell = row.cells[column.id];
        if (!cell) return null;
        return {
          ariaLabel: cellAriaLabel(row.label, column, cell),
          content: <CellMark cell={cell} />,
          className: column.kind === "floors" ? "bg-foreground/[0.025]" : "",
        };
      }}
      onToggle={onToggle}
      onWhy={onWhy}
    />
  );
}

function RowLabel({ row }: { row: MatrixRow }) {
  const t = matrixT();
  const indent = (row.level - 1) * 16;
  return (
    <span
      className="flex min-w-0 items-center gap-1.5"
      style={{ paddingLeft: indent }}
    >
      {row.kind === "agent" ? (
        <span aria-hidden className="inline-block w-3.5 shrink-0" />
      ) : (
        <ChevronRight
          aria-hidden
          className={[
            "h-3.5 w-3.5 shrink-0 text-foreground/40 transition-transform",
            row.expanded ? "rotate-90" : "",
          ].join(" ")}
        />
      )}
      <span
        className={[
          "truncate",
          row.kind === "agent"
            ? "text-foreground"
            : "font-medium text-foreground/80",
        ].join(" ")}
      >
        {row.label}
      </span>
      {row.kind !== "agent" && (
        <span className="tabular shrink-0 text-[11px] text-foreground/65">
          {row.memberCount}
        </span>
      )}
      {row.agent?.paused && (
        <Pause
          aria-label={t("row.paused")}
          className="h-3 w-3 shrink-0 text-status-stale"
        />
      )}
    </span>
  );
}

/** The mark; a mixed cell also shows its split as glyph counts. */
function CellMark({ cell }: { cell: MatrixCell }) {
  const m = markView(cell);
  return (
    <span aria-hidden className="flex items-center gap-2">
      <span
        className={["text-[14px] font-medium", toneTextClass(m.tone)].join(" ")}
      >
        {m.glyph}
      </span>
      {cell.mark === "mixed" && (
        <span className="tabular flex gap-1.5 text-[11px] text-foreground/65">
          {MATRIX_VERDICTS.filter((v) => cell.split[v] > 0).map((v) => (
            <span key={v} className={toneTextClass(MATRIX_MARKS[v].tone)}>
              {cell.split[v]}
              {MATRIX_MARKS[v].glyph}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
