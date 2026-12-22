"use client";

/**
 * The Records tab of a kind's page (concept d5b0277c §3, "Records is a View,
 * not a capped list"): a Table / Board / Grid switch, and under it the kind's
 * own SAVED view of that type, drawn exactly as a saved view's page draws it
 * (`RenderedObject`, the renderer bundle in a frame); pod admin never redraws
 * a view (founder, 22 Dec 2026). The kind's view is found with `views.list`
 * and, when it has none, made ONCE when the person opens it (`views.create`,
 * pod-wide). A kind that cannot board has no Board option; a kind without a
 * declared lifecycle boards on one of its choice fields (a "Group by" chip).
 * The choice lives in the address (`?view=`). A failed read or create says so
 * and keeps Try again; a proposed create says it is proposed: never a blank.
 * A record clicked in the frame opens the admin shell's side panel (default).
 * Search and the stage filter are not here: they need frame views to take
 * filters (founder decision pending).
 */

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { SegmentedChoice } from "../../components/segmented-choice";
import { RenderedObject } from "../../../_lib/object/content/rendered-object";
import { loadFailure } from "../../../_lib/object/load-failure";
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
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";

/** A row of `entities.adminList`, as the side panel reads it. */
export interface KindRecord {
  id: string;
  title: string | null;
  status: string | null;
  workspaceName: string | null;
  createdAt: Date | string;
}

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

  return (
    <div className="flex flex-col gap-3">
      <FilterRow
        className="mb-0"
        filters={
          view === "board" && groupBy.length > 0 ? (
            <GroupByChip ctx={ctx} spec={spec} />
          ) : undefined
        }
        tabs={
          <SegmentedChoice<RecordViewKey>
            ariaLabel={t("records.view")}
            active={view}
            onSelect={(next) =>
              replaceParams((p) => {
                if (next === "table") p.delete("view");
                else p.set("view", next);
              })
            }
            options={options.map((key) => ({ key, label: labels[key] }))}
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
          name={t("records.name", { name: ctx.name, view: labels[view] })}
        />
      ) : null}
    </div>
  );
}

/** The kind's saved view of `spec.type`: found, else made once, then drawn. */
function KindSavedView({
  ctx,
  spec,
  name,
}: {
  ctx: KindCtx;
  spec: RecordViewSpec;
  name: string;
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
  // One create in flight per type: the effect can run again before it lands.
  const creating = useRef(false);
  const create = trpc.views.create.useMutation({
    onSuccess: (res) => {
      if (res.status === "proposed") setProposed(true);
      void utils.views.list.invalidate();
    },
  });
  const listed = list.isSuccess && !list.isFetching;
  useEffect(() => {
    if (!listed || found || creating.current || create.isError) return;
    creating.current = true;
    create.mutate({
      name,
      type: spec.type,
      scopeProfileIds: [ctx.profileId],
      config: spec.config,
    });
  }, [listed, found, create, name, spec, ctx.profileId]);

  const failure = list.isError
    ? loadFailure(list.error, "View")
    : create.isError
      ? loadFailure(create.error, "View")
      : null;
  if (failure)
    return (
      <ResourceRowError
        message={failure.title}
        hint={
          <p className="text-[12.5px] text-foreground/70">{failure.message}</p>
        }
        retrying={list.isFetching || create.isPending}
        onRetry={() => {
          creating.current = false;
          create.reset();
          void list.refetch();
        }}
      />
    );
  if (proposed && !found)
    return <ResourceRowEmpty message={t("records.proposed")} />;
  if (!found) return <ResourceRowEmpty message={t("records.making")} />;
  return (
    <RenderedObject
      // A new grouping is a new drawing: the frame is read afresh.
      key={`${found.id}:${groupedBy(found) ?? ""}`}
      subject={{ kind: "view", viewId: found.id, viewType: spec.type }}
      workspaceId={null}
      title={name}
      fill
      fallback={<ResourceRowEmpty message={t("records.noRenderer")} />}
      failureAlone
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
  );
}
