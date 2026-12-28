"use client";

/**
 * One row of a document's feed, made for a narrow panel: an icon, one line
 * of what happened, then who and when. Its doors (the request, the session,
 * the agent) fold into one "..." menu; Undo stays in sight.
 *
 * A waiting change is decided on its request page, with the ONE decision bar
 * (`request/decision-bar.tsx`): its row is a door to it, never a second set
 * of verbs. A comment opens in place when it is longer than the row.
 */

import { useState, type ReactNode } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import {
  ArrowUpRight,
  Check,
  MessageSquare,
  MoreHorizontal,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { activityActorName } from "@synap-core/types/activity";
import type { TFunction } from "@synap-core/types/i18n";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openIn } from "../../../../lib/open-in";
import { UndoDecisionButton } from "../../receipt/decision-receipt-toast";
import { HISTORY_LINE_CATALOGS } from "../history/copy";
import { decidedText } from "../history/history-line";
import type { HistoryAct } from "../history/history-line-model";
import type { en } from "./copy";
import type { TimeRow } from "./time-panel-model";
import { ACTOR_ICON, actorName } from "./version-marks";

type T = TFunction<typeof en>;

export function TimeFeedRow({ row, t }: { row: TimeRow; t: T }) {
  switch (row.kind) {
    case "act":
      return <ActRow act={row.act} t={t} />;
    case "waiting":
      return <WaitingRow row={row} t={t} />;
    case "comment":
      return <CommentRow row={row} t={t} />;
  }
}

/** The row's shape: icon, what happened, who and when, its actions. */
function Row({
  kind,
  icon,
  who,
  at,
  actions,
  children,
}: {
  kind: TimeRow["kind"];
  icon: ReactNode;
  who: string;
  at: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li data-time-row={kind} className="flex items-start gap-2 py-1.5">
      <span
        aria-hidden
        className="mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center text-foreground/60"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        {children}
        <p className="flex min-w-0 gap-1 type-meta text-foreground/65">
          <span className="truncate" title={who}>
            {who}
          </span>
          <span aria-hidden>·</span>
          <span className="shrink-0">{formatRelative(at)}</span>
        </p>
      </div>
      {actions && (
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      )}
    </li>
  );
}

/** How it ended, else who did it. */
function actIcon(act: HistoryAct): LucideIcon {
  switch (act.decision?.kind) {
    case "approved":
      return Check;
    case "rejected":
    case "failed":
    case "stopped":
      return X;
    case "reverted":
      return Undo2;
    default:
      return ACTOR_ICON[act.actor.kind === "agent" ? "agent" : "person"];
  }
}

function ActRow({ act, t }: { act: HistoryAct; t: T }) {
  const history = useT(HISTORY_LINE_CATALOGS);
  const Icon = actIcon(act);
  const said = history("act.line", { verb: act.verb, object: act.object });
  const line =
    act.count > 1 ? history("act.repeat", { line: said, n: act.count }) : said;
  const name = activityActorName(act.actor);
  const how = act.decision
    ? decidedText(act.decision, history)
    : act.direct
      ? history("act.directly")
      : null;

  const doors: Array<{ key: string; label: string; href: string }> = [];
  const door = (objectKind: string, id: string, label: string) =>
    doors.push({
      key: objectKind,
      label,
      href: openIn({ kind: "object", objectKind, id }).href,
    });
  if (act.proposalId) door("proposal", act.proposalId, history("request.door"));
  if (act.session) door("session", act.session.id, act.session.title);
  if (act.actor.kind === "agent" && act.actor.id)
    door("agent", act.actor.id, name);

  return (
    <Row
      kind="act"
      icon={<Icon className="h-3.5 w-3.5" />}
      who={how ? `${name} · ${how}` : name}
      at={act.at}
      actions={
        <>
          {act.undoProposalId && (
            <UndoDecisionButton
              proposalId={act.undoProposalId}
              verb="approve"
            />
          )}
          {doors.length > 0 && (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="full"
                  data-time-row-more=""
                  aria-label={t("row.more", { line })}
                  title={t("row.more.title")}
                >
                  <MoreHorizontal aria-hidden className="h-4 w-4" />
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label={t("row.more.title")}>
                {doors.map((d) => (
                  <DropdownItem key={d.key} href={d.href} textValue={d.label}>
                    <span className="block max-w-[260px] truncate">
                      {d.label}
                    </span>
                  </DropdownItem>
                ))}
              </DropdownMenu>
            </Dropdown>
          )}
        </>
      }
    >
      <p
        data-history-act={act.off ? "off" : "on"}
        title={line}
        className={`truncate type-caption ${act.off ? "text-foreground/60" : "text-foreground/90"}`}
      >
        {line}
      </p>
    </Row>
  );
}

function WaitingRow({
  row,
  t,
}: {
  row: Extract<TimeRow, { kind: "waiting" }>;
  t: T;
}) {
  return (
    <Row
      kind="waiting"
      icon={<span className="rq-mark rq-mark-now" />}
      who={t("waiting.line", { who: actorName(row.actor, t) })}
      at={row.at}
      actions={
        <Button
          as="a"
          href={
            openIn({
              kind: "object",
              objectKind: "proposal",
              id: row.proposalId,
            }).href
          }
          isIconOnly
          size="sm"
          color="primary"
          radius="full"
          aria-label={`${t("waiting.review")}: ${row.heading}`}
          title={t("waiting.review")}
        >
          <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
        </Button>
      }
    >
      <p className="line-clamp-2 type-caption font-medium text-foreground">
        {row.heading}
      </p>
    </Row>
  );
}

function CommentRow({
  row,
  t,
}: {
  row: Extract<TimeRow, { kind: "comment" }>;
  t: T;
}) {
  const [open, setOpen] = useState(false);
  const who = t("comment.line", { who: actorName(row.actor, t) });
  return (
    <Row
      kind="comment"
      icon={<MessageSquare className="h-3.5 w-3.5" />}
      who={
        row.replies > 0
          ? `${who} · ${t("comment.replies", { n: row.replies })}`
          : who
      }
      at={row.at}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`rounded-sm text-left type-caption text-foreground/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
          open ? "whitespace-pre-wrap break-words" : "line-clamp-2"
        }`}
      >
        {row.quote}
      </button>
    </Row>
  );
}
