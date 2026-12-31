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
 *     refusal handling; never a second answer path. Anything else owed about
 *     this session is acted on here too (`owed-act.ts`): an AI's question in
 *     its conversation is replied to in place, a check handed to the reader
 *     is graded, the work's own next move is offered; only what belongs to
 *     ANOTHER object opens that object's page.
 *   • A criterion's grade (`CriterionGrade`) — a criterion's grade slot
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

import { useViewerId } from "../../../../lib/viewer-id";
import { useState, type ReactNode } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { Button, Input, Textarea, addToast } from "@heroui/react";
import { Check, X } from "lucide-react";
import { ASK_COPY, classifyAskRefusal } from "@synap-core/types/ask";
import Link from "next/link";
import { BesideFirstLink } from "../../beside/beside-door";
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
  withSlotLabel,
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
import { useReauthOnUnauthorized } from "../use-reauth";
import { useBatchApproveProposals } from "../../presence/use-approve";
import { CannotDecideText, cannotDecide } from "../../request/cannot-decide";
import {
  batchApproveReceipt,
  batchFailureReceipt,
  unmailedIn,
} from "../../receipt/decision-receipt";
import { showReceipt } from "../../receipt/decision-receipt-toast";
import { RequestRowLines } from "../../request/request-row-lines";
import { reviewRowView } from "../../../(admin)/review/_lib/review-row-view";
import { usePodSensitivity } from "../../presence/use-sensitivity";
import { objectViewsT } from "./copy";
import { owedActOf, openRoomQuestion, type OwedAct } from "./owed-act";
import { sessionHandBack } from "../hand-back-model";
import { NotRunningReason, WithWakeReason } from "./session-run";
import { DoorActs } from "../../needs-you/door-acts";
import { sessionRunAnchor } from "../../needs-you/door-route";
import { focusAnchor } from "../fix-anchor";
import type {
  CriterionRow,
  SessionMove,
  SessionMoveKey,
} from "../session-status";
import { TRANSCRIPT_LIMIT } from "../../../open/_views/channel-model";
import { NEEDS_YOU_POLL_MS } from "../../../(admin)/components/attention-live";
import {
  runSweep,
  sweepMarkOf,
  sweepPlan,
  type SweepPlan,
  type SweepRow,
} from "./proposed-sweep";
import { personError } from "../../person-error";

/** The most rows one needs-you read returns (Review's page size). */
const NEEDS_YOU_LIMIT = 100;
/** Questions drawn open before "Show all": each carries its whole answer. */
const ASKS_SHOWN = 3;
/** Pending proposals read for one session. */
const PROPOSALS_LIMIT = 100;
/** Proposals listed before "Show all". */
const PROPOSALS_SHOWN = 5;

/** Lines under a request row start where its text does: past the 28px kind tile and its gap. */
const UNDER_TILE = "pl-10";

const DOOR =
  "rounded-sm type-meta text-foreground/70 underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const BOX =
  "rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10";

type SessionSignals = Parameters<typeof reviewRows>[0];

/** This session's asks, in the server's order — Review's rows, narrowed. */
export function sessionAskRows(signals: SessionSignals): ReviewRow[] {
  return reviewRows(signals, new Map()).filter((r) => r.group === "asks");
}

/**
 * Each criterion the person was asked to grade, graded in place: criterion key → the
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

/**
 * The one needs-you read of a session; Needs you, each grade and the
 * hand-back card share it (one query key, one request).
 */
export function useSessionSignals(
  sessionId: string,
  { enabled = true }: { enabled?: boolean } = {}
) {
  return trpc.signals.list.useQuery(
    { lens: "needs-you", sessionId, limit: NEEDS_YOU_LIMIT },
    // Live through `useAttentionLive` in the console; the poll is the fallback.
    {
      staleTime: 15_000,
      refetchInterval: NEEDS_YOU_POLL_MS,
      retry: false,
      enabled,
    }
  );
}

/**
 * Does a question wait on the person on this session's page (an ask Needs
 * you draws with its answer)? The header's status move then steps back, so
 * the answer is the page's one filled button (`primaryMoveFilled`). The SAME
 * read Needs you draws from (cached, never a second request).
 */
export function useSessionAsksWait(
  sessionId: string,
  enabled: boolean
): boolean {
  const signals = useSessionSignals(sessionId, { enabled });
  return sessionAskRows(signals.data?.signals ?? []).some(
    (r) => r.detail?.kind === "ask"
  );
}

/**
 * The work's own next move, as the page's header offers it (`sessionMoves`):
 * a row about the work itself (a draft to accept, work waiting for its
 * review, work paused too long) offers the same move, through the same
 * `useSessionMoves` door and the same confirm.
 */
export interface NeedsYouNextMove {
  move: SessionMove | null;
  pending: SessionMoveKey | null;
  onPick: (move: SessionMove) => void;
  /** Open the page's Cancel confirm; absent = it cannot be cancelled. */
  onCancel?: () => void;
}

export function NeedsYouSection({
  sessionId,
  gradedInRail,
  channelId = null,
  nextMove,
}: {
  sessionId: string;
  /**
   * The criteria the page's rail grades (`CriterionGrade`): their slots are
   * answered there, so they are not drawn here a second time.
   */
  gradedInRail?: ReadonlySet<string>;
  /** The work's conversation, where an AI's question is replied to. */
  channelId?: string | null;
  nextMove?: NeedsYouNextMove;
}) {
  const t = objectViewsT();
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
      message={t("needs.failed")}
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
  // The hand-back leads the page (`HandBackCard`): its question is answered
  // there, never drawn a second time here.
  const handBackKey = sessionHandBack(rows)?.row.key ?? null;
  const owed = rows.filter(
    (r) =>
      r.key !== handBackKey &&
      !inRail.has(r.key) &&
      (answeredAt.get(r.key) ?? -1) < readAt
  );
  if (owed.length === 0) {
    return failure ? (
      <SectionCard variant="flat" title={t("needs.title")}>
        {failure}
      </SectionCard>
    ) : null;
  }
  const firstAsk = owed.find((r) => r.detail?.kind === "ask")?.key ?? null;
  const settle = (key: string) =>
    setAnsweredAt((prev) => new Map(prev).set(key, Date.now()));
  const shown = all ? owed : owed.slice(0, ASKS_SHOWN);
  const signalOf = new Map(read.map((s) => [s.id, s]));
  const actOf = (key: string): OwedAct => {
    const s = signalOf.get(key);
    return s ? owedActOf(s, sessionId) : { kind: "elsewhere" };
  };

  return (
    <SectionCard
      variant="flat"
      title={t("needs.title")}
      hint={t("needs.waiting", { n: owed.length })}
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
                roomId={channelId}
                // Only the first question's answer is filled (one filled
                // button at rest, review 8a3cf0d7); the rest are flat.
                lead={row.key === firstAsk}
              />
            ) : (
              <OwedRow
                row={row}
                sessionId={sessionId}
                act={actOf(row.key)}
                channelId={channelId}
                nextMove={nextMove}
                onSettled={() => settle(row.key)}
              />
            )}
          </li>
        ))}
      </ul>
      {!all && owed.length > ASKS_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          {t("needs.showAll", { n: owed.length })}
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
 *
 * `spent`: the AI's automatic checks of it are used up and nobody graded it
 * (`PacketEvaluationItem.checksSpent`). Nobody ASKS the owner then (decision
 * 472bad3b: no card), but their grade is what still moves it, a run held at a
 * check gate included, so the owner's own verdict (`CriterionVerdict`) is
 * offered here, on the session's page only.
 *
 * `given`: the grade the owner already gave. It can be wrong, so it keeps a
 * folded "Change grade" (founder, 28 Dec 2026): the pod appends the new grade
 * and the latest one counts (`recordSessionEvaluation`).
 */
export function CriterionGrade({
  sessionId,
  criterionKey,
  held,
  spent = false,
  given,
}: {
  sessionId: string;
  criterionKey: string;
  /** Its AI judge could not run: the owner may grade it with no ask filed. */
  held?: CriterionRow["held"];
  spent?: boolean;
  given?: "pass" | "fail";
}) {
  const signals = useSessionSignals(sessionId);
  useReauthOnUnauthorized(signals.error);
  const [answeredAt, setAnsweredAt] = useState<number | null>(null);
  // The owner's own verdict, once given: said, not silence.
  const [gradedAs, setGradedAs] = useState<"pass" | "fail" | null>(null);
  const read = signals.data?.signals ?? [];
  const signalId = criterionGradeSignals(read, sessionId).get(criterionKey);
  const row = signalId
    ? sessionAskRows(read).find((r) => r.key === signalId)
    : undefined;
  if ((!row || row.detail?.kind !== "ask") && (gradedAs ?? given))
    return (
      <ChangeGradeDoor
        sessionId={sessionId}
        criterionKey={criterionKey}
        said={gradedAs}
        onGraded={setGradedAs}
      />
    );
  // A failed read is not "no ask waits": say it, with the way to try again.
  if (!row && signals.error)
    return (
      <ResourceRowError
        message={objectViewsT()("grade.readFailed")}
        onRetry={() => void signals.refetch()}
      />
    );
  // Only once the read says no ask of it waits: one set of buttons, never two.
  if (!row && held && signals.data)
    return (
      <HeldGradeDoor
        sessionId={sessionId}
        criterionKey={criterionKey}
        stopped={held === "stopped"}
        onGraded={setGradedAs}
      />
    );
  if (!row || row.detail?.kind !== "ask") {
    if (!spent) return null;
    return (
      <CriterionVerdict
        sessionId={sessionId}
        criterionKey={criterionKey}
        spent
        onSettled={(verdict) => {
          setAnsweredAt(Date.now());
          if (verdict) setGradedAs(verdict);
        }}
      />
    );
  }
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

/** What the owner's grade did, said once it is given. */
function GradedLine({ verdict }: { verdict: "pass" | "fail" }) {
  const t = objectViewsT();
  return (
    <p
      role="status"
      data-graded={verdict}
      className="mt-1 type-meta text-foreground/70"
    >
      {t(
        verdict === "pass" ? "act.grade.receipt.pass" : "act.grade.receipt.fail"
      )}
    </p>
  );
}

/**
 * A grade the owner gave, and the way to correct it: folded at rest, it opens
 * the same grade control. `said` is the grade just given here (its receipt);
 * after a reload the row's own verdict says it, so only the door is drawn.
 */
function ChangeGradeDoor({
  sessionId,
  criterionKey,
  said,
  onGraded,
}: {
  sessionId: string;
  criterionKey: string;
  said: "pass" | "fail" | null;
  onGraded: (verdict: "pass" | "fail") => void;
}) {
  const t = objectViewsT();
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <CriterionVerdict
        sessionId={sessionId}
        criterionKey={criterionKey}
        onCancel={() => setOpen(false)}
        onSettled={(verdict) => {
          setOpen(false);
          if (verdict) onGraded(verdict);
        }}
      />
    );
  return (
    <>
      {said && <GradedLine verdict={said} />}
      <Button
        size="sm"
        radius="md"
        variant="light"
        className="self-start max-sm:h-10"
        onPress={() => setOpen(true)}
      >
        {t("act.grade.change")}
      </Button>
    </>
  );
}

/** Folded at rest: several checks can wait at once, and none is owed. */
function HeldGradeDoor({
  sessionId,
  criterionKey,
  stopped,
  onGraded,
}: {
  sessionId: string;
  criterionKey: string;
  stopped: boolean;
  onGraded: (verdict: "pass" | "fail") => void;
}) {
  const t = objectViewsT();
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <Button
        size="sm"
        radius="md"
        variant="flat"
        className="mt-1 self-start max-sm:h-10"
        onPress={() => setOpen(true)}
      >
        {t(stopped ? "act.grade.openStopped" : "act.grade.open")}
      </Button>
    );
  return (
    <CriterionVerdict
      sessionId={sessionId}
      criterionKey={criterionKey}
      again={stopped}
      asked={false}
      onSettled={(verdict) => {
        setOpen(false);
        if (verdict) onGraded(verdict);
      }}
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
  // Fail asks once before it is sent, as on the owner's own verdict.
  const [confirmFail, setConfirmFail] = useState(false);
  const answer = trpc.focusSessions.answerOutput.useMutation({
    onSuccess: () => {
      refreshAfterAnswer(utils, slot.sessionId);
      onSettled();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      const refusal = classifyAskRefusal(withSlotLabel(err.message, slot));
      if (refusal.kind === "failed") {
        setFailure(personError({ message: refusal.message }));
        return;
      }
      addToast({
        title:
          refusal.kind === "ask_changed" ? refusal.message : ASK_COPY.movedOn,
        color: "default",
      });
      refreshAfterAnswer(utils, slot.sessionId);
    },
  });
  const control = askView(slot).control;
  if (control.mode !== "choose") return null;

  const grade = (key: string) => {
    setFailure(null);
    setConfirmFail(false);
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
    <div className="mt-1">
      {confirmFail ? (
        <FailConfirm
          busy={answer.isPending}
          failure={failure}
          onConfirm={() => grade("fail")}
          onCancel={() => setConfirmFail(false)}
        />
      ) : (
        <GradeButtons
          // A grade ask's option key IS its value (`askOptionKey`): pass / fail.
          options={control.options}
          busy={answer.isPending}
          note={note}
          onNote={setNote}
          onGrade={(key) =>
            key === "fail" ? setConfirmFail(true) : grade(key)
          }
          failure={failure}
        />
      )}
    </div>
  );
}

/** Fail asks once before it is sent (it can hold the work): both grade doors. */
function FailConfirm({
  busy,
  failure,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  failure: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = objectViewsT();
  return (
    <div role="group" className="flex flex-col gap-2">
      <span className="text-[length:var(--synap-text-xs)] text-foreground">
        {t("act.grade.failSure")}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          radius="md"
          color="danger"
          className="max-sm:h-10"
          isLoading={busy}
          onPress={onConfirm}
        >
          {t("act.grade.failConfirm")}
        </Button>
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="max-sm:h-10"
          isDisabled={busy}
          onPress={onCancel}
        >
          {t("act.grade.cancel")}
        </Button>
      </div>
      {failure && <ErrorNote message={failure} />}
    </div>
  );
}

/**
 * The ONE look of a Pass / Fail grade: its two buttons, a note on demand,
 * and the failure. The two grade doors stay apart (a grade slot's
 * answer, `answerOutput`; the owner's own verdict, `grade`): only the UI and
 * its words are shared.
 */
function GradeButtons({
  options,
  busy,
  note,
  onNote,
  onGrade,
  failure,
}: {
  options: readonly { key: string; label: string }[];
  busy: boolean;
  note: string | null;
  onNote: (note: string | null) => void;
  onGrade: (key: string) => void;
  failure: string | null;
}) {
  const t = objectViewsT();
  return (
    <div data-grade-buttons="" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {options.map((o) => {
          const pass = o.key === "pass";
          return (
            <Button
              key={o.key}
              size="sm"
              radius="md"
              variant="flat"
              color={pass ? "success" : "danger"}
              className="max-sm:h-10"
              startContent={
                pass ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />
              }
              isDisabled={busy}
              onPress={() => onGrade(o.key)}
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
            className="max-sm:h-10"
            isDisabled={busy}
            onPress={() => onNote("")}
          >
            {t("act.grade.note")}
          </Button>
        )}
      </div>
      {note !== null && (
        <Input
          size="sm"
          aria-label={t("act.grade.noteLabel")}
          placeholder={t("act.grade.notePlaceholder")}
          value={note}
          onValueChange={onNote}
          isDisabled={busy}
          autoFocus
        />
      )}
      {failure && <ErrorNote message={failure} />}
    </div>
  );
}

/**
 * Something owed that `AskAnswer` does not answer: what it is, what it waits
 * on, and the act that settles it HERE (`owedActOf`), through the door the
 * desktop and phone apps use for the same row (founder, 7 Dec 2026: pod
 * admin handles these cards; no row sends the reader to another app). Only a
 * row that belongs to ANOTHER object opens that object's page.
 */
function OwedRow({
  row,
  sessionId,
  act,
  channelId,
  nextMove,
  onSettled,
}: {
  row: ReviewRow;
  sessionId: string;
  act: OwedAct;
  channelId: string | null;
  nextMove?: NeedsYouNextMove;
  onSettled: () => void;
}) {
  // The ONE request row Review draws (D4): its lines, doors and marks.
  const view = reviewRowView(row);
  const door = row.detail?.kind === "open" ? row.detail.door : null;
  // Its action's buttons, unless it is answered in place here, or its door is
  // this very page (then the act below says what to do).
  const rowAct = row.lens.act;
  const opensThisPage =
    (rowAct?.door === "session:open" || rowAct?.door === "session:review") &&
    row.doorContext.target?.id === sessionId;
  const doorAct =
    opensThisPage ||
    act.kind === "reply" ||
    act.kind === "grade" ||
    act.kind === "room"
      ? undefined
      : rowAct;
  return (
    <div className="flex flex-col gap-1.5 pb-4">
      <WithWakeReason
        agent={doorAct && act.kind === "start" ? act.agent : null}
        holds={view.holds}
      >
        {(holds, wakeFix) => (
          <>
            <RequestRowLines
              family={view.family}
              what={view.what}
              holds={holds}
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
            {wakeFix && <div className={UNDER_TILE}>{wakeFix}</div>}
          </>
        )}
      </WithWakeReason>
      <div data-owed-act={act.kind} className={UNDER_TILE}>
        {doorAct ? (
          <DoorActs
            act={doorAct}
            context={row.doorContext}
            here={{
              "session:hand-off": () =>
                focusAnchor(sessionRunAnchor(sessionId)),
              "session:cancel": nextMove?.onCancel ?? null,
            }}
          />
        ) : act.kind === "reply" ? (
          <RoomReply
            sessionId={sessionId}
            channelId={channelId}
            onSettled={onSettled}
          />
        ) : act.kind === "grade" ? (
          <CriterionVerdict
            sessionId={sessionId}
            criterionKey={act.criterionKey}
            onSettled={onSettled}
          />
        ) : act.kind === "terminal" ? (
          <ActLine text={objectViewsT()("act.terminal")} />
        ) : act.kind === "start" ? (
          <NotRunningReason agent={act.agent} />
        ) : act.kind === "room" ? (
          <RoomDoor channelId={channelId} />
        ) : act.kind === "move" ? (
          nextMove?.move ? (
            <NextMoveButton next={nextMove} move={nextMove.move} />
          ) : null
        ) : door ? (
          <ExitLink
            exit={exitOf({ kind: "open", door })}
            label={resolveActionLabel("open", "imperative")}
          />
        ) : null}
      </div>
    </div>
  );
}

function ActLine({ text }: { text: string }) {
  return <p className="type-meta text-foreground/70">{text}</p>;
}

/** The work's next move, the header's own (`sessionMoves`). */
function NextMoveButton({
  next,
  move,
}: {
  next: NeedsYouNextMove;
  move: SessionMove;
}) {
  return (
    <Button
      size="sm"
      radius="md"
      variant="flat"
      isLoading={next.pending === move.key}
      isDisabled={next.pending !== null && next.pending !== move.key}
      onPress={() => next.onPick(move)}
    >
      {move.label}
    </Button>
  );
}

/**
 * An AI's open question in the work's conversation, replied to in place: the
 * owner's reply posted into the room (`chat.sendMessage`, the door the phone
 * and desktop composers post through), which the pod records as the answer
 * to the newest open question (`recordOwnerRoomReply`) and which wakes the
 * AI that asked. The question is read from the room's latest messages (the
 * room panel's own read); one older than that read is still answered by the
 * reply, so the box is offered either way.
 */
function RoomReply({
  sessionId,
  channelId,
  onSettled,
}: {
  sessionId: string;
  channelId: string | null;
  onSettled: () => void;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const [text, setText] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const messages = trpc.chat.getMessages.useQuery(
    { threadId: channelId ?? "", limit: TRANSCRIPT_LIMIT },
    { enabled: !!channelId, retry: false }
  );
  useReauthOnUnauthorized(messages.error);
  const send = trpc.chat.sendMessage.useMutation({
    onSuccess: () => {
      setText("");
      addToast({ title: t("act.reply.sent"), color: "success" });
      void utils.chat.getMessages.invalidate();
      refreshAfterAnswer(utils, sessionId);
      onSettled();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      setFailure(personError(err));
    },
  });
  if (!channelId) return <ActLine text={t("act.reply.noRoom")} />;
  const question = openRoomQuestion(messages.data?.messages ?? []);
  const reply = () => {
    const content = text.trim();
    if (!content) return;
    setFailure(null);
    send.mutate({ channelId, content });
  };
  return (
    <div className="flex flex-col gap-2">
      {messages.error ? (
        <ResourceRowError
          message={t("act.reply.readFailed")}
          onRetry={() => void messages.refetch()}
        />
      ) : question ? (
        <div className="flex flex-col gap-0.5">
          <span className="type-meta text-foreground/65">
            {t("act.reply.asked")}
          </span>
          <p className="whitespace-pre-wrap break-words type-caption text-foreground/85">
            {question.content}
          </p>
        </div>
      ) : messages.isLoading ? null : (
        <ActLine text={t("act.reply.notRead")} />
      )}
      <Textarea
        size="sm"
        minRows={2}
        aria-label={t("act.reply.label")}
        placeholder={t("act.reply.placeholder")}
        value={text}
        onValueChange={setText}
        isDisabled={send.isPending}
      />
      <div>
        <Button
          size="sm"
          radius="md"
          color="primary"
          isLoading={send.isPending}
          isDisabled={text.trim().length === 0}
          onPress={reply}
        >
          {t("act.reply.send")}
        </Button>
      </div>
      {failure && <ErrorNote message={failure} />}
    </div>
  );
}

/**
 * A check handed to the reader whose ask is not the plain Pass / Fail the
 * rail grades, or one whose automatic checks are spent: the owner's verdict
 * through `focusSessions.grade`, the door that records it over every
 * automatic check (and over the owner's own earlier grade) and discharges its
 * grade slot, if it has one. Never the answer door: that would mark the slot
 * done while the verdict never moved.
 */
export function CriterionVerdict({
  sessionId,
  criterionKey,
  again = false,
  asked = true,
  spent = false,
  onCancel,
  onSettled,
}: {
  sessionId: string;
  criterionKey: string;
  /** The pod stopped asking its AI judge: the person may have it asked again. */
  again?: boolean;
  /** False where the control that opened this already said it. */
  asked?: boolean;
  /** The AI's automatic checks are used up: says why the owner grades it. */
  spent?: boolean;
  /** Where the control was opened on demand: a way to close it ungraded. */
  onCancel?: () => void;
  onSettled: (verdict?: "pass" | "fail") => void;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const [note, setNote] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Fail asks once before it is sent: it can hold the work.
  const [confirmFail, setConfirmFail] = useState(false);
  const grade = trpc.focusSessions.grade.useMutation({
    onSuccess: (_res, sent) => {
      refreshAfterAnswer(utils, sessionId);
      showReceipt({
        title: t(
          sent.verdict === "pass"
            ? "act.grade.receipt.pass"
            : "act.grade.receipt.fail"
        ),
        tone: "success",
        undo: false,
      });
      onSettled(sent.verdict);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      setFailure(personError(err));
    },
  });
  const regrade = trpc.focusSessions.evaluate.useMutation({
    onSuccess: () => refreshAfterAnswer(utils, sessionId),
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      setFailure(personError(err));
    },
  });
  const send = (verdict: "pass" | "fail") => {
    setFailure(null);
    setConfirmFail(false);
    const rationale = note?.trim();
    grade.mutate({
      sessionId,
      criterionKey,
      verdict,
      ...(rationale ? { rationale } : {}),
    });
  };
  return (
    <div className="flex flex-col gap-2">
      {spent ? (
        <span className="text-[length:var(--synap-text-xs)] text-foreground/65">
          {t("act.grade.spent")}
        </span>
      ) : (
        asked && (
          <span className="text-[length:var(--synap-text-xs)] text-foreground/65">
            {t("act.grade.ask")}
          </span>
        )
      )}
      {confirmFail ? (
        <FailConfirm
          busy={grade.isPending}
          failure={failure}
          onConfirm={() => send("fail")}
          onCancel={() => setConfirmFail(false)}
        />
      ) : (
        <GradeButtons
          options={[
            { key: "pass", label: t("act.grade.pass") },
            { key: "fail", label: t("act.grade.fail") },
          ]}
          busy={grade.isPending || regrade.isPending}
          note={note}
          onNote={setNote}
          onGrade={(key) =>
            key === "pass" ? send("pass") : setConfirmFail(true)
          }
          failure={failure}
        />
      )}
      {onCancel && !confirmFail && (
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="self-start max-sm:h-10"
          isDisabled={grade.isPending}
          onPress={onCancel}
        >
          {t("act.grade.cancel")}
        </Button>
      )}
      {again && (
        <Button
          size="sm"
          radius="md"
          variant="flat"
          className="self-start max-sm:h-10"
          isLoading={regrade.isPending}
          onPress={() => {
            setFailure(null);
            regrade.mutate({ sessionId });
          }}
        >
          {t("act.grade.again")}
        </Button>
      )}
    </div>
  );
}

/**
 * A capture that needs an answer to finish filing: what it is, and its
 * conversation, beside the page first, else its own page in pod admin. Its
 * structured answer (`capture.answerFollowUp`) is not drawn here yet.
 */
export function RoomDoor({ channelId }: { channelId: string | null }) {
  const t = objectViewsT();
  const href = channelId ? objectPage("channel", channelId) : null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <ActLine text={t("act.room")} />
      {href && channelId && (
        <BesideFirstLink
          kind="channel"
          id={channelId}
          href={href}
          className={DOOR}
        >
          {t("act.room.open")}
        </BesideFirstLink>
      )}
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
  const [allApart, setAllApart] = useState(false);
  const [failures, setFailures] = useState<FailedItem[]>([]);
  useReauthOnUnauthorized(list.error);
  const t = objectViewsT();
  /* Every change asked during this work, never "Proposed changes": the
     header's chip counts the changes to the work itself, a different
     population (review 0d30741a: "1 proposed change" beside "10 waiting"). */
  const title = set ? t("set.heading") : t("proposed.heading");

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
      <p className="type-meta text-foreground/65">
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
  const apartShown = allApart
    ? plan.apart
    : plan.apart.slice(0, PROPOSALS_SHOWN);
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
      hint={t("proposed.waiting", { n: `${items.length}${more}` })}
      actions={
        plan.sweep.length > 0 && (
          <ApproveAllButton
            plan={plan}
            needsInput={
              plan.apart.filter(
                (a) => a.reason === "needs_input" || a.reason === "unnamed"
              ).length
            }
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
          <span className="type-meta font-medium text-foreground">
            {t("sweep.failed")}
          </span>
          <ul className="flex flex-col gap-0.5">
            {failures.map((f, i) => (
              <li key={i} className="type-meta text-status-down">
                {f.title}: {personError({ message: f.error })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {sweepable.length > 0 && (
        <ul className="flex flex-col">
          {shown.map((p) => {
            // Taken by Approve all; the mark is for the reader only.
            const mark = sweepMarkOf(p);
            return (
              <ProposedRow
                key={p.id}
                proposal={p}
                note={mark ? t(`sweep.hold.${mark}`) : undefined}
              />
            );
          })}
        </ul>
      )}
      {!all && sweepable.length > PROPOSALS_SHOWN && (
        <button type="button" onClick={() => setAll(true)} className={DOOR}>
          Show all {sweepable.length}
          {more}
        </button>
      )}
      {/* The rest, under a sub-heading of the same card (one surface per
        level), capped like the list above. "Not part of Approve all" only
        when there is an Approve all to be left out of. */}
      {plan.apart.length > 0 && (
        <div data-sweep-apart="" className="mt-2 flex flex-col gap-1">
          <h3 className="text-[length:var(--synap-text-sm)] font-medium text-foreground">
            {t("sweep.apart")}{" "}
            <span className="font-normal text-foreground/60">
              {plan.apart.length}
            </span>
          </h3>
          {plan.sweep.length > 0 && (
            <p className="text-[length:var(--synap-text-xs)] text-foreground/65">
              {t("sweep.apartHint")}
            </p>
          )}
          <ul className="flex flex-col">
            {apartShown.map(({ row, reason }) => (
              <ProposedRow
                key={row.id}
                proposal={row}
                note={
                  reason === "undecidable" && cannotDecide(row) ? (
                    <CannotDecideText request={row} />
                  ) : (
                    t(`sweep.hold.${reason}`)
                  )
                }
              />
            ))}
          </ul>
          {!allApart && plan.apart.length > PROPOSALS_SHOWN && (
            <button
              type="button"
              onClick={() => setAllApart(true)}
              className={`self-start ${DOOR}`}
            >
              {t("proposed.showAll", { n: plan.apart.length })}
            </button>
          )}
        </div>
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
  note?: ReactNode;
}) {
  const viewerUserId = useViewerId();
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
            className="break-words rounded-sm type-caption text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {heading}
          </Link>
        ) : (
          <span className="break-words type-caption text-foreground/85">
            {heading}
          </span>
        )}
        <span className="type-meta text-foreground/65">
          {[
            kindLabel(kind),
            proposalRequester(p, { viewerUserId }),
            formatRelative(p.createdAt, { empty: "" }),
          ]
            .filter(Boolean)
            .join(" · ")}
          {note && <span data-row-note=""> · {note}</span>}
        </span>
      </div>
      {failed && (
        <span className="shrink-0 type-meta text-warning">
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
  needsInput,
  titleOf,
  onDone,
}: {
  plan: SweepPlan<SweepRow>;
  /** Left out because each needs the person's input: said in the receipt. */
  needsInput: number;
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
          notNeeded: outcome.notNeeded,
          needsInput,
          unmailed: unmailedIn(results),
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
