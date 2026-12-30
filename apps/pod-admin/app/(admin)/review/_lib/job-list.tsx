"use client";

/**
 * "Ready for your yes" (founder, 30 Dec 2026, design C): one line per job, its
 * name, one sentence of what it changes, "Read the N" and "Approve N". The
 * confirm of a job takes the place of its line (`SweepConfirmPanel`). The
 * grouping is `review-jobs.ts`; each request is drawn by the page's own row.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@heroui/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import {
  resolveObjectNounPlural,
  nounInSentence,
} from "@synap-core/types/vocabulary";
import { openIn } from "../../../../lib/open-in";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { objectViewsT } from "../../../_lib/object/views/copy";
import type { SweepRow } from "../../../_lib/object/views/proposed-sweep";
import { sameChange } from "@synap-core/types/proposals/readings";
import {
  foreverOf,
  whatChanges,
  type SweepConfirm,
} from "../../../_lib/object/views/sweep-confirm-model";
import { SweepConfirmPanel } from "../../../_lib/object/views/sweep-confirm";
import { en, fr } from "./copy";
import { requestsOf, type JobGroup } from "./review-jobs";
import type { ReviewRow } from "./review-rows";

const CATALOGS = { en, fr };

/** Requests drawn at once in an open job; the rest behind "Show N more". */
const PAGE = 50;
/** What cannot be undone, named on the line; the rest is counted. */
const FOREVER_NAMED = 2;

const capital = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** A group's name, in the reader's language. */
export function jobGroupTitle(
  group: Pick<JobGroup, "name">,
  t: TFunction<typeof en>,
  locale: Locale
): string {
  const { name } = group;
  switch (name.kind) {
    case "session":
      return name.title ?? t("job.unnamed");
    case "asker":
      return t("job.askedBy", { name: name.title });
    case "unfiled":
      return t("job.unfiled");
    case "small":
      return t("job.small", { n: name.jobs });
    case "project":
      return name.title ?? t("project.another");
    case "no-project":
      return t("project.none");
    case "change":
      return name.act === "release"
        ? t("kind.release")
        : capital(
            t(`kind.${name.act}`, {
              noun: nounInSentence(
                resolveObjectNounPlural(name.object, locale)
              ),
            })
          );
  }
}

export function JobList({
  groups,
  requests,
  confirming,
  lead,
  busy,
  onAsk,
  onConfirm,
  onCancel,
  onRead,
  renderRow,
}: {
  groups: readonly JobGroup[];
  requests: ReadonlyMap<string, SweepRow>;
  /** The job whose confirm is open, and what it was counted from. */
  confirming: { key: string; confirm: SweepConfirm } | null;
  /** The only line: its button is the page's one primary. */
  lead: boolean;
  busy: boolean;
  /** "Approve N" was pressed: count it, then ask. */
  onAsk: (group: JobGroup) => void;
  onConfirm: () => void;
  onCancel: () => void;
  /** Read a long request before saying yes to it. */
  onRead: (id: string, title: string) => void;
  /**
   * `inJob`: every row under this line is of the one job it names. `name`:
   * they all make the change the line says, so a row is only its name.
   */
  renderRow: (row: ReviewRow, inJob: boolean, name?: string) => ReactNode;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const [openKey, setOpenKey] = useState<string | null>(null);
  return (
    <ul
      data-job-list=""
      className="divide-y divide-foreground/10 rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10"
    >
      {groups.map((group) => {
        const title = jobGroupTitle(group, t, locale);
        return (
          <li key={group.key} data-job={group.key} className="px-4 py-3">
            {confirming?.key === group.key ? (
              <SweepConfirmPanel
                confirm={confirming.confirm}
                name={title}
                busy={busy}
                onConfirm={onConfirm}
                onCancel={onCancel}
                onRead={onRead}
              />
            ) : (
              <JobLine
                group={group}
                title={title}
                requests={requestsOf(group.rows, requests)}
                open={openKey === group.key}
                lead={lead}
                busy={busy}
                onToggle={() =>
                  setOpenKey(openKey === group.key ? null : group.key)
                }
                onAsk={() => onAsk(group)}
                renderRow={(row, name) =>
                  renderRow(row, group.name.kind === "session", name)
                }
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function JobLine({
  group,
  title,
  requests,
  open,
  lead,
  busy,
  onToggle,
  onAsk,
  renderRow,
}: {
  group: JobGroup;
  title: string;
  requests: readonly SweepRow[];
  open: boolean;
  lead: boolean;
  busy: boolean;
  onToggle: () => void;
  onAsk: () => void;
  renderRow: (row: ReviewRow, name?: string) => ReactNode;
}) {
  const t = useT(CATALOGS);
  const tv = objectViewsT();
  const n = group.rows.length;
  const forever = foreverOf(requests);
  const foreverSaid = t("job.forever", { n: forever.n });
  const href = group.door
    ? openIn({
        kind: "object",
        objectKind: group.door.kind,
        id: group.door.id,
      }).href
    : null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="break-words type-body font-medium text-foreground">
            {href ? (
              <Link
                href={href}
                className="rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {title}
              </Link>
            ) : (
              title
            )}
          </h3>
          {/* Cut on a closed line, whole once the job is open. */}
          <p
            data-job-says=""
            className={`break-words type-caption text-foreground/75 ${
              open ? "" : "line-clamp-3 sm:line-clamp-2"
            }`}
          >
            {`${whatChanges(requests, { undoneSaid: forever.n > 0 })}.`}
          </p>
          {/* Always here, on its own line, and never in the sentence: a warning
              does not depend on where a sentence is cut. */}
          {forever.n > 0 && (
            <p
              data-job-forever=""
              className="break-words type-caption text-status-down"
            >
              {forever.names.length === 0
                ? `${foreverSaid}.`
                : t("job.foreverNamed", {
                    what: foreverSaid,
                    names:
                      forever.names.slice(0, FOREVER_NAMED).join(", ") +
                      (forever.names.length > FOREVER_NAMED ? "…" : "."),
                  })}
            </p>
          )}
        </div>
        <Button
          size="sm"
          color={lead ? "primary" : "default"}
          variant={lead ? "solid" : "flat"}
          radius="md"
          className="min-w-24 shrink-0"
          data-approve-job={lead ? "lead" : ""}
          isDisabled={busy}
          onPress={onAsk}
          aria-label={t("job.approveFrom", { n, name: title })}
        >
          {tv("sweep.confirm.go", { n })}
        </Button>
      </div>
      <Button
        size="sm"
        variant="light"
        radius="md"
        className="-ml-2 mt-1 px-2 text-foreground/70"
        startContent={<Chevron aria-hidden className="h-3.5 w-3.5" />}
        aria-expanded={open}
        aria-label={
          open
            ? t("job.hideFrom", { name: title })
            : t("job.readFrom", { n, name: title })
        }
        onPress={onToggle}
      >
        {open ? t("job.hide") : t("job.read", { n })}
      </Button>
      {open && (
        <JobRequests
          rows={group.rows}
          requests={requests}
          renderRow={renderRow}
        />
      )}
    </>
  );
}

/** The requests of an open job, a page at a time. */
function JobRequests({
  rows,
  requests,
  renderRow,
}: {
  rows: readonly ReviewRow[];
  requests: readonly SweepRow[];
  renderRow: (row: ReviewRow, name?: string) => ReactNode;
}) {
  const t = useT(CATALOGS);
  // The line above already says the one change they all make.
  const names = requests.length > 1 ? sameChange(requests) : null;
  const nameById = new Map(names?.map((name, i) => [requests[i]!.id, name]));
  const [shown, setShown] = useState(PAGE);
  const more = Math.min(PAGE, rows.length - shown);
  return (
    <div
      data-job-requests=""
      className="mt-1 flex flex-col divide-y divide-foreground/10 rounded-lg ring-1 ring-inset ring-foreground/10"
    >
      {rows
        .slice(0, shown)
        .map((row) => renderRow(row, nameById.get(row.batchIds?.[0] ?? "")))}
      {more > 0 && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="self-start"
          onPress={() => setShown((s) => s + PAGE)}
        >
          {t("list.showMore", { n: more })}
        </Button>
      )}
    </div>
  );
}
