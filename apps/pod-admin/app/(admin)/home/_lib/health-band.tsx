"use client";

/**
 * The pod's own health, as two blocks (moved out of `home/page.tsx`, their
 * behaviour unchanged, when Home became the projects Home: decision 22027855,
 * founder 9 Dec 2026, "if you want to administer the pod, you can go on the
 * pod global pages"):
 *
 *   • `NeedsYouBand` — the status line (one sentence from `diagnose.global`
 *     + failing sync peers, when the pod was last checked, "Check again")
 *     and the non-ok health checks, ranked and capped (`needs-you.ts`).
 *     Passing checks collapse into one disclosure.
 *   • `GlanceCard`   — sync, backups and contents as three compact rows.
 *
 * Drawn on the Status page (`status/page.tsx`) for a pod admin; no pod health
 * is on a member's Home.
 *
 * Every block owns its queries and its loading/error state: one failing read
 * never blanks the page, and every number shown is one a procedure returns.
 */

import { Button } from "@heroui/react";
import {
  ChevronDown,
  CircleCheck,
  Database,
  GitBranch,
  HardDrive,
  type LucideIcon,
} from "lucide-react";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { formatRelative as formatRelativeIn } from "@synap-core/types/value-format";
import { useState } from "react";

import { humanizeBytes } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import {
  en as podHealthEn,
  fr as podHealthFr,
} from "../../../_lib/pod-health/copy";
import { DIAGNOSE_QUERY_OPTIONS } from "../../../../lib/diagnose-query";
import { en, fr } from "./copy";
import { NeedsYouRowView } from "./needs-you-row";
import { StatusPill, type StatusKind } from "../../components/status-pill";
import { HEALTH_PILL } from "../../components/status-tone";
import {
  buildNeedsYou,
  homeSections,
  statusLine,
  type NeedsYouRow,
} from "./needs-you";
import { updateIssue } from "../../updates/_lib/updates-model";
import {
  PodUpdatesError,
  usePodUpdates,
} from "../../updates/_lib/use-pod-updates";

const CATALOGS = { en, fr };
const GLANCE_CATALOGS = { en: podHealthEn, fr: podHealthFr };

// ─── 1–2. Status line + Needs you ─────────────────────────────────────

export function NeedsYouBand({ isAdmin }: { isAdmin: boolean }) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const diagnose = trpc.diagnose.global.useQuery(
    undefined,
    DIAGNOSE_QUERY_OPTIONS
  );
  // Sync peers are not a diagnose section. Admin-gated (`podAdminProcedure`),
  // so a member never asks for them.
  const sync = trpc.sync.getStatus.useQuery(undefined, {
    staleTime: 60_000,
    enabled: isAdmin,
  });

  // The last update's outcome (admin-only, like its page). An older pod has
  // no endpoint (404): that is "nothing to report", not a failed band.
  const updates = usePodUpdates({ enabled: isAdmin });
  const updatesFailed =
    updates.isError &&
    !(updates.error instanceof PodUpdatesError && updates.error.status === 404);

  const needsYou = buildNeedsYou({
    audience: isAdmin ? "admin" : "member",
    updateIssue: updates.data ? updateIssue(updates.data.lastUpdate) : null,
    sections: homeSections(diagnose.data?.sections ?? []),
    syncErrors: (sync.data ?? []).flatMap((p) =>
      p.syncState?.lastError
        ? [
            {
              id: p.id,
              label: p.label ?? p.peerPodUrl,
              error: String(p.syncState.lastError),
            },
          ]
        : []
    ),
  });

  // Each source that failed is named, with its own retry, under whatever the
  // others produced.
  const failures: Array<{ key: string; message: string; retry: () => void }> =
    [];
  if (diagnose.isError) {
    failures.push({
      key: "diagnose",
      message: t("failed.health"),
      retry: () => void diagnose.refetch(),
    });
  }
  if (sync.isError) {
    failures.push({
      key: "sync",
      message: t("failed.sync"),
      retry: () => void sync.refetch(),
    });
  }

  if (updatesFailed) {
    failures.push({
      key: "updates",
      message: t("failed.updates"),
      retry: () => void updates.refetch(),
    });
  }

  const loading = diagnose.isLoading || sync.isLoading;
  const utils = trpc.useUtils();
  // Every band on Home reads through tRPC, so one invalidate re-asks them all.
  const checkAgain = () => void utils.invalidate();
  const checking = diagnose.isFetching || sync.isFetching;
  // A status line computed without the health checks would say "All good"
  // about a pod nobody checked — so it waits for diagnose, and says so when
  // diagnose failed.
  const line = diagnose.data
    ? statusLine(diagnose.data.status, needsYou)
    : null;

  return (
    <>
      <div className="mb-4 flex min-h-8 flex-wrap items-center gap-3">
        {diagnose.isLoading ? (
          <div className="h-4 w-64 rounded bg-foreground/10 shimmer-pulse" />
        ) : line ? (
          <>
            <StatusPill {...HEALTH_PILL[line.tone]} />
            <p className="text-[13px] text-foreground">{line.sentence}</p>
          </>
        ) : (
          <p className="text-[13px] text-foreground/65">
            {t("health.unknown")}
          </p>
        )}
        {!diagnose.isLoading && (
          <p className="flex items-center gap-1.5 text-[12.5px] text-foreground/65 sm:ml-auto">
            {diagnose.dataUpdatedAt > 0 && (
              <>
                <span>
                  {t("health.checked", {
                    when: formatRelativeIn(diagnose.dataUpdatedAt, Date.now(), {
                      locale,
                    }),
                  })}
                </span>
                <span aria-hidden>·</span>
              </>
            )}
            <Button
              size="sm"
              variant="light"
              radius="md"
              isLoading={checking}
              onPress={checkAgain}
              className="h-8 min-w-0 px-2 text-[12.5px] text-foreground/80"
            >
              {t("health.checkAgain")}
            </Button>
          </p>
        )}
      </div>

      <SectionCard title={t("needsYou.title")} hint={t("needsYou.hint")}>
        {loading && needsYou.rows.length === 0 ? (
          <ResourceRowSkeleton count={3} />
        ) : (
          <>
            {needsYou.rows.length === 0 && failures.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-3 py-6">
                <CircleCheck
                  className="h-5 w-5 text-status-healthy"
                  strokeWidth={2}
                  aria-hidden
                />
                <p className="text-[12.5px] text-foreground/65">
                  {t("needsYou.none")}
                </p>
              </div>
            )}
            {needsYou.rows.length > 0 && (
              <div className="-mx-2 divide-y divide-foreground/[0.05]">
                {needsYou.rows.map((row) => (
                  <NeedsYouRowView key={row.key} row={row} />
                ))}
              </div>
            )}
            <HiddenRows rows={needsYou.hiddenRows} />
            {failures.map((f) => (
              <ResourceRowError
                key={f.key}
                message={f.message}
                onRetry={f.retry}
              />
            ))}
            <PassingChecks passing={needsYou.passing} />
          </>
        )}
      </SectionCard>
    </>
  );
}

/** "+N more, less urgent" — a disclosure that reveals the rows past the cap. */
function HiddenRows({ rows }: { rows: NeedsYouRow[] }) {
  const t = useT(CATALOGS);
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-1 text-[12.5px] text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {t("needsYou.more", { n: rows.length })}
        <ChevronDown
          className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open && (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {rows.map((row) => (
            <NeedsYouRowView key={row.key} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}

function PassingChecks({
  passing,
}: {
  passing: Array<{ key: string; headline: string }>;
}) {
  const t = useT(CATALOGS);
  const [open, setOpen] = useState(false);
  if (passing.length === 0) return null;
  return (
    <div className="mt-3 border-t border-foreground/[0.05] pt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-1 text-[12.5px] text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <CircleCheck
          className="h-3.5 w-3.5 text-status-healthy"
          strokeWidth={2}
          aria-hidden
        />
        {t("needsYou.passing", { n: passing.length })}
        <ChevronDown
          className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open && (
        <ul className="mt-1 flex flex-col gap-1 px-1 pb-1">
          {passing.map((p) => (
            <li key={p.key} className="text-[12.5px] text-foreground/65">
              {p.headline}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ─── 4. Pod at a glance ───────────────────────────────────────────────

export function GlanceCard() {
  const t = useT(GLANCE_CATALOGS);
  return (
    <SectionCard title={t("glance.title")} hint={t("glance.hint")}>
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        <SyncRow />
        <BackupsRow />
        <ContentsRow />
      </div>
    </SectionCard>
  );
}

function GlanceError({
  Icon,
  label,
  onRetry,
}: {
  Icon: LucideIcon;
  label: string;
  onRetry: () => void;
}) {
  const t = useT(GLANCE_CATALOGS);
  return (
    <ResourceRow
      Icon={Icon}
      primary={label}
      secondary={
        <ResourceRowError
          compact
          message={t("glance.failed")}
          onRetry={onRetry}
        />
      }
      status={{ kind: "unknown", label: t("glance.unknown") }}
    />
  );
}

function SyncRow() {
  // `sync.getStatus` returns one row per peer; we summarise to a single
  // health verdict. Behind = peer with `status="error"` OR `lastError !=
  // null`. Disconnected = `enabled=false`. Healthy = all remaining peers
  // report status="idle" or "syncing".
  const { data, isLoading, isError, refetch } = trpc.sync.getStatus.useQuery(
    undefined,
    { staleTime: 60_000 }
  );
  const t = useT(GLANCE_CATALOGS);
  const locale = useConsoleLocale();

  if (isLoading) return <ResourceRowSkeleton count={1} />;
  if (isError) {
    return (
      <GlanceError
        Icon={GitBranch}
        label={t("glance.sync")}
        onRetry={() => void refetch()}
      />
    );
  }

  const peers = data ?? [];
  if (peers.length === 0) {
    return <ResourceRow Icon={GitBranch} primary={t("glance.sync.none")} />;
  }

  const errored = peers.filter(
    (p) => p.syncState?.status === "error" || p.syncState?.lastError
  );
  const disconnected = peers.filter((p) => !p.enabled);
  const lastSyncAt = peers
    .map((p) => p.syncState?.updatedAt)
    .filter((d): d is Date => d instanceof Date || typeof d === "string")
    .map((d) => (d instanceof Date ? d : new Date(d)))
    .sort((a, b) => b.getTime() - a.getTime())[0];

  // Healthy is quiet: a state word only when something is wrong.
  let status: { kind: StatusKind; label: string } | undefined;
  let headline = t("glance.sync.ok");
  let subline = t("glance.sync.pods", { n: peers.length });

  if (disconnected.length > 0) {
    status = { kind: "down", label: t("glance.needsYou.off") };
    headline = t("glance.sync.off");
    subline = t("glance.sync.offLine", {
      n: disconnected.length,
      of: peers.length,
    });
  } else if (errored.length > 0) {
    status = { kind: "stale", label: t("glance.needsYou.behind") };
    headline = t("glance.sync.behind");
    subline = t("glance.sync.behindLine", {
      n: errored.length,
      of: peers.length,
    });
  }
  if (lastSyncAt) {
    subline += ` · ${t("glance.sync.last", {
      when: formatRelativeIn(lastSyncAt.getTime(), Date.now(), { locale }),
    })}`;
  }

  return (
    <ResourceRow
      Icon={GitBranch}
      primary={headline}
      secondary={subline}
      status={status}
    />
  );
}

function BackupsRow() {
  const { data, isLoading, isError, refetch } =
    trpc.system.getBackupStatus.useQuery(undefined, { staleTime: 60_000 });
  const t = useT(GLANCE_CATALOGS);
  const locale = useConsoleLocale();

  if (isLoading) return <ResourceRowSkeleton count={1} />;
  if (isError || !data) {
    return (
      <GlanceError
        Icon={HardDrive}
        label={t("glance.backups")}
        onRetry={() => void refetch()}
      />
    );
  }

  if (data.status === "never") {
    return (
      <ResourceRow
        Icon={HardDrive}
        primary={t("glance.backups.never")}
        secondary={t("glance.backups.neverLine")}
        status={{ kind: "unknown", label: t("glance.backups.notSet") }}
      />
    );
  }

  // Healthy is quiet: a mark only for backups that are late or failing.
  const view = {
    ok: { headline: t("glance.backups.ok"), status: undefined },
    stale: {
      headline: t("glance.backups.stale"),
      status: { kind: "stale" as const, label: t("glance.backups.late") },
    },
    error: {
      headline: t("glance.backups.error"),
      status: { kind: "down" as const, label: t("glance.backups.failing") },
    },
  }[data.status];

  // Where the files are kept is on the Backups page, not here.
  const sublineParts: string[] = [];
  if (data.lastBackupAt) {
    sublineParts.push(
      t("glance.backups.last", {
        when: formatRelativeIn(
          new Date(data.lastBackupAt).getTime(),
          Date.now(),
          { locale }
        ),
      })
    );
  }
  if (data.sizeBytes != null) sublineParts.push(humanizeBytes(data.sizeBytes));

  return (
    <ResourceRow
      Icon={HardDrive}
      primary={view.headline}
      secondary={sublineParts.join(" · ")}
      status={view.status}
    />
  );
}

function ContentsRow() {
  // Named for what it can actually answer. `system.getDataPodStats` returns
  // five row counts (users, agents, workspaces, entities, documents) and
  // nothing about bytes — no disk, no vector-index size. This was titled
  // "Capacity" and closed with a line promising disk and vector usage "once
  // the capacity procedure ships": the same defect as a disabled button
  // naming a missing procedure, in prose.
  const { data, isLoading, isError, refetch } =
    trpc.system.getDataPodStats.useQuery(undefined, { staleTime: 30_000 });
  const t = useT(GLANCE_CATALOGS);

  if (isLoading) return <ResourceRowSkeleton count={1} />;
  if (isError || !data) {
    return (
      <GlanceError
        Icon={Database}
        label={t("glance.contents")}
        onRetry={() => void refetch()}
      />
    );
  }

  const totalRecords = data.entityCount + data.documentCount;

  return (
    <ResourceRow
      Icon={Database}
      primary={t("glance.records", { n: totalRecords })}
      secondary={[
        { n: data.entityCount, kind: "entity" },
        { n: data.documentCount, kind: "document" },
        { n: data.workspaceCount, kind: "workspace" },
        { n: data.userCount, kind: "user" },
      ]
        .map(
          ({ n, kind }) =>
            `${n.toLocaleString()} ${resolveObjectNounPlural(kind).toLowerCase()}`
        )
        .join(" · ")}
    />
  );
}
