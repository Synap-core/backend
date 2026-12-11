"use client";

/**
 * Agents — every agent that can reach this pod, how it is doing, and who
 * answers for it.
 *
 * Roster: `agentUsers.list` (presence, keys, origin, reach, the viewer's
 * verbs) joined on `agentUserId` with `diagnose.agents` (lifetime approve /
 * refuse standing). Both reads are floored to the viewer (D1a): agents in
 * workspaces the viewer cannot see are not listed, and standings exist only
 * for agents the viewer owns (a pod admin opens any agent's scorecard from
 * its page). Each row is identity + one sentence + at most
 * one action; detail opens the agent's page.
 *
 * Pending keys and connect requests are NOT approved here — the row's one
 * action goes to Review, the one attention door. `?focus=<agentUserId>` (a
 * link from before agents had a page; ⌘K now opens `agentHref`) is received
 * by the `data-row-id` wrappers.
 */

import { Button } from "@heroui/react";
import { ArrowRight, Bot, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useMemo } from "react";
import { agentHref, navHref } from "../../../lib/console-nav";
import { AccessSummary } from "../../_lib/access/access-summary";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { formatRelative } from "../../../lib/format";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { SectionCard } from "../components/section-card";
import { useFocusRow } from "../components/use-focus-row";
import { filterBySearch } from "../components/list-search";
import { ListSearch, useDebouncedQuery } from "../components/list-search-box";
import { en as shellEn, fr as shellFr } from "../components/copy";
import { useAgentPeople } from "../../_lib/object/views/agent-object";
import {
  agentReviewHref,
  agentWakeLine,
  agentWakeSource,
  agentWakeView,
  buildAgentRoster,
  standingLine,
  type AgentRowView,
  type AgentWakeSource,
} from "./_lib/agent-roster";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./_lib/copy";
import { CommandLine } from "../../_lib/command-line";
import { SETUP_COMMAND } from "../devices/_lib/computer-model";
import {
  yourAiView,
  type SynapAiStatusLike,
} from "../intelligence/_lib/intelligence-model";

const CATALOGS = { en, fr };
const SEARCH_CATALOGS = { en: shellEn, fr: shellFr };

/** Where every waiting access request is decided. */
const ACCESS_REVIEW_HREF = navHref("review", { type: "access" });

export default function AgentsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <AgentsInner />
    </Suspense>
  );
}

function AgentsInner() {
  const t = useT(CATALOGS);
  const ts = useT(SEARCH_CATALOGS);
  const search = useDebouncedQuery();
  // Computers have their own page (Computers); their agents stay here.
  const list = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  // Standings and owner names enrich rows; a failed read leaves them out
  // rather than failing the roster.
  const standings = trpc.diagnose.agents.useQuery(undefined, {
    staleTime: 60_000,
  });
  // Whether each agent can be woken, and its template: the pod's one wake
  // read (`agentUsers.roster`). A failed read is said above the lists.
  const rosterRead = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
  });
  const wakes = agentWakeSource(rosterRead);
  // The viewer's own Synap AI, first: the AI they talk to, named as such
  // (founder, 3 Dec 2026: he looked here and found none). One read, the one
  // Intelligence › Your AI and the chat gate use; its row is lifted out of
  // the lists below so it never shows twice.
  const synapAi = trpc.synapAi.status.useQuery(undefined, {
    staleTime: 30_000,
  });
  const synapAiId = synapAi.data?.agentUserId ?? null;
  const { viewerId } = useAgentPeople();

  useEffect(() => {
    if (list.isError) redirectToLoginIfUnauthorized(list.error);
  }, [list.isError, list.error]);
  const isAuthRedirecting = list.error?.data?.code === "UNAUTHORIZED";

  useFocusRow({ ready: !list.isLoading });

  const roster = useMemo(
    () =>
      buildAgentRoster(list.data ?? [], standings.data ?? [], viewerId, (iso) =>
        formatRelative(iso)
      ),
    [list.data, standings.data, viewerId]
  );

  // A row opens the agent's page in the console (`agentHref`): the same body
  // `/open/agent/:id` draws, with the same acts, at an address that can be
  // shared.
  const router = useRouter();
  const openAgent = (id: string) => router.push(agentHref(id));

  const found = useMemo(
    () =>
      filterBySearch(
        roster.filter((v) => v.row.id !== synapAiId),
        search.query,
        (v) => [v.row.name, v.row.email, v.sentence]
      ),
    [roster, search.query, synapAiId]
  );
  const connected = found.filter((v) => v.direction === "external");
  const podOwn = found.filter((v) => v.direction === "house");
  const waiting = roster.filter((v) => v.needsReview).length;

  const isLoading = list.isLoading || isAuthRedirecting;

  return (
    <PageShell>
      <PageHeader
        title={resolveObjectNounPlural("agent")}
        description={t("description")}
      />

      <div className="flex flex-col gap-4">
        <SynapAiCard read={synapAi} onOpen={openAgent} />
        {roster.length > 0 && (
          <ListSearch
            value={search.input}
            onChange={search.setInput}
            label={ts("listSearch.agents")}
          />
        )}
        {waiting > 0 && (
          <Link
            href={ACCESS_REVIEW_HREF}
            className="flex min-h-10 items-center justify-between gap-3 rounded-lg bg-status-stale/10 px-3 py-2 text-[12.5px] text-foreground ring-1 ring-inset ring-status-stale/30 transition-colors hover:bg-status-stale/15"
          >
            <span>{t("waiting", { n: waiting })}</span>
            <span className="inline-flex shrink-0 items-center gap-1 font-medium">
              Review
              <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>
        )}

        {wakes.status === "failed" && (
          <ResourceRowError
            message={t("wakesFailed")}
            onRetry={() => void rosterRead.refetch()}
          />
        )}

        <SectionCard
          title={t("connected.title")}
          hint={t("connected.hint")}
          actions={
            connected.length > 0 ? (
              <span className="text-[11px] tabular text-foreground/65">
                {connected.length}
              </span>
            ) : null
          }
        >
          {isLoading ? (
            <ResourceRowSkeleton count={3} />
          ) : list.isError ? (
            <ResourceRowError
              message={t("connected.failed")}
              onRetry={() => void list.refetch()}
            />
          ) : connected.length === 0 && search.query ? (
            <ResourceRowEmpty
              message={ts("listSearch.none", { query: search.query })}
            />
          ) : connected.length === 0 ? (
            // The one command a new computer runs: it connects it and sets
            // it up to start its agents (`SETUP_COMMAND`, the computers'
            // empty list says the same).
            <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
              <p className="text-[12.5px] text-foreground/65">
                {t("connected.none")}
              </p>
              <CommandLine command={SETUP_COMMAND} />
            </div>
          ) : (
            <AgentRows views={connected} wakes={wakes} onSelect={openAgent} />
          )}
        </SectionCard>

        {podOwn.length > 0 && (
          <SectionCard title={t("own.title")} hint={t("own.hint")}>
            <AgentRows views={podOwn} wakes={wakes} onSelect={openAgent} />
          </SectionCard>
        )}
      </div>
    </PageShell>
  );
}

/**
 * "Your Synap AI": one row, the person's own AI, with its access chip (its
 * key's grant, the one thing it may do) and where it stands. Opens its page,
 * where "What it can do" sets that grant. A failed read says so with Retry.
 */
function SynapAiCard({
  read,
  onOpen,
}: {
  read: {
    data?: SynapAiStatusLike & { keyId: string; agentUserId: string };
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
  onOpen: (id: string) => void;
}) {
  const t = useT(CATALOGS);
  const s = read.data;
  const view = s ? yourAiView(s) : null;
  return (
    <SectionCard title={t("synapAi.title")} hint={t("synapAi.hint")}>
      {read.isLoading ? (
        <ResourceRowSkeleton count={1} />
      ) : read.isError || !s || !view ? (
        <ResourceRowError
          message={t("synapAi.failed")}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <div className="-mx-2">
          <ResourceRow
            Icon={Sparkles}
            primary={t("synapAi.name")}
            secondary={
              <span className="inline-flex min-w-0 items-center gap-2">
                <AccessSummary
                  holder={{ kind: "key", id: s.keyId }}
                  withSentence={false}
                />
                <span className="truncate">{view.sentence}</span>
              </span>
            }
            status={view.status}
            onSelect={() => onOpen(s.agentUserId)}
            wrap
          />
        </div>
      )}
    </SectionCard>
  );
}

function AgentRows({
  views,
  wakes,
  onSelect,
}: {
  views: AgentRowView[];
  wakes: AgentWakeSource;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {views.map((v) => {
        const standing = standingLine(v.standing);
        const wake = agentWakeLine(agentWakeView(v.row, wakes));
        return (
          <div
            key={v.row.id}
            data-row-id={v.row.id}
            className="rounded-md transition-shadow"
          >
            <ResourceRow
              Icon={Bot}
              primary={v.row.name ?? v.row.email ?? "Unnamed agent"}
              secondary={
                <span className="inline-flex min-w-0 items-center gap-2">
                  <AccessSummary
                    holder={{ kind: "agent", id: v.row.id }}
                    withSentence={false}
                  />
                  <span className="truncate">
                    {[
                      v.sentence,
                      wake ? `${wake}.` : null,
                      standing ? `${standing}.` : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  </span>
                </span>
              }
              status={v.status}
              onSelect={() => onSelect(v.row.id)}
              wrap
              actions={
                v.needsReview ? (
                  <Button
                    as={Link}
                    href={agentReviewHref(v.row)}
                    size="sm"
                    variant="flat"
                    radius="md"
                    className="min-h-9"
                  >
                    Review
                  </Button>
                ) : undefined
              }
            />
          </div>
        );
      })}
    </div>
  );
}
