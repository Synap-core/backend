"use client";

/**
 * A pending session update drawn AS the session (wave 7 slice 3, design
 * fe9803a4 §2.6, §6.5): its step, what counts as done and what it owes, the
 * way its own page (`/open/session/:id`) lists them, each part the request
 * changes marked in place by key (added underlined, rewritten before → after,
 * dropped or withdrawn struck, a gutter glyph and words for a screen reader:
 * never colour alone), the parts it leaves as they are folded where they sit.
 * The rules are the shared `sessionLayer`
 * (`@synap-core/types/proposals/readings`); this only draws them.
 *
 * Read: the viewer's own read of the session (`focusSessions.get`, the read
 * its page makes). A viewer who may not read it (NOT_FOUND / FORBIDDEN) sees
 * only what the request sets (`SessionUpdateView`) with one line saying why
 * (F7); any other failure says so with Try again, and still shows what the
 * request sets. The frame around it is the request page's (`ProposedFrame`).
 */

import type { ReactNode } from "react";
import { Button } from "@heroui/react";
import {
  ArrowRight,
  Check,
  CircleCheck,
  CircleDashed,
  CircleX,
  type LucideIcon,
} from "lucide-react";
import {
  nounParams,
  resolveNoun,
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import type { SessionUpdateView as View } from "@synap-core/types/proposals/readings";
import { trpc } from "../../../lib/trpc";
import { ResourceRowSkeleton } from "../../(admin)/components/resource-row";
import { Gutter } from "../../_lib/object/content/document-changes";
import type { TrpcErrorLike } from "../../_lib/object/load-failure";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { toneMarkClass } from "../../_lib/tone";
import { ProposedFrame } from "./ProposedFrame";
import { DEL_CLASS, INS_CLASS } from "./ProposedObject";
import { SessionUpdateView, WithdrawReason } from "./SessionUpdateView";
import { proposalPageT } from "./copy";
import {
  foldUnchangedRows,
  isUnchanged,
  sessionLayer,
  sessionUpdateChanges,
  type SessionCriterionLayerRow,
  type SessionLayerView,
  type SessionOutputLayerRow,
  type SessionRowMark,
  type SessionLike,
  type FrameState,
} from "@synap-core/types/proposals/readings";

/** The session page's verdict marks (`SessionBody`'s criteria rail). */
const VERDICT_ICON: Record<
  "pass" | "fail" | "unmeasured",
  { icon: LucideIcon; tone: string }
> = {
  pass: { icon: CircleCheck, tone: "text-success" },
  fail: { icon: CircleX, tone: "text-danger" },
  unmeasured: { icon: CircleDashed, tone: "text-warning" },
};

/** A read the pod refused for this viewer: they may not read the session. */
export function isHiddenRead(error: TrpcErrorLike): boolean {
  const code = error?.data?.code;
  return code === "NOT_FOUND" || code === "FORBIDDEN";
}

/** The line a failed read leaves, with its Try again. */
export function UnreadLine({
  words,
  onRetry,
}: {
  words: string;
  onRetry: () => void;
}) {
  const t = proposalPageT();
  return (
    <p
      data-layer-unread=""
      className="flex flex-wrap items-center gap-2 text-[12.5px] text-foreground/65"
    >
      <span>{words}</span>
      <Button
        size="sm"
        variant="light"
        data-verb="retry-read"
        className="h-7 min-w-0 px-2 text-[12.5px]"
        onPress={onRetry}
      >
        {t("object.retry")}
      </Button>
    </p>
  );
}

/** "3 unchanged": a run of rows the request leaves as they are, folded. */
export function UnchangedFold({
  words,
  children,
}: {
  words: string;
  children: ReactNode;
}) {
  return (
    <li className="list-none">
      <details data-unchanged-fold="" className="group min-w-0">
        <summary className="min-h-8 cursor-pointer select-none py-1 pl-6 text-[12px] text-foreground/60">
          {words}
        </summary>
        <ul className="flex flex-col gap-1.5 pt-1">{children}</ul>
      </details>
    </li>
  );
}

function MarkWords({ mark }: { mark: SessionRowMark }) {
  const t = proposalPageT();
  if (mark === "same") return null;
  return (
    <span className="sr-only">
      {t(
        mark === "add"
          ? "object.markAdd"
          : mark === "remove"
            ? "object.markRemove"
            : "object.markChange"
      )}{" "}
    </span>
  );
}

function RowGlyph({ mark }: { mark: SessionRowMark }) {
  return (
    <Gutter
      mark={mark === "add" ? "add" : mark === "remove" ? "del" : "change"}
    />
  );
}

function CriterionRow({ row }: { row: SessionCriterionLayerRow }) {
  const t = proposalPageT();
  const verdict = row.verdict ? VERDICT_ICON[row.verdict] : null;
  const Icon = verdict?.icon ?? CircleDashed;
  return (
    <li
      data-session-criterion={row.key}
      data-layer-mark={row.mark}
      className="flex min-w-0 items-start gap-2 text-[13px]"
    >
      {row.mark === "same" ? (
        <Icon
          aria-hidden
          className={`mt-0.5 h-4 w-4 shrink-0 ${verdict?.tone ?? "text-foreground/45"}`}
        />
      ) : (
        <span className="flex w-4 shrink-0 justify-center">
          <RowGlyph mark={row.mark} />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {row.mark === "same" ? (
          <span className="break-words text-foreground/85">
            {row.statement}
          </span>
        ) : row.mark === "remove" ? (
          <del className={`break-words ${DEL_CLASS}`}>
            <MarkWords mark="remove" />
            {row.statement}
          </del>
        ) : (
          <ins className={`break-words ${INS_CLASS}`}>
            <MarkWords mark={row.mark} />
            {row.statement}
          </ins>
        )}
        {row.was && (
          <del
            data-layer-before=""
            className={`break-words text-[12px] ${DEL_CLASS}`}
          >
            <span className="sr-only">{t("object.markBefore")} </span>
            {row.was}
          </del>
        )}
      </span>
      {row.mark === "same" && (
        <span className="shrink-0 text-[12px] text-foreground/65">
          {resolveStatusLabel(row.verdict ?? "pending")}
        </span>
      )}
    </li>
  );
}

function OutputLabel({ row }: { row: SessionOutputLayerRow }) {
  const inner = row.href ? (
    <a
      href={row.href}
      target="_blank"
      rel="noreferrer noopener"
      className="rq-ink underline decoration-current/40 underline-offset-2 hover:decoration-current"
    >
      {row.label}
    </a>
  ) : (
    row.label
  );
  if (row.act === "withdraw") {
    return <del className={`break-words ${DEL_CLASS}`}>{inner}</del>;
  }
  if (row.mark === "add" || row.mark === "change") {
    return (
      <ins className={`break-words ${INS_CLASS}`}>
        <MarkWords mark={row.mark} />
        {inner}
      </ins>
    );
  }
  return <span className="break-words text-foreground/85">{inner}</span>;
}

function OutputRow({ row }: { row: SessionOutputLayerRow }) {
  const t = proposalPageT();
  return (
    <li
      data-session-output={row.key}
      data-layer-mark={row.mark}
      data-output-act={row.act ?? undefined}
      className="flex min-w-0 items-start gap-2 text-[13px]"
    >
      {row.act === "complete" ? (
        <Check
          aria-hidden
          className="mt-0.5 h-4 w-4 shrink-0 text-success"
          strokeWidth={2.4}
        />
      ) : row.mark !== "same" || row.act === "withdraw" ? (
        <span className="flex w-4 shrink-0 justify-center">
          <RowGlyph mark={row.act === "withdraw" ? "remove" : row.mark} />
        </span>
      ) : row.done ? (
        <CircleCheck
          aria-hidden
          className="mt-0.5 h-4 w-4 shrink-0 text-success"
        />
      ) : (
        <CircleDashed
          aria-hidden
          className="mt-0.5 h-4 w-4 shrink-0 text-foreground/45"
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <OutputLabel row={row} />
        {row.was && (
          <del
            data-layer-before=""
            className={`break-words text-[12px] ${DEL_CLASS}`}
          >
            <span className="sr-only">{t("object.markBefore")} </span>
            {row.was}
          </del>
        )}
      </span>
      {row.act ? (
        <span
          className={`inline-flex h-6 shrink-0 items-center rounded-full px-2 text-[11.5px] ring-1 ring-inset ${toneMarkClass(
            row.act === "complete" ? "success" : "textMuted"
          )}`}
        >
          {t(
            row.act === "complete" ? "session.completes" : "session.withdraws"
          )}
        </span>
      ) : row.mark === "same" ? (
        <span className="shrink-0 text-[12px] text-foreground/65">
          {resolveStatusLabel(row.done ? "done" : "pending")}
        </span>
      ) : null}
    </li>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <h3 className="text-[12.5px] font-medium text-foreground/70">{label}</h3>
      <ul className="flex flex-col gap-1.5">{children}</ul>
    </section>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="text-[12.5px] font-medium text-foreground/70">
        {label}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {children}
      </span>
    </div>
  );
}

/** The session as it will read, the request's changes on it. */
export function SessionLayer({ layer }: { layer: SessionLayerView }) {
  const t = proposalPageT();
  const criteria = foldUnchangedRows(layer.criteria, isUnchanged);
  const outputs = foldUnchangedRows(layer.outputs, isUnchanged);
  return (
    <div data-session-layer="" className="flex flex-col gap-4">
      {layer.step && (
        <div data-session-step="">
          <Line label={t("session.step")}>
            {layer.step.from && (
              <>
                <del className={`text-[13px] ${DEL_CLASS}`}>
                  <span className="sr-only">{t("object.markBefore")} </span>
                  {layer.step.from}
                </del>
                <ArrowRight
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 text-foreground/40"
                />
              </>
            )}
            <ins
              className={`inline-flex h-7 items-center rounded-full px-2.5 text-[12.5px] ring-1 ring-inset ${toneMarkClass("primary")} ${INS_CLASS}`}
            >
              <span className="sr-only">{t("object.markAfter")} </span>
              {layer.step.to}
            </ins>
          </Line>
        </div>
      )}
      {layer.goal && (
        <Line label={t("session.goal")}>
          <ins className={`text-[13px] ${INS_CLASS}`}>{layer.goal}</ins>
        </Line>
      )}
      {layer.progress !== null && (
        <Line label={t("session.progress")}>
          <ins className={`text-[13px] tabular-nums ${INS_CLASS}`}>
            {t("session.progressValue", { n: layer.progress })}
          </ins>
        </Line>
      )}
      {layer.roster && (
        <div data-session-roster={layer.roster.change}>
          <Line
            label={t(
              layer.roster.change === "added"
                ? "session.handTo"
                : "session.takeOff"
            )}
          >
            {layer.roster.change === "added" ? (
              <ins className={`text-[13px] ${INS_CLASS}`}>
                <MarkWords mark="add" />
                {layer.roster.agentName ?? resolveObjectNoun("agent")}
              </ins>
            ) : (
              <del className={`text-[13px] ${DEL_CLASS}`}>
                <MarkWords mark="remove" />
                {layer.roster.agentName ?? resolveObjectNoun("agent")}
              </del>
            )}
          </Line>
        </div>
      )}
      {criteria.length > 0 && (
        <Group label={t("session.criteria")}>
          {criteria.map((part, i) =>
            part.kind === "row" ? (
              <CriterionRow key={part.row.key} row={part.row} />
            ) : (
              <UnchangedFold
                key={`fold-${i}`}
                words={t("session.fold", { n: part.rows.length })}
              >
                {part.rows.map((row) => (
                  <CriterionRow key={row.key} row={row} />
                ))}
              </UnchangedFold>
            )
          )}
        </Group>
      )}
      {outputs.length > 0 && (
        <Group label={t("session.outputs")}>
          {outputs.map((part, i) =>
            part.kind === "row" ? (
              <OutputRow key={part.row.key} row={part.row} />
            ) : (
              <UnchangedFold
                key={`fold-${i}`}
                words={t("session.fold", { n: part.rows.length })}
              >
                {part.rows.map((row) => (
                  <OutputRow key={row.key} row={row} />
                ))}
              </UnchangedFold>
            )
          )}
        </Group>
      )}
    </div>
  );
}

/**
 * The request's session, read as it is now, with the update drawn on it.
 * Pending only: once decided the session already holds the change, so the
 * page draws what the request set (`SessionUpdateView`).
 */
export function ProposedSession({
  sessionId,
  view,
  frame,
}: {
  sessionId: string;
  view: View;
  frame: FrameState;
}) {
  const t = proposalPageT();
  const query = trpc.focusSessions.get.useQuery(
    { id: sessionId },
    { retry: false }
  );
  const error = query.error as TrpcErrorLike;
  useReauthOnUnauthorized(error);
  const obj = nounParams(resolveNoun("session"));
  const state = query.isLoading
    ? "loading"
    : isHiddenRead(error)
      ? "hidden"
      : query.error || !query.data
        ? "failed"
        : "session";
  const layer =
    state === "session"
      ? sessionLayer(view, query.data as unknown as SessionLike)
      : null;
  return (
    <ProposedFrame
      state={frame}
      layer={{
        op: "update",
        changes: layer ? layer.changes : sessionUpdateChanges(view),
      }}
    >
      <div
        data-proposed-session={state}
        className="flex min-w-0 flex-col gap-3"
      >
        {state === "loading" && (
          <>
            <p className="text-[12.5px] text-foreground/65">
              {t("session.loading")}
            </p>
            <ResourceRowSkeleton count={2} />
          </>
        )}
        {state === "hidden" && (
          <p data-layer-floor="" className="text-[12.5px] text-foreground/65">
            {t("object.hidden", obj)}
          </p>
        )}
        {(state === "hidden" || state === "failed") && (
          <SessionUpdateView view={view} />
        )}
        {state === "failed" && (
          <UnreadLine
            words={t("object.failed", obj)}
            onRetry={() => void query.refetch()}
          />
        )}
        {layer && <SessionLayer layer={layer} />}
        {layer && view.withdrawReason && (
          <WithdrawReason reason={view.withdrawReason} />
        )}
      </div>
    </ProposedFrame>
  );
}
