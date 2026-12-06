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
import {
  backupOverview,
  type BackupStatusLike,
  type OverviewRow,
} from "./backup-model";

const relative = (d: Date | string) => formatRelative(d);

const ROW_ICONS: Record<string, LucideIcon> = {
  database: Database,
  files: FolderClosed,
  settings: KeyRound,
  destination: HardDrive,
  drill: RotateCcw,
};

function OverviewRows({ rows }: { rows: OverviewRow[] }) {
  return (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {rows.map((r) => (
        <ResourceRow
          key={r.key}
          Icon={ROW_ICONS[r.key] ?? History}
          wrap
          primary={r.title}
          secondary={r.line}
          status={{ kind: r.mark.kind, label: r.mark.label }}
        />
      ))}
    </div>
  );
}

export function BackupOverviewView({
  data,
  now,
}: {
  data: BackupStatusLike;
  now?: number;
}) {
  const o = backupOverview(data, {
    relative,
    time: (d) => formatTimeOfDay(d),
    bytes: humanizeBytes,
    now,
  });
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
        <SectionCard title="What is copied">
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
          <SectionCard
            title="What is copied"
            count={o.scopes.length}
            hint="Not copied: the search index and caches. They are rebuilt after a restore."
          >
            <OverviewRows rows={o.scopes} />
          </SectionCard>
          <SectionCard title="Where copies go">
            <OverviewRows
              rows={[o.destination, o.drill].filter(
                (r): r is OverviewRow => r !== null
              )}
            />
          </SectionCard>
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
