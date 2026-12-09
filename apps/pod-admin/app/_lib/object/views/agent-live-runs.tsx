"use client";

/**
 * BEING DONE NOW on an agent's page: the sessions it runs right now, each a
 * door to its session. ONE read, the sessions door the work pages use
 * (`focusSessions.list`, narrowed in SQL to this agent's open sessions, with
 * `nextMove: true` for each row's `holder`, THE holder read); a run is live
 * when the holder names this agent and its runner is live (`liveRunsOf`,
 * `../agent-runs.ts`). The first {@link LIVE_RUNS_CAP}, then "Show all N".
 * Nothing running: OMITTED. A failed read says so, with a retry.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { trpc } from "../../../../lib/trpc";
import { formatDateTime } from "@synap-core/types/value-format";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import { SectionCard } from "../../../(admin)/components/section-card";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import { kindIcon } from "../kind-icon";
import { objectPage } from "../content/markdown-model";
import { liveRunsOf } from "../agent-runs";
import { RunMark } from "./session-run";
import { objectViewsT } from "./copy";

/** Live runs shown before "Show all N". */
export const LIVE_RUNS_CAP = 3;

/** The sessions read per agent: its open ones, most open first. */
const SESSIONS_READ = 50;

export function AgentLiveRuns({ agentId }: { agentId: string }) {
  const t = objectViewsT();
  const router = useRouter();
  const locale = useConsoleLocale();
  const [all, setAll] = useState(false);
  const read = trpc.focusSessions.list.useQuery(
    {
      agentId,
      status: [...OPEN_SESSION_STATUSES] as [
        (typeof OPEN_SESSION_STATUSES)[number],
        ...(typeof OPEN_SESSION_STATUSES)[number][],
      ],
      kind: "all",
      order: "open_first",
      nextMove: true,
      limit: SESSIONS_READ,
    },
    { staleTime: 15_000, retry: false }
  );
  if (read.isLoading) return null;
  if (read.isError || !read.data) {
    return (
      <SectionCard variant="flat" title={t("agent.live.title")}>
        <ResourceRowError
          message={t("agent.live.failed")}
          onRetry={() => void read.refetch()}
        />
      </SectionCard>
    );
  }
  const runs = liveRunsOf(read.data, agentId);
  if (runs.length === 0) return null;
  const shown = all ? runs : runs.slice(0, LIVE_RUNS_CAP);
  const SessionIcon = kindIcon("session");
  return (
    <SectionCard
      variant="flat"
      title={t("agent.live.title")}
      count={runs.length}
      actions={
        !all && runs.length > LIVE_RUNS_CAP ? (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="rounded-sm text-[12px] text-foreground/65 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("agent.live.showAll", { n: runs.length })}
          </button>
        ) : undefined
      }
    >
      <div
        className="-mx-2 divide-y divide-foreground/[0.05]"
        data-live-runs=""
      >
        {shown.map((run) => {
          const href = objectPage("session", run.sessionId);
          return (
            <ResourceRow
              key={run.sessionId}
              Icon={SessionIcon}
              primary={run.title}
              secondary={
                <span className="inline-flex items-center gap-1.5">
                  <RunMark tone={run.tone} label={run.label} />
                  {run.since && (
                    <span>
                      {t("run.since", {
                        time: formatDateTime(run.since, Date.now(), { locale }),
                      })}
                    </span>
                  )}
                </span>
              }
              onSelect={href ? () => router.push(href) : undefined}
            />
          );
        })}
      </div>
    </SectionCard>
  );
}
