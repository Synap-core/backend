"use client";

/**
 * The 4A grid: every holder × every area, drawn in the console's one grid
 * (`GridFrame`, the frame Approvals › By work draws in). Rows are a type's
 * group (it folds, with its count) and its holders, a computer's hosted
 * agents under it; a cell is the holder's level in that area as a mark,
 * opening its Why; a holder's name is a door to its own page (Enter on its
 * header too). The view-model is `who-can-model.ts`; this file only draws.
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ACCESS_AREAS, type AccessAreaId } from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { areaWord } from "../../../_lib/access/access-view";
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

/** The mark's ink: only Full is red; None is quiet. */
export function markInk(tone: CellView["mark"]["tone"]): string {
  return tone === "danger"
    ? "text-danger"
    : tone === "muted"
      ? "text-foreground/45"
      : "text-foreground/85";
}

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
          content: <CellMark view={v} ended={row.holder.state === "ended"} />,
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

/** The level's mark; "~" when it holds only some, "⤴" when a computer holds it. */
function CellMark({ view, ended }: { view: CellView; ended: boolean }) {
  return (
    <span
      aria-hidden
      className={["flex items-center gap-1", ended ? "opacity-50" : ""].join(
        " "
      )}
      title={view.word ?? undefined}
    >
      <span className={`text-[14px] font-medium ${markInk(view.mark.tone)}`}>
        {view.mark.glyph}
      </span>
      {view.partial ? (
        <span className="text-[11px] text-foreground/55">~</span>
      ) : null}
      {view.held ? (
        <span className="text-[11px] text-foreground/65">⤴</span>
      ) : null}
    </span>
  );
}

/** What the marks mean, under the grid. */
export function AccessLegend() {
  const t = useT(WHO_CAN_CATALOGS);
  return (
    <p
      aria-label={t("legend.aria")}
      className="flex flex-wrap gap-x-4 gap-y-1 px-1 pt-2 text-[11.5px] text-foreground/65"
    >
      <span>
        <span aria-hidden>~ </span>
        {t("legend.partial")}
      </span>
      <span>
        <span aria-hidden>⤴ </span>
        {t("legend.held")}
      </span>
      <span>
        <span aria-hidden>◌ </span>
        {t("legend.unread")}
      </span>
    </p>
  );
}
