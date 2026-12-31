"use client";

/**
 * One Review row — the request's three lines (`reviewRowView` over the
 * shared `requestRow`: state, kind, the question and its age · what it holds ·
 * who and where, each name a door) and its one verb, with its batch checkbox.
 * Every list of the page draws its rows with it; a session's "Needs you"
 * draws the same lines (`RequestRowLines`).
 *
 * A row that stands for one request about one object (`row.objectHref`)
 * opens on that object, the change drawn there: that is its main door
 * (founder, 7 Dec 2026). Its decision stays one press away beside it
 * ("Quick look", the drawer), as do the batch and the inline Approve.
 */

import { Fragment } from "react";
import Link from "next/link";
import { Button, Checkbox } from "@heroui/react";
import { Lock, MessageSquare } from "lucide-react";
import type { Exit } from "../../../../lib/open-in";
import { externalProps } from "../../../../lib/exit-link";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { RequestRowLines } from "../../../_lib/request/request-row-lines";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { CannotDecideText } from "../../../_lib/request/cannot-decide";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { exitOf, type ReviewRow } from "./review-rows";
import {
  NotRunningReason,
  WithWakeReason,
} from "../../../_lib/object/views/session-run";
import { objectViewsT } from "../../../_lib/object/views/copy";
import { RowConfirmAnswers } from "./row-confirm-answers";
import { DoorActs } from "../../../_lib/needs-you/door-acts";
import { reviewRowView } from "./review-row-view";
import { ReleaseLine } from "./review-release-line";

/** An ask's "Review" when its door is another page. */
function DoorButton({ exit }: { exit: Exit }) {
  const href = exit.href;
  return (
    <Button
      as="a"
      href={href}
      {...externalProps(href)}
      size="sm"
      variant="flat"
      radius="md"
    >
      {resolveActionLabel("review", "imperative")}
    </Button>
  );
}

export function ReviewListRow({
  row,
  active,
  selectable,
  selected,
  onToggle,
  onOpen,
  onApprove,
  approving,
  onAllow,
  allowing = false,
  inJob = false,
}: {
  row: ReviewRow;
  /** Its decision is the one open beside the list. */
  active: boolean;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onApprove: () => void;
  approving: boolean;
  /** Allow an access request from the row (Access P3, `inlineAllow`). */
  onAllow?: () => void;
  allowing?: boolean;
  /** Listed under its own job, whose name is the line above: not said again. */
  inJob?: boolean;
}) {
  const t = useT(REQUEST_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const tv = objectViewsT();
  const view = reviewRowView(row);
  const exit = row.detail?.kind === "open" ? exitOf(row.detail) : null;
  const opensHere = view.action !== null && view.action.kind !== "exit";
  const isAsk = view.action?.kind === "answer";
  // A row with no decision of its own here: its action's buttons are what to do.
  const doorAct =
    row.detail === null || row.detail.kind === "open"
      ? row.lens.act
      : undefined;
  // The main door leads to the object; the decision is a quick look beside it.
  const objectHref = opensHere ? (row.objectHref ?? null) : null;
  const stretched =
    "text-left after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary/40";
  return (
    <div
      data-row-id={row.key}
      className={[
        "rq-row relative flex min-h-11 flex-wrap items-start gap-3 p-3 sm:flex-nowrap",
        selected ? "bg-primary/[0.06]" : "",
      ].join(" ")}
    >
      {selectable && (
        <div className="relative z-10 flex w-5 shrink-0 justify-center pt-1">
          {row.batchIds ? (
            <Checkbox
              size="sm"
              isSelected={selected}
              onValueChange={onToggle}
              aria-label={t("row.select", { title: row.title })}
            />
          ) : row.group === "access" ? (
            <span title={t("row.oneAtATimeAccess")}>
              <Lock
                className="h-3.5 w-3.5 text-foreground/40"
                aria-label={t("row.oneAtATimeAccess")}
              />
            </span>
          ) : isAsk ? (
            <span title={t("row.oneAtATimeAsk")}>
              <MessageSquare
                className="h-3.5 w-3.5 text-foreground/40"
                aria-label={t("row.oneAtATimeAsk")}
              />
            </span>
          ) : null}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <WithWakeReason
          agent={doorAct ? row.notRunningAgent : null}
          holds={view.holds}
        >
          {(holds, wakeFix) => (
            <>
              <RequestRowLines
                family={view.family}
                what={view.what}
                holds={holds}
                who={
                  inJob
                    ? view.who.filter(
                        (p) => p.kind !== "door" || p.role !== "source"
                      )
                    : view.who
                }
                hero={view.hero}
                detail={view.detail}
                answerSlot={
                  row.detail?.kind === "ask" && view.answers.length > 0 ? (
                    <RowConfirmAnswers
                      slot={row.detail.slot}
                      answers={view.answers}
                    />
                  ) : undefined
                }
                trail={
                  view.repeat ||
                  view.hold ||
                  view.mark ||
                  view.ends ||
                  row.cut ? (
                    <span
                      data-row-notes=""
                      className="text-[length:var(--synap-text-xs)] text-foreground/70"
                    >
                      {[
                        view.repeat,
                        // Why Approve all leaves it out: the session page's words.
                        view.undecidable ? (
                          <CannotDecideText request={view.undecidable} />
                        ) : view.hold ? (
                          tv(`sweep.hold.${view.hold}`)
                        ) : null,
                        // Taken, marked as the session page marks it.
                        view.mark ? tv(`sweep.hold.${view.mark}`) : null,
                        view.ends,
                        row.cut ? t("row.cut") : null,
                      ]
                        .filter(Boolean)
                        .map((note, i) => (
                          <Fragment key={i}>
                            {i > 0 ? " · " : null}
                            {note}
                          </Fragment>
                        ))}
                    </span>
                  ) : undefined
                }
                titleSlot={
                  objectHref
                    ? (text) => (
                        // The ROW is the link to the object (stretched over it).
                        <Link
                          href={objectHref}
                          data-row-object=""
                          aria-label={t("row.openOnObject", { title: text })}
                          className={stretched}
                        >
                          {text}
                        </Link>
                      )
                    : opensHere
                      ? (text) => (
                          // The ROW is the button (its press area stretched over the
                          // row); the doors and verbs inside it sit above it.
                          <button
                            type="button"
                            onClick={onOpen}
                            aria-current={active ? "true" : undefined}
                            aria-label={t("row.openDecision", { title: text })}
                            className={stretched}
                          >
                            {text}
                          </button>
                        )
                      : undefined
                }
              />
              {wakeFix && <div className="relative z-10 mt-1.5">{wakeFix}</div>}
              {row.release && <ReleaseLine release={row.release} />}
            </>
          )}
        </WithWakeReason>
        {row.notRunningAgent && !doorAct && (
          // Why its agent can't start, and the session page's own fix.
          <div className="relative z-10 mt-1.5">
            <NotRunningReason agent={row.notRunningAgent} />
          </div>
        )}
      </div>
      {(view.inlineApprove ||
        (view.inlineAllow && onAllow) ||
        exit ||
        doorAct ||
        objectHref) && (
        // On a phone under the words, on a line of their own.
        <div className="relative z-10 flex w-full shrink-0 flex-wrap items-center justify-end gap-1.5 sm:w-auto sm:flex-nowrap">
          {/* The same size as the row's other verbs (Approve, Review): a
              row verb drawn smaller reads as another kind of control. */}
          {view.inlineAllow && onAllow && (
            <Button
              size="sm"
              variant="flat"
              color="primary"
              radius="md"
              isLoading={allowing}
              onPress={onAllow}
              aria-label={ta("access.request.allowOne", { title: row.title })}
            >
              {ta("access.request.allow")}
            </Button>
          )}
          {view.inlineApprove && (
            <Button
              size="sm"
              variant="light"
              radius="md"
              isDisabled={approving}
              onPress={onApprove}
              aria-label={t("row.approveOne", { title: row.title })}
            >
              {resolveActionLabel("approve", "imperative")}
            </Button>
          )}
          {objectHref && (
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={onOpen}
              data-row-quick-look=""
              aria-current={active ? "true" : undefined}
              aria-label={t("row.quickLookOne", { title: row.title })}
            >
              {t("row.quickLook")}
            </Button>
          )}
          {doorAct ? (
            <DoorActs act={doorAct} context={row.doorContext} />
          ) : (
            exit && <DoorButton exit={exit} />
          )}
        </div>
      )}
    </div>
  );
}
