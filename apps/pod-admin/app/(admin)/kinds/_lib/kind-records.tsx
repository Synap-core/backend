"use client";

/**
 * The Records tab of a kind's page (concept d5b0277c §3, "Records is a View,
 * not a capped list"): a Table / Board / Grid switch, and under it the kind's
 * own SAVED view of that type, drawn exactly as a saved view's page draws it
 * (`RenderedObject`, the renderer bundle in a frame); pod admin never redraws
 * a view (founder, 22 Dec 2026). The kind's view is found with `views.list`;
 * when it has none the tab invites the person to save one (`views.create`,
 * pod-wide): opening a page never writes (decision 28158a74, a kind starts
 * with an invitation to create its look). A kind that cannot board has no Board option; a kind without a
 * declared lifecycle boards on one of its choice fields (a "Group by" chip).
 * The choice lives in the address (`?view=`). A failed read or create says so
 * and keeps Try again; a proposed create says it is proposed: never a blank.
 * A record clicked in the frame opens the admin shell's side panel (default).
 * ONE filter row narrows the drawn view (frame contract 55, `narrow`): a
 * search box (debounced: the frame's read budget is per minute) and, on Table
 * and Grid, a Stage chip from the kind's declared lifecycle (`?stage=`). A
 * pipeline Board has no Stage chip (its columns are the stages); a kanban
 * Board has search only. A change reaches the running frame live: it is never
 * part of the frame's key.
 */

import { Button, Input } from "@heroui/react";
import { Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  CELL_FRAME_NARROW_SEARCH_MAX,
  type CellFrameViewNarrow,
} from "@synap-core/types/cell-bridge";
import { trpc } from "../../../../lib/trpc";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { ViewSwitch } from "../../components/view-switch";
import { RenderedObject } from "../../../_lib/object/content/rendered-object";
import { loadFailure } from "../../../_lib/object/load-failure";
import { personError } from "../../../_lib/person-error";
import {
  choiceFieldsOf,
  groupedBy,
  pickKindView,
  recordViewFromParam,
  recordViewsFor,
  GROUP_BY_PREFIX,
  type RecordViewKey,
  type RecordViewSpec,
} from "../../../_lib/kind-home/record-views";
import { UNCLASSIFIED_KEY } from "../../../_lib/kind-home/model";
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";

/** Wait for the typing to settle: the frame read budget is per minute. */
export const SEARCH_DELAY_MS = 300;

export function KindRecordsTab({ ctx }: { ctx: KindCtx }) {
  const t = kindsT();
  const params = useSearchParams();
  const replaceParams = useReplaceParams();
  const lifecycle = ctx.reads.lifecycle;
  const { options, specs, groupBy } = recordViewsFor({
    slug: ctx.slug,
    hasLifecycle: !ctx.reads.none && !!lifecycle.data,
    choiceFields: choiceFieldsOf(ctx.fields),
  });
  const asked = recordViewFromParam(params.get("view"));
  // A Board the kind cannot have falls back to the table; while the lifecycle
  // is still being read, a Board link waits rather than flicker to the table.
  const view: RecordViewKey = options.includes(asked) ? asked : "table";
  const waiting = asked === "board" && lifecycle.isLoading;
  const spec = specs[view];
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    // The pod drops a search longer than it reads, and every row would
    // show: the box holds at most that many characters, and a longer paste
    // narrows by its start.
    const id = setTimeout(
      () => setSearch(typed.trim().slice(0, CELL_FRAME_NARROW_SEARCH_MAX)),
      SEARCH_DELAY_MS
    );
    return () => clearTimeout(id);
  }, [typed]);
  // The Stage chip: Table and Grid only; a pipeline's columns are its stages.
  const stages = (ctx.reads.stages ?? []).filter(
    (s) => s.key !== UNCLASSIFIED_KEY
  );
  const askedStage = params.get("stage");
  const stage =
    view !== "board" && stages.some((s) => s.key === askedStage)
      ? askedStage
      : null;
  const narrow: CellFrameViewNarrow | undefined =
    search || stage
      ? {
          ...(search ? { search } : {}),
          ...(stage ? { statuses: [stage] } : {}),
        }
      : undefined;
  // A failed lifecycle read is not "no lifecycle": the kind may well board on
  // its stages, so no view is chosen (or made) from a guess.
  const lifecycleFailed = lifecycle.isError && !ctx.reads.none;
  const labels: Record<RecordViewKey, string> = {
    table: t("records.table"),
    board: t("records.board"),
    grid: t("records.grid"),
  };

  if (ctx.role) {
    return (
      <SectionCard title={t("section.records")}>
        <ResourceRowEmpty message={t("records.role")} />
      </SectionCard>
    );
  }

  if (lifecycleFailed) {
    return (
      <ResourceRowError
        message={t("section.failed")}
        retrying={lifecycle.isFetching}
        onRetry={() => void lifecycle.refetch()}
      />
    );
  }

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
            maxLength={CELL_FRAME_NARROW_SEARCH_MAX}
            size="sm"
            radius="md"
            variant="bordered"
            startContent={<Search size={14} className="text-foreground/40" />}
          />
        }
        filters={
          view === "board" ? (
            groupBy.length > 0 ? (
              <GroupByChip ctx={ctx} spec={spec} />
            ) : undefined
          ) : stages.length > 0 ? (
            <FilterChip
              label={t("records.stage")}
              value={stage}
              onChange={(next) =>
                replaceParams((p) => {
                  if (next) p.set("stage", next);
                  else p.delete("stage");
                })
              }
              options={stages.map((s) => ({
                id: s.key,
                label: s.label,
                // A done/lost stage counts only its last N days: said, so
                // "Done 4" never reads as every Done record.
                count:
                  s.count !== null && s.windowDays !== null
                    ? t("records.stage.windowed", {
                        n: s.count,
                        days: s.windowDays,
                      })
                    : s.count,
              }))}
            />
          ) : undefined
        }
        tabs={
          // The page's own tabs are a pill strip; this is a control (icon
          // buttons in a box, as every list page's view switch), so the two
          // never read as one stacked tab row.
          <ViewSwitch<RecordViewKey>
            view={view}
            onChange={(next) =>
              replaceParams((p) => {
                if (next === "table") p.delete("view");
                else p.set("view", next);
              })
            }
            layouts={options}
            labels={{ aria: t("records.view"), ...labels }}
          />
        }
      />
      {waiting ? (
        <ResourceRowEmpty message={t("records.making")} />
      ) : spec ? (
        <KindSavedView
          // One view at a time: a switch starts the next from nothing.
          key={view}
          ctx={ctx}
          spec={spec}
          narrow={narrow}
          name={t("records.name", { name: ctx.name, view: labels[view] })}
        />
      ) : null}
    </div>
  );
}

/** The kind's saved view of `spec.type`: found and drawn, else an invitation to save it. */
function KindSavedView({
  ctx,
  spec,
  name,
  narrow,
}: {
  ctx: KindCtx;
  spec: RecordViewSpec;
  name: string;
  narrow: CellFrameViewNarrow | undefined;
}) {
  const t = kindsT();
  const utils = trpc.useUtils();
  const list = trpc.views.list.useQuery(
    {
      profileSlug: ctx.slug,
      workspaceId: null,
      includePodWide: true,
      limit: 100,
    },
    { retry: false, staleTime: 30_000 }
  );
  const found = list.data
    ? pickKindView(list.data.items, ctx.slug, spec.type)
    : null;
  const [proposed, setProposed] = useState(false);
  const create = trpc.views.create.useMutation({
    // Awaited: the save stays pending until the list holds the new view, so
    // the invitation never flashes back between the two.
    onSuccess: async (res) => {
      if (res.status === "proposed") setProposed(true);
      await utils.views.list.invalidate();
    },
  });
  const save = () =>
    create.mutate({
      name,
      type: spec.type,
      scopeProfileIds: [ctx.profileId],
      config: spec.config,
    });

  const failure = list.isError
    ? loadFailure(list.error, "View")
    : create.isError
      ? loadFailure(create.error, "View")
      : null;
  if (failure)
    return (
      <ResourceRowError
        message={failure.title}
        hint={<p className="type-meta text-foreground/70">{failure.message}</p>}
        retrying={list.isFetching || create.isPending}
        onRetry={() => {
          // A failed save is tried again by the person, never by itself.
          create.reset();
          void list.refetch();
        }}
      />
    );
  if (proposed && !found)
    return <ResourceRowEmpty message={t("records.proposed")} />;
  if (!found && (!list.isSuccess || create.isPending))
    return <ResourceRowEmpty message={t("records.making")} />;
  if (!found)
    return (
      <div className="flex flex-col items-center gap-3 px-3 py-8 text-center">
        <p className="type-meta text-foreground/65">{t("records.unsaved")}</p>
        <Button size="sm" color="primary" radius="md" onPress={save}>
          {t("records.save")}
        </Button>
      </div>
    );
  return (
    <RenderedObject
      // A new grouping is a new drawing: the frame is read afresh. The
      // search and stage are NOT in the key: they reach the running frame.
      key={`${found.id}:${groupedBy(found) ?? ""}`}
      subject={{ kind: "view", viewId: found.id, viewType: spec.type }}
      workspaceId={null}
      title={name}
      fill
      fallback={<ResourceRowEmpty message={t("records.noRenderer")} />}
      failureAlone
      narrow={narrow}
    />
  );
}

/** "Group by": the current choice and one door, the kind's choice fields. */
function GroupByChip({
  ctx,
  spec,
}: {
  ctx: KindCtx;
  spec: RecordViewSpec | undefined;
}) {
  const t = kindsT();
  const utils = trpc.useUtils();
  const list = trpc.views.list.useQuery(
    {
      profileSlug: ctx.slug,
      workspaceId: null,
      includePodWide: true,
      limit: 100,
    },
    { retry: false, staleTime: 30_000 }
  );
  // A failed change says so (the chip keeps its old choice) and clears itself
  // on the next try.
  const update = trpc.views.update.useMutation({
    onSuccess: () => void utils.views.list.invalidate(),
  });
  const saved = spec
    ? list.data
      ? pickKindView(list.data.items, ctx.slug, spec.type)
      : null
    : null;
  if (!spec || !saved) return null;
  const choices = choiceFieldsOf(ctx.fields);
  const current = groupedBy(saved) ?? choices[0]?.slug ?? null;
  return (
    <>
      <FilterChip
        label={t("records.groupBy")}
        value={current}
        allLabel={null}
        showCount={false}
        clearable={false}
        options={choices.map((c) => ({ id: c.slug, label: c.label }))}
        onChange={(next) => {
          if (!next || next === current) return;
          update.mutate({
            id: saved.id,
            config: {
              ...((saved.config as Record<string, unknown> | null) ?? {}),
              groupByField: `${GROUP_BY_PREFIX}${next}`,
            },
          });
        }}
      />
      {update.isError && (
        <ResourceRowError
          compact
          message={t("records.groupBy.failed", {
            reason: personError(update.error),
          })}
        />
      )}
    </>
  );
}
