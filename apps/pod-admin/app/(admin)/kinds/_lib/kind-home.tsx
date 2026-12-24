"use client";

/**
 * The Home tab of a kind's page (founder, 22 Dec 2026, concept d5b0277c §4):
 * the DEFAULT design every kind gets until someone chooses a Home (drawn in
 * code from reads that already exist, never a bento). Three states, one at a
 * time: a brand-new empty kind (INVITE + EXPLAIN), a kind at work (where they
 * stand, what is being worked, what came in lately; Needs you first when
 * something waits) and a role (its own stages and who moved lately).
 * Shaping is in `_lib/kind-home/model.ts`.
 */

import { Button } from "@heroui/react";
import {
  Check,
  ChevronRight,
  Copy,
  Download,
  Sparkles,
  Workflow,
} from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { isUnitTone } from "@synap-core/types/units";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { navHref } from "../../../../lib/console-nav";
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
  fieldsHeld,
  nearestProcess,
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
/** Fields the empty kind's card shows before "N more". */
export const HOME_FIELDS_SHOWN = 5;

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

export function KindHomeTab({ ctx }: { ctx: KindCtx }) {
  if (ctx.shape === "empty") return <EmptyKind ctx={ctx} />;
  return <DefaultHome ctx={ctx} />;
}

// ─── A brand-new, empty kind ────────────────────────────────────────────────

function EmptyKind({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const [copied, setCopied] = useState(false);
  const nearest = nearestProcess(ctx.processes ?? []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ctx.setupRequest);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <SectionCard
        title={t("empty.title", { name: ctx.name })}
        hint={t("empty.lede")}
      >
        <ul className="-mx-2 flex flex-col">
          <Way
            icon={<Workflow className="h-4 w-4" aria-hidden />}
            title={t("empty.process")}
            body={
              nearest
                ? t("empty.process.some", { process: nearest.name })
                : t("empty.process.none")
            }
            door={
              nearest ? (
                <Link
                  href={`${navHref("processes")}/${encodeURIComponent(nearest.id)}`}
                  className="text-[12.5px] font-medium text-primary hover:underline"
                >
                  {nearest.name}
                </Link>
              ) : undefined
            }
          />
          <Way
            icon={<Download className="h-4 w-4" aria-hidden />}
            title={t("empty.bring")}
            body={t("empty.bring.body")}
            door={
              <Link
                href={navHref("sources")}
                className="text-[12.5px] font-medium text-primary hover:underline"
              >
                {t("empty.bring.open")}
              </Link>
            }
          />
          <Way
            ai
            icon={<Sparkles className="h-4 w-4" aria-hidden />}
            title={t("empty.ai")}
            body={t("empty.ai.body")}
            door={
              <Button
                size="sm"
                variant="flat"
                radius="md"
                startContent={
                  copied ? (
                    <Check className="h-3.5 w-3.5" aria-hidden />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden />
                  )
                }
                onPress={() => void copy()}
              >
                {copied ? t("empty.ai.copied") : t("empty.ai.copy")}
              </Button>
            }
          />
        </ul>
      </SectionCard>
      <HoldsCard ctx={ctx} />
    </>
  );
}

function Way({
  icon,
  title,
  body,
  door,
  ai = false,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  door?: ReactNode;
  ai?: boolean;
}) {
  return (
    <li className="flex items-start gap-3 border-t border-foreground/[0.06] px-2 py-3 first:border-t-0">
      <span
        aria-hidden
        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] ${
          ai ? "text-primary" : "text-foreground/65"
        }`}
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[13px] font-medium text-foreground">{title}</span>
        <span className="text-[12.5px] text-foreground/65">{body}</span>
      </div>
      {door && <div className="shrink-0 self-center">{door}</div>}
    </li>
  );
}

/** "What a content piece holds": the fields, then the stages. */
function HoldsCard({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const [all, setAll] = useState(false);
  const held = fieldsHeld(ctx.fields, HOME_FIELDS_SHOWN);
  const shown = all ? [...held.shown, ...held.more] : held.shown;
  const { lifecycle, none, stages } = ctx.reads;
  return (
    <SectionCard title={t("holds.title", { noun: ctx.name })}>
      {shown.length === 0 ? (
        <ResourceRowEmpty message={t("holds.none")} />
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {shown.map((f) => (
            <li
              key={f.slug}
              className="inline-flex items-center gap-1.5 rounded-full bg-foreground/[0.05] px-2.5 py-0.5 text-[12.5px] text-foreground/80"
            >
              {f.label}
              {f.required && (
                <span className="text-[11px] text-primary">
                  {t("holds.needed")}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {held.more.length > 0 && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="mt-1 self-start text-primary"
          onPress={() => setAll(!all)}
        >
          {all ? t("holds.fewer") : t("holds.more", { n: held.more.length })}
        </Button>
      )}
      {!none && !lifecycle.isError && stages && stages.length > 0 && (
        <div className="mt-3 flex flex-col gap-1.5 border-t border-foreground/[0.06] pt-3">
          <span className="text-[11px] font-medium uppercase tracking-wide text-foreground/55">
            {t("holds.stages")}
          </span>
          <ol className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-foreground/75">
            {stages
              .filter((s) => s.key !== UNCLASSIFIED_KEY)
              .map((s, i) => (
                <li key={s.key} className="inline-flex items-center gap-1.5">
                  {i > 0 && (
                    <ChevronRight
                      aria-hidden
                      className="h-3 w-3 text-foreground/35"
                    />
                  )}
                  {s.label}
                </li>
              ))}
          </ol>
        </div>
      )}
    </SectionCard>
  );
}

// ─── A kind at work, or a role ──────────────────────────────────────────────

function DefaultHome({ ctx }: { ctx: KindCtx }) {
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
  const { lifecycle, board, none, stages } = ctx.reads;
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
          finish && s.key === finish.key ? t("stand.finishLine") : undefined
        }
        actions={
          <span className="text-[13px] tabular-nums text-foreground/70">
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
            <span className="text-[11.5px] text-foreground/55">
              {t("stand.ended")}
            </span>
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {groups.ended.map(row)}
            </div>
          </div>
        )}
        {groups.none.length > 0 && (
          <p className="text-[12px] text-foreground/60">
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
      count={groups && groups.unmeasured === 0 ? groups.total : undefined}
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
              primary={r.title?.trim() || t("records.untitled")}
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
