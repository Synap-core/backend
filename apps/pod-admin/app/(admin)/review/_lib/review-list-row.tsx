"use client";

/**
 * One Review row — the request's three lines (`reviewRowView` over the
 * shared `requestRow`: state, kind, the question and its age · what it holds ·
 * who and where, each name a door) and its one verb, with its batch checkbox.
 * Every grouping draws its rows with it, and so do the question cards and a
 * session's "Needs you" (`RequestRowLines`).
 *
 * A row that stands for one request about one object (`row.objectHref`)
 * opens on that object, the change drawn there: that is its main door
 * (founder, 7 Dec 2026). Its decision stays one press away beside it
 * ("Quick look", the dock), as do the batch and the inline Approve.
 */

import Link from "next/link";
import { Button, Checkbox } from "@heroui/react";
import { ArrowUpRight, Lock, MessageSquare } from "lucide-react";
import type { Exit } from "../../../../lib/open-in";
import {
  externalProps,
  rowHref,
  useAppOpenAttempt,
  usePlacedExit,
} from "../../../../lib/exit-link";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { RequestRowLines } from "../../../_lib/request/request-row-lines";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { exitOf, type ReviewRow } from "./review-rows";
import { reviewRowView } from "./review-row-view";

/**
 * An ask's "Review" when its door leads out of this page. On a phone a door
 * the mobile app cannot open becomes its web page, or no button — the line
 * beneath the list says why.
 */
function DoorButton({ exit }: { exit: Exit }) {
  const placed = usePlacedExit(exit);
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  if (href === null) return null;
  return (
    <>
      <Button
        as="a"
        href={href}
        {...externalProps(href)}
        onPress={open.onOpen}
        size="sm"
        variant="flat"
        radius="md"
        endContent={
          placed.href !== null && placed.isDesktopLink ? (
            <ArrowUpRight className="h-3 w-3" strokeWidth={1.75} aria-hidden />
          ) : undefined
        }
      >
        {resolveActionLabel("review", "imperative")}
      </Button>
      {open.offer}
    </>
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
  showPackage = false,
}: {
  row: ReviewRow;
  /** Name the row's package in its secondary line (any grouping but Package). */
  showPackage?: boolean;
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
}) {
  const t = useT(REQUEST_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const view = reviewRowView(row, { showPackage });
  const exit = row.detail?.kind === "open" ? exitOf(row.detail) : null;
  const opensHere = view.action !== null && view.action.kind !== "exit";
  const isAsk = view.action?.kind === "answer";
  // The main door leads to the object; the decision is a quick look beside it.
  const objectHref = opensHere ? (row.objectHref ?? null) : null;
  const stretched =
    "text-left after:absolute after:inset-0 after:rounded-[inherit] after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary/40";
  return (
    <div
      data-row-id={row.key}
      className={[
        "rq-row relative flex min-h-11 items-start gap-3 p-3",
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
        <RequestRowLines
          family={view.family}
          what={view.what}
          holds={view.holds}
          who={view.who}
          lead={
            view.packageLabel ? (
              <span className="font-medium text-foreground/70">
                {view.packageLabel}
              </span>
            ) : undefined
          }
          trail={
            view.repeat ? (
              <span className="text-[12px] text-foreground/70">
                {view.repeat}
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
      </div>
      {(view.inlineApprove ||
        (view.inlineAllow && onAllow) ||
        exit ||
        objectHref) && (
        <div className="relative z-10 flex shrink-0 items-center gap-1.5">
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
          {exit && <DoorButton exit={exit} />}
        </div>
      )}
    </div>
  );
}
