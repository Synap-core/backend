"use client";

/**
 * `HistoryLine` — an object's history as ONE line under its header that opens
 * in place (design proposal 7b2f98db, founder 1 Dec 2026: "I agree on all &
 * on the UI"). Closed by default:
 *
 *   [1 proposed change ↗] · [⟲ Updated 2h ago by Claude ⌄]
 *
 * The change waiting on the reader leads (the present before the past). On
 * a page that decides it in place (`proposed`, wave 7 slice 4) the chip is
 * the object door's own (`ProposedChangesChip`): it opens the change on the
 * page, and so does the waiting frame's Review; elsewhere each is a door
 * straight to the object's page with the change drawn there, by the ONE rule
 * (`proposalOpenPath`), else to its request page. Open: the
 * waiting change on top in the request page's dashed proposed frame, then the
 * 5 newest acts (one act one row, repeats grouped, rejected and undone ones
 * muted), the rest folded behind "Show all N changes" (the full History,
 * narrowed to this object), and how it was made, last.
 *
 * Two reads, each said where it belongs: the acts (`activity.list` with the
 * object as `subject`) and the changes waiting on it (`proposals.list` by
 * `targetId`, pending; only those TARGETING it count, founder answer 4).
 * Loading keeps the line's height; a failed acts read says so with Try again;
 * a failed waiting read, beside acts that answered, says only that part
 * (ui-composition §2: never "nothing happened", never "nothing waits"). With
 * only its creation recorded the line says it all and opens nothing.
 *
 * The rows reuse the request story's item (`Item`, `.rq-mark-*`, `.rq-rail-*`,
 * `.rq-proposed`) and the provenance chips (`Pill`, `AgentMark`), so the line
 * and the request page draw one grammar.
 */

import { useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { ArrowUpRight, ChevronDown, History, RotateCw } from "lucide-react";
import {
  activityActorName,
  viewerTimeZone,
  type ActivityActor,
  type ActivityRow,
} from "@synap-core/types/activity";
import type { TFunction } from "@synap-core/types/i18n";
import {
  proposalOpenPath,
  proposalRequesterParts,
  type ProposalRequesterFacts,
} from "@synap-core/types/proposals";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import { trpc } from "../../../../lib/trpc";
import { formatDate, formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { Item, RequestHead, type Mark } from "../../request/request-story-view";
import { UndoDecisionButton } from "../../receipt/decision-receipt-toast";
import { AgentMark, Pill, PersonAvatar } from "../provenance-chips";
import { kindIcon } from "../kind-icon";
import { HISTORY_LINE_CATALOGS, type en } from "./copy";
import {
  ProposedChangesChip,
  type ProposedChanges,
} from "../proposed/proposed-changes";
import { pendingChangesInput } from "../proposed/proposed-changes-model";
import {
  HISTORY_LINE_READ,
  historyLineModel,
  type HistoryAct,
  type HistoryLineModel,
} from "./history-line-model";

type T = TFunction<typeof en>;
const SessionIcon = kindIcon("session");

/** The slice of a `proposals.list` row the waiting change is drawn from. */
export interface WaitingProposal {
  id: string;
  createdAt?: Date | string | null;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  data?: unknown;
  request?: { data?: unknown; summary?: string | null } | null;
  agentUserId?: string | null;
  agentActorName?: string | null;
  appName?: string | null;
  actorKind?: string | null;
  authorName?: string | null;
  principal?: unknown;
  sessionId?: string | null;
  sessionGoal?: string | null;
}

export type ActsRead =
  | { status: "loading" }
  | { status: "failed"; retry: () => void }
  | { status: "ok"; model: HistoryLineModel };

export type WaitingRead =
  | { status: "loading" }
  | { status: "failed"; retry: () => void }
  | { status: "ok"; items: WaitingProposal[]; more: boolean };

/** The line on an object page; reads its own two answers. */
export function HistoryLine({
  subject,
  showAllHref,
  proposed,
}: {
  subject: { kind: "entity" | "document"; id: string };
  /** The full History, narrowed to this object. */
  showAllHref: string;
  /** The page decides its waiting changes in place: the chip opens them there. */
  proposed?: ProposedChanges;
}) {
  const acts = trpc.activity.list.useQuery(
    { subject, limit: HISTORY_LINE_READ },
    { staleTime: 30_000 }
  );
  // The object door's read (`pendingChangesInput`): one answer for both.
  const waiting = trpc.proposals.list.useQuery(
    pendingChangesInput(subject.id),
    { staleTime: 30_000 }
  );
  const [open, setOpen] = useState(false);

  const waitingItems = useMemo(
    () => (waiting.data?.items ?? []) as WaitingProposal[],
    [waiting.data]
  );
  const waitingIds = useMemo(
    () => new Set(waitingItems.map((p) => p.id)),
    [waitingItems]
  );
  const model = useMemo(
    () =>
      acts.data
        ? historyLineModel({
            rows: acts.data.items as ActivityRow[],
            complete: acts.data.nextCursor === null,
            waiting: waitingIds,
            timeZone: viewerTimeZone(),
          })
        : null,
    [acts.data, waitingIds]
  );

  const actsRead: ActsRead = acts.isError
    ? { status: "failed", retry: () => void acts.refetch() }
    : model
      ? { status: "ok", model }
      : { status: "loading" };
  const waitingRead: WaitingRead = waiting.isError
    ? { status: "failed", retry: () => void waiting.refetch() }
    : waiting.data
      ? {
          status: "ok",
          items: waitingItems,
          more: Boolean(waiting.data.pagination?.hasMore),
        }
      : { status: "loading" };

  return (
    <HistoryLineView
      acts={actsRead}
      waiting={waitingRead}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      showAllHref={showAllHref}
      proposed={proposed}
    />
  );
}

/** The line, drawn from its two reads; stateless so every state renders alone. */
export function HistoryLineView({
  acts,
  waiting,
  open,
  onToggle,
  showAllHref,
  proposed,
}: {
  acts: ActsRead;
  waiting: WaitingRead;
  open: boolean;
  onToggle: () => void;
  showAllHref: string;
  proposed?: ProposedChanges;
}) {
  const t = useT(HISTORY_LINE_CATALOGS);
  const panelId = useId();

  if (acts.status === "loading")
    return (
      <div
        data-history-line="loading"
        aria-busy="true"
        aria-label={t("line.loading")}
        className="flex h-7 items-center gap-2"
      >
        <span className="h-3 w-28 rounded bg-foreground/[0.06] motion-safe:animate-pulse" />
        <span className="h-3 w-44 rounded bg-foreground/[0.06] motion-safe:animate-pulse" />
      </div>
    );
  if (acts.status === "failed")
    return (
      <div
        data-history-line="failed"
        role="alert"
        className="flex min-h-7 flex-wrap items-center gap-2 type-meta text-status-stale"
      >
        <History aria-hidden className="h-3.5 w-3.5" />
        <span>{t("line.failed")}</span>
        <Button
          size="sm"
          variant="flat"
          radius="full"
          startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
          onPress={acts.retry}
        >
          {t("line.retry")}
        </Button>
      </div>
    );

  const { model } = acts;
  const pending = waiting.status === "ok" ? waiting.items : [];
  const canOpen =
    pending.length > 0 || (model.latest !== null && !model.justCreated);
  const latest = model.latest;

  return (
    <div data-history-line="ok" className="flex flex-col gap-3">
      <div
        role="group"
        aria-label={t("line.label")}
        className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 type-meta text-foreground/70"
      >
        {pending.length > 0 && (
          <>
            {proposed ? (
              <ProposedChangesChip changes={proposed} />
            ) : (
              <WaitingChip
                items={pending}
                more={waiting.status === "ok" && waiting.more}
                onOpen={onToggle}
                t={t}
              />
            )}
            <span aria-hidden className="text-foreground/40">
              ·
            </span>
          </>
        )}
        {!latest ? (
          <span
            data-history-part="nothing"
            className="flex items-center gap-1.5"
          >
            <History aria-hidden className="h-3.5 w-3.5" />
            {t("line.nothing")}
          </span>
        ) : model.justCreated ? (
          <span
            data-history-part="created"
            className="flex flex-wrap items-center gap-1.5"
          >
            <History aria-hidden className="h-3.5 w-3.5" />
            <span>{lastLine(latest, "created", t)}</span>
            <RequestPill act={latest} t={t} />
            <Decided act={latest} t={t} />
          </span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            title={open ? t("line.close") : t("line.open")}
            onClick={onToggle}
            data-history-part="toggle"
            className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <History aria-hidden className="h-3.5 w-3.5" />
            <span>{lastLine(latest, "updated", t)}</span>
            <ChevronDown
              aria-hidden
              className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
        {waiting.status === "failed" && (
          <>
            <span aria-hidden className="text-foreground/40">
              ·
            </span>
            <span
              data-history-part="waiting-failed"
              className="text-status-stale"
            >
              {t("pending.failed")}
            </span>
            <button
              type="button"
              onClick={waiting.retry}
              className="rounded-sm underline decoration-foreground/30 underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {t("line.retry")}
            </button>
          </>
        )}
      </div>
      {canOpen && (
        <div
          id={panelId}
          hidden={!open}
          className="rq-story border-t border-foreground/[0.06] pt-4"
        >
          {open && (
            <Timeline
              model={model}
              pending={pending}
              showAllHref={showAllHref}
              proposed={proposed}
              t={t}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** "Updated 2h ago by Claude" / "Created 5m ago by you". */
function lastLine(act: HistoryAct, kind: "updated" | "created", t: T): string {
  const when = formatRelative(act.at);
  const you = act.actor.kind === "human" && act.actor.isViewer;
  if (kind === "created")
    return you
      ? t("line.createdByYou", { when })
      : t("line.created", { when, who: activityActorName(act.actor) });
  return you
    ? t("line.updatedByYou", { when })
    : t("line.updated", { when, who: activityActorName(act.actor) });
}

/** The waiting change(s), first on the line: one opens its request page. */
function WaitingChip({
  items,
  more,
  onOpen,
  t,
}: {
  items: WaitingProposal[];
  more: boolean;
  onOpen?: () => void;
  t: T;
}) {
  const label = more
    ? t("pending.countMore", { n: items.length })
    : t("pending.count", { n: items.length });
  const chip =
    "inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-primary/70 px-2.5 rq-ink transition-colors hover:bg-primary/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  const mark = <span aria-hidden className="rq-mark rq-mark-now scale-75" />;
  if (items.length === 1 && !more) {
    return (
      <a
        href={waitingHref(items[0]!)}
        data-history-part="waiting"
        className={chip}
      >
        {mark}
        {label}
        <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
      </a>
    );
  }
  // Several wait: the chip opens the line, where each has its own door.
  return (
    <button
      type="button"
      onClick={onOpen}
      data-history-part="waiting"
      className={chip}
    >
      {mark}
      {label}
    </button>
  );
}

/**
 * Where a waiting change opens: on the object it changes, the change drawn
 * there (`proposalOpenPath`, the ONE rule); else its request page.
 */
export function waitingHref(p: WaitingProposal): string {
  return (
    proposalOpenPath({ ...p, status: "pending" }) ??
    openIn({ kind: "object", objectKind: "proposal", id: p.id }).href
  );
}

/** The open line: Now, the newest acts, the fold, how it was made. */
function Timeline({
  model,
  pending,
  showAllHref,
  proposed,
  t,
}: {
  model: HistoryLineModel;
  pending: WaitingProposal[];
  showAllHref: string;
  proposed?: ProposedChanges;
  t: T;
}) {
  const items: Array<{
    key: string;
    when: string;
    mark: Mark;
    node: "past" | "now";
    body: ReactNode;
  }> = [];
  for (const p of pending)
    items.push({
      key: `now:${p.id}`,
      when: t("act.now"),
      mark: "now",
      node: "now",
      body: <WaitingFrame p={p} proposed={proposed} t={t} />,
    });
  for (const act of model.shown)
    items.push({
      key: act.key,
      when: formatRelative(act.at),
      mark: act.off ? "wait" : "done",
      node: "past",
      body: <ActBody act={act} t={t} />,
    });
  const folded = model.earlier === null || model.earlier > 0;
  if (folded)
    items.push({
      key: "fold",
      when: "",
      mark: "done",
      node: "past",
      body: (
        <div
          data-history-part="fold"
          className="flex flex-wrap items-baseline gap-x-3 type-meta text-foreground/70"
        >
          {model.earlier !== null && (
            <span>{t("fold.earlier", { n: model.earlier })}</span>
          )}
          <a
            href={showAllHref}
            className="rounded-sm text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {model.total !== null
              ? t("fold.showAll", { n: model.total })
              : t("fold.showAllUnknown")}
          </a>
        </div>
      ),
    });
  if (model.created)
    items.push({
      key: model.created.key,
      when: formatDate(model.created.at),
      mark: "done",
      node: "past",
      body: <ActBody act={model.created} t={t} />,
    });

  return (
    <ol aria-label={t("line.label")} className="flex flex-col">
      {items.map((it, i) => (
        <Item
          key={it.key}
          when={it.when}
          mark={it.mark}
          rail={i < items.length - 1 ? "done" : null}
          node={it.node}
        >
          {it.body}
        </Item>
      ))}
    </ol>
  );
}

/**
 * The waiting change in the request page's dashed proposed frame. On a page
 * that decides it in place (`proposed`), Review opens it there; elsewhere it
 * is a door to the object's page with the change (`waitingHref`).
 */
function WaitingFrame({
  p,
  proposed,
  t,
}: {
  p: WaitingProposal;
  proposed?: ProposedChanges;
  t: T;
}) {
  const payload = p.request?.data ?? p.data;
  const { heading } = proposalHeading(p, payload);
  const parts = proposalRequesterParts(p as ProposalRequesterFacts);
  const inPlace =
    proposed?.read.status === "ok" &&
    proposed.read.items.some((c) => c.id === p.id);
  return (
    <div
      data-history-part="waiting-frame"
      aria-label={t("pending.frame")}
      className="rq-proposed flex flex-col gap-2"
    >
      <div className="type-caption text-foreground">
        <span className="font-medium">{heading}</span>{" "}
        <span className="text-foreground/65">
          · {t("pending.waiting", { when: formatRelative(p.createdAt) })}
        </span>
      </div>
      <RequestHead
        parts={{
          agent: parts.actor
            ? {
                name: parts.actor.name,
                role: parts.actor.role,
                door:
                  parts.actor.role === "agent" && p.agentUserId
                    ? { kind: "agent", id: p.agentUserId }
                    : null,
              }
            : null,
          forWhom: parts.forWhom
            ? { name: parts.forWhom.name, text: parts.forWhom.text, you: false }
            : null,
          session:
            p.sessionId && p.sessionGoal
              ? {
                  title: p.sessionGoal,
                  door: { kind: "session", id: p.sessionId },
                }
              : null,
          at: null,
        }}
      />
      <div>
        {inPlace ? (
          <Button
            size="sm"
            color="primary"
            radius="full"
            data-history-part="waiting-in-place"
            onPress={() => proposed!.pick(p.id)}
          >
            {t("pending.review")}
          </Button>
        ) : (
          <Button
            as="a"
            href={waitingHref(p)}
            size="sm"
            color="primary"
            radius="full"
            endContent={<ArrowUpRight aria-hidden className="h-3.5 w-3.5" />}
          >
            {t("pending.review")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** One past act: what changed, who, through which request, decided how. */
export function ActBody({ act, t }: { act: HistoryAct; t: T }) {
  const line = t("act.line", { verb: act.verb, object: act.object });
  return (
    <div
      data-history-act={act.off ? "off" : "on"}
      className={`flex flex-col gap-1.5 ${act.off ? "text-foreground/60" : ""}`}
    >
      <div className="type-caption text-foreground/90">
        {act.count > 1 ? t("act.repeat", { line, n: act.count }) : line}
      </div>
      <div
        role="group"
        aria-label={t("act.by")}
        className="flex flex-wrap items-center gap-1.5 type-meta"
      >
        <ActorPill actor={act.actor} />
        <RequestPill act={act} t={t} />
        {act.session && (
          <Pill
            accent
            exit={openIn({
              kind: "object",
              objectKind: "session",
              id: act.session.id,
            })}
          >
            <SessionIcon aria-hidden className="h-3.5 w-3.5" />
            <span className="truncate">{act.session.title}</span>
          </Pill>
        )}
        <Decided act={act} t={t} />
        {act.direct && (
          <span className="text-foreground/60">{t("act.directly")}</span>
        )}
        {act.undoProposalId && (
          <UndoDecisionButton proposalId={act.undoProposalId} verb="approve" />
        )}
      </div>
    </div>
  );
}

function ActorPill({ actor }: { actor: ActivityActor }) {
  const name = activityActorName(actor);
  return (
    <Pill
      exit={
        actor.kind === "agent" && actor.id
          ? openIn({ kind: "object", objectKind: "agent", id: actor.id })
          : undefined
      }
    >
      {actor.kind === "agent" ? (
        <AgentMark name={name} />
      ) : (
        <PersonAvatar name={name} />
      )}
      <span className="truncate">{name}</span>
    </Pill>
  );
}

/** The request it went through: a door to its page. */
function RequestPill({ act, t }: { act: HistoryAct; t: T }) {
  if (!act.proposalId) return null;
  return (
    <Pill
      exit={openIn({
        kind: "object",
        objectKind: "proposal",
        id: act.proposalId,
      })}
    >
      {t("request.door")}
      <ArrowUpRight aria-hidden className="h-3 w-3" />
    </Pill>
  );
}

/** Who decided it, as a mark and words; nothing when no one had to. */
function Decided({ act, t }: { act: HistoryAct; t: T }) {
  const d = act.decision;
  if (!d) return null;
  const text = decidedText(d, t);
  const on = d.kind === "approved";
  return (
    <span
      data-history-decided={d.kind}
      className="inline-flex items-center gap-1.5 text-foreground/70"
    >
      <span
        aria-hidden
        className={`rq-mark ${on ? "rq-mark-done" : "rq-mark-wait"} scale-75`}
      />
      {text}
    </span>
  );
}

/** "Approved by you": how an act was decided, in words. */
export function decidedText(
  d: NonNullable<HistoryAct["decision"]>,
  t: T
): string {
  if (d.kind === "failed") return t("decided.failed");
  if (d.kind === "stopped") return t("decided.stopped");
  const you = d.by.kind === "human" && d.by.isViewer;
  const who = activityActorName(d.by);
  switch (d.kind) {
    case "approved":
      return you
        ? t("decided.approvedByYou")
        : t("decided.approvedBy", { who });
    case "rejected":
      return you
        ? t("decided.rejectedByYou")
        : t("decided.rejectedBy", { who });
    case "reverted":
      return you
        ? t("decided.revertedByYou")
        : t("decided.revertedBy", { who });
  }
}
