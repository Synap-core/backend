"use client";

/**
 * THE WEBSITES A CELL NEEDS, said by the page and never by the cell (founder,
 * 31 Dec 2026): an agent names them, a person allows them.
 *
 *   {@link CellSitesGate}   while a request is OPEN, in place of the cell: which
 *                           websites, what they could receive, and Allow. Once
 *                           a person said no or took one back, the cell runs
 *                           with it blocked, and a quiet line offers Allow.
 *   {@link CellSitesList}   on the cell's own page: the allowed ones, each with
 *                           Take back.
 *
 * Allow approves the open request (`cell/allow_sites`). With no open request
 * (one was declined, or a website was taken back) it sends the list drawn here
 * with the fingerprint READ WITH IT, so the yes is to what the person saw: a
 * cell that changed since is refused, and what it needs now is read again.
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
  /** What a yes to all of them names: this code, what it reads, this list. */
  contentSha256: string;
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

/** Change what a cell reaches, then read it again, refused or not. */
function useSetSites(
  typeKey: string,
  workspaceId: string | null,
  onSettled: () => void
) {
  const setSites = trpc.widgetDefinitions.setSites.useMutation();
  const [failed, setFailed] = useState(false);
  const [running, setRunning] = useState(false);
  const run = async (sites: string[], approvedContentSha256?: string) => {
    setFailed(false);
    setRunning(true);
    try {
      await setSites.mutateAsync({
        typeKey,
        workspaceId,
        sites,
        ...(approvedContentSha256 ? { approvedContentSha256 } : {}),
      });
    } catch {
      setFailed(true);
    } finally {
      setRunning(false);
      onSettled();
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

/**
 * Allow: approves the open request, or, with none, says yes to the list and
 * the fingerprint this page was given together.
 */
function useAllow(
  typeKey: string,
  workspaceId: string | null,
  sites: CellSites
) {
  const again = useCellAgain(typeKey);
  const allow = useSetSites(typeKey, workspaceId, again);
  const [refused, setRefused] = useState(false);
  const approve = useApproveProposal({
    onSuccess: again,
    onError: () => {
      setRefused(true);
      // The request may be about older code: read what it needs now.
      again();
    },
  });
  return {
    failed: allow.failed || refused,
    running: allow.running || approve.isPending,
    press: () => {
      setRefused(false);
      if (sites.proposalId) approve.mutate({ proposalId: sites.proposalId });
      else
        void allow.run(
          [...sites.allowed, ...sites.missing],
          sites.contentSha256
        );
    },
  };
}

interface SitesProps {
  typeKey: string;
  workspaceId: string | null;
  sites: CellSites;
}

/** Nothing was allowed, and why it may be so. */
function NothingAllowed() {
  return (
    <p role="alert" className="text-tiny text-danger">
      {frameT()("sites.failed")}
    </p>
  );
}

/** An open request, in place of the cell: which websites, what they could receive, and the one act. */
function CellSitesWaiting({
  door,
  ...props
}: SitesProps & { door?: ReactNode }) {
  const { sites } = props;
  const t = frameT();
  const { failed, running, press } = useAllow(
    props.typeKey,
    props.workspaceId,
    sites
  );
  const names = sites.missing.map(siteName).join(", ");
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
      {failed && <NothingAllowed />}
      <div className="flex flex-wrap items-center gap-2">
        {sites.mayChange && (
          <Button size="sm" color="primary" isLoading={running} onPress={press}>
            {t("sites.allow")}
          </Button>
        )}
        {door}
      </div>
    </div>
  );
}

/**
 * No request is open: a person declined it, or took a website back. Their no
 * holds: the cell is drawn, that website stays blocked, and one quiet line
 * under it says so. What a yes would let out is said before it can be given.
 */
function CellSitesBlocked(props: SitesProps) {
  const { sites } = props;
  const t = frameT();
  const { failed, running, press } = useAllow(
    props.typeKey,
    props.workspaceId,
    sites
  );
  const names = sites.missing.map(siteName).join(", ");
  return (
    <div className="flex flex-col gap-1 px-1 text-tiny text-foreground/65">
      <p className="flex flex-wrap items-center gap-x-2">
        <span>{t("sites.blocked", { sites: names })}</span>
        {sites.mayChange && (
          <Button size="sm" variant="light" isLoading={running} onPress={press}>
            {t("sites.allow")}
          </Button>
        )}
      </p>
      {sites.mayChange && <p className="max-w-prose">{sites.note}</p>}
      {failed && <NothingAllowed />}
    </div>
  );
}

/**
 * The cell, or the open request it waits for. While the websites are read the
 * cell's own cover shows; when they cannot be read the cell runs as it is. Its
 * frame blocks what was not allowed in every case.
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
  const props = { typeKey, workspaceId, sites };
  if (sites.proposalId) return <CellSitesWaiting {...props} door={door} />;
  return (
    <>
      {children}
      <CellSitesBlocked {...props} />
    </>
  );
}

/**
 * The same words where a page shows the live cell without running it (Display's
 * console draws a version in review): what its code needs and may not reach,
 * after new code was saved with no word on its websites too. Nothing otherwise.
 */
export function CellSitesNeeded({
  typeKey,
  workspaceId,
}: {
  typeKey: string;
  workspaceId: string | null;
}) {
  const query = trpc.widgetDefinitions.sites.useQuery(
    { typeKey, workspaceId },
    { retry: false, staleTime: 60_000 }
  );
  const sites = (query.data ?? null) as CellSites | null;
  if (!sites || sites.missing.length === 0) return null;
  const props = { typeKey, workspaceId, sites };
  return sites.proposalId ? (
    <CellSitesWaiting {...props} />
  ) : (
    <CellSitesBlocked {...props} />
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
