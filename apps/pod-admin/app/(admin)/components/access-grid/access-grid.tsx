"use client";

/**
 * The 4A grid: every holder × every area, drawn in the console's one grid
 * (`GridFrame`, the frame Approvals › By work draws in). Rows are a type's
 * group (it folds, with its count; a row on a surface tone) and its holders,
 * a computer's hosted agents under it; a cell is the holder's level in that
 * area as the ONE access mark (`AccessLevelMark`, the bars Roles and an
 * agent's May do draw), opening its Why; a holder's name is a door to its own
 * page (Enter on its header too). The review's fixes (founder, 10–11 Dec
 * 2026): an empty cell is dim with no word; a level held below what its own
 * sources allow wears a lock naming who holds it; no legend row (each mark
 * says itself in its tooltip and to a screen reader). The view-model is
 * `who-can-model.ts`; this file only draws.
 *
 * Grouped by role (`groupBy="role"`), a role heads its holders with its own
 * levels in its cells; a holder that moved from it says "· customised" where
 * it differs. The Roles page draws the same grid with role rows only.
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import {
  ACCESS_AREAS,
  areaLevelLabel,
  type AccessAreaId,
  type AccessMatrixCell,
} from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { areaWord } from "../../../_lib/access/access-view";
import { AccessLevelMark, alarmsOnFull } from "../../../_lib/access/level-mark";
import { GridFrame } from "./grid-frame";
import { WHO_CAN_CATALOGS } from "./copy";
import {
  cellView,
  holderHref,
  type AccessGridRow,
  type CellView,
  type GroupBy,
} from "./who-can-model";

interface AreaColumn {
  readonly id: AccessAreaId;
}

const COLUMNS: readonly AreaColumn[] = ACCESS_AREAS.map((a) => ({ id: a.id }));

export function AccessGrid({
  rows,
  groupBy,
  onToggle,
  onWhy,
  roleExtra,
}: {
  rows: readonly AccessGridRow[];
  /** `role`: roles head the rows and carry their levels in their cells. */
  groupBy: GroupBy;
  onToggle: (rowKey: string) => void;
  /** A holder's cell; a role's cell opens the role. */
  onWhy?: (row: AccessGridRow, area: AccessAreaId) => void;
  /** Drawn after a role's name (who holds it). */
  roleExtra?: (row: AccessGridRow) => ReactNode;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const openRole = (row: AccessGridRow) => {
    if (row.role?.href) router.push(row.role.href);
  };
  return (
    <GridFrame<AccessGridRow, AreaColumn>
      ariaLabel={t(groupBy === "role" ? "grid.role.aria" : "grid.aria")}
      corner={t(groupBy === "role" ? "group.role" : "grid.corner")}
      columns={COLUMNS}
      columnHeader={(c) => (
        <span className="line-clamp-2">{areaWord(ta, c.id)}</span>
      )}
      rows={rows}
      rowHeader={(row) =>
        row.holder ? (
          <RowLabel row={row} />
        ) : (
          <HeadLabel row={row} extra={roleExtra?.(row)} />
        )
      }
      cell={(row, column) => {
        const levels = row.role?.levels;
        if (levels)
          return {
            ariaLabel: t("grid.cell", {
              holder: row.label,
              area: areaWord(ta, column.id),
              level: areaLevelLabel(levels[column.id], locale),
            }),
            content: (
              <AccessLevelMark level={levels[column.id]} bare locale={locale} />
            ),
          };
        if (!row.holder || !row.cells) return null;
        const v = cellView(
          t,
          row.holder,
          row.cells[column.id],
          (a) => areaWord(ta, a),
          locale
        );
        const differs = row.differs?.areas.includes(column.id)
          ? t(`grid.differs.${row.differs.state}`)
          : null;
        return {
          ariaLabel: differs
            ? t("grid.cell.differs", {
                cell: v.ariaLabel,
                state: differs,
              })
            : v.ariaLabel,
          content: (
            <span className="flex items-center gap-1">
              <CellMark
                view={v}
                level={row.cells[column.id]}
                ended={row.holder.state === "ended"}
                alarm={alarmsOnFull(row.holder.kind)}
              />
              {differs ? <DiffersWord word={differs} /> : null}
            </span>
          ),
        };
      }}
      onToggle={onToggle}
      onWhy={(row, column) =>
        row.holder ? onWhy?.(row, column.id) : openRole(row)
      }
      onOpenRow={(row) => {
        if (!row.holder) return openRole(row);
        const href = holderHref(row.holder);
        if (href) router.push(href);
      }}
    />
  );
}

/** "· customised": the holder moved from its role here. */
function DiffersWord({ word }: { word: string }) {
  return (
    <span className="whitespace-nowrap type-label text-foreground/65">
      · {word}
    </span>
  );
}

/** A group's row, or a role's: its name (a door), its count, who holds it. */
function HeadLabel({ row, extra }: { row: AccessGridRow; extra?: ReactNode }) {
  const role = row.role;
  if (row.note)
    return (
      <span
        className="flex min-w-0 flex-col py-1"
        style={{ paddingLeft: (row.level - 1) * 16 }}
      >
        {row.note}
      </span>
    );
  return (
    <span
      className="flex min-w-0 items-center gap-1.5"
      style={{ paddingLeft: (row.level - 1) * 16 }}
    >
      {row.isGroup ? (
        <ChevronRight
          aria-hidden
          className={[
            "h-3.5 w-3.5 shrink-0 text-foreground/40 transition-transform",
            row.expanded ? "rotate-90" : "",
          ].join(" ")}
        />
      ) : null}
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {role?.href ? (
            <Link
              href={role.href}
              // A click opens the role, never also folds its row.
              onClick={(e) => e.stopPropagation()}
              tabIndex={-1}
              className="truncate font-medium text-foreground hover:underline"
            >
              {row.label}
            </Link>
          ) : (
            <span className="truncate font-medium text-foreground/80">
              {row.label}
            </span>
          )}
          {role?.tag ? (
            <span className="shrink-0 type-label text-foreground/55">
              {role.tag}
            </span>
          ) : null}
          {row.isGroup ? (
            <span className="tabular shrink-0 type-label text-foreground/65">
              {row.count}
            </span>
          ) : null}
        </span>
        {role?.line ? (
          <span className="line-clamp-1 max-w-[280px] text-foreground/60">
            {role.line}
          </span>
        ) : null}
      </span>
      {extra ? (
        <span className="ml-auto flex shrink-0 items-center pl-2">{extra}</span>
      ) : null}
    </span>
  );
}

function RowLabel({ row }: { row: AccessGridRow }) {
  const t = useT(WHO_CAN_CATALOGS);
  const indent = (row.level - 1) * 16;
  // Moved from its role with no cell to mark (its place changed): say it here.
  const moved =
    row.differs && row.differs.areas.length === 0
      ? t(`grid.differs.${row.differs.state}`)
      : null;
  const href = row.holder ? holderHref(row.holder) : null;
  return (
    <span
      className="flex min-w-0 items-center gap-1.5"
      style={{ paddingLeft: indent }}
    >
      <span aria-hidden className="inline-block w-3.5 shrink-0" />
      {href ? (
        <Link
          href={href}
          // The cell holds the grid's one tab stop: the link is reached by
          // a click or by Enter on its header, never as a second stop.
          tabIndex={-1}
          className="truncate text-foreground hover:underline"
        >
          {row.label}
        </Link>
      ) : (
        <span className="truncate text-foreground">{row.label}</span>
      )}
      {moved ? <DiffersWord word={moved} /> : null}
      {row.holder?.state === "ended" ? (
        <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 type-label text-foreground/65">
          {t("grid.ended")}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The level's mark (bars; None dim and wordless), "~" when it holds only
 * some, and a lock when something above it (its computer, the person who
 * added it) holds it below what its own sources allow.
 */
function CellMark({
  view,
  level,
  ended,
  alarm,
}: {
  alarm: boolean;
  view: CellView;
  level: AccessMatrixCell;
  ended: boolean;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const capped =
    !level.unread && level.clippedBy ? level.clippedBy.source.name : null;
  return (
    <span
      aria-hidden
      className={["flex items-center gap-1", ended ? "opacity-50" : ""].join(
        " "
      )}
    >
      <AccessLevelMark
        level={level.unread ? "unread" : level.level}
        bare
        locale={locale}
        unreadWord={ta("access.level.unread")}
        capped={capped}
        cappedWord={capped ? t("grid.capped", { name: capped }) : undefined}
        alarm={alarm}
      />
      {view.partial ? (
        <span
          className="type-label text-foreground/55"
          title={ta("access.level.partial")}
        >
          ~
        </span>
      ) : null}
    </span>
  );
}
