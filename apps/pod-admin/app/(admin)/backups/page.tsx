"use client";

/**
 * Backups — whether this pod's data is safe and in sync. The detail behind
 * the two rows Home's glance band summarises:
 *
 *   • Backups — `system.getBackupStatus` (the `backup_runs` ledger): status,
 *     the last good run, its size, and where it went.
 *   • Sync    — `sync.getStatus`: every peer pod, when it last synced, and
 *     each failure with the error the worker recorded. A failing peer offers
 *     one action, Retry (`sync.resetPeer` without touching its cursor): the
 *     workers stop retrying after `SYNC_GIVES_UP_AFTER` failures in a row and
 *     wait for exactly this reset.
 */

import { Button, addToast } from "@heroui/react";
import { GitBranch } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { formatRelative } from "../../../lib/format";
import { PageHeader, PageShell } from "../components/page-header";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { SectionCard } from "../components/section-card";
import { StatusPill } from "../components/status-pill";
import { BackupOverviewView } from "./_lib/backup-overview-view";
import {
  directionWords,
  peerHasError,
  peerVerdict,
  syncSummary,
  type SyncPeerLike,
} from "./_lib/backup-model";
import { personError } from "../../_lib/person-error";

const relative = (d: Date | string) => formatRelative(d);

export default function BackupsPage() {
  return (
    <PageShell>
      <PageHeader
        title="Backups"
        description="What is copied, where it goes, whether it restores, and the pods this one syncs with."
        actions={
          <Button
            as={Link}
            href="/backups/settings"
            size="sm"
            variant="bordered"
          >
            Settings
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        <BackupsCard />
        <SyncCard />
      </div>
    </PageShell>
  );
}

// ─── Backups ────────────────────────────────────────────────────────

function BackupsCard() {
  const q = trpc.system.getBackupStatus.useQuery(undefined, {
    staleTime: 60_000,
  });
  // The destination's name (the one Settings uses). A failed plan read only
  // costs the name: the overview then says "Off this machine".
  const plan = trpc.backups.getPlan.useQuery(undefined, {
    staleTime: 60_000,
    retry: 1,
  });
  const place = plan.data?.base?.destinations[0];
  useEffect(() => {
    if (q.isError) redirectToLoginIfUnauthorized(q.error);
  }, [q.isError, q.error]);

  if (q.isLoading) {
    return (
      <SectionCard title="Where copies go">
        <ResourceRowSkeleton count={3} />
      </SectionCard>
    );
  }
  if (q.isError || !q.data) {
    // A failed read is the failure with Retry, never "no backups".
    return (
      <SectionCard title="Where copies go">
        <ResourceRowError
          message="Couldn't read the backup ledger."
          onRetry={() => void q.refetch()}
        />
      </SectionCard>
    );
  }
  return <BackupOverviewView data={q.data} place={place} />;
}

// ─── Sync ───────────────────────────────────────────────────────────

function SyncCard() {
  const q = trpc.sync.getStatus.useQuery(undefined, { staleTime: 60_000 });
  useEffect(() => {
    if (q.isError) redirectToLoginIfUnauthorized(q.error);
  }, [q.isError, q.error]);

  const peers: SyncPeerLike[] = q.data ?? [];
  const summary = q.data ? syncSummary(peers) : null;

  return (
    <SectionCard
      title="Sync"
      hint={summary?.sentence ?? "Other pods this pod replicates with"}
      actions={
        summary ? (
          <StatusPill kind={summary.kind} label={summary.label} />
        ) : null
      }
    >
      {q.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : q.isError ? (
        <ResourceRowError
          message="Couldn't read the sync status."
          onRetry={() => void q.refetch()}
        />
      ) : peers.length === 0 ? (
        <ResourceRowEmpty message="This pod is standalone: it syncs with no other pod." />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {peers.map((p) => (
            <PeerRow key={p.id} peer={p} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function PeerRow({ peer }: { peer: SyncPeerLike }) {
  const utils = trpc.useUtils();
  const reset = trpc.sync.resetPeer.useMutation({
    onSuccess: () => {
      void utils.sync.getStatus.invalidate();
      addToast({
        title: "Retrying",
        description: "The error was cleared; the next sync run tries again.",
        color: "default",
      });
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Couldn't reset this peer",
        description: personError(err),
        color: "danger",
      });
    },
  });

  const v = peerVerdict(peer, relative);
  const host = hostOf(peer.peerPodUrl);
  const details = [
    peer.workspaceNames?.length
      ? `Only ${peer.workspaceNames.join(", ")}`
      : "Every space",
    peer.syncState?.eventsProcessed
      ? `${peer.syncState.eventsProcessed.toLocaleString()} events synced`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const lastError = peer.syncState?.lastError;

  return (
    <div>
      <ResourceRow
        Icon={GitBranch}
        primary={peer.label || host}
        secondary={`${directionWords(peer.direction)} ${host} · ${v.sentence}`}
        status={{ kind: v.kind, label: v.label }}
        wrap
        actions={
          peer.enabled && peerHasError(peer) ? (
            <Button
              size="sm"
              variant="flat"
              radius="md"
              className="min-h-9"
              isLoading={reset.isPending}
              onPress={() => reset.mutate({ id: peer.id })}
            >
              Try again
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-1.5 px-3 pb-3 sm:pl-10">
        <p className="text-[11.5px] text-foreground/65">{details}</p>
        {lastError && (
          <details className="text-[11.5px] text-foreground/65">
            <summary className="cursor-pointer">Details</summary>
            {/* raw-detail: the sync worker's own error, behind Details */}
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-foreground/[0.04] px-2.5 py-2 font-mono text-[11px] text-foreground/85">
              {lastError}
            </pre>
          </details>
        )}
      </div>
    </div>
  );
}

/** A peer URL as a person reads it: the host, or the raw string if unparseable. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}
