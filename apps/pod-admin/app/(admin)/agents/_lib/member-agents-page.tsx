"use client";

/**
 * Agents for a member: their own agents and how each stands. A row opens
 * the agent's receiver page. No duty, pod setting or all-agents count: those
 * are the pod admin's.
 *
 * One read: `agentUsers.list({ mine: true })`, the agents this person made,
 * narrowed on the pod. A failed one is said, never "no agents".
 */
import { Button } from "@heroui/react";
import { getQueryKey } from "@trpc/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { agentHref, objectHrefFor } from "../../../../lib/console-nav";
import { formatRelative } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { useFocusRow } from "../../components/use-focus-row";
import { FindInMarketplace } from "../../marketplace/_lib/marketplace-link";
import { AgentListRow } from "./agent-list-row";
import {
  agentListMark,
  agentListName,
  agentReviewHref,
  buildAgentRoster,
} from "./agent-roster";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function MemberAgentsPage() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const list = trpc.agentUsers.list.useQuery(
    { includeComputers: false, mine: true },
    { staleTime: 30_000 }
  );

  useEffect(() => {
    if (list.isError) redirectToLoginIfUnauthorized(list.error);
  }, [list.isError, list.error]);
  const isError = list.isError;
  const isLoading = !isError && !list.data;
  useFocusRow({ ready: !isLoading });

  // No viewer id: it only tells my agents from others', and all are mine.
  const agents = buildAgentRoster(list.data ?? [], [], null, (iso) =>
    formatRelative(iso)
  );

  return (
    <PageShell width="wide">
      <PageHeader
        title={resolveObjectNounPlural("agent", locale)}
        description={t("member.description")}
        actions={
          <>
            <Button
              as={Link}
              href="/connect"
              size="sm"
              radius="md"
              variant="flat"
              startContent={<Plus aria-hidden className="h-3.5 w-3.5" />}
            >
              {t("member.connect")}
            </Button>
            <FindInMarketplace
              kind="agent"
              label={t("member.find")}
              reads={() => [getQueryKey(trpc.agentUsers.list)]}
            />
          </>
        }
      />
      {isError ? (
        <ResourceRowError
          message={t("member.failed")}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <SectionCard
          title={t("member.yours")}
          count={isLoading ? null : agents.length}
        >
          {isLoading ? (
            <ResourceRowSkeleton count={3} />
          ) : agents.length === 0 ? (
            <ResourceRowEmpty message={t("member.empty")} />
          ) : (
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {agents.map((v) => (
                <div key={v.row.id} data-row-id={v.row.id}>
                  <AgentListRow
                    name={agentListName(v.row, null, () => null, {
                      synapAi: t("synapAi.name"),
                      synapAiOf: (owner) => t("synapAi.of", { owner }),
                    })}
                    sub={
                      v.row.hostComputer
                        ? t("member.on", { computer: v.row.hostComputer.name })
                        : null
                    }
                    owner={null}
                    role={null}
                    mark={agentListMark(v)}
                    markHref={v.needsReview ? agentReviewHref(v.row) : null}
                    synapAi={!!v.row.isPersonalAgent}
                    onSelect={() =>
                      router.push(
                        objectHrefFor(
                          "member",
                          agentHref(v.row.id),
                          "agent",
                          v.row.id
                        )
                      )
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      )}
    </PageShell>
  );
}
