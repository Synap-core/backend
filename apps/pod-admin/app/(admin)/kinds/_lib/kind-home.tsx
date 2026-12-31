"use client";

/**
 * The Home tab of a kind's page (founder, 22 Dec 2026, concept d5b0277c §4):
 * the DEFAULT design every kind gets until someone chooses a Home (drawn in
 * code from reads that already exist, never a bento). Three states, one at a
 * time: a kind with no records (INVITE: its first one), a kind at work (where they
 * stand, what is being worked, what came in lately; Needs you first when
 * something waits) and a role (its own stages and who moved lately).
 * Shaping is in `_lib/kind-home/model.ts`.
 */

import { Button } from "@heroui/react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { isUnitTone } from "@synap-core/types/units";
import {
  nounParams,
  resolveStatusLabel,
  type Noun,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { formatRelative } from "../../../../lib/format";
import { toneFillClass } from "../../../_lib/tone";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";
import {
  recentlyMoved,
  stageBar,
  stageGroups,
  UNCLASSIFIED_KEY,
  workingStage,
  type StageRow,
} from "../../../_lib/kind-home/model";

/** Rows each Home card draws before "Show all". */
export const HOME_WORKING_SHOWN = 4;
export const HOME_LATELY_SHOWN = 5;

type T = ReturnType<typeof kindsT>;

export function stageWord(s: StageRow, t: T): string {
  return s.key === UNCLASSIFIED_KEY ? t("home.unclassified") : s.label;
}

export function StageDot({ s }: { s: StageRow }) {
  return (
    <span
      aria-hidden
      className={`h-2 w-2 shrink-0 rounded-full ${
        isUnitTone(s.tone) ? toneFillClass(s.tone) : "bg-foreground/25"
      }`}
    />
  );
}

// ─── A kind with no records ─────────────────────────────────────────────────

/** The page of a kind with no records: its first one, and the page's one filled button. */
export function EmptyKind({
  noun,
  description,
  sourcesHref,
  onCreate,
}: {
  noun: Noun;
  description: string | null;
  sourcesHref: string;
  onCreate: () => void;
}) {
  const t = kindsT();
  const words = nounParams(noun);
  return (
    <SectionCard title={t("empty.title", words)}>
      <div className="flex flex-col items-start gap-4 pt-1">
        {description && (
          <p className="max-w-prose type-row-title text-foreground/70">
            {description}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button color="primary" radius="md" onPress={onCreate}>
            {t("empty.create", words)}
          </Button>
          <Button as={Link} href={sourcesHref} variant="light" radius="md">
            {t("empty.connect")}
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}

// ─── A kind at work, or a role ──────────────────────────────────────────────

export function KindHomeTab({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const { reads, role } = ctx;
  const waiting = reads.running?.records.filter((r) =>
    r.work.some((w) => w.asksYou)
  );
  return (
    <>
      {!role && waiting && waiting.length > 0 && (
        <SectionCard title={t("needs.title")} count={waiting.length}>
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {waiting.slice(0, HOME_WORKING_SHOWN).map((r) => (
              <ResourceRow
                key={r.entityId}
                Icon={ctx.mark.Icon}
                primary={r.title?.trim() || t("records.untitled")}
                secondary={t("needs.row", {
                  n: r.work.filter((w) => w.asksYou).length,
                })}
                onSelect={() => ctx.openRecord(r.entityId)}
              />
            ))}
          </div>
        </SectionCard>
      )}
      <StandCard ctx={ctx} />
      {!role && <WorkingCard ctx={ctx} />}
      {role ? <MovedCard ctx={ctx} /> : <LatelyCard ctx={ctx} />}
    </>
  );
}

function StandCard({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const { lifecycle, board, none, stages, total } = ctx.reads;
  const groups = stages ? stageGroups(stages) : null;
  const finish = groups?.finish ?? null;
  const bar = groups ? stageBar(groups) : [];
  let body: ReactNode;
  if (lifecycle.isLoading || (lifecycle.data && board.isLoading)) {
    body = <ResourceRowSkeleton count={3} />;
  } else if (none) {
    body = <ResourceRowEmpty message={t("stand.noLifecycle")} />;
  } else if (lifecycle.isError) {
    body = (
      <ResourceRowError
        message={t("section.failed")}
        onRetry={() => void lifecycle.refetch()}
      />
    );
  } else if (board.isError || !groups) {
    body = (
      <ResourceRowError
        message={t("stand.countsFailed")}
        onRetry={() => void board.refetch()}
      />
    );
  } else {
    const row = (s: StageRow) => (
      <ResourceRow
        key={s.key}
        leading={<StageDot s={s} />}
        primary={stageWord(s, t)}
        secondary={
          finish && s.key === finish.key
            ? s.windowDays !== null
              ? t("stand.finishLine.windowed", { days: s.windowDays })
              : t("stand.finishLine")
            : s.windowDays !== null
              ? t("stand.windowed", { days: s.windowDays })
              : undefined
        }
        actions={
          <span className="type-caption tabular-nums text-foreground/70">
            {s.count}
          </span>
        }
        onSelect={() => ctx.openStage(s.key)}
      />
    );
    body = (
      <div className="flex flex-col gap-3">
        {bar.length > 0 && (
          <div
            role="img"
            aria-label={t("stand.title")}
            className="flex h-2.5 gap-0.5 overflow-hidden rounded-full"
          >
            {bar.map((seg) => (
              <span
                key={seg.key}
                style={{ width: `${seg.share}%` }}
                className={`block min-w-[3px] ${
                  isUnitTone(seg.tone)
                    ? toneFillClass(seg.tone)
                    : "bg-foreground/25"
                }`}
              />
            ))}
          </div>
        )}
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {groups.live.map(row)}
        </div>
        {groups.ended.length > 0 && (
          <div className="flex flex-col">
            <span className="type-meta text-foreground/55">
              {t("stand.ended")}
            </span>
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {groups.ended.map(row)}
            </div>
          </div>
        )}
        {groups.none.length > 0 && (
          <p className="type-meta text-foreground/60">
            {t("stand.none", {
              stages: groups.none.map((s) => stageWord(s, t)).join(", "),
            })}
          </p>
        )}
        {groups.unmeasured > 0 && (
          <ResourceRowError
            compact
            message={t("stand.unmeasured", { n: groups.unmeasured })}
            onRetry={() => void board.refetch()}
          />
        )}
      </div>
    );
  }
  return (
    <SectionCard
      title={t("stand.title")}
      // The board's own total counts every record; the stage rows' sum would
      // add windowed done/lost counts to whole ones.
      count={
        groups && groups.unmeasured === 0 && total !== null ? total : undefined
      }
      hint={finish ? t("stand.finish", { stage: finish.label }) : undefined}
    >
      {body}
    </SectionCard>
  );
}

function WorkingCard({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const [all, setAll] = useState(false);
  const { stages, running, moving } = ctx.reads;
  const stage = stages ? workingStage(stages) : null;
  // OMIT: no active stage holds records, or nothing runs on them.
  if (moving.isLoading) return null;
  if (moving.isError || !running) {
    return stage ? (
      <SectionCard title={t("working.title", { stage: stage.label })}>
        <ResourceRowError
          message={t("section.failed")}
          onRetry={() => void moving.refetch()}
        />
      </SectionCard>
    ) : null;
  }
  if (!stage || running.records.length === 0) return null;
  const shown = all
    ? running.records
    : running.records.slice(0, HOME_WORKING_SHOWN);
  return (
    <SectionCard
      title={t("working.title", { stage: stage.label })}
      count={running.records.length}
    >
      <div className="-mx-2 divide-y divide-foreground/[0.05]">
        {shown.map((r) => (
          <ResourceRow
            key={r.entityId}
            Icon={ctx.mark.Icon}
            primary={r.title?.trim() || t("records.untitled")}
            secondary={t("working.sessions", { n: r.work.length })}
            onSelect={() => ctx.openRecord(r.entityId)}
          />
        ))}
      </div>
      {running.records.length > HOME_WORKING_SHOWN && !all && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="mt-1 self-start text-primary"
          onPress={() => setAll(true)}
        >
          {t("working.all", { n: running.records.length })}
        </Button>
      )}
    </SectionCard>
  );
}

function LatelyCard({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const recent = trpc.entities.adminList.useQuery(
    {
      profileSlug: ctx.slug,
      sort: "created",
      limit: HOME_LATELY_SHOWN,
      offset: 0,
    },
    { staleTime: 30_000 }
  );
  const stageByKey = new Map(
    (ctx.reads.stages ?? []).map((s) => [s.key, s] as const)
  );
  return (
    <SectionCard title={t("lately.title")}>
      {recent.isError ? (
        <ResourceRowError
          message={t("section.failed")}
          onRetry={() => void recent.refetch()}
        />
      ) : !recent.data ? (
        <ResourceRowSkeleton count={3} />
      ) : recent.data.items.length === 0 ? (
        <ResourceRowEmpty message={t("records.none")} />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {recent.data.items.map((r) => (
            <ResourceRow
              key={r.id}
              Icon={ctx.mark.Icon}
              primary={
                r.contentWithheld
                  ? t("records.private")
                  : r.title?.trim() || t("records.untitled")
              }
              secondary={t("lately.when", {
                stage: r.status
                  ? (stageByKey.get(r.status)?.label ??
                    resolveStatusLabel(r.status))
                  : "–",
                when: formatRelative(r.createdAt),
              })}
              onSelect={() => ctx.openRecord(r.id)}
            />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

type BoardColumns = Parameters<typeof recentlyMoved>[0];

/** A role's Home: who moved lately, from the board's own `since`. */
function MovedCard({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const { board } = ctx.reads;
  // `KindReads.board` is typed by `ReturnType<useQuery>`, which loses the
  // procedure's data type: name the shape `recentlyMoved` reads.
  const data = board.data as { columns?: BoardColumns } | undefined;
  const moved = recentlyMoved(data?.columns ?? null, HOME_LATELY_SHOWN);
  return (
    <SectionCard title={t("moved.title")}>
      {board.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : board.isError ? (
        <ResourceRowError
          message={t("section.failed")}
          onRetry={() => void board.refetch()}
        />
      ) : moved.length === 0 ? (
        <ResourceRowEmpty message={t("moved.none")} />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {moved.map((r) => (
            <ResourceRow
              key={r.id}
              Icon={ctx.mark.Icon}
              primary={r.name?.trim() || t("records.untitled")}
              secondary={t("lately.when", {
                stage: r.status ? resolveStatusLabel(r.status) : "–",
                when: formatRelative(r.since),
              })}
              onSelect={() => ctx.openRecord(r.id)}
            />
          ))}
        </div>
      )}
    </SectionCard>
  );
}
