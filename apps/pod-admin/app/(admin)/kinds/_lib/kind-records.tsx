"use client";

/**
 * The Records tab of a kind's page (concept d5b0277c §3, "Records is a View,
 * not a capped list"): ONE filter row (search, Stage, Space, a Table / Board
 * switch), then the records with "Load more". The filters live in the
 * address (`?stage=`, `?space=`, `?view=`) so a stage row on Home lands here
 * already filtered. A row selects the record into the side panel; its own
 * page is one door away. A failed read says so and keeps Try again: never an
 * empty list.
 */

import { Input } from "@heroui/react";
import { Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { formatRelative } from "../../../../lib/format";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import { ListCard } from "../../components/list-page";
import { ResourceRow, ResourceRowEmpty } from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { SegmentedChoice } from "../../components/segmented-choice";
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";
import { StageDot, stageWord } from "./kind-home";
import { recordsBoard, UNCLASSIFIED_KEY } from "../../../_lib/kind-home/model";

export const RECORDS_PAGE = 50;
const SEARCH_DELAY_MS = 250;
const VIEWS = ["table", "board"] as const;
type RecordsView = (typeof VIEWS)[number];

/** A row of `entities.adminList`, as this tab and the side panel read it. */
export interface KindRecord {
  id: string;
  title: string | null;
  status: string | null;
  workspaceName: string | null;
  createdAt: Date | string;
}

export function KindRecordsTab({
  ctx,
  selectedId,
  onSelect,
}: {
  ctx: KindCtx;
  selectedId: string | null;
  onSelect: (r: KindRecord) => void;
}) {
  const t = kindsT();
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const stage = params.get("stage");
  const space = params.get("space");
  const view: RecordsView = params.get("view") === "board" ? "board" : "table";
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState(1);

  useEffect(() => {
    const id = setTimeout(() => setQuery(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(id);
  }, [typed]);
  useEffect(() => setPages(1), [stage, space, query]);

  const workspaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const reads = trpc.useQueries((q) =>
    Array.from({ length: pages }, (_, i) =>
      q.entities.adminList(
        {
          profileSlug: ctx.slug,
          ...(stage ? { status: stage } : {}),
          ...(space ? { workspaceId: space } : {}),
          ...(query ? { search: query } : {}),
          limit: RECORDS_PAGE,
          offset: i * RECORDS_PAGE,
        },
        { staleTime: 30_000, retry: false }
      )
    )
  );
  const first = reads[0];
  const last = reads[reads.length - 1];
  const items: KindRecord[] = reads.flatMap((r) =>
    r.data ? r.data.items : []
  );
  const total = first?.data?.total ?? null;
  const stages = (ctx.reads.stages ?? []).filter(
    (s) => s.key !== UNCLASSIFIED_KEY
  );
  const stageWords = new Map(stages.map((s) => [s.key, s] as const));
  const setParam = (key: string, value: string | null) =>
    replaceParams((p) => {
      if (value) p.set(key, value);
      else p.delete(key);
    });

  if (ctx.role) {
    return (
      <SectionCard title={t("section.records")}>
        <ResourceRowEmpty message={t("records.role")} />
      </SectionCard>
    );
  }

  const spaces = workspaces.data ?? [];
  return (
    <div className="flex flex-col gap-3">
      <FilterRow
        className="mb-0"
        search={
          <Input
            aria-label={t("records.search", { name: ctx.name })}
            placeholder={t("records.search", { name: ctx.name })}
            value={typed}
            onValueChange={setTyped}
            size="sm"
            radius="md"
            variant="bordered"
            startContent={<Search size={14} className="text-foreground/40" />}
          />
        }
        filters={
          <>
            {stages.length > 0 && (
              <FilterChip
                label={t("records.stage")}
                value={stage}
                onChange={(next) => setParam("stage", next)}
                options={stages.map((s) => ({
                  id: s.key,
                  label: s.label,
                  count: s.count,
                }))}
              />
            )}
            {spaces.length > 1 && (
              <FilterChip
                label={t("records.space")}
                value={space}
                onChange={(next) => setParam("space", next)}
                options={spaces.map((w) => ({ id: w.id, label: w.name }))}
              />
            )}
          </>
        }
        tabs={
          <SegmentedChoice<RecordsView>
            ariaLabel={t("records.view")}
            active={view}
            onSelect={(next) =>
              setParam("view", next === "table" ? null : next)
            }
            options={[
              { key: "table", label: t("records.table") },
              { key: "board", label: t("records.board") },
            ]}
          />
        }
      />
      {view === "table" ? (
        <ListCard
          title={t("section.records")}
          hideTitle
          variant="flat"
          count={total}
          loading={!first || first.isLoading}
          isError={reads.some((r) => r.isError) && items.length === 0}
          onRetry={() => void first?.refetch()}
          errorMessage={t("records.failed")}
          rowCount={items.length}
          emptyMessage={
            stage || space || query ? t("records.noMatch") : t("records.none")
          }
          pagination={{
            kind: "more",
            hasNext: total !== null && items.length < total,
            isFetchingNext: !!last?.isFetching && pages > 1,
            onLoadMore: () => setPages((n) => n + 1),
          }}
          footer={
            last?.isError && items.length > 0 ? (
              <p role="alert" className="text-[12px] text-status-down">
                {t("records.nextFailed")}
              </p>
            ) : undefined
          }
        >
          <div className="divide-y divide-foreground/[0.05]">
            {items.map((r) => {
              const s = r.status ? stageWords.get(r.status) : undefined;
              return (
                <ResourceRow
                  key={r.id}
                  leading={s ? <StageDot s={s} /> : undefined}
                  Icon={s ? undefined : ctx.mark.Icon}
                  primary={r.title?.trim() || t("records.untitled")}
                  secondary={t("records.where", {
                    space: r.workspaceName ?? t("records.podWide"),
                    when: formatRelative(r.createdAt),
                  })}
                  status={undefined}
                  actions={
                    s ? (
                      <span className="text-[12px] text-foreground/65">
                        {stageWord(s, t)}
                      </span>
                    ) : undefined
                  }
                  onSelect={() => onSelect(r)}
                />
              );
            })}
          </div>
        </ListCard>
      ) : (
        <BoardView
          ctx={ctx}
          items={items}
          selectedId={selectedId}
          onSelect={onSelect}
          failed={reads.some((r) => r.isError) && items.length === 0}
          loading={!first || first.isLoading}
          onRetry={() => void first?.refetch()}
        />
      )}
    </div>
  );
}

function BoardView({
  ctx,
  items,
  selectedId,
  onSelect,
  failed,
  loading,
  onRetry,
}: {
  ctx: KindCtx;
  items: KindRecord[];
  selectedId: string | null;
  onSelect: (r: KindRecord) => void;
  failed: boolean;
  loading: boolean;
  onRetry: () => void;
}) {
  const t = kindsT();
  const cols = recordsBoard(ctx.reads.stages ?? [], items);
  if (failed)
    return (
      <p role="alert" className="text-[12.5px] text-status-down">
        {t("records.failed")}{" "}
        <button type="button" className="underline" onClick={onRetry}>
          {t("failed.retry")}
        </button>
      </p>
    );
  if (loading) return <ResourceRowEmpty message="…" />;
  return (
    <div className="flex gap-3 overflow-x-auto pb-1">
      {cols.map((c) => (
        <section
          key={c.stage.key}
          aria-label={stageWord(c.stage, t)}
          className="flex w-56 shrink-0 flex-col gap-1.5 rounded-xl bg-foreground/[0.04] p-2 ring-1 ring-inset ring-foreground/10"
        >
          <h3 className="flex items-center gap-2 px-1 text-[12.5px] font-medium text-foreground">
            <StageDot s={c.stage} />
            {stageWord(c.stage, t)}
            <span className="text-foreground/55">{c.items.length}</span>
          </h3>
          {c.items.length === 0 ? (
            <p className="px-1 text-[12px] text-foreground/55">
              {t("records.board.empty")}
            </p>
          ) : (
            c.items.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={r.id === selectedId}
                onClick={() => onSelect(r)}
                className="rounded-lg bg-background px-2 py-1.5 text-left text-[12.5px] ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.04] aria-pressed:ring-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                {r.title?.trim() || t("records.untitled")}
              </button>
            ))
          )}
        </section>
      ))}
    </div>
  );
}
