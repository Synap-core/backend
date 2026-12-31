"use client";

/**
 * THE WEBSITES A CELL NEEDS, said by the page and never by the cell (founder,
 * 31 Dec 2026): an agent names them, a person allows them.
 *
 *   {@link CellSitesGate}   in place of a cell whose websites wait: which ones,
 *                           what they could receive, and Allow. The cell runs
 *                           once they are allowed.
 *   {@link CellSitesList}   on the cell's own page: the allowed ones, each with
 *                           Take back.
 *
 * Allow approves the open request (`cell/allow_sites`). With no open request
 * (one was declined, or a website was taken back) it goes through the same
 * two steps as a person's own save: the pod names the exact list and its
 * fingerprint, and only the list shown here is sent back.
 */

import { useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { cellOutsideOrigins } from "@synap-core/types/renderables";
import { trpc } from "../../../../lib/trpc";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { SectionCard } from "../../../(admin)/components/section-card";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { useApproveProposal } from "../../presence/use-approve";
import { frameT } from "./frame-copy";
import type { ModuleCellSource } from "./markdown-model";

/** `widgetDefinitions.sites`'s answer. */
export interface CellSites {
  allowed: string[];
  missing: string[];
  proposalId: string | null;
  note: string;
  mayChange: boolean;
}

/** A website as a person reads it: its name, without the scheme. */
export const siteName = (site: string) => site.replace(/^\w+:\/\//, "");

/**
 * Could this cell be waiting for websites? An agent's cell (it may have named
 * a picture host no line of its code shows), or code that names a website it
 * may not reach. Any other cell asks nothing. Pure.
 */
export function mayNeedSites(
  typeKey: string,
  source: ModuleCellSource
): boolean {
  return (
    typeKey.startsWith("generated:") ||
    cellOutsideOrigins(source.code, source.externalHosts ?? []).length > 0
  );
}

/** Same websites, whatever their order. Pure. */
export function sameSites(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((s) => b.includes(s));
}

type SitesAsk = { sites: string[]; contentSha256: string | null };

/** Change what a cell reaches; `done` after the pod wrote it. */
function useSetSites(
  typeKey: string,
  workspaceId: string | null,
  onDone: () => void
) {
  const setSites = trpc.widgetDefinitions.setSites.useMutation();
  const [failed, setFailed] = useState(false);
  const [running, setRunning] = useState(false);
  const run = async (sites: string[]) => {
    setFailed(false);
    setRunning(true);
    const input = { typeKey, workspaceId, sites };
    try {
      try {
        await setSites.mutateAsync(input);
      } catch (err) {
        const ask = (err as { data?: { cellSites?: SitesAsk } }).data
          ?.cellSites;
        // The pod's list must be the one the person was shown, no more.
        if (!ask?.contentSha256 || !sameSites(ask.sites, sites)) throw err;
        await setSites.mutateAsync({
          ...input,
          approvedContentSha256: ask.contentSha256,
        });
      }
      onDone();
    } catch {
      setFailed(true);
    } finally {
      setRunning(false);
    }
  };
  return { run, running, failed };
}

/** Read the cell and its websites again, so its frame starts with them. */
function useCellAgain(typeKey: string) {
  const utils = trpc.useUtils();
  return () => {
    void utils.widgetDefinitions.sites.invalidate();
    void utils.widgetDefinitions.get.invalidate({ typeKey });
  };
}

/** Which websites wait, what they could receive, and the one act. */
function CellSitesWaiting({
  typeKey,
  workspaceId,
  sites,
  door,
}: {
  typeKey: string;
  workspaceId: string | null;
  sites: CellSites;
  door?: ReactNode;
}) {
  const t = frameT();
  const again = useCellAgain(typeKey);
  const allow = useSetSites(typeKey, workspaceId, again);
  const [declined, setDeclined] = useState(false);
  const approve = useApproveProposal({
    onSuccess: again,
    onError: () => {
      setDeclined(true);
      // The request may be about older code: read what it needs now.
      again();
    },
  });
  const names = sites.missing.map(siteName).join(", ");
  const failed = allow.failed || declined;
  return (
    <div
      role="status"
      className="flex flex-col items-start gap-2 rounded-lg bg-content2 px-3 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill kind="stale" label={t("sites.mark")} />
        <p className="text-small text-foreground/85">
          {sites.mayChange
            ? t("sites.waitsForYou", { sites: names })
            : t("sites.waits", { sites: names })}
        </p>
      </div>
      <p className="max-w-prose text-tiny text-foreground/65">{sites.note}</p>
      {failed && (
        <p role="alert" className="text-tiny text-danger">
          {t("sites.failed")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {sites.mayChange && (
          <Button
            size="sm"
            color="primary"
            isLoading={allow.running || approve.isPending}
            onPress={() => {
              setDeclined(false);
              if (sites.proposalId)
                approve.mutate({ proposalId: sites.proposalId });
              else void allow.run([...sites.allowed, ...sites.missing]);
            }}
          >
            {t("sites.allow")}
          </Button>
        )}
        {door}
      </div>
    </div>
  );
}

/**
 * The cell, or what it waits for. While the websites are read the cell's own
 * cover shows; when they cannot be read the cell runs as it is, and its frame
 * still blocks what was not allowed.
 */
export function CellSitesGate({
  typeKey,
  workspaceId,
  cover,
  door,
  children,
}: {
  typeKey: string;
  /** The cell's OWN space (null: pod-wide), never the page's. */
  workspaceId: string | null;
  cover: ReactNode;
  door?: ReactNode;
  children: ReactNode;
}) {
  const query = trpc.widgetDefinitions.sites.useQuery(
    { typeKey, workspaceId },
    { retry: false, staleTime: 60_000 }
  );
  if (query.isLoading) return <>{cover}</>;
  const sites = (query.data ?? null) as CellSites | null;
  if (!sites || sites.missing.length === 0) return <>{children}</>;
  return (
    <CellSitesWaiting
      typeKey={typeKey}
      workspaceId={workspaceId}
      sites={sites}
      door={door}
    />
  );
}

/** On the cell's page: the websites it reaches, each with Take back. */
export function CellSitesList({
  typeKey,
  workspaceId,
}: {
  typeKey: string;
  workspaceId: string | null;
}) {
  const t = frameT();
  const query = trpc.widgetDefinitions.sites.useQuery(
    { typeKey, workspaceId },
    { retry: false, staleTime: 60_000 }
  );
  const again = useCellAgain(typeKey);
  const change = useSetSites(typeKey, workspaceId, again);
  const sites = (query.data ?? null) as CellSites | null;
  if (query.isLoading) return null;
  if (query.isError) {
    return (
      <SectionCard title={t("sites.title")} className="mt-4">
        <ResourceRowError
          message={t("sites.readFailed")}
          onRetry={() => void query.refetch()}
        />
      </SectionCard>
    );
  }
  // A cell that reaches no website has nothing to list here.
  if (!sites || sites.allowed.length === 0) return null;
  return (
    <SectionCard
      title={t("sites.title")}
      count={sites.allowed.length}
      className="mt-4"
    >
      <p className="type-meta text-foreground/65">{sites.note}</p>
      <ul className="flex flex-col divide-y divide-foreground/[0.05]">
        {sites.allowed.map((site) => (
          <li
            key={site}
            className="flex items-center justify-between gap-3 py-2 type-caption"
          >
            <span className="min-w-0 truncate font-medium text-foreground">
              {siteName(site)}
            </span>
            {sites.mayChange && (
              <Button
                size="sm"
                variant="light"
                isDisabled={change.running}
                aria-label={t("sites.takeBack.aria", { site: siteName(site) })}
                onPress={() =>
                  void change.run(sites.allowed.filter((s) => s !== site))
                }
              >
                {t("sites.takeBack")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {change.failed && (
        <p role="alert" className="text-tiny text-danger">
          {t("sites.failed")}
        </p>
      )}
    </SectionCard>
  );
}
