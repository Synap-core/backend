"use client";

/**
 * What an "Approve all" did (founder, 30 Dec 2026, design C), where it was
 * pressed: how far it is while it runs, then how many were approved, which
 * were not and why, how many were no longer needed, and what still waits.
 * Every number is the pod's own answer (`sweepResultOf`), never the press.
 */

import { useEffect, useRef } from "react";
import { Button, Progress } from "@heroui/react";
import { Check, TriangleAlert } from "lucide-react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { unmailedIn } from "../../../_lib/receipt/decision-receipt";
import { readableError } from "../../../../lib/format";
import {
  requestReading,
  type SweepItemResult,
  type SweepRow,
} from "../../../_lib/object/views/proposed-sweep";
import { en, fr } from "./copy";
import { endedNotNeeded } from "./review-rows";

const CATALOGS = { en, fr };

export interface SweepResult {
  approved: number;
  /** Ended with nothing applied: the request was no longer needed. */
  notNeeded: string[];
  /** Refused by the pod, still waiting: which, and its own reason. */
  left: Array<{ id: string; title: string; why: string | null }>;
  /** Invitations whose email is not known to have gone. */
  unmailed: number;
}

/** PURE: the pod's answers, over the requests that were sent. */
export function sweepResultOf(
  sent: readonly SweepRow[],
  results: readonly SweepItemResult[]
): SweepResult {
  const byId = new Map(results.map((r) => [r.proposalId, r]));
  const out: SweepResult = {
    approved: 0,
    notNeeded: [],
    left: [],
    unmailed: unmailedIn(results),
  };
  for (const row of sent) {
    const title = requestReading(row).heading;
    // No answer is not a yes: it did not land.
    const answer = byId.get(row.id);
    if (!answer?.success)
      out.left.push({
        id: row.id,
        title,
        why: readableError(answer?.error) ?? null,
      });
    else if (endedNotNeeded(answer)) out.notNeeded.push(title);
    else out.approved += 1;
  }
  return out;
}

const CARD =
  "flex flex-col gap-4 rounded-xl bg-content1 p-5 ring-1 ring-inset ring-foreground/10";
const TITLE =
  "rounded-sm font-heading type-title font-medium leading-tight text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** While it runs. The requests go from this page, so it says to stay on it. */
export function SweepRunning({ at, total }: { at: number; total: number }) {
  const t = useT(CATALOGS);
  return (
    <div data-sweep-running="" className={CARD}>
      <p role="status" className={TITLE}>
        {t("result.running", { at, total })}
      </p>
      <Progress
        aria-label={t("result.running", { at, total })}
        size="sm"
        value={at}
        maxValue={total}
      />
      <p className="type-meta text-foreground/65">{t("result.stayHere")}</p>
    </div>
  );
}

export function SweepResultPanel({
  result,
  name,
  questions,
  alone,
  onRead,
  onDone,
}: {
  result: SweepResult;
  /** The job it was over; null = everything that waited. */
  name: string | null;
  /** What still waits, for the last line. */
  questions: number;
  alone: number;
  onRead: (requestId: string, title: string) => void;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const { approved, left, notNeeded, unmailed } = result;
  const Mark = approved > 0 || left.length === 0 ? Check : TriangleAlert;
  const still = [
    questions > 0 && t("result.questions", { n: questions }),
    alone > 0 && t("result.alone", { n: alone }),
  ].filter((s): s is string => !!s);
  return (
    <div data-sweep-result="" className={CARD}>
      <div className="flex items-start gap-3">
        <Mark aria-hidden className="mt-1.5 h-4 w-4 text-foreground/70" />
        <div className="min-w-0">
          <h3 ref={title} tabIndex={-1} className={TITLE}>
            {left.length > 0
              ? t("result.some", { approved, left: left.length })
              : t("result.all", { n: approved })}
          </h3>
          <p className="type-meta text-foreground/65">
            {name ? t("result.from", { name }) : t("result.fromAll")}
          </p>
        </div>
      </div>
      {left.length > 0 && (
        <section data-result-left="" className="flex flex-col gap-1">
          <h4 className="type-meta font-medium text-foreground/70">
            {t("result.leftTitle")}
          </h4>
          <ul className="max-h-96 divide-y divide-foreground/10 overflow-y-auto">
            {left.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1 type-caption">
                  <p className="break-words font-medium text-foreground">
                    {item.title}
                  </p>
                  <p className="break-words text-foreground/70">
                    {item.why ?? t("result.noReason")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="flat"
                  radius="md"
                  className="shrink-0"
                  onPress={() => onRead(item.id, item.title)}
                  aria-label={t("result.readOne", { title: item.title })}
                >
                  {t("result.read")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {notNeeded.length > 0 && (
        <section data-result-not-needed="" className="flex flex-col gap-1">
          <h4 className="type-meta font-medium text-foreground/70">
            {t("result.notNeeded", { n: notNeeded.length })}
          </h4>
          <ul className="max-h-40 overflow-y-auto type-caption text-foreground/75">
            {notNeeded.map((line, i) => (
              <li key={`${i}-${line}`} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </section>
      )}
      {unmailed > 0 && (
        <p className="type-caption text-foreground/80">
          {t("result.unmailed", { n: unmailed })}
        </p>
      )}
      <p className="type-caption text-foreground/85">
        {still.length === 0
          ? t("result.nothingLeft")
          : t("result.still", {
              what:
                still.length === 2
                  ? t("result.and", { a: still[0]!, b: still[1]! })
                  : still[0]!,
            })}
      </p>
      <div>
        <Button color="primary" radius="md" onPress={onDone}>
          {still.length > 0 ? t("result.goOn") : t("result.done")}
        </Button>
      </div>
    </div>
  );
}
