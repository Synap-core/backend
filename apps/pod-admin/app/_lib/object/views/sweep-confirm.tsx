"use client";

/**
 * The ONE confirm of an "Approve all" (Review's page, one of its jobs, a
 * session's changes, a review set), drawn in place where it was pressed: what
 * the person says yes to by kind, what cannot be undone by name, what stays
 * and why each. The facts are `sweep-confirm-model.ts`; this only draws them.
 *
 * It takes the focus when it opens, on its question, so the keyboard and a
 * screen reader are where the page now asks.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { Check, Info, TriangleAlert } from "lucide-react";
import { CannotDecideText, cannotDecide } from "../../request/cannot-decide";
import { objectPage } from "../content/markdown-model";
import { kindIcon } from "../kind-icon";
import { objectViewsT } from "./copy";
import { FilingCountLines } from "./filing-count";
import {
  staysCount,
  whatChanges,
  type SweepConfirm,
  type SweepStay,
} from "./sweep-confirm-model";

/** Requests left out that are listed before "Show all". */
const STAYS_SHOWN = 8;

const TITLE =
  "font-heading type-title font-medium leading-tight text-foreground rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const DOOR =
  "rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const HEAD = "type-meta font-medium text-foreground/70";

export function SweepConfirmPanel({
  confirm,
  name = null,
  busy = false,
  onConfirm,
  onCancel,
  onRead,
}: {
  confirm: SweepConfirm;
  /** The job (or project, or kind) the press is over; null = all of it. */
  name?: string | null;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Read a long request over this page. Absent: its own page, in a new tab. */
  onRead?: (id: string, title: string) => void;
}) {
  const t = objectViewsT();
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const n = confirm.total;
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-sweep-confirm=""
      className="flex flex-col gap-4"
    >
      <h3 id={titleId} ref={title} tabIndex={-1} className={TITLE}>
        {n === 0
          ? t("sweep.confirm.nothing")
          : name
            ? t("sweep.confirm.titleFrom", { n, name })
            : t("sweep.confirm.title", { n })}
      </h3>
      {n > 0 && <Taken confirm={confirm} onRead={onRead} />}
      <Stays confirm={confirm} />
      {n > 0 && (
        <p className="type-meta text-foreground/65">
          {t("sweep.confirm.each")}
        </p>
      )}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 bg-content1 py-2">
        {n > 0 && (
          <Button
            color="primary"
            radius="md"
            data-sweep-go=""
            startContent={<Check className="h-4 w-4" aria-hidden />}
            isLoading={busy}
            onPress={onConfirm}
          >
            {t("sweep.confirm.go", { n })}
          </Button>
        )}
        <Button
          variant="bordered"
          radius="md"
          isDisabled={busy}
          onPress={onCancel}
        >
          {t("sweep.confirm.cancel")}
        </Button>
      </div>
    </div>
  );
}

/** What the press takes: by kind, then what to know before saying yes. */
function Taken({
  confirm,
  onRead,
}: {
  confirm: SweepConfirm;
  onRead?: (id: string, title: string) => void;
}) {
  const t = objectViewsT();
  return (
    <div className="flex flex-col gap-2">
      <p className={HEAD}>{t("sweep.confirm.yesTo")}</p>
      {confirm.changes.length > 0 && (
        <ul data-sweep-changes="" className="flex flex-col gap-1.5">
          {confirm.changes.map((c) => {
            const Icon = kindIcon(c.kind);
            return (
              <li
                key={c.key}
                className="flex items-start gap-2 type-caption text-foreground"
              >
                <Icon
                  aria-hidden
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/55"
                />
                <span className="min-w-0 break-words">
                  {whatChanges(c.rows)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {confirm.irreversible.length > 0 && (
        <div
          data-sweep-irreversible=""
          className="flex items-start gap-2 type-caption text-status-down"
        >
          <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium">{t("sweep.confirm.forever")}</p>
            {/* Every one by name, however many: they are what to read. */}
            <ul className="max-h-40 overflow-y-auto">
              {confirm.irreversible.map((title, i) => (
                <li key={`${i}-${title}`} className="break-words">
                  {title}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {confirm.long.length > 0 && (
        <div
          data-sweep-long=""
          className="flex items-start gap-2 type-caption text-foreground/80"
        >
          <Info
            aria-hidden
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/55"
          />
          <div className="min-w-0">
            <p className="font-medium text-foreground">
              {t("sweep.confirm.long")}
            </p>
            {/* Every one by name, however many, each a door to all of it. */}
            <ul className="max-h-40 overflow-y-auto">
              {confirm.long.map(({ id, title }) => (
                <li key={id} className="break-words">
                  {onRead ? (
                    <button
                      type="button"
                      onClick={() => onRead(id, title)}
                      className={`text-left ${DOOR}`}
                    >
                      {title}
                    </button>
                  ) : (
                    // A new tab: the confirm stays as it was counted.
                    <a
                      href={objectPage("proposal", id) ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      className={DOOR}
                    >
                      {title}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {confirm.highRisk > 0 && (
        <Note text={t("sweep.confirm.highRisk", { n: confirm.highRisk })} />
      )}
      {confirm.releases > 0 && (
        <Note text={t("sweep.confirm.release", { n: confirm.releases })} />
      )}
      <FilingCountLines filing={confirm.filing} />
    </div>
  );
}

function Note({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 type-caption text-foreground/80">
      <Info
        aria-hidden
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/55"
      />
      {text}
    </p>
  );
}

/** What stays, one line each: its name, and why. */
function Stays({ confirm }: { confirm: SweepConfirm }) {
  const t = objectViewsT();
  const [all, setAll] = useState(false);
  const n = staysCount(confirm);
  if (n === 0)
    return (
      <p className="type-meta text-foreground/65">
        {t("sweep.confirm.nothingStays")}
      </p>
    );
  const shown = all ? confirm.stays : confirm.stays.slice(0, STAYS_SHOWN);
  return (
    <div
      data-sweep-stays=""
      className="flex flex-col gap-2 border-t border-foreground/10 pt-4"
    >
      <p className={HEAD}>{t("sweep.confirm.stays", { n })}</p>
      <ul className="flex flex-col gap-2">
        {shown.map((s) => (
          <StayLine key={s.id} title={s.title}>
            <StayReason stay={s} />
          </StayLine>
        ))}
        {confirm.questions > 0 && (
          <StayLine
            title={t("sweep.confirm.questions", { n: confirm.questions })}
          >
            {t("sweep.confirm.onlyYou")}
          </StayLine>
        )}
        {confirm.canWait > 0 && (
          <StayLine title={t("sweep.confirm.canWait", { n: confirm.canWait })}>
            {t("sweep.confirm.canWaitWhy")}
          </StayLine>
        )}
        {confirm.others > 0 && (
          <StayLine title={t("sweep.confirm.news", { n: confirm.others })}>
            {t("sweep.confirm.newsWhy")}
          </StayLine>
        )}
        {confirm.unread > 0 && (
          <StayLine title={t("sweep.confirm.unread", { n: confirm.unread })}>
            {t("sweep.confirm.unreadWhy")}
          </StayLine>
        )}
      </ul>
      {!all && confirm.stays.length > STAYS_SHOWN && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="self-start"
          onPress={() => setAll(true)}
        >
          {t("proposed.showAll", { n: confirm.stays.length })}
        </Button>
      )}
    </div>
  );
}

function StayLine({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="grid gap-x-4 type-caption sm:grid-cols-2">
      <span className="break-words font-medium text-foreground">{title}</span>
      <span className="text-foreground/70">{children}</span>
    </li>
  );
}

function StayReason({ stay }: { stay: SweepStay }) {
  return stay.reason === "undecidable" && stay.row && cannotDecide(stay.row) ? (
    <CannotDecideText request={stay.row} />
  ) : (
    <>{objectViewsT()(`sweep.stay.${stay.reason}`)}</>
  );
}
