"use client";

/**
 * Agents — a member gets their own agents (`_lib/member-agents-page.tsx`).
 * The rest of this file is the pod admin's page:
 *
 * every agent that can reach this pod, grouped by HOW IT RUNS
 * (variant A, founder 10–11 Dec 2026): the person's own AI pinned first
 * ("Your AI"), then Managed by Synap · On a computer · Connects by itself.
 * The grouping teaches the three ways without a sentence; the words
 * "internal" and "external" never appear.
 *
 * Reads, each failing on its own (a failure is never "no agents"):
 *  - `agentUsers.list` — the roster (presence, keys, origin, the viewer's
 *    verbs), floored to the viewer (D1a);
 *  - `agentUsers.roster` — whether each can start, and how the pod would
 *    start it (`wake.how`: a computer's runner puts it On a computer);
 *  - `synapAi.status` — the viewer's own Synap AI, lifted out of the groups
 *    so it never shows twice;
 *  - `grantRoles.list` + `grantRoles.holders` (Permissions' `useRolesData`)
 *    — the role a row's chip names: the pod's answer (`roleOfAgent`).
 *
 * One control row (page grammar §9): search, Works for, Status, and the one
 * primary, Add agent. A row opens the agent's page (`agentHref`). Waiting
 * keys and connect requests are decided in Review (the one attention door):
 * the banner and the row's "Needs your OK" open it. `?focus=<agentUserId>`
 * is received by the `data-row-id` wrappers.
 */

import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { AgentRunsOn } from "@synap-core/types/agents";
import {
  resolveAgentRunsOnLabel,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { agentHref, navHref, personHref } from "../../../lib/console-nav";
import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { formatRelative } from "../../../lib/format";
import { getQueryKey } from "@trpc/react-query";
import { useT } from "../../../lib/i18n/locale-provider";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { WaitingBand } from "../components/waiting-band";
import { SectionCard } from "../components/section-card";
import { FilterChip, ListToolbar } from "../components/list-page";
import type { FilterOption } from "../components/filter-chip";
import { useFocusRow } from "../components/use-focus-row";
import { filterBySearch } from "../components/list-search";
import { ListSearch, useDebouncedQuery } from "../components/list-search-box";
import { en as shellEn, fr as shellFr } from "../components/copy";
import { useAgentPeople } from "../../_lib/object/views/agent-object";
import { CommandLine } from "../../_lib/command-line";
import { SETUP_COMMAND } from "../devices/_lib/computer-model";
import type { SynapAiStatusLike } from "../intelligence/_lib/intelligence-model";
import {
  AGENT_EXCEPTIONS,
  agentListMark,
  agentListName,
  agentOwnerKey,
  agentOwnerOf,
  agentReviewHref,
  agentWakeSource,
  buildAgentRoster,
  groupAgentsByRunsOn,
  yourAiMark,
  type AgentException,
  type AgentListMark,
  type AgentRowView,
} from "./_lib/agent-roster";
import { AgentListRow, type AgentOwnerFace } from "./_lib/agent-list-row";
import type { PersonalityLike } from "../../_lib/object/views/agent-tabs";
import { AgentRoleChip, useAgentRoles } from "./_lib/agent-role-chip";
import { agentRoleFace, type AgentRolesRead } from "./_lib/agent-role";
import { FindInMarketplace } from "../marketplace/_lib/marketplace-link";
import { AddAgentButton } from "./_lib/add-agent";
import { MemberAgentsPage } from "./_lib/member-agents-page";
import { useConsoleRole } from "../components/side-nav-role";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };
const SEARCH_CATALOGS = { en: shellEn, fr: shellFr };

/** Where every waiting access request is decided. */
const ACCESS_REVIEW_HREF = navHref("review", { type: "access" });

/** The groups, in the order the list draws them. */
const GROUP_ORDER: readonly AgentRunsOn[] = ["managed", "computer", "self"];

/** A group's one door, in its header: where that way of running is set up. */
const GROUP_DOOR: Partial<
  Record<
    AgentRunsOn,
    { href: string; key: "group.managed.door" | "group.computer.door" }
  >
> = {
  managed: { href: navHref("intelligence"), key: "group.managed.door" },
  computer: { href: navHref("computers"), key: "group.computer.door" },
};

export default function AgentsPage() {
  const role = useConsoleRole();
  return (
    <Suspense fallback={<PageFallback />}>
      {role === "admin" ? <AgentsInner /> : <MemberAgentsPage />}
    </Suspense>
  );
}

function AgentsInner() {
  const t = useT(CATALOGS);
  const ts = useT(SEARCH_CATALOGS);
  const search = useDebouncedQuery();
  const [worksFor, setWorksFor] = useState<string | null>(null);
  const [status, setStatus] = useState<AgentException | null>(null);
  // Computers have their own page (Devices); their agents stay here.
  const list = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  // Whether each agent can start, and how the pod would start it: the one
  // wake read. A failed read is said above the lists.
  const rosterRead = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
  });
  const wakes = agentWakeSource(rosterRead);
  // The viewer's own Synap AI, pinned first (founder, 3 Dec 2026: he looked
  // here and found none). The read Intelligence and the chat gate use.
  const synapAi = trpc.synapAi.status.useQuery(undefined, {
    staleTime: 30_000,
  });
  const synapAiId = synapAi.data?.agentUserId ?? null;
  const { viewerId, ownerName, personName } = useAgentPeople();
  // Every role an agent can hold (Permissions' list): a row's chip names the
  // one its access equals.
  const roles = useAgentRoles();
  // Each agent's default personality (`users.agent_role`, W5a #1848), named
  // from the personalities the viewer can see; one unnamed draws nothing.
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const personalityOf = (slug: string | null | undefined) =>
    (slug &&
      personalities.data?.personalities.find(
        (p) => p.slug === slug && !p.archived
      )) ||
    null;

  useEffect(() => {
    if (list.isError) redirectToLoginIfUnauthorized(list.error);
  }, [list.isError, list.error]);
  const isAuthRedirecting = list.error?.data?.code === "UNAUTHORIZED";

  useFocusRow({ ready: !list.isLoading });

  const roster = useMemo(
    () =>
      buildAgentRoster(list.data ?? [], [], viewerId, (iso) =>
        formatRelative(iso)
      ),
    [list.data, viewerId]
  );

  const router = useRouter();
  const openAgent = (id: string) => router.push(agentHref(id));

  const nameOf = (v: AgentRowView): string =>
    agentListName(v.row, viewerId, ownerName, {
      synapAi: t("synapAi.name"),
      synapAiOf: (owner) => t("synapAi.of", { owner }),
    });

  const ownerFace = (v: AgentRowView): AgentOwnerFace => {
    const o = agentOwnerOf(v.row);
    if (!o) return null;
    if (o.kind === "pod") return { kind: "pod" };
    return personFace(o.id);
  };

  /** A person as the row draws them: their initials, "You" for the viewer. */
  const personFace = (userId: string): AgentOwnerFace => {
    const name = personName(userId);
    if (!name) return null;
    return {
      kind: "person",
      name,
      label: userId === viewerId ? t("owner.you") : name,
      href: personHref(userId),
    };
  };

  const others = roster.filter((v) => v.row.id !== synapAiId);
  const marks = new Map<string, AgentListMark>(
    others.map((v) => [v.row.id, agentListMark(v)])
  );
  const found = filterBySearch(others, search.query, (v) => [
    nameOf(v),
    v.row.email,
    v.row.hostComputer?.name,
  ]).filter(
    (v) =>
      (worksFor === null || agentOwnerKey(v.row) === worksFor) &&
      (status === null || marks.get(v.row.id)?.exception === status)
  );
  const groups = groupAgentsByRunsOn(found, wakes);
  const waiting = others.filter((v) => v.needsReview).length;
  const filtered = !!search.query || worksFor !== null || status !== null;

  // The filters' values come from the data (page grammar §9).
  const worksForOptions = ((): FilterOption[] => {
    const counts = new Map<string, number>();
    for (const v of others) {
      const k = agentOwnerKey(v.row);
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const label = (k: string): string | null =>
      k === "pod"
        ? t("owner.pod")
        : k === viewerId
          ? t("owner.you")
          : ownerName(k);
    const options: FilterOption[] = [];
    for (const [id, count] of counts) {
      const name = label(id);
      // A person the pod's members do not name is never offered as an id.
      if (name !== null) options.push({ id, label: name, count });
    }
    return options.sort(
      (a, b) => order(a.id) - order(b.id) || a.label.localeCompare(b.label)
    );
    function order(k: string) {
      return k === viewerId ? 0 : k === "pod" ? 2 : 1;
    }
  })();
  const statusOptions = ((): FilterOption<AgentException>[] => {
    const counts = new Map<AgentException, number>();
    for (const m of marks.values())
      if (m.exception)
        counts.set(m.exception, (counts.get(m.exception) ?? 0) + 1);
    return AGENT_EXCEPTIONS.filter((e) => counts.has(e)).map((e) => ({
      id: e,
      label: resolveStatusLabel(e),
      count: counts.get(e) ?? 0,
    }));
  })();

  const isLoading = list.isLoading || isAuthRedirecting;

  const rows = (views: AgentRowView[]): ReactNode => (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {views.map((v) => {
        const mark = marks.get(v.row.id) ?? agentListMark(v);
        return (
          <div
            key={v.row.id}
            data-row-id={v.row.id}
            className="rounded-md transition-shadow"
          >
            <AgentListRow
              name={nameOf(v)}
              personality={personalityOf(v.row.agentRole)}
              sub={v.row.hostComputer?.name ?? null}
              owner={ownerFace(v)}
              role={
                <AgentRoleChip
                  face={agentRoleFace(v.row.id, roles, {
                    noOwnAccess: !!v.row.builtIn || !!v.row.isPersonalAgent,
                  })}
                  className="hidden sm:inline-flex"
                />
              }
              mark={mark}
              markHref={v.needsReview ? agentReviewHref(v.row) : null}
              synapAi={!!v.row.isPersonalAgent}
              onSelect={() => openAgent(v.row.id)}
            />
          </div>
        );
      })}
    </div>
  );

  return (
    <PageShell>
      <PageHeader
        title={resolveObjectNounPlural("agent")}
        actions={
          <FindInMarketplace
            kind="agent"
            label={t("member.find")}
            reads={() => [getQueryKey(trpc.agentUsers.roster)]}
          />
        }
      />

      <ListToolbar
        search={
          <ListSearch
            value={search.input}
            onChange={search.setInput}
            label={ts("listSearch.agents")}
            className=""
          />
        }
        filters={
          <>
            {/* On a phone the row scrolls sideways (page grammar §9). */}
            {worksForOptions.length > 1 && (
              <FilterChip
                label={t("filter.worksFor")}
                allLabel={t("filter.worksFor.all")}
                options={worksForOptions}
                value={worksFor}
                onChange={setWorksFor}
              />
            )}
            {statusOptions.length > 0 && (
              <FilterChip
                label={t("filter.status")}
                allLabel={t("filter.status.all")}
                options={statusOptions}
                value={status}
                onChange={setStatus}
              />
            )}
          </>
        }
        primary={<AddAgentButton />}
      />

      <div className="flex flex-col gap-4">
        {waiting > 0 && (
          <WaitingBand
            href={ACCESS_REVIEW_HREF}
            title={t("waiting", { n: waiting })}
          />
        )}

        <YourAi
          read={synapAi}
          owner={viewerId ? personFace(viewerId) : null}
          roles={roles}
          personality={personalityOf(
            roster.find((v) => v.row.id === synapAiId)?.row.agentRole
          )}
          onOpen={openAgent}
        />

        {wakes.status === "failed" && (
          <ResourceRowError
            message={t("wakesFailed")}
            onRetry={() => void rosterRead.refetch()}
          />
        )}

        {isLoading ? (
          <SectionCard title={resolveAgentRunsOnLabel("managed")}>
            <ResourceRowSkeleton count={3} />
          </SectionCard>
        ) : list.isError ? (
          <ResourceRowError
            message={t("list.failed")}
            onRetry={() => void list.refetch()}
          />
        ) : others.length === 0 ? (
          // Nobody else yet: the one command a new computer runs connects it
          // and sets it up to start its agents (the computers' empty list
          // says the same).
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
            <p className="type-meta text-foreground/65">{t("list.none")}</p>
            <CommandLine command={SETUP_COMMAND} />
          </div>
        ) : found.length === 0 && filtered ? (
          <ResourceRowEmpty
            message={
              search.query ? (
                ts("listSearch.none", { query: search.query })
              ) : (
                <span className="flex flex-col items-center gap-2">
                  {t("list.noneFiltered")}
                  <Button
                    size="sm"
                    variant="flat"
                    radius="md"
                    onPress={() => {
                      setWorksFor(null);
                      setStatus(null);
                    }}
                  >
                    {t("list.clearFilters")}
                  </Button>
                </span>
              )
            }
          />
        ) : (
          // A group with no agent is omitted: the grouping is the lesson,
          // and Add agent is how a way of running is filled.
          GROUP_ORDER.filter((g) => groups[g].length > 0).map((g) => {
            const door = GROUP_DOOR[g];
            return (
              <SectionCard
                key={g}
                title={resolveAgentRunsOnLabel(g)}
                count={groups[g].length}
                actions={
                  door ? (
                    <Link
                      href={door.href}
                      className="type-meta font-medium text-primary underline-offset-2 hover:underline"
                    >
                      {t(door.key)}
                    </Link>
                  ) : undefined
                }
              >
                {rows(groups[g])}
              </SectionCard>
            );
          })
        )}
      </div>
    </PageShell>
  );
}

/**
 * "Your AI": one row, the person's own Synap AI, pinned first. Its role chip
 * reads its KEY (the one grant a Synap AI turn reads under). Not connected
 * yet is its exception word; it opens its page, where it is connected.
 */
function YourAi({
  read,
  owner,
  roles,
  personality,
  onOpen,
}: {
  read: {
    data?: SynapAiStatusLike & { keyId: string; agentUserId: string };
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
  /** The viewer, as the row draws them ("You", their initials). */
  owner: AgentOwnerFace;
  roles: AgentRolesRead | null;
  personality: PersonalityLike | null;
  onOpen: (id: string) => void;
}) {
  const t = useT(CATALOGS);
  const s = read.data;
  return (
    <SectionCard title={t("yourAi.title")}>
      {read.isLoading ? (
        <ResourceRowSkeleton count={1} />
      ) : read.isError || !s ? (
        <ResourceRowError
          message={t("synapAi.failed")}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <div className="-mx-2" data-row-id={s.agentUserId}>
          <AgentListRow
            name={t("synapAi.name")}
            personality={personality}
            owner={owner}
            role={
              s.connected ? (
                <AgentRoleChip
                  face={agentRoleFace(s.agentUserId, roles)}
                  className="hidden sm:inline-flex"
                />
              ) : null
            }
            mark={yourAiMark(s)}
            synapAi
            onSelect={() => onOpen(s.agentUserId)}
          />
        </div>
      )}
    </SectionCard>
  );
}
