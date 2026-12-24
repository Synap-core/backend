"use client";

/**
 * The Backups page's overview, drawn (ui-design 83f02b68, variant A): the
 * state line, then what is copied, where copies go (with the last restore
 * test), and what happened. Pure of the read: `BackupsCard` (`../page.tsx`)
 * reads `system.getBackupStatus` and hands its answer here.
 */
import {
  Database,
  FolderClosed,
  HardDrive,
  History,
  KeyRound,
  RotateCcw,
  type LucideIcon,
} from "lucide-react";
import {
  formatRelative,
  formatTimeOfDay,
  humanizeBytes,
} from "../../../../lib/format";
import { ResourceRow, ResourceRowEmpty } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { Button } from "@heroui/react";
import { useState } from "react";
import {
  backupGrid,
  backupOverview,
  backupTimeGrid,
  type BackupGrid,
  type BackupStatusLike,
  type HappenedRow,
} from "./backup-model";
import type { DestinationLike } from "./destination-name";

const relative = (d: Date | string) => formatRelative(d);

const ROW_ICONS: Record<string, LucideIcon> = {
  database: Database,
  files: FolderClosed,
  settings: KeyRound,
  destination: HardDrive,
  drill: RotateCcw,
};

function OverviewRows({ rows }: { rows: HappenedRow[] }) {
  return (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {rows.map((r) => (
        <ResourceRow
          key={r.key}
          Icon={ROW_ICONS[r.key] ?? History}
          wrap
          primary={r.title}
          secondary={r.line}
          status={
            r.mark ? { kind: r.mark.kind, label: r.mark.label } : undefined
          }
        />
      ))}
    </div>
  );
}

/** Destination first (the default), or the grid (by destination, or over time). */
export type BackupsLayout = "destinations" | "grid";

function BackupGridTable({ grid }: { grid: BackupGrid }) {
  return (
    <div className="-mx-2 overflow-x-auto" data-testid="backups-grid">
      <table className="w-full border-collapse text-left text-small">
        <thead>
          <tr>
            <th
              scope="col"
              className="px-2 py-2 font-normal text-foreground/60"
            >
              <span className="sr-only">What is copied</span>
            </th>
            {grid.columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className="px-2 py-2 font-medium text-foreground/80"
              >
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-foreground/[0.05]">
          {grid.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className="px-2 py-2 font-medium text-foreground">
                {r.title}
              </th>
              {r.cells.map((cell, i) => (
                <td key={i} className="px-2 py-2">
                  <div className="flex flex-col items-start gap-1">
                    <StatusPill kind={cell.mark.kind} label={cell.mark.label} />
                    {cell.line && (
                      <span className="text-[12px] text-foreground/65">
                        {cell.line}
                      </span>
                    )}
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BackupOverviewView({
  data,
  place,
  now,
  initialLayout = "destinations",
}: {
  data: BackupStatusLike;
  /** The off-host destination, named the way Settings names it. */
  place?: DestinationLike;
  now?: number;
  initialLayout?: BackupsLayout;
}) {
  const [view, setView] = useState<BackupsLayout>(initialLayout);
  const fmt = {
    relative,
    time: (d: Date) => formatTimeOfDay(d),
    bytes: humanizeBytes,
    now,
  };
  const o = backupOverview(data, fmt, place);
  // The openable grid the founder asked for (7 Dec 2026), on every pod: by
  // destination from two destinations; with one, that destination's copies
  // over time (a one-column destination grid would only repeat the list).
  const byDestination = backupGrid(o);
  const grid =
    byDestination && byDestination.columns.length >= 2
      ? byDestination
      : backupTimeGrid(data, o, fmt);
  const toggle = grid ? (
    <Button
      size="sm"
      variant="flat"
      radius="md"
      aria-pressed={view === "grid"}
      onPress={() => setView((v) => (v === "grid" ? "destinations" : "grid"))}
    >
      Show as a grid
    </Button>
  ) : null;
  return (
    <div className="flex flex-col gap-4">
      <section
        aria-live="polite"
        className="flex flex-wrap items-center gap-3"
        data-testid="backups-state"
      >
        <StatusPill kind={o.header.kind} label={o.header.label} />
        <p className="min-w-0 flex-1 text-[15px] font-medium text-foreground">
          {o.header.sentence}
        </p>
      </section>

      {data.status === "never" ? (
        <SectionCard title="Where copies go">
          <ResourceRowEmpty message="This pod has never recorded a backup. Backups are run by the machine hosting the pod: on your own server, run synap backup init there." />
        </SectionCard>
      ) : (
        <>
          {o.thisServerOnly && (
            <section
              className="flex flex-col gap-1 rounded-lg bg-warning/10 px-4 py-3"
              data-testid="backups-this-server-only"
            >
              <p className="text-small font-medium text-foreground">
                No copy off this machine
              </p>
              <p className="max-w-prose text-small text-foreground/75">
                If this server is lost, its copies are lost with it. On the
                server, run synap backup init to send encrypted copies to a
                storage provider; only your recovery kit opens them.
              </p>
            </section>
          )}
          {view === "grid" && grid ? (
            <SectionCard
              title="Where copies go"
              hint={
                grid.axis === "time"
                  ? `Each column: one copy to ${o.destination?.title ?? "this destination"}, newest first.`
                  : "Each cell: the last copy of that part at that destination."
              }
              actions={toggle}
            >
              <BackupGridTable grid={grid} />
            </SectionCard>
          ) : (
            <SectionCard
              title="Where copies go"
              count={o.destination ? 1 : 0}
              hint="Not copied: the search index and caches. They are rebuilt after a restore."
              actions={toggle}
            >
              {o.destination && (
                <div
                  className="flex flex-col gap-1"
                  data-testid="backups-destination"
                >
                  <OverviewRows rows={[o.destination]} />
                  <div className="ml-6 border-l border-foreground/10 pl-2">
                    <OverviewRows rows={o.scopes} />
                  </div>
                  {o.drill && <OverviewRows rows={[o.drill]} />}
                </div>
              )}
            </SectionCard>
          )}
          {o.happened.length > 0 && (
            <SectionCard title="Happened" count={o.happened.length}>
              <OverviewRows rows={o.happened} />
            </SectionCard>
          )}
        </>
      )}
    </div>
  );
}
