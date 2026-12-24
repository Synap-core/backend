"use client";

/**
 * BEING DONE NOW on an agent's page: the sessions it runs right now, each a
 * door to its session, then "Waiting to start (N)": the sessions handed to
 * it that nothing runs yet (starting, or nobody runs them), each a door too.
 * ONE read, the sessions door the work pages use (`focusSessions.list`,
 * narrowed in SQL to this agent's open sessions, with `nextMove: true` for
 * each row's `holder`, THE holder read); a run is live when the holder names
 * this agent and its runner is live (`liveRunsOf`), waiting when its run
 * line reads starting or not running (`waitingRunsOf`, `../agent-runs.ts`).
 * The first {@link LIVE_RUNS_CAP} of each, then "Show all N". It is read
 * again only while a run moves on its own (`runsMove`: live or starting);
 * a hand-over or resume invalidates it. Nothing running and nothing waiting:
 * OMITTED. A failed read says so, with a retry.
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
import { liveRunsOf, runsMove, waitingRunsOf } from "../agent-runs";
import { RUN_LINE_REFETCH_MS, RunMark } from "./session-run";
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
    {
      staleTime: 15_000,
      retry: false,
      refetchInterval: (q) =>
        q.state.data && runsMove(q.state.data) ? RUN_LINE_REFETCH_MS : false,
    }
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
  const waiting = waitingRunsOf(read.data, agentId);
  if (runs.length === 0 && waiting.length === 0) return null;
  const more =
    runs.length > LIVE_RUNS_CAP || waiting.length > LIVE_RUNS_CAP
      ? runs.length + waiting.length
      : 0;
  const shownRuns = all ? runs : runs.slice(0, LIVE_RUNS_CAP);
  const shownWaiting = all ? waiting : waiting.slice(0, LIVE_RUNS_CAP);
  const SessionIcon = kindIcon("session");
  const open = (sessionId: string) => {
    const href = objectPage("session", sessionId);
    return href ? () => router.push(href) : undefined;
  };
  return (
    <SectionCard
      variant="flat"
      // Nothing running, only waiting: the section is named for what it shows.
      title={
        runs.length > 0 ? t("agent.live.title") : t("agent.live.waitingTitle")
      }
      count={runs.length > 0 ? runs.length : waiting.length}
      actions={
        !all && more > 0 ? (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="rounded-sm text-[12px] text-foreground/65 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("agent.live.showAll", { n: more })}
          </button>
        ) : undefined
      }
    >
      {shownRuns.length > 0 && (
        <div
          className="-mx-2 divide-y divide-foreground/[0.05]"
          data-live-runs=""
        >
          {shownRuns.map((run) => (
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
              onSelect={open(run.sessionId)}
            />
          ))}
        </div>
      )}
      {shownWaiting.length > 0 && (
        <div data-waiting-runs="">
          {runs.length > 0 && (
            <p className="mt-2 text-[12px] font-medium text-foreground/75">
              {t("agent.live.waiting", { n: waiting.length })}
            </p>
          )}
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {shownWaiting.map((w) => (
              <ResourceRow
                key={w.sessionId}
                Icon={SessionIcon}
                primary={w.title}
                secondary={
                  <RunMark tone={w.tone} label={w.label ?? t("run.starting")} />
                }
                onSelect={open(w.sessionId)}
              />
            ))}
          </div>
        </div>
      )}
    </SectionCard>
  );
}
