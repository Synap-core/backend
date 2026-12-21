"use client";

/**
 * The Home and Work tabs of a kind's page (lane Kind Home, founder 21 Dec
 * 2026). Pod admin's DEFAULT Home of a kind: drawn in code from reads that
 * already exist, never a bento (rules/surfaces). "Choose a Home" is not here:
 * a Home's store is the surface attached to a space or a project, and a kind
 * is neither (`HOME_OWNER_KINDS` = workspace, project).
 *
 * Home: how many records, by declared stage; what moved lately; what is
 * running on its records; the processes of this kind. Work: the lifecycle as
 * a row of stages, each with the processes that start there.
 * Shaping is in `_lib/kind-home/model.ts`.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import type { LucideIcon } from "lucide-react";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { isUnitTone } from "@synap-core/types/units";
import { trpc } from "../../../../lib/trpc";
import { navHref, SEARCH_DESTINATION } from "../../../../lib/console-nav";
import { formatRelative } from "../../../../lib/format";
import { toneMarkClass } from "../../../_lib/tone";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { kindsT } from "./copy";
import {
  homeEmptyState,
  recentlyMoved,
  runningOnKind,
  stageRows,
  startsOf,
  UNCLASSIFIED_KEY,
  workMap,
  type ProcessRefLike,
  type ProcessWithStarts,
  type StageRow,
} from "../../../_lib/kind-home/model";

/** What Home lists of each part; the rest is behind its own door. */
export const KIND_HOME_MOVED_SHOWN = 5;
export const KIND_HOME_RUNNING_SHOWN = 5;
export const KIND_HOME_PROCESSES_SHOWN = 6;
/** Processes whose starts the Work tab reads (one `playbooks.get` each). */
export const KIND_WORK_PROCESSES_READ = 12;

const CHIP =
  "inline-flex items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[12px] text-foreground/80 ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.09] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus";

export interface KindHomeProps {
  slug: string;
  role: boolean;
  /** Entities of this kind, from the page's own count; null = unread. */
  recordCount: number | null;
  mark: { Icon: LucideIcon };
  processes: readonly ProcessRefLike[] | null;
  processesRead: "loading" | "failed" | "ready";
  onRetryProcesses: () => void;
}

/** The stages of the kind: its declared lifecycle with the board's counts. */
function useStages(slug: string) {
  const lifecycle = trpc.lifecycle.get.useQuery(
    { profileSlug: slug, workspaceId: null },
    { retry: false, staleTime: 60_000 }
  );
  const board = trpc.lifecycle.board.useQuery(
    { profileSlug: slug, firstN: 10 },
    { retry: false, staleTime: 30_000 }
  );
  // A kind with no declared lifecycle answers PRECONDITION_FAILED: a fact.
  const none = lifecycle.error?.data?.code === "PRECONDITION_FAILED";
  const stages: StageRow[] | null = useMemo(
    () =>
      lifecycle.data
        ? stageRows(lifecycle.data.options, board.data?.columns ?? null)
        : null,
    [lifecycle.data, board.data]
  );
  return { lifecycle, board, none, stages };
}

function stageLabel(s: StageRow, t: ReturnType<typeof kindsT>): string {
  return s.key === UNCLASSIFIED_KEY ? t("home.unclassified") : s.label;
}

function StageChip({ s, t }: { s: StageRow; t: ReturnType<typeof kindsT> }) {
  return (
    <span
      className={`rounded-md px-2 py-0.5 text-[12px] ring-1 ring-inset ${
        isUnitTone(s.tone)
          ? toneMarkClass(s.tone)
          : "bg-foreground/[0.06] text-foreground/75 ring-foreground/10"
      }`}
    >
      {stageLabel(s, t)}
    </span>
  );
}

export function KindHomeTab(props: KindHomeProps) {
  const t = kindsT();
  const router = useRouter();
  const { slug, role } = props;
  const { lifecycle, board, none, stages } = useStages(slug);
  const moving = trpc.lifecycle.moving.useQuery(
    { limit: 100 },
    { staleTime: 30_000 }
  );
  const empty = homeEmptyState(role, props.recordCount);
  const moved = recentlyMoved(
    board.data?.columns ?? null,
    KIND_HOME_MOVED_SHOWN
  );
  const running = moving.data ? runningOnKind(moving.data.items, slug) : null;
  const processes = props.processes ?? [];

  return (
    <div className="flex flex-col gap-4">
      <SectionCard
        title={t("home.stages")}
        count={board.data ? board.data.total : undefined}
      >
        {empty === "role" ? (
          <ResourceRowEmpty message={t("records.role")} />
        ) : lifecycle.isLoading || (lifecycle.data && board.isLoading) ? (
          <ResourceRowSkeleton count={1} />
        ) : none ? (
          empty === "no-records" ? (
            <ResourceRowEmpty message={t("home.noRecords")} />
          ) : (
            <ResourceRowEmpty message={t("lifecycle.none")} />
          )
        ) : lifecycle.isError ? (
          <ResourceRowError
            message={t("lifecycle.failed")}
            onRetry={() => void lifecycle.refetch()}
          />
        ) : empty === "no-records" ? (
          <ResourceRowEmpty message={t("home.noRecords")} />
        ) : (
          <>
            <ol className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2">
              {(stages ?? []).map((s) => (
                <li
                  key={s.key}
                  className="flex flex-col gap-1.5 rounded-lg bg-foreground/[0.03] px-3 py-2.5 ring-1 ring-inset ring-foreground/[0.06]"
                >
                  <span className="text-[22px] font-semibold tabular-nums text-foreground">
                    {s.count === null ? "–" : s.count}
                  </span>
                  <span>
                    <StageChip s={s} t={t} />
                  </span>
                </li>
              ))}
            </ol>
            {board.isError && (
              <ResourceRowError
                message={t("home.countsFailed")}
                onRetry={() => void board.refetch()}
              />
            )}
          </>
        )}
      </SectionCard>

      {empty === null && (
        <SectionCard title={t("home.moved")}>
          {board.isLoading ? (
            <ResourceRowSkeleton count={2} />
          ) : board.isError ? (
            <ResourceRowError
              message={t("home.movedFailed")}
              onRetry={() => void board.refetch()}
            />
          ) : moved.length === 0 ? (
            <ResourceRowEmpty message={t("home.movedNone")} />
          ) : (
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {moved.map((r) => (
                <ResourceRow
                  key={r.id}
                  Icon={props.mark.Icon}
                  primary={r.name?.trim() || t("records.untitled")}
                  secondary={t("home.movedWhen", {
                    stage: r.status ? resolveStatusLabel(r.status) : "–",
                    when: formatRelative(r.since),
                  })}
                  onSelect={() =>
                    router.push(SEARCH_DESTINATION.entity.href(r.id))
                  }
                />
              ))}
            </div>
          )}
        </SectionCard>
      )}

      {empty === null && (
        <SectionCard
          title={t("home.running")}
          count={running ? running.records.length : undefined}
        >
          {moving.isLoading ? (
            <ResourceRowSkeleton count={2} />
          ) : !running ? (
            <ResourceRowError
              message={t("home.runningFailed")}
              onRetry={() => void moving.refetch()}
            />
          ) : running.records.length === 0 ? (
            <ResourceRowEmpty message={t("home.runningNone")} />
          ) : (
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {running.records.slice(0, KIND_HOME_RUNNING_SHOWN).map((r) => (
                <ResourceRow
                  key={r.entityId}
                  Icon={props.mark.Icon}
                  primary={r.title?.trim() || t("records.untitled")}
                  secondary={t("home.runningSessions", { n: r.work.length })}
                  onSelect={() =>
                    router.push(SEARCH_DESTINATION.entity.href(r.entityId))
                  }
                />
              ))}
            </div>
          )}
        </SectionCard>
      )}

      <SectionCard
        title={t("section.processes")}
        count={props.processesRead === "ready" ? processes.length : undefined}
      >
        {props.processesRead === "loading" ? (
          <ResourceRowSkeleton count={1} />
        ) : props.processesRead === "failed" ? (
          <ResourceRowError
            message={t("links.failed")}
            onRetry={props.onRetryProcesses}
          />
        ) : processes.length === 0 ? (
          <ResourceRowEmpty message={t("processes.none")} />
        ) : (
          <div className="flex flex-wrap gap-2">
            {processes.slice(0, KIND_HOME_PROCESSES_SHOWN).map((p) => (
              <ProcessChip key={p.id} p={p} />
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function ProcessChip({ p }: { p: ProcessRefLike }) {
  return (
    <Link
      href={`${navHref("processes")}/${encodeURIComponent(p.id)}`}
      className={CHIP}
    >
      {p.name}
      <span className="text-[11px] text-foreground/55">
        {resolveStatusLabel(p.status)}
      </span>
    </Link>
  );
}

function ProcessChips({ list }: { list: readonly ProcessRefLike[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {list.map((p) => (
        <ProcessChip key={p.id} p={p} />
      ))}
    </div>
  );
}

export function KindWorkTab(props: KindHomeProps) {
  const t = kindsT();
  const { slug } = props;
  const { lifecycle, board, none, stages } = useStages(slug);
  // The starts live on each playbook (`subjectProfile.activators`): one
  // `playbooks.get` each, capped. No read gives them for a kind at once.
  const refs = (props.processes ?? []).slice(0, KIND_WORK_PROCESSES_READ);
  return (
    <WorkBody
      {...props}
      refs={refs}
      lifecycleLoading={lifecycle.isLoading}
      lifecycleFailed={lifecycle.isError && !none}
      retryLifecycle={() => void lifecycle.refetch()}
      none={none}
      stages={stages}
      boardFailed={board.isError}
      t={t}
    />
  );
}

function WorkBody(
  props: KindHomeProps & {
    refs: readonly ProcessRefLike[];
    lifecycleLoading: boolean;
    lifecycleFailed: boolean;
    retryLifecycle: () => void;
    none: boolean;
    stages: StageRow[] | null;
    boardFailed: boolean;
    t: ReturnType<typeof kindsT>;
  }
) {
  const { t, refs } = props;
  const starts = useStartsOf(refs);
  const processes: ProcessWithStarts[] = refs.map((p, i) => ({
    ...p,
    starts: starts[i] ?? null,
  }));
  const map = workMap(props.stages ?? [], processes);
  const more = (props.processes?.length ?? 0) - refs.length;

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title={t("work.stages")}>
        {props.lifecycleLoading || props.processesRead === "loading" ? (
          <ResourceRowSkeleton count={2} />
        ) : props.lifecycleFailed ? (
          <ResourceRowError
            message={t("lifecycle.failed")}
            onRetry={props.retryLifecycle}
          />
        ) : props.processesRead === "failed" ? (
          <ResourceRowError
            message={t("links.failed")}
            onRetry={props.onRetryProcesses}
          />
        ) : props.none || !props.stages ? (
          <div className="flex flex-col gap-3">
            <ResourceRowEmpty message={t("work.noLifecycle")} />
            {refs.length > 0 && <ProcessChips list={refs} />}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {map.onCreate.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-foreground/70">
                  {t("work.onCreate")}
                </span>
                <ProcessChips list={map.onCreate} />
              </div>
            )}
            <ol className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2">
              {map.stages.map(({ stage, starting }) => (
                <li
                  key={stage.key}
                  className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] px-3 py-2.5 ring-1 ring-inset ring-foreground/[0.06]"
                >
                  <span>
                    <StageChip s={stage} t={t} />
                  </span>
                  {starting.length > 0 ? (
                    <ProcessChips list={starting} />
                  ) : (
                    <span className="text-[12px] text-foreground/50">
                      {t("work.nothingStarts")}
                    </span>
                  )}
                </li>
              ))}
            </ol>
            {props.boardFailed && (
              <p className="text-[12px] text-foreground/60">
                {t("home.countsFailed")}
              </p>
            )}
          </div>
        )}
      </SectionCard>

      {props.processesRead === "ready" && refs.length === 0 && (
        <SectionCard title={t("work.acts")}>
          <ResourceRowEmpty message={t("processes.none")} />
        </SectionCard>
      )}
      {(map.others.length > 0 ||
        map.orphaned.length > 0 ||
        map.unread.length > 0) && (
        <SectionCard title={t("work.acts")}>
          <div className="flex flex-col gap-3">
            {map.others.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] text-foreground/60">
                  {t("work.byHand")}
                </span>
                <ProcessChips list={map.others} />
              </div>
            )}
            {map.orphaned.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] text-foreground/60">
                  {t("work.orphaned")}
                </span>
                <ProcessChips list={map.orphaned} />
              </div>
            )}
            {map.unread.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] text-status-down">
                  {t("work.unread")}
                </span>
                <ProcessChips list={map.unread} />
              </div>
            )}
            {more > 0 && (
              <p className="text-[12px] text-foreground/55">
                {t("work.more", { n: more })}
              </p>
            )}
          </div>
        </SectionCard>
      )}
    </div>
  );
}

/** Each process's starts, or null while unread/failed (never `[]`). */
function useStartsOf(
  refs: readonly ProcessRefLike[]
): Array<ReturnType<typeof startsOf> | null> {
  const results = trpc.useQueries((q) =>
    refs.map((p) =>
      q.playbooks.get({ id: p.id }, { staleTime: 60_000, retry: false })
    )
  );
  return results.map((r) =>
    r.data
      ? startsOf((r.data as { subjectProfile?: unknown }).subjectProfile)
      : null
  );
}
