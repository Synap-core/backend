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
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ACCESS_AREAS,
  type AccessAreaId,
  type AccessMatrixCell,
} from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { areaWord } from "../../../_lib/access/access-view";
import { AccessLevelMark, alarmsOnFull } from "../../../_lib/access/level-mark";
import { GridFrame } from "../../approvals/_lib/matrix/grid-frame";
import { WHO_CAN_CATALOGS } from "./copy";
import {
  cellView,
  holderHref,
  type AccessGridRow,
  type CellView,
} from "./who-can-model";

interface AreaColumn {
  readonly id: AccessAreaId;
}

const COLUMNS: readonly AreaColumn[] = ACCESS_AREAS.map((a) => ({ id: a.id }));

export function AccessGrid({
  rows,
  onToggle,
  onWhy,
}: {
  rows: readonly AccessGridRow[];
  onToggle: (rowKey: string) => void;
  onWhy: (row: AccessGridRow, area: AccessAreaId) => void;
}) {
  const t = useT(WHO_CAN_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  return (
    <GridFrame<AccessGridRow, AreaColumn>
      ariaLabel={t("grid.aria")}
      corner={t("grid.corner")}
      columns={COLUMNS}
      columnHeader={(c) => (
        <span className="line-clamp-2">{areaWord(ta, c.id)}</span>
      )}
      rows={rows}
      rowHeader={(row) => <RowLabel row={row} />}
      cell={(row, column) => {
        if (!row.holder || !row.cells) return null;
        const v = cellView(
          t,
          row.holder,
          row.cells[column.id],
          (a) => areaWord(ta, a),
          locale
        );
        return {
          ariaLabel: v.ariaLabel,
          content: (
            <CellMark
              view={v}
              level={row.cells[column.id]}
              ended={row.holder.state === "ended"}
              alarm={alarmsOnFull(row.holder.kind)}
            />
          ),
        };
      }}
      onToggle={onToggle}
      onWhy={(row, column) => onWhy(row, column.id)}
      onOpenRow={(row) => {
        const href = row.holder ? holderHref(row.holder) : null;
        if (href) router.push(href);
      }}
    />
  );
}

function RowLabel({ row }: { row: AccessGridRow }) {
  const t = useT(WHO_CAN_CATALOGS);
  const indent = (row.level - 1) * 16;
  if (row.isGroup)
    return (
      <span
        className="flex min-w-0 items-center gap-1.5"
        style={{ paddingLeft: indent }}
      >
        <ChevronRight
          aria-hidden
          className={[
            "h-3.5 w-3.5 shrink-0 text-foreground/40 transition-transform",
            row.expanded ? "rotate-90" : "",
          ].join(" ")}
        />
        <span className="truncate font-medium text-foreground/80">
          {row.label}
        </span>
        <span className="tabular shrink-0 text-[11px] text-foreground/65">
          {row.count}
        </span>
      </span>
    );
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
      {row.holder?.state === "ended" ? (
        <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 text-[10.5px] text-foreground/65">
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
          className="text-[11px] text-foreground/55"
          title={ta("access.level.partial")}
        >
          ~
        </span>
      ) : null}
    </span>
  );
}
