"use client";

/**
 * Why an approval FAILED, and the fix, on the pod-admin review (decision
 * fa6c8833). The page used to show a failed proposal with its Approve and
 * Reject buttons and no word of what went wrong: the founder rejected three
 * of five preferences that failed on one wrong value (`preference` for
 * `preferences`), and two agents filed the same five again.
 *
 * It draws the pod's own answers and nothing else: the classified sentence
 * (`rejectionReason`), then `proposals.repairOptions` as rows
 * (`repair-card-model.ts`). A press sends `proposals.repair` (it revises
 * the proposal, and may add the value to its field), then `proposals.approve`
 * with exactly the revision the repair made, so every approval gate runs and
 * a revise landing in between is refused. A failed read says so with a
 * retry; it never reads as "nothing to fix".
 *
 * A GRAPH that stopped part-way (`stopped-graph-model.ts`) says what it
 * filed: "4 of 11 items filed · 1 could not be filed · 6 not tried", the
 * filed records as links, the item that failed with its reason (a missing
 * kind names the space and where the kind exists), and what was never tried.
 * Approve and Reject are unchanged.
 *
 * For a pod admin, a link to the exact cause the pod kept for this failure
 * (`data.failure.errorId` → its server error page): a diagnostic door, the
 * cause itself is never drawn here.
 *
 * WHO FIXES IT NOW (decision A1, founder 3 Dec 2026): the pod's handling of
 * the failure, read through the ONE reader (`failureHandlingView`,
 * `@synap-core/types/proposals/readings`), heads the card. Sent back to the
 * AI that asked: its state line and nothing to press (approving again would
 * only fail again), no repair offered. The person's: "Needs you: …" and ONE
 * action, drawn here (Try again, Dismiss) or, to connect an account, the
 * setup hand-over below. An unstamped failure draws as before.
 *
 * TRIED AGAIN ON ITS OWN (decision A5): a temporary failure the pod retries
 * reads "trying again on its own" with which try comes next, and nothing to
 * press; after the last try it is the person's, with Try again. WAITING ON A
 * CONNECTION (A6): "Needs you: connect…", and it goes ahead by itself once
 * connected (the note says so; the setup hand-over connects it).
 */

import { addToast, Button } from "@heroui/react";
import { RotateCw, TriangleAlert, Undo2 } from "lucide-react";
import type { FailureHandlingView } from "@synap-core/types/proposals/readings";
import { trpc } from "../../../lib/trpc";
import { PresenceDeclined } from "../../_lib/presence/presence-model";
import { useApproveProposal } from "../../_lib/presence/use-approve";
import {
  decisionFailure,
  decisionReceipt,
} from "../../_lib/receipt/decision-receipt";
import { showReceipt } from "../../_lib/receipt/decision-receipt-toast";
import { useProposalDecision } from "./use-proposal-decision";
import { openIn } from "../../../lib/open-in";
import { refusalWords } from "./refusal-words";
import { proposalPageT } from "./copy";
import { SetupHandOver } from "./SetupHandOver";
import {
  memberRepairInput,
  readMemberFixAnswer,
  readMemberFixes,
  stoppedGraphReport,
  type MemberFixView,
  type StoppedGraphReport,
  type StoppedItem,
} from "@synap-core/types/proposals/readings";
import { kindMissingLine, stoppedHeader } from "./stopped-graph-model";
import { fixButtons, type FixAct } from "./member-fix-model";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import {
  failureCauseHref,
  pickAct,
  repairRows,
  type RepairAct,
  type RepairOptionsField,
  type RepairRow,
} from "./repair-card-model";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { readableError } from "../../../lib/format";

function Row({
  row,
  busy,
  onRepair,
}: {
  row: RepairRow;
  busy: boolean;
  onRepair: (act: RepairAct) => void;
}) {
  const t = proposalPageT();
  const rest = row.choices.filter((c) => c !== row.suggested?.value);
  return (
    <li data-repair-field={row.key} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-2 type-caption">
        <span className="font-medium text-foreground/85">{row.label}</span>
        {row.rejected.map((value) => (
          <span
            key={value}
            className="rounded bg-warning/10 px-1.5 py-0.5 type-meta text-warning-700 line-through decoration-warning/60"
          >
            {value}
          </span>
        ))}
      </div>
      {row.note && <p className="type-meta text-foreground/65">{row.note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {row.suggested && (
          <Button
            size="sm"
            color="primary"
            isDisabled={busy}
            onPress={() => onRepair(row.suggested!.act)}
          >
            {t("repair.use", { value: row.suggested.value })}
          </Button>
        )}
        {rest.map((choice) => (
          <Button
            key={choice}
            size="sm"
            variant="flat"
            isDisabled={busy}
            onPress={() => onRepair(pickAct(row, choice))}
          >
            {choice}
          </Button>
        ))}
        {row.add && (
          <Button
            size="sm"
            variant="bordered"
            isDisabled={busy}
            onPress={() => onRepair(row.add!.act)}
          >
            {t("repair.add", { value: row.add.value })}
          </Button>
        )}
      </div>
    </li>
  );
}

function ItemLabel({ item }: { item: StoppedItem }) {
  const t = proposalPageT();
  return (
    <>
      {item.entityId ? (
        <a
          href={
            openIn({ kind: "object", objectKind: "entity", id: item.entityId })
              .href
          }
          className="text-foreground/85 underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground/60"
        >
          {item.label}
        </a>
      ) : (
        <span className="text-foreground/85">{item.label}</span>
      )}
      {item.linked && (
        <span className="text-foreground/50"> · {t("stopped.linked")}</span>
      )}
    </>
  );
}

/**
 * What a graph that stopped part-way, or a capture that filed part of
 * itself, filed, could not file (each item with its fix buttons and the links
 * waiting on it) and never tried.
 */
export function StoppedGraph({
  report,
  fixes,
  busy = false,
  onFix,
}: {
  report: StoppedGraphReport;
  /** Item key → the fixes the pod offers (`repairOptions.members`). */
  fixes?: Map<string, MemberFixView[]>;
  busy?: boolean;
  onFix?: (key: string, act: FixAct) => void;
}) {
  const t = proposalPageT();
  return (
    <div data-stopped-graph="" className="flex flex-col gap-3 type-caption">
      <p className="font-medium text-foreground/85">
        {stoppedHeader(report, t)}
      </p>
      {report.failedItems.length > 0 && (
        <div data-stopped-failed="" className="flex flex-col gap-2">
          <span className="type-meta text-foreground/70">
            {t("stopped.failed")}
          </span>
          <ul className="flex flex-col gap-3">
            {report.failedItems.map((item) => {
              const reason = item.kindMissing
                ? kindMissingLine(item.kindMissing, t)
                : item.reason;
              const buttons = fixButtons(fixes?.get(item.key) ?? [], t);
              const waiting = report.waiting.filter((w) =>
                w.on.includes(item.key)
              );
              return (
                <li
                  key={item.key}
                  data-failed-item={item.key}
                  className="flex flex-col gap-1"
                >
                  <span>
                    <ItemLabel item={item} />
                  </span>
                  {reason && (
                    <span className="type-meta text-foreground/70">
                      {reason}
                    </span>
                  )}
                  {buttons.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {buttons.map((b) => (
                        <Button
                          key={b.key}
                          size="sm"
                          color={b.primary ? "primary" : "default"}
                          variant={b.primary ? "solid" : "flat"}
                          isDisabled={busy || !onFix}
                          data-member-fix={b.key}
                          onPress={() => onFix?.(item.key, b.act)}
                        >
                          {b.label}
                        </Button>
                      ))}
                    </div>
                  )}
                  {waiting.length > 0 && (
                    <div
                      data-stopped-waiting=""
                      className="flex flex-wrap gap-x-1.5 type-meta text-foreground/65"
                    >
                      <span>{t("stopped.waitingOn")}</span>
                      {waiting.map((w, i) => (
                        <span key={w.key}>
                          {w.label}
                          {i < waiting.length - 1 ? "," : ""}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {report.landed.length > 0 && (
        <div data-stopped-landed="" className="flex flex-col gap-1">
          <span className="type-meta text-foreground/70">
            {t("stopped.landed")}
          </span>
          <ul className="flex flex-col gap-0.5">
            {report.landed.map((item) => (
              <li key={item.key}>
                <ItemLabel item={item} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.skipped.length > 0 && (
        <div data-stopped-skipped="" className="flex flex-col gap-1">
          <span className="type-meta text-foreground/70">
            {t("stopped.skipped")}
          </span>
          <ul className="flex flex-col gap-0.5">
            {report.skipped.map((item) => (
              <li key={item.key}>
                <ItemLabel item={item} />
                <span className="type-meta text-foreground/70">
                  {" "}
                  · {item.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.notRun.length > 0 && (
        <div data-stopped-not-run="" className="flex flex-col gap-1">
          <span className="type-meta text-foreground/70">
            {t("stopped.notRun")}
          </span>
          <ul className="flex flex-col gap-0.5 text-foreground/65">
            {report.notRun.map((item) => (
              <li key={item.key}>{item.label}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The pod's handling of the failure: who fixes it, since when, the one action. */
function HandlingLine({
  handling,
  busy,
  onAct,
}: {
  handling: FailureHandlingView;
  busy: boolean;
  onAct: (action: "try_again" | "dismiss") => void;
}) {
  const action = handling.action;
  return (
    <div data-failure-handling={handling.state} className="flex flex-col gap-2">
      <p className="flex flex-wrap items-baseline gap-x-1.5 type-caption font-medium text-foreground/85">
        <span data-failure-handling-line="">{handling.line}</span>
        {handling.since && (
          <span className="type-meta font-normal text-foreground/60">
            <span aria-hidden>· </span>
            {handling.since}
          </span>
        )}
      </p>
      {handling.note && (
        <p className="type-meta text-foreground/70">{handling.note}</p>
      )}
      {(action === "try_again" || action === "dismiss") &&
        handling.actionLabel && (
          <Button
            size="sm"
            color={action === "try_again" ? "primary" : "default"}
            variant={action === "try_again" ? "solid" : "flat"}
            className="self-start"
            isDisabled={busy}
            data-failure-action={action}
            onPress={() => onAct(action)}
          >
            {handling.actionLabel}
          </Button>
        )}
    </div>
  );
}

/**
 * Does the failed card draw the person's verbs itself, so the decision bar
 * shows none? Yes while someone else fixes it (nothing to press), and when the
 * person's one action is Try again or Dismiss. Connecting an account keeps
 * the bar: the setup hand-over and Approve finish it.
 */
export function failureOwnsVerbs(
  handling: FailureHandlingView | null
): boolean {
  return handling !== null && handling.action !== "connect";
}

export function FailedApproval({
  proposalId,
  reason: stored,
  expectedRevision,
  onDecided,
  data,
  graph,
  handling = null,
  notTheirs = false,
}: {
  proposalId: string;
  /** `renderedRevision` of the proposal this page drew: a revise after it refuses the repair. */
  expectedRevision: number;
  /** The pod's classified sentence for the failure, when it recorded one. */
  reason: string | null;
  onDecided: () => void;
  /** The proposal's stored payload (`data.materialized` says what a stopped graph filed). */
  data?: unknown;
  /** The pod's review graph, for the items' titles. */
  graph?: unknown;
  /** Who fixes it now (`failureHandlingView`); null = unstamped, as before. */
  handling?: FailureHandlingView | null;
  /**
   * The pod says this reader may not decide it: what went wrong stays, every
   * fix goes (each ends in an approval). The footer says why.
   */
  notTheirs?: boolean;
}) {
  // Sent back to the AI (or retried by the pod): the fix is theirs, so the
  // card offers no field repair. Items of a capture that could not be filed
  // still offer the person their one-press fix (founder, 3 Dec 2026).
  const handedOff = handling !== null && handling.action === null;
  const stopped = stoppedGraphReport({ data, graph });
  const hasFailedItems = (stopped?.failedItems.length ?? 0) > 0;
  // The exact cause, kept for the pod's owner and admins (plan 8032a127 D5).
  const role = useConsoleRole();
  const causeHref = failureCauseHref(data, role);
  const utils = trpc.useUtils();
  const t = proposalPageT();
  const reason = refusalWords(stored, t);
  const options = trpc.proposals.repairOptions.useQuery(
    { proposalId },
    { enabled: !notTheirs && (!handedOff || hasFailedItems) }
  );
  // The person's one action goes through the review's ONE decision path.
  const decision = useProposalDecision(proposalId, onDecided, {
    expectedRevision,
  });
  const failed = (title: string) => (e: { message: string }) => {
    void utils.proposals.invalidate();
    addToast({
      title,
      description: readableError(e.message),
      color: "danger",
      timeout: Infinity,
    });
  };
  // With the proof of presence when the pod asks for one (W3).
  const approve = useApproveProposal({
    onSuccess: () => {
      void utils.proposals.invalidate();
      addToast({ title: t("repair.approved"), color: "success" });
      onDecided();
    },
    onError: (e) =>
      e instanceof PresenceDeclined
        ? showReceipt(decisionReceipt(decisionFailure("approve", e)))
        : failed(t("repair.approveFailed"))(e),
  });
  const repair = trpc.proposals.repair.useMutation({
    onSuccess: (result) =>
      approve.mutate({ proposalId, expectedRevision: result.revision }),
    onError: failed(t("repair.failed")),
  });
  // One item's fix: the person's own write (a grant, a revision, a kind),
  // then the request approved again with the revision it answers, which
  // files the item and the links waiting on it. A fix the person may not make
  // alone is sent for approval, and the request waits.
  const fixMember = trpc.proposals.repair.useMutation({
    onSuccess: (result) => {
      if (readMemberFixAnswer(result)?.fixed === "sent_for_approval") {
        void utils.proposals.invalidate();
        addToast({ title: t("fix.sent"), color: "default" });
        return;
      }
      approve.mutate({ proposalId, expectedRevision: result.revision });
    },
    onError: failed(t("fix.failed")),
  });
  const memberFixes = notTheirs ? undefined : readMemberFixes(options.data);
  const onFix = (key: string, act: FixAct) => {
    fixMember.mutate(
      memberRepairInput({
        proposalId,
        expectedRevision,
        key,
        act,
      }) as Parameters<typeof fixMember.mutate>[0]
    );
  };
  const busy =
    repair.isPending ||
    fixMember.isPending ||
    approve.isPending ||
    decision.busy;

  // A proposal that needs an input (finding 91a3bfd3) hands it over in
  // its setup rows: repair, reopened as pending, then approved with the
  // revision the repair made — not just the sentence.
  const needsInput = options.data?.setup !== undefined;
  const rows =
    options.data?.repairable === true && !needsInput
      ? repairRows(options.data.fields as RepairOptionsField[])
      : [];

  if (handedOff && handling) {
    return (
      <section
        aria-label={t("repair.label")}
        data-failed-approval=""
        className="flex flex-col gap-2 rounded-lg bg-foreground/[0.03] px-4 py-3 ring-1 ring-inset ring-foreground/10"
      >
        <div className="flex items-start gap-2">
          {/* The pod tries it again on its own (decision A5), or the AI fixes it. */}
          {handling.state === "retrying" ? (
            <RotateCw
              aria-hidden
              className="mt-0.5 h-4 w-4 shrink-0 text-foreground/60"
            />
          ) : (
            <Undo2
              aria-hidden
              className="mt-0.5 h-4 w-4 shrink-0 text-foreground/60"
            />
          )}
          <HandlingLine handling={handling} busy={busy} onAct={() => {}} />
        </div>
        {reason && <p className="type-meta text-foreground/70">{reason}</p>}
        {stopped && hasFailedItems && (
          <StoppedGraph
            report={stopped}
            fixes={memberFixes}
            busy={busy}
            onFix={onFix}
          />
        )}
        {causeHref && (
          <a
            href={causeHref}
            data-failure-cause=""
            className="self-start type-meta text-foreground/65 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground/60"
          >
            {t("repair.cause")}
          </a>
        )}
      </section>
    );
  }

  return (
    <section
      aria-label={t("repair.label")}
      data-failed-approval=""
      className="flex flex-col gap-3 rounded-lg bg-warning/[0.06] px-4 py-3 ring-1 ring-inset ring-warning/25"
    >
      {/* "Needs you: …" and its action are the decider's. */}
      {handling && !notTheirs && (
        <HandlingLine
          handling={handling}
          busy={busy}
          onAct={(action) =>
            action === "try_again"
              ? approve.mutate({ proposalId, expectedRevision })
              : decision.reject()
          }
        />
      )}
      <p className="flex items-start gap-2 type-caption text-foreground/85">
        <TriangleAlert
          aria-hidden
          className="mt-0.5 h-4 w-4 shrink-0 text-warning"
        />
        <span>{reason ?? t("repair.default")}</span>
      </p>
      {causeHref && (
        <a
          href={causeHref}
          data-failure-cause=""
          className="self-start type-meta text-foreground/65 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground/60"
        >
          {t("repair.cause")}
        </a>
      )}
      {stopped && (
        <StoppedGraph
          report={stopped}
          fixes={memberFixes}
          busy={busy}
          onFix={onFix}
        />
      )}
      {notTheirs ? null : options.isError ? (
        <ResourceRowError
          compact
          message={t("repair.loadFailed")}
          onRetry={() => void options.refetch()}
        />
      ) : options.isLoading ? (
        <p className="type-meta text-foreground/70">{t("repair.checking")}</p>
      ) : needsInput ? (
        <SetupHandOver
          proposalId={proposalId}
          expectedRevision={expectedRevision}
          approving={approve.isPending}
          onHandedOver={(revision) =>
            approve.mutate({ proposalId, expectedRevision: revision })
          }
        />
      ) : rows.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <Row
              key={row.key}
              row={row}
              busy={busy}
              onRepair={(act) =>
                repair.mutate({
                  proposalId,
                  expectedRevision,
                  set: act.set ?? {},
                  ...(act.addOption ? { addOption: act.addOption } : {}),
                })
              }
            />
          ))}
        </ul>
      ) : options.data?.missingKind ? (
        <p className="type-meta text-foreground/65">
          {t("repair.missingKind", { kind: options.data.missingKind })}
        </p>
      ) : null}
    </section>
  );
}
