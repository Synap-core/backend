"use client";

/**
 * Approvals › Grid's head (it was Agents & work's landing): the agents, one row each — who it is, how its
 * writes land (the choice in force and the pod's own sentence). The row opens
 * the agent's page, where the ONE control for it lives
 * (`agentUsers.setPosture`); "Why, per space" opens the grid narrowed to that
 * agent. Above them, the pod default those rows follow, with
 * its door to Settings. The full grid follows it.
 */

import { Button } from "@heroui/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { MatrixAgentRow } from "@synap-core/types/agent-matrix";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { trpc } from "../../../../../lib/trpc";
import { agentHref, navHref } from "../../../../../lib/console-nav";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { writesSummary } from "../../../../../lib/agent-writes/agent-writes";
import { AgentMark } from "../../../../_lib/object/provenance-chips";
import { ResourceRow } from "../../../components/resource-row";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** Rows drawn before "Show all" (lists are capped, rules/ui-composition). */
export const AGENT_LIST_CAP = 12;

/** The pod default every "follows the pod default" row means. EXPLAIN. */
export function PodDefaultLine() {
  const t = useT(CATALOGS);
  const read = trpc.governanceRules.reversibleDefault.useQuery(undefined, {
    staleTime: 30_000,
  });
  if (read.isLoading) {
    return (
      <div className="h-5 w-2/3 rounded bg-foreground/[0.06] shimmer-pulse" />
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-foreground/70">
      {read.isError || !read.data ? (
        <span className="text-status-down">
          {t("podDefault.failed")}{" "}
          <button
            type="button"
            className="font-medium text-primary underline-offset-2 hover:underline"
            onClick={() => void read.refetch()}
          >
            {t("retry")}
          </button>
        </span>
      ) : (
        <span>
          {read.data.enabled ? t("podDefault.on") : t("podDefault.off")}
        </span>
      )}
      <Link
        href={navHref("settings")}
        className="inline-flex min-h-6 items-center font-medium text-primary underline-offset-2 hover:underline"
      >
        {t("podDefault.change")}
      </Link>
    </p>
  );
}

export function AgentList({
  agents,
  whyHref,
}: {
  agents: ReadonlyArray<{ agent: MatrixAgentRow; computer: string | null }>;
  whyHref: (agentUserId: string) => string;
}) {
  const t = useT(CATALOGS);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? agents : agents.slice(0, AGENT_LIST_CAP);
  return (
    <div className="flex flex-col gap-2">
      <ul className="divide-y divide-foreground/[0.05] rounded-lg ring-1 ring-inset ring-foreground/10">
        {shown.map(({ agent, computer }) => (
          <AgentRow
            key={agent.agentUserId}
            agent={agent}
            computer={computer}
            whyHref={whyHref(agent.agentUserId)}
          />
        ))}
      </ul>
      {shown.length < agents.length && (
        <div>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            onPress={() => setShowAll(true)}
          >
            {t("showAll", { count: agents.length })}
          </Button>
        </div>
      )}
    </div>
  );
}

function AgentRow({
  agent,
  computer,
  whyHref,
}: {
  agent: MatrixAgentRow;
  computer: string | null;
  whyHref: string;
}) {
  const t = useT(CATALOGS);
  const gov = trpc.agentUsers.governance.useQuery(
    { agentUserId: agent.agentUserId },
    { staleTime: 60_000, retry: false }
  );
  const router = useRouter();
  const who = [
    agent.agentType ? resolveServiceName(agent.agentType) : null,
    computer,
    agent.paused ? t("row.paused") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary = gov.data ? writesSummary(gov.data) : null;
  // How its writes land, after who it is, on the row's one second line.
  const writes: ReactNode = gov.isLoading ? null : gov.error?.data?.code ===
    "NOT_FOUND" ? (
    t("row.writesHidden")
  ) : gov.isError || !summary ? (
    <span className="text-status-down">
      {t("row.writesFailed")}{" "}
      <button
        type="button"
        className="font-medium text-primary underline-offset-2 hover:underline"
        onClick={() => void gov.refetch()}
      >
        {t("retry")}
      </button>
    </span>
  ) : (
    [
      summary.label,
      summary.line,
      summary.computer
        ? t("row.computerDecides", { computer: summary.computer.name })
        : null,
    ]
      .filter(Boolean)
      .join(" · ")
  );

  return (
    <li data-row-id={agent.agentUserId}>
      <ResourceRow
        leading={<AgentMark name={agent.name} size="sm" />}
        primary={agent.name}
        secondary={
          <>
            {who}
            {who && writes ? " · " : null}
            {writes}
          </>
        }
        onSelect={() => router.push(agentHref(agent.agentUserId))}
        wrap
        actions={
          <Button
            as={Link}
            href={whyHref}
            size="sm"
            variant="light"
            radius="md"
            className="min-h-10"
            aria-label={t("row.why.aria", { name: agent.name })}
          >
            {t("row.why")}
          </Button>
        }
      />
    </li>
  );
}
