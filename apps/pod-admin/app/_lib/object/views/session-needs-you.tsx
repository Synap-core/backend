"use client";

/**
 * What a session waits on the reader for, on the session's own page — the
 * two sections under its header (Session room order: header → Needs you →
 * Produced → Happening):
 *
 *   • Needs you — the AI's questions and blockers for THIS session. ONE read:
 *     `signals.list({ lens: "needs-you", sessionId })`, the population Review
 *     reads narrowed to the session, shaped by Review's own rows
 *     (`reviewRows`). A question on a slot is answered in place by the SAME
 *     `AskAnswer` Review's detail draws — the same doors, the same stale and
 *     refusal handling; never a second answer path. Anything else owed opens
 *     where it is decided.
 *   • A criterion's grade (`CriterionGrade`) — an escalated criterion's slot
 *     is graded under the criterion in the page's rail, through that same
 *     `AskAnswer`, and Needs you then leaves it out (`gradedInRail`), so the
 *     reader meets each grade once.
 *   • Proposed changes — the pending proposals filed in this session
 *     (`proposals.list({ sessionId, status: "pending" })`), each a door to its
 *     review at `/proposal/<id>`. Never approved from a row: the review page
 *     is where a twin or a removal is shown before anyone decides. The one
 *     exception is the section's "Approve all N" (founder, 3 Dec 2026), which
 *     asks to confirm first and takes only what the shared sweep rule takes
 *     (`proposed-sweep.ts`); every other row is listed apart. The same
 *     section draws a review set an agent handed over (`/review?ids=`).
 *
 * Both are OMITTED when nothing waits; a read that failed says so, with a
 * retry, and is never drawn as "nothing waits". A poll that fails after a
 * good read keeps the rows on screen (and any half-made answer in them) and
 * says beside them that the refresh failed.
 */

import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { Button, Input, addToast } from "@heroui/react";
import { Check, X } from "lucide-react";
import { ASK_COPY, classifyAskRefusal } from "@synap-core/types/ask";
import Link from "next/link";
import {
  resolveActionLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import {
  CRITERION_SLOT_KIND,
  isCriterionGradeAsk,
} from "@synap-core/types/focus-sessions";
import { trpc } from "../../../../lib/trpc";
import { formatRelative } from "../../../../lib/format";
import { ExitLink } from "../../../../lib/exit-link";
import { SectionCard } from "../../../(admin)/components/section-card";
import {
  ResourceRowEmpty,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import {
  AskAnswer,
  refreshAfterAnswer,
} from "../../../(admin)/review/_lib/ask-answer";
import {
  answerCall,
  askView,
  type AskSlot,
} from "../../../(admin)/review/_lib/ask-detail";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { ErrorNote } from "../../copy-button";
import {
  exitOf,
  liveAskSlot,
  reviewRows,
  summarizeBatch,
  type ReviewRow,
} from "../../../(admin)/review/_lib/review-rows";
import {
  proposalHeading,
  proposalSubjectKind,
} from "@synap-core/types/proposals/readings";
import { proposalRequester } from "@synap-core/types/proposals";
import { objectPage } from "../content/markdown-model";
import { kindIcon, kindLabel } from "../kind-icon";
import { OpenInAppLink } from "../open-in-app-link";
import { useReauthOnUnauthorized } from "../use-reauth";
import { useBatchApproveProposals } from "../../presence/use-approve";
import {
  batchApproveReceipt,
  batchFailureReceipt,
} from "../../receipt/decision-receipt";
import { showReceipt } from "../../receipt/decision-receipt-toast";
import { RequestRowLines } from "../../request/request-row-lines";
import { reviewRowView } from "../../../(admin)/review/_lib/review-row-view";
import { usePodSensitivity } from "../../presence/use-sensitivity";
import { objectViewsT } from "./copy";
import {
  runSweep,
  sweepPlan,
  type SweepPlan,
  type SweepRow,
} from "./proposed-sweep";

/** The most rows one needs-you read returns (Review's page size). */
const NEEDS_YOU_LIMIT = 100;
/** Questions drawn open before "Show all": each carries its whole answer. */
const ASKS_SHOWN = 3;
/** Pending proposals read for one session. */
const PROPOSALS_LIMIT = 100;
/** Proposals listed before "Show all". */
const PROPOSALS_SHOWN = 5;

/** Where a row pod admin cannot act on is acted on (decision 94cd8636). */
const ACT_ELSEWHERE = "Act on it in Relay or the Synap app.";
/** Lines under a request row start where its text does: past the 28px kind tile and its gap. */
const UNDER_TILE = "pl-10";

const DOOR =
  "rounded-sm text-[12.5px] text-foreground/70 underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const BOX =
  "rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10";

type SessionSignals = Parameters<typeof reviewRows>[0];

/** This session's asks, in the server's order — Review's rows, narrowed. */
function sessionAskRows(signals: SessionSignals): ReviewRow[] {
  return reviewRows(signals, new Map()).filter((r) => r.group === "asks");
}

/**
 * Each escalated criterion the person grades in place: criterion key → the
 * signal id of its owed slot. Only a slot whose ask IS the grade
 * (`isCriterionGradeAsk`) — the one `askSlotOf` lets the answer door take;
 * any other ask on a criterion slot stays a Needs you row that opens where it
 * is graded.
 */
export function criterionGradeSignals(
  signals: SessionSignals,
  sessionId: string
): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of signals) {
    if (
      s.kind === "owed-slot" &&
      s.target?.kind === "session" &&
      s.target.id === sessionId &&
      s.slotKind === CRITERION_SLOT_KIND &&
      s.criterionKey &&
      isCriterionGradeAsk(s.ask)
    ) {
      out.set(s.criterionKey, s.id);
    }
  }
  return out;
}

/** The one needs-you read of a session; Needs you and each grade share it. */
function useSessionSignals(sessionId: string) {
  return trpc.signals.list.useQuery(
    { lens: "needs-you", sessionId, limit: NEEDS_YOU_LIMIT },
    { staleTime: 15_000, refetchInterval: 60_000, retry: false }
  );
}

export function NeedsYouSection({
  sessionId,
  gradedInRail,
}: {
  sessionId: string;
  /**
   * The criteria the page's rail grades (`CriterionGrade`): their slots are
   * answered there, so they are not drawn here a second time.
   */
  gradedInRail?: ReadonlySet<string>;
}) {
  const signals = useSessionSignals(sessionId);
  // Answered here: gone at once, until a read newer than the answer says
  // otherwise (the agent asked again, or the answer did not land).
  const [answeredAt, setAnsweredAt] = useState<Map<string, number>>(
    () => new Map()
  );
  const [all, setAll] = useState(false);
  useReauthOnUnauthorized(signals.error);

  if (signals.isLoading) return null;
  // A failed poll must never swap the rows (and a half-made answer) away.
  const failure = signals.error ? (
    <ResourceRowError
      message="What this session is waiting on you for couldn’t be read."
      onRetry={() => void signals.refetch()}
    />
  ) : null;
  const readAt = signals.dataUpdatedAt;
  const read = signals.data?.signals ?? [];
  const rows = sessionAskRows(read);
  const inRail = new Set(
    [...criterionGradeSignals(read, sessionId)]
      .filter(([criterionKey]) => gradedInRail?.has(criterionKey))
      .map(([, signalId]) => signalId)
  );
  const owed = rows.filter(
    (r) => !inRail.has(r.key) && (answeredAt.get(r.key) ?? -1) < readAt
  );
  if (owed.length === 0) {
    return failure ? (
      <SectionCard variant="flat" title="Needs you">
        {failure}
      </SectionCard>
    ) : null;
  }
  const settle = (key: string) =>
    setAnsweredAt((prev) => new Map(prev).set(key, Date.now()));
  const shown = all ? owed : owed.slice(0, ASKS_SHOWN);

  return (
    <SectionCard
      variant="flat"
      title="Needs you"
      hint={`${owed.length} waiting on you`}
    >
      {failure}
      <ul className="flex flex-col gap-3">
        {shown.map((row) => (
          <li key={row.key} className={`${BOX} px-4 pt-4`}>
            {row.detail?.kind === "ask" ? (
              <AskAnswer
                key={`${row.detail.sessionId}:${row.detail.label}`}
                slot={row.detail.slot}
                live={liveAskSlot(rows, row.detail)}
                onSettled={() => settle(row.key)}
                onClose={() => settle(row.key)}
                sessionDoor={false}
              />
            ) : (
              <OwedRow row={row} sessionId={sessionId} />
            )}
          </li>
        ))}
      </ul>
      {!all && owed.length > ASKS_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          Show all {owed.length}
        </button>
      )}
    </SectionCard>
  );
}

/**
 * A criterion's grade, drawn under the criterion in the page's rail: two
 * buttons, Pass and Fail, each the whole answer (founder, 2026-10-30: "just
 * two clicks"). The statement above already says what is graded, so nothing
 * else is drawn: no asker line, no radio list, no Send answer. "Add a note"
 * opens one line that rides with the click, as the grade's rationale.
 *
 * The grade goes through `focusSessions.answerOutput` like any answer (the
 * pod records it as the grade, `gradeCriterionAsOwner`), with the fingerprint
 * of the ask the reader saw, so a question the agent changed is refused as
 * stale. Drawn only for a slot whose ask IS the grade (`criterionGradeSignals`,
 * `isCriterionGradeAsk`); nothing when no grade waits on the person. Its read
 * is Needs you's own (one query key, one request).
 */
export function CriterionGrade({
  sessionId,
  criterionKey,
}: {
  sessionId: string;
  criterionKey: string;
}) {
  const signals = useSessionSignals(sessionId);
  const [answeredAt, setAnsweredAt] = useState<number | null>(null);
  const read = signals.data?.signals ?? [];
  const signalId = criterionGradeSignals(read, sessionId).get(criterionKey);
  const row = signalId
    ? sessionAskRows(read).find((r) => r.key === signalId)
    : undefined;
  if (!row || row.detail?.kind !== "ask") return null;
  // Answered here: gone until a read newer than the answer says otherwise.
  if (answeredAt !== null && answeredAt >= signals.dataUpdatedAt) return null;
  return (
    <CriterionVerdictButtons
      key={`${row.detail.sessionId}:${row.detail.label}`}
      slot={row.detail.slot}
      onSettled={() => setAnsweredAt(Date.now())}
    />
  );
}

/** The grade's two buttons, in the order the ask lists them. */
function CriterionVerdictButtons({
  slot,
  onSettled,
}: {
  slot: AskSlot;
  onSettled: () => void;
}) {
  const utils = trpc.useUtils();
  const [note, setNote] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const answer = trpc.focusSessions.answerOutput.useMutation({
    onSuccess: () => {
      refreshAfterAnswer(utils, slot.sessionId);
      onSettled();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      const refusal = classifyAskRefusal(err.message);
      if (refusal.kind === "failed") {
        setFailure(refusal.message);
        return;
      }
      addToast({
        title:
          refusal.kind === "ask_changed"
            ? ASK_COPY.askChanged
            : ASK_COPY.movedOn,
        color: "default",
      });
      refreshAfterAnswer(utils, slot.sessionId);
    },
  });
  const control = askView(slot).control;
  if (control.mode !== "choose") return null;

  const grade = (key: string) => {
    setFailure(null);
    const built = answerCall(slot, {
      type: "choose",
      key,
      other: "",
      note: note ?? "",
    });
    if (!built.ok) {
      setFailure(built.message);
      return;
    }
    answer.mutate(built.call);
  };

  return (
    <div className="mt-1 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {control.options.map((o) => {
          // A grade ask's option key IS its value (`askOptionKey`): pass / fail.
          const pass = o.key === "pass";
          return (
            <Button
              key={o.key}
              size="sm"
              radius="md"
              variant="flat"
              color={pass ? "success" : "danger"}
              startContent={
                pass ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />
              }
              isDisabled={answer.isPending}
              onPress={() => grade(o.key)}
            >
              {o.label}
            </Button>
          );
        })}
        {note === null && (
          <Button
            size="sm"
            radius="md"
            variant="light"
            isDisabled={answer.isPending}
            onPress={() => setNote("")}
          >
            Add a note
          </Button>
        )}
      </div>
      {note !== null && (
        <Input
          size="sm"
          aria-label="Note with your grade"
          placeholder="Why (optional), sent with Pass or Fail"
          value={note}
          onValueChange={setNote}
          isDisabled={answer.isPending}
          autoFocus
        />
      )}
      {failure && <ErrorNote message={failure} />}
    </div>
  );
}

/**
 * Something owed that is not answered here (a criterion to grade, a run to
 * look at): what it is, what it waits on, and its door. A door back to this
 * very session would lead nowhere new: pod admin runs the pod and cannot act
 * on it (decision 94cd8636), so the row says where the work is done, Relay or
 * the Synap app, beside the door into the app (founder, 2026-11-01, decision
 * 869b2cd6: keep the panel, explain the rows it cannot act on).
 */
function OwedRow({ row, sessionId }: { row: ReviewRow; sessionId: string }) {
  // The ONE request row Review draws (D4): its lines, doors and marks.
  const view = reviewRowView(row);
  const door = row.detail?.kind === "open" ? row.detail.door : null;
  const here = door?.kind === "session" && door.id === sessionId;
  return (
    <div className="flex flex-col gap-1.5 pb-4">
      <RequestRowLines
        family={view.family}
        what={view.what}
        holds={view.holds}
        // Its own session is where the reader already is: no door back to it.
        who={view.who.filter(
          (p) =>
            !(
              p.kind === "door" &&
              p.door?.kind === "session" &&
              p.door.id === sessionId
            )
        )}
      />
      {door &&
        (here ? (
          <div
            data-acted-elsewhere=""
            className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 ${UNDER_TILE}`}
          >
            <span className="text-[12px] text-foreground/70">
              {ACT_ELSEWHERE}
            </span>
            <OpenInAppLink type="session" id={sessionId} />
          </div>
        ) : (
          <div className={UNDER_TILE}>
            <ExitLink
              exit={exitOf({ kind: "open", door })}
              label={resolveActionLabel("open", "imperative")}
            />
          </div>
        ))}
    </div>
  );
}

/**
 * What the section lists: a session's pending proposals, or a review set an
 * agent handed over (`/review?ids=`, at most `REVIEW_SET_MAX_IDS`). The set
 * only narrows the read: `proposals.list` still applies every visibility
 * floor, so an id the reader may not see is simply not listed.
 */
type ProposedScope =
  | { sessionId: string; proposalIds?: undefined }
  | { proposalIds: readonly string[]; sessionId?: undefined };

type FailedItem = { title: string; error: string };

export function ProposedChangesSection({
  drawnAbove,
  ...scope
}: ProposedScope & {
  /**
   * Proposals the page already draws as their own card (a stage gate in
   * "Where it stands", decided there): listed once, never twice.
   */
  drawnAbove?: ReadonlySet<string> | "pending";
}) {
  const set = scope.proposalIds;
  const list = trpc.proposals.list.useQuery(
    set
      ? { proposalIds: [...set], status: "pending", limit: PROPOSALS_LIMIT }
      : {
          sessionId: scope.sessionId,
          status: "pending",
          limit: PROPOSALS_LIMIT,
        },
    { staleTime: 15_000, retry: false }
  );
  const sensitivity = usePodSensitivity();
  const utils = trpc.useUtils();
  const [all, setAll] = useState(false);
  const [failures, setFailures] = useState<FailedItem[]>([]);
  useReauthOnUnauthorized(list.error);
  const t = objectViewsT();
  const title = set ? t("set.heading") : "Proposed changes";

  // Waits for the work read too, so a gate it draws never flashes here first.
  if (list.isLoading || drawnAbove === "pending") return null;
  const failure = list.error ? (
    <ResourceRowError
      message={
        set
          ? t("set.failedRead")
          : "The changes this session proposed couldn’t be read."
      }
      onRetry={() => void list.refetch()}
    />
  ) : null;
  const items = (list.data?.items ?? []).filter((p) => !drawnAbove?.has(p.id));
  // Named in the set but not listed: decided since, or not the reader's to see.
  const gone = set && list.data ? set.length - items.length : 0;
  const goneLine =
    gone > 0 ? (
      <p className="text-[12.5px] text-foreground/65">
        {t("sweep.gone", { n: gone })}
      </p>
    ) : null;
  if (items.length === 0) {
    if (failure)
      return (
        <SectionCard variant="flat" title={title}>
          {failure}
        </SectionCard>
      );
    // A set whose every request was settled: the good outcome, said.
    return set && list.data ? (
      <SectionCard variant="flat" title={title}>
        <ResourceRowEmpty message={t("set.clear")} />
        {goneLine}
      </SectionCard>
    ) : null;
  }
  const more = list.data?.pagination.hasMore ? "+" : "";
  const plan = sweepPlan(items, sensitivity);
  const apart = new Set(plan.apart.map((a) => a.row.id));
  const sweepable = items.filter((p) => !apart.has(p.id));
  const shown = all ? sweepable : sweepable.slice(0, PROPOSALS_SHOWN);
  const headingOf = new Map(
    items.map((p) => [
      p.id,
      proposalHeading(p, p.request?.data ?? p.data).heading,
    ])
  );

  return (
    <SectionCard
      variant="flat"
      title={title}
      hint={`${items.length}${more} waiting for review`}
      actions={
        plan.sweep.length > 0 && (
          <ApproveAllButton
            plan={plan}
            titleOf={(id) => headingOf.get(id) ?? id}
            onDone={(failed) => {
              setFailures(failed);
              void list.refetch();
              void utils.proposals.invalidate();
              void utils.signals.invalidate();
            }}
          />
        )
      }
    >
      {failure}
      {goneLine}
      {failures.length > 0 && (
        <div role="alert" className="flex flex-col gap-1">
          <span className="text-[12.5px] font-medium text-foreground">
            {t("sweep.failed")}
          </span>
          <ul className="flex flex-col gap-0.5">
            {failures.map((f, i) => (
              <li key={i} className="text-[12px] text-status-down">
                {f.title}: {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      {sweepable.length > 0 && (
        <ul className="flex flex-col">
          {shown.map((p) => (
            <ProposedRow key={p.id} proposal={p} />
          ))}
        </ul>
      )}
      {!all && sweepable.length > PROPOSALS_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          Show all {sweepable.length}
          {more}
        </button>
      )}
      {plan.apart.length > 0 && (
        <SectionCard
          variant="flat"
          className="mt-2"
          title={t("sweep.apart")}
          count={plan.apart.length}
          hint={t("sweep.apartHint")}
        >
          <ul className="flex flex-col">
            {plan.apart.map(({ row, reason }) => (
              <ProposedRow
                key={row.id}
                proposal={row}
                note={t(`sweep.hold.${reason}`)}
              />
            ))}
          </ul>
        </SectionCard>
      )}
    </SectionCard>
  );
}

/** One `proposals.list` row, as the router returns it (never a hand mirror). */
type ListedProposal =
  inferRouterOutputs<AppRouter>["proposals"]["list"]["items"][number];

/** One pending proposal: a door to its review, never approved from the row. */
function ProposedRow({
  proposal: p,
  note,
}: {
  proposal: ListedProposal;
  /** Why it is not in Approve all. */
  note?: string;
}) {
  const payload = p.request?.data ?? p.data;
  const { heading } = proposalHeading(p, payload);
  const kind = proposalSubjectKind(p, payload);
  const Icon = kindIcon(kind);
  const href = objectPage("proposal", p.id);
  // `pending` reads both waiting and approved-but-failed-to-apply.
  const failed = p.status !== "pending";
  return (
    <li className="flex items-start gap-3 border-b border-foreground/[0.05] py-2 last:border-b-0">
      <Icon
        aria-hidden
        className="mt-0.5 h-4 w-4 shrink-0 text-foreground/55"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {href ? (
          <Link
            href={href}
            className="break-words rounded-sm text-[13px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {heading}
          </Link>
        ) : (
          <span className="break-words text-[13px] text-foreground/85">
            {heading}
          </span>
        )}
        <span className="text-[12px] text-foreground/65">
          {[
            kindLabel(kind),
            proposalRequester(p),
            formatRelative(p.createdAt, { empty: "" }),
            note,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {failed && (
        <span className="shrink-0 text-[12px] text-warning">
          {resolveStatusLabel(p.status)}
        </span>
      )}
    </li>
  );
}

/**
 * Approve, in one press, what the shared sweep rule takes (`sweepPlan`):
 * structure first, each bound to the revision shown, through the SAME door
 * Review's batch approve uses (`useBatchApproveProposals`), never
 * `approveSession`. A mass decision with no Undo, so the first press only
 * asks "Approve N?"; the second sends it. Each refused item is named; the
 * receipt counts what the pod answered, never the click.
 */
function ApproveAllButton({
  plan,
  titleOf,
  onDone,
}: {
  plan: SweepPlan<SweepRow>;
  titleOf: (id: string) => string;
  onDone: (failures: FailedItem[]) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const batch = useBatchApproveProposals({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      showReceipt(batchFailureReceipt("approve", err));
    },
  });
  const n = plan.sweep.length;

  async function approveAll() {
    const results = await runSweep(plan, (input) => batch.mutateAsync(input));
    const outcome = summarizeBatch(
      plan.sweep.map((r) => ({ title: titleOf(r.id), batchIds: [r.id] })),
      results
    );
    setConfirming(false);
    if (outcome.approved > 0 || outcome.failures.length === 0) {
      showReceipt(
        batchApproveReceipt({
          approved: outcome.approved,
          failed: outcome.failures.length,
        })
      );
    }
    onDone(outcome.failures);
  }

  if (!confirming) {
    return (
      <Button
        size="sm"
        radius="md"
        variant="flat"
        startContent={<Check className="h-4 w-4" />}
        isDisabled={batch.isPending}
        onPress={() => setConfirming(true)}
      >
        Approve all {n}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button
        size="sm"
        radius="md"
        color="primary"
        isLoading={batch.isPending}
        onPress={() => void approveAll()}
      >
        Approve {n} changes
      </Button>
      <Button
        size="sm"
        radius="md"
        variant="light"
        isDisabled={batch.isPending}
        onPress={() => setConfirming(false)}
      >
        Cancel
      </Button>
    </div>
  );
}
