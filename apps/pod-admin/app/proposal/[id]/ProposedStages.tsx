"use client";

/**
 * A pending process update drawn ON its steps (wave 7 slice 3, design
 * fe9803a4 §2.6): the steps in order, as the process's own page numbers
 * them; each step the request adds, rewrites or removes in its own proposed
 * frame, its changed fields marked (before struck, after underlined); the
 * steps it leaves as they are folded to their names. The rules are the
 * shared `stageLayer` (`@synap-core/types/proposals/readings`); this only
 * draws them.
 *
 * Read: the viewer's own read of the process (`playbooks.get`, floored like
 * its page). A viewer who may not read it sees only the steps the request
 * sets, with one line saying why (F7); any other failure says so with Try
 * again.
 */

import { Fragment } from "react";
import { ArrowRight } from "lucide-react";
import { nounParams, resolveNoun } from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { ResourceRowSkeleton } from "../../(admin)/components/resource-row";
import type { TrpcErrorLike } from "../../_lib/object/load-failure";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { ProposedFrame } from "./ProposedFrame";
import { DEL_CLASS, INS_CLASS } from "./ProposedObject";
import { UnchangedFold, UnreadLine, isHiddenRead } from "./ProposedSession";
import { proposalPageT } from "./copy";
import {
  foldUnchangedRows,
  stageLayer,
  type FrameState,
  type ObjectLayerOp,
  type StageFieldChange,
  type StageLayerRow,
} from "@synap-core/types/proposals/readings";

function FieldChange({ field }: { field: StageFieldChange }) {
  const t = proposalPageT();
  return (
    <div
      data-stage-field={field.key}
      data-layer-mark={field.mark}
      className="contents"
    >
      <dt className="text-[12px] font-medium text-foreground/70 sm:pt-0.5">
        {t(`stage.${field.key}`)}
      </dt>
      <dd className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 whitespace-pre-line text-[13px]">
        {field.before !== null && (
          <del data-layer-before="" className={`break-words ${DEL_CLASS}`}>
            <span className="sr-only">
              {t(
                field.mark === "remove"
                  ? "object.markRemove"
                  : "object.markBefore"
              )}{" "}
            </span>
            {field.before}
          </del>
        )}
        {field.before !== null && field.after !== null && (
          <ArrowRight
            aria-hidden
            className="mt-1 h-3.5 w-3.5 shrink-0 text-foreground/40"
          />
        )}
        {field.after !== null && (
          <ins data-layer-after="" className={`break-words ${INS_CLASS}`}>
            <span className="sr-only">
              {t(
                field.mark === "add" ? "object.markAdd" : "object.markAfter"
              )}{" "}
            </span>
            {field.after}
          </ins>
        )}
      </dd>
    </div>
  );
}

function cornerOf(row: StageLayerRow): ObjectLayerOp {
  if (row.mark === "add") return { op: "create" };
  if (row.mark === "remove") return { op: "delete" };
  return { op: "update", changes: row.fields.length };
}

function StageName({ row, n }: { row: StageLayerRow; n: number | null }) {
  const text = n === null ? row.name : `${n}. ${row.name}`;
  return row.mark === "remove" ? (
    <del className={`text-[13.5px] font-medium ${DEL_CLASS}`}>{text}</del>
  ) : (
    <span className="text-[13.5px] font-medium text-foreground">{text}</span>
  );
}

export function ProposedStages({
  playbookId,
  after,
  frame,
}: {
  playbookId: string;
  /** The request's `stages` (the list as it will be). */
  after: unknown;
  frame: FrameState;
}) {
  const t = proposalPageT();
  const query = trpc.playbooks.get.useQuery(
    { id: playbookId },
    { retry: false }
  );
  const error = query.error as TrpcErrorLike;
  useReauthOnUnauthorized(error);
  const obj = nounParams(resolveNoun("playbook"));
  const state = query.isLoading
    ? "loading"
    : isHiddenRead(error)
      ? "hidden"
      : query.error || !query.data
        ? "failed"
        : "stages";
  const before =
    state === "stages"
      ? ((query.data as { stages?: unknown } | undefined)?.stages ?? [])
      : null;
  const view = stageLayer(before, after);
  // Numbered as the process will read: a removed step has no number.
  const numbers = new Map<string, number>();
  for (const row of view.rows) {
    if (row.mark !== "remove") numbers.set(row.key, numbers.size + 1);
  }
  const parts = foldUnchangedRows(view.rows, (r) => r.mark === "same");

  return (
    <section
      data-proposed-stages={state}
      aria-label={t("stages.title")}
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 className="text-[12.5px] font-medium text-foreground/70">
        {t("stages.title")}
      </h3>
      {state === "loading" ? (
        <>
          <p className="text-[12.5px] text-foreground/65">
            {t("stages.loading")}
          </p>
          <ResourceRowSkeleton count={2} />
        </>
      ) : (
        <>
          {state === "hidden" && (
            <p data-layer-floor="" className="text-[12.5px] text-foreground/65">
              {t("object.hidden", obj)}
            </p>
          )}
          {state === "failed" && (
            <UnreadLine
              words={t("object.failed", obj)}
              onRetry={() => void query.refetch()}
            />
          )}
          <ol className="flex flex-col gap-2">
            {parts.map((part, i) =>
              part.kind === "fold" && state === "stages" ? (
                <UnchangedFold
                  key={`fold-${i}`}
                  words={t("stages.fold", { n: part.rows.length })}
                >
                  {part.rows.map((row) => (
                    <li
                      key={row.key}
                      data-stage={row.key}
                      data-layer-mark="same"
                      className="pl-6"
                    >
                      <StageName row={row} n={numbers.get(row.key) ?? null} />
                    </li>
                  ))}
                </UnchangedFold>
              ) : (
                <Fragment key={part.kind === "row" ? part.row.key : `p-${i}`}>
                  {(part.kind === "row" ? [part.row] : part.rows).map((row) =>
                    row.mark === "same" ? (
                      // Only what the request sets (F7, failed read): plain.
                      <li
                        key={row.key}
                        data-stage={row.key}
                        data-layer-mark="same"
                      >
                        <StageName row={row} n={numbers.get(row.key) ?? null} />
                      </li>
                    ) : (
                      <li
                        key={row.key}
                        data-stage={row.key}
                        data-layer-mark={row.mark}
                      >
                        <ProposedFrame state={frame} layer={cornerOf(row)}>
                          <StageName
                            row={row}
                            n={numbers.get(row.key) ?? null}
                          />
                          {row.fields.length > 0 && (
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(6rem,9rem)_1fr]">
                              {row.fields.map((field) => (
                                <FieldChange key={field.key} field={field} />
                              ))}
                            </dl>
                          )}
                        </ProposedFrame>
                      </li>
                    )
                  )}
                </Fragment>
              )
            )}
          </ol>
        </>
      )}
    </section>
  );
}
