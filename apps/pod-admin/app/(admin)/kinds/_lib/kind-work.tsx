"use client";

/**
 * The Work tab of a kind's page (concept d5b0277c §4.2, "Work"): what starts
 * on its own at each stage and who may be started by hand, in plain words.
 * The stages are the kind's DECLARED lifecycle; the starts are read off each
 * process (`playbooks.get` `subjectProfile.activators`), one read each, capped.
 * A start that could not be read is said, never drawn as "nothing starts".
 * A stage row opens its inspector in the side panel: its starts, and the one
 * way to add one ("Add an automatic start"), which opens the process where a
 * start is saved (process-starts), never a second place to save one.
 */

import { Button } from "@heroui/react";
import { Plus, X } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";
import { StageDot, stageWord } from "./kind-home";
import {
  startsOf,
  workMap,
  UNCLASSIFIED_KEY,
  type ProcessRefLike,
  type ProcessWithStarts,
  type WorkMap,
} from "../../../_lib/kind-home/model";

/** Processes whose starts are read (one `playbooks.get` each). */
export const KIND_WORK_PROCESSES_READ = 12;

const processHref = (id: string) =>
  `${navHref("processes")}/${encodeURIComponent(id)}`;

/** The work map of a kind, shared by the tab and the stage inspector. */
export function useKindWork(ctx: KindCtx): {
  map: WorkMap | null;
  refs: readonly ProcessRefLike[];
  more: number;
  /** A process read is still in flight: its starts are not unread, just not here yet. */
  loading: boolean;
  /**
   * Every process was read: none loading, none failed, none cut by the cap.
   * Only then is "nothing starts here" a fact.
   */
  complete: boolean;
  /** Read again the processes whose read failed. */
  retryUnread: () => void;
} {
  const all = ctx.processes ?? [];
  const refs = all.slice(0, KIND_WORK_PROCESSES_READ);
  const results = trpc.useQueries((q) =>
    refs.map((p) =>
      q.playbooks.get({ id: p.id }, { staleTime: 60_000, retry: false })
    )
  );
  const stages = ctx.reads.stages;
  const processes: ProcessWithStarts[] = refs.map((p, i) => ({
    ...p,
    starts: results[i]?.data
      ? startsOf(
          (results[i]!.data as { subjectProfile?: unknown }).subjectProfile
        )
      : null,
  }));
  const loading = results.some((r) => r.isLoading);
  return {
    map: stages ? workMap(stages, processes) : null,
    refs,
    more: all.length - refs.length,
    loading,
    // The process list itself must have been read: an unread list is not "none".
    complete:
      ctx.processesRead === "ready" &&
      !loading &&
      all.length === refs.length &&
      results.every((r) => r.isSuccess),
    retryUnread: () =>
      results.forEach((r) => {
        if (r.isError) void r.refetch();
      }),
  };
}

export function KindWorkTab({
  ctx,
  onSelectStage,
}: {
  ctx: KindCtx;
  onSelectStage: (key: string) => void;
}) {
  const t = kindsT();
  const { lifecycle, none, stages } = ctx.reads;
  const { map, refs, more, loading, complete, retryUnread } = useKindWork(ctx);

  let stageBody: ReactNode;
  if (lifecycle.isLoading || ctx.processesRead === "loading" || loading) {
    stageBody = <ResourceRowSkeleton count={3} />;
  } else if (ctx.processesRead === "failed") {
    stageBody = (
      <ResourceRowError
        message={t("section.failed")}
        onRetry={ctx.onRetryProcesses}
      />
    );
  } else if (lifecycle.isError && !none) {
    stageBody = (
      <ResourceRowError
        message={t("section.failed")}
        onRetry={() => void lifecycle.refetch()}
      />
    );
  } else if (none || !stages || !map) {
    stageBody = (
      <div className="flex flex-col gap-2">
        <ResourceRowEmpty message={t("work.noLifecycle")} />
        <ProcessDoors list={refs} />
      </div>
    );
  } else {
    stageBody = (
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {map.onCreate.length > 0 && (
          <ResourceRow
            Icon={Plus}
            primary={t("work.onCreate")}
            secondary={map.onCreate
              .map((p) => t("work.starts", { process: p.name }))
              .join(" · ")}
          />
        )}
        {map.stages
          .filter((s) => s.stage.key !== UNCLASSIFIED_KEY)
          .map(({ stage, starting }) => (
            <ResourceRow
              key={stage.key}
              leading={<StageDot s={stage} />}
              primary={stageWord(stage, t)}
              secondary={
                starting.length > 0
                  ? starting
                      .map((p) => t("work.starts", { process: p.name }))
                      .join(" · ")
                  : complete
                    ? t("work.nothing")
                    : undefined
              }
              actions={
                stage.count === null ? undefined : (
                  <span className="type-caption tabular-nums text-foreground/70">
                    {stage.count}
                  </span>
                )
              }
              onSelect={() => onSelectStage(stage.key)}
            />
          ))}
      </div>
    );
  }

  return (
    <>
      <SectionCard title={t("work.title")}>{stageBody}</SectionCard>
      {ctx.processesRead === "ready" && (
        <SectionCard title={t("work.byHand")} hint={t("work.byHand.body")}>
          {refs.length === 0 ? (
            <ResourceRowEmpty message={t("work.none")} />
          ) : (
            <>
              <ProcessDoors list={refs} />
              {more > 0 && (
                <p className="type-meta text-foreground/55">
                  {t("work.more", { n: more })}
                </p>
              )}
            </>
          )}
          {map && !loading && map.unread.length > 0 && (
            <ResourceRowError
              compact
              message={`${t("work.unread")}: ${map.unread.map((p) => p.name).join(", ")}`}
              onRetry={retryUnread}
            />
          )}
          {map && map.orphaned.length > 0 && (
            <p className="type-meta text-foreground/60">
              {t("work.orphaned")}: {map.orphaned.map((p) => p.name).join(", ")}
            </p>
          )}
        </SectionCard>
      )}
    </>
  );
}

function ProcessDoors({ list }: { list: readonly ProcessRefLike[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {list.map((p) => (
        <li key={p.id}>
          <Link
            href={processHref(p.id)}
            className="inline-flex items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-0.5 type-meta text-foreground/80 ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.09] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            {p.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * The inspector of one stage (side panel, on demand): what starts here, and
 * "Add an automatic start", whose step 2 is the process's own "When it
 * starts". While it is open the header's button is quiet (`onAdding`).
 */
export function StageInspector({
  ctx,
  stageKey,
  onClose,
  onAdding,
}: {
  ctx: KindCtx;
  stageKey: string;
  onClose: () => void;
  onAdding: (adding: boolean) => void;
}) {
  const t = kindsT();
  const { map, refs, complete } = useKindWork(ctx);
  const [adding, setAdding] = useState(false);
  const entry = map?.stages.find((s) => s.stage.key === stageKey);
  if (!entry) return null;
  const { stage, starting } = entry;
  const toggle = (next: boolean) => {
    setAdding(next);
    onAdding(next);
  };
  return (
    <section aria-label={stageWord(stage, t)} className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <StageDot s={stage} />
        <h3 className="min-w-0 flex-1 truncate type-row-title font-semibold text-foreground">
          {stageWord(stage, t)}
        </h3>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="full"
          aria-label={t("rail.close")}
          onPress={() => {
            onAdding(false);
            onClose();
          }}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {starting.length === 0 ? (
        complete && (
          <p className="type-caption text-foreground/65">{t("work.nothing")}</p>
        )
      ) : (
        <ul className="flex flex-col gap-1 type-caption">
          {starting.map((p) => (
            <li key={p.id}>
              <Link
                href={processHref(p.id)}
                className="text-primary hover:underline"
              >
                {t("work.starts", { process: p.name })}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className="flex flex-col gap-2 rounded-lg bg-foreground/[0.04] p-3 type-caption">
          <p className="text-foreground/75">
            {t("work.add.body", { stage: stageWord(stage, t) })}
          </p>
          {refs.length === 0 ? (
            <p className="text-foreground/65">{t("work.add.none")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {refs.map((p) => (
                <li key={p.id}>
                  <Link
                    href={processHref(p.id)}
                    className="text-primary hover:underline"
                  >
                    {t("work.add.open", { process: p.name })}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Button
            size="sm"
            variant="light"
            radius="md"
            className="self-start"
            onPress={() => toggle(false)}
          >
            {t("rail.close")}
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="flat"
          radius="md"
          className="self-start"
          onPress={() => toggle(true)}
        >
          {t("work.add")}
        </Button>
      )}
    </section>
  );
}
