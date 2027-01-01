"use client";

/**
 * THE DECISION BAR's verbs: the ONE component that approves or rejects a
 * request, on the request page (`ProposalReviewBody`) and on the object it
 * changes (`/open/document`, `/open/entity`, `/open/session`, through the
 * same body: wave 7 slice 4, design fe9803a4 §3.2, founder F5 "decide
 * there, same bar, same door"). Moved out of `ProposalReviewCard.tsx`, where
 * it was `DecisionButtons`; a tripwire (`__tripwires__/one-decision-bar`)
 * keeps it the only place that draws these verbs.
 *
 * One step at a time: the verbs, the named confirm of an irreversible
 * Approve, the Reject sheet, or what should change.
 */

import { useContext, useEffect, useRef, useState } from "react";
import { Button, ButtonGroup, Checkbox } from "@heroui/react";
import { Check, TriangleAlert } from "lucide-react";
import {
  identityResolutionByRefFor,
  pageOnlyReasonActs,
  proposalPageOnlyReason,
  type DuplicateItemChoice,
  type ProposalDuplicateReview,
} from "@synap-core/types/proposals";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { reviewToolRun } from "@synap-core/types/proposals/capability-run";
import { verbDisplayName } from "../../../lib/governance-rules/tool-approvals-model";
import { useT } from "../../../lib/i18n/locale-provider";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import type { ApprovalRunTwin } from "../approval-progress/approval-progress-model";
import {
  AlwaysApproveMenu,
  RejectNeverMenu,
} from "../../proposal/[id]/AlwaysApproveMenu";
import {
  alwaysRefused,
  type StatusMoveView,
} from "@synap-core/types/proposals/readings";
import {
  ApproveConfirm,
  approvePressAct,
} from "../../proposal/[id]/ApproveConfirm";
import { alwaysApproveT, proposalPageT } from "../../proposal/[id]/copy";
import { TwinStopVerbs, TwinVerbs } from "../../proposal/[id]/DuplicateChoice";
import type { SetupBlock } from "../../proposal/[id]/proposal-setup-model";
import type { ReviewMark } from "../../proposal/[id]/proposal-review-model";
import type { ProposalReviewData } from "../../proposal/[id]/ProposalReviewCard";
import {
  renderedRevision,
  useProposalDecision,
  type ApproveChoice,
} from "../../proposal/[id]/use-proposal-decision";
import type { DocumentHunkReview } from "../../proposal/[id]/DocumentUpdateChanges";
import { revisedDocumentData } from "../../proposal/[id]/document-hunks-model";
import { REQUEST_CATALOGS } from "./copy";
import { DisclosedMark } from "./disclosed-mark";
import { SlowAnswer } from "./slow-answer";
import { OffersAskChange } from "./offers-ask-change";
import { AskChangeSheet, RefuseSheet, RefuseTrigger } from "./refuse-sheet";
import { isReleaseAsk } from "../object/time/release-ask";

/** Where the bar stands: its verbs, Approve's named confirm, or a sheet. */
export type DecisionStep = "verbs" | "confirming" | "rejecting" | "changing";

/**
 * What the decision bar offers: the verbs a twin needs, a move of several
 * steps ("Approve to Verified" or "Stop at Fixed"), or a plain Approve.
 */
export type DecisionMode =
  | { kind: "plain" }
  | {
      kind: "path";
      choice: NonNullable<StatusMoveView["pathChoice"]>;
    }
  | { kind: "twin-verbs"; review: ProposalDuplicateReview }
  | {
      kind: "graph-choices";
      review: ProposalDuplicateReview;
      choices: Readonly<Record<string, DuplicateItemChoice | undefined>>;
    };

/**
 * The verbs, nothing else. While the pod found a record twin
 * (`needsIdentityChoice`) there is no plain Approve and no "Approve &
 * always…": each would approve without the reviewer choosing, and the pod
 * then keeps both. A single create's twin verbs ARE the approve; a graph's
 * Approve sends one choice per item and waits while one still needs a pick.
 */
export function DecisionBar({
  proposal: p,
  mode,
  undo,
  onDecided,
  resume = false,
  stopTwins = null,
  setupBlock = null,
  toolEdits = null,
  quietReceipt = false,
  hunks = null,
  verbs = null,
  rejectOnly = false,
}: {
  proposal: ProposalReviewData;
  /**
   * The page cannot draw the change: Reject alone, never an Approve (nor an
   * "always") over what nobody can read.
   */
  rejectOnly?: boolean;
  /**
   * The request names its own two verbs (a document release asks "Release"
   * / "Not now"): the same approve and the same Refuse, worded for it.
   */
  verbs?: {
    approve: string;
    /** Absent: Reject keeps its own word (an import words only Approve). */
    reject?: string;
    /** Why the reader cannot approve (the verb waits, Refuse stays). */
    blocked?: string | null;
  } | null;
  /**
   * A document edit decided change by change on the document
   * (`useDocumentHunks`): Approve says "Approve all", Reject "Reject all",
   * and the changes the reader approved are approved alone ("Approve this
   * change" / "Approve N selected": `decision.approveRevised`, the request
   * cut down to them, then approved), with the live counts. While a change
   * is undecided only the whole request can be decided: an undecided change
   * is never dropped.
   */
  hunks?: DocumentHunkReview | null;
  /**
   * The host draws the decision itself where the bar was (an object's own
   * page: "Approved by you · Undo"): a decision that simply applied shows no
   * toast. Anything else the line cannot say (applied in part, applying in
   * the background, a failure) still has its receipt.
   */
  quietReceipt?: boolean;
  /**
   * The text changes made on a tool run's card, not yet sent: Approve then
   * says "Approve with your changes" and sends them with the approval, in one
   * press (`decision.approveWithChanges`).
   */
  toolEdits?: Readonly<Record<string, string>> | null;
  /**
   * What must be handed over before it can apply (founder default B5): the
   * label of the first required setup row still empty. Approve waits, with
   * "Fill in X first" in its place; Reject stays.
   */
  setupBlock?: SetupBlock;
  mode: DecisionMode;
  undo: ReviewMark | null;
  onDecided: () => void;
  /** A background attempt stopped part-way: approving again finishes it. */
  resume?: boolean;
  /**
   * It stopped on records that already exist: approving again as-is would
   * stop on them again, so the verbs answer for every such record.
   */
  stopTwins?: readonly ApprovalRunTwin[] | null;
}) {
  // One step at a time: the verbs; an irreversible Approve, pressed once,
  // becomes its named confirm; Reject opens its sheet.
  const [step, setStep] = useState<DecisionStep>("verbs");
  const [pickedId, setPickedId] = useState<string | null>(null);
  // A move of several steps: the step "Stop at" chose, carried through the
  // named confirm of an irreversible approve.
  const [stopAt, setStopAt] = useState<string | null>(null);
  // The person's "allow without review" tick on an AI-made verb's request.
  const [allowVerb, setAllowVerb] = useState(false);
  // A rule menu decides through its own calls (approve or reject, then a
  // rule): the bar holds every verb while either it or a menu is deciding.
  const [ruleRunning, setRuleRunning] = useState(false);
  // Approve's named confirm was opened by "Approve N selected".
  const [confirmPart, setConfirmPart] = useState(false);
  // Which approve is in flight: the whole request or the changes picked.
  const [partPressed, setPartPressed] = useState(false);
  // A step closed without deciding (the Reject sheet, Approve's named
  // confirm): the verb that opened it takes the focus back, so the keyboard
  // is where it was (never the page).
  const [returnTo, setReturnTo] = useState<
    "approve" | "reject" | "change" | null
  >(null);
  const approveRef = useRef<HTMLButtonElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const offersChange = useContext(OffersAskChange);
  useEffect(() => {
    if (step !== "verbs") return;
    if (returnTo === "approve") approveRef.current?.focus();
    if (returnTo === "change") changeRef.current?.focus();
  }, [step, returnTo]);
  const decision = useProposalDecision(p.id, onDecided, {
    onRejected: () => setStep("verbs"),
    expectedRevision: renderedRevision(p),
    revertable: p.revertable,
    quietApplied: quietReceipt,
  });
  const busy = decision.busy || ruleRunning;
  const slowAnswer = (
    <SlowAnswer proposalId={p.id} sending={decision.sending} />
  );
  const t = proposalPageT();
  const rt = useT(REQUEST_CATALOGS);
  // A rule is a pod admin's to set (`assertCanManageRule`): anyone else would
  // decide, then be refused the rule they chose, so the menus are not offered.
  const mayRule = useConsoleRole() === "admin";

  // ONE Refuse for every request (M2 / S8): the same trigger beside the
  // primary verb, the same sheet.
  if (step === "rejecting") {
    return (
      <RefuseSheet
        kind="proposal"
        busy={busy}
        pending={decision.rejecting}
        onRefuse={(why) => decision.reject(why ?? "")}
        onCancel={() => {
          setReturnTo("reject");
          setStep("verbs");
        }}
      />
    );
  }

  if (step === "changing") {
    return (
      <AskChangeSheet
        busy={busy}
        pending={decision.rejecting}
        onSend={decision.reject}
        onCancel={() => {
          setReturnTo("change");
          setStep("verbs");
        }}
      />
    );
  }

  // Each change decided on its own: only for a plain approve of the request
  // as asked (no edits of its own, not a resumed run).
  const perChange =
    hunks !== null &&
    mode.kind === "plain" &&
    !resume &&
    (toolEdits === null || Object.keys(toolEdits).length === 0)
      ? hunks
      : null;
  const plan = perChange?.plan ?? null;
  const partial =
    perChange && plan?.kind === "partial"
      ? revisedDocumentData(p.data, plan.ops, perChange.counts.total)
      : null;
  const rejectButton = (
    <RefuseTrigger
      kind="proposal"
      label={perChange ? t("hunks.rejectAll") : (verbs?.reject ?? undefined)}
      isDisabled={busy}
      autoFocus={returnTo === "reject"}
      onPress={() => setStep("rejecting")}
    />
  );
  if (rejectOnly) {
    return (
      <div data-decision-reject-only="" className="flex">
        {rejectButton}
      </div>
    );
  }
  /* The twin verbs approve in one press each, with no confirm step: there
     "Can't be undone" stays a mark beside Reject. The plain Approve says it
     on its first press instead (`ApproveConfirm`). */
  const undoChip = undo && <DisclosedMark mark={undo} icon={TriangleAlert} />;

  if (stopTwins && stopTwins.length > 0 && mode.kind !== "twin-verbs") {
    const choice: ApproveChoice =
      mode.kind === "graph-choices"
        ? {
            identityResolutionByRef: identityResolutionByRefFor(
              mode.review.items,
              mode.choices
            ).byRef,
          }
        : {};
    return (
      <div className="flex flex-col gap-2.5">
        <TwinStopVerbs
          twins={stopTwins}
          onAnswer={(identityResolutionForTwins) =>
            decision.approve({ ...choice, identityResolutionForTwins })
          }
          busy={busy}
        />
        <div className="flex flex-wrap items-center gap-2">
          {rejectButton}
          {undoChip}
        </div>
        {slowAnswer}
      </div>
    );
  }

  if (mode.kind === "twin-verbs") {
    return (
      <div className="flex flex-col gap-2.5">
        <TwinVerbs
          twins={mode.review.resolvable}
          pickedId={pickedId}
          onPick={setPickedId}
          onResolve={(identityResolution) =>
            decision.approve({ identityResolution })
          }
          busy={busy}
        />
        <div className="flex flex-wrap items-center gap-2">
          {rejectButton}
          {undoChip}
        </div>
        {slowAnswer}
      </div>
    );
  }

  // "Allow without review" (founder, 21 Nov 2026): offered by the pod
  // (`allowWithoutReview` on `proposals.get`, the ONE derivation the approve
  // door enforces) on an AI-made verb's own request, to a pod admin (the
  // mode is pod-wide). Never a menu of its own: a tick on this approval.
  const verbOffer =
    mayRule && mode.kind === "plain" ? (p.allowWithoutReview ?? null) : null;
  let choice: ApproveChoice =
    verbOffer && allowVerb ? { allowWithoutReview: true } : {};
  // A move of several steps decides like a plain one: one more verb per stop.
  const plainish = mode.kind === "plain" || mode.kind === "path";
  if (mode.kind === "path" && stopAt) choice = { stopAt };
  let waiting = false;
  if (mode.kind === "graph-choices") {
    const { byRef, missing } = identityResolutionByRefFor(
      mode.review.items,
      mode.choices
    );
    choice = { identityResolutionByRef: byRef };
    waiting = missing.length > 0;
  }

  // A tool run's text edited before approving goes on its revision chain
  // (`decision.approveWithChanges`, main): the verb says so.
  const withEdits =
    toolEdits !== null && Object.keys(toolEdits).length > 0 && !resume;
  const verb = withEdits
    ? t("toolRun.approveWithChanges")
    : perChange
      ? t("hunks.approveAll")
      : mode.kind === "path" && !resume
        ? stopAt
          ? (mode.choice.stops.find((s) => s.key === stopAt)?.label ??
            mode.choice.approve.label)
          : mode.choice.approve.label
        : !resume && verbs
          ? verbs.approve
          : resolveActionLabel(resume ? "resume" : "approve");
  const approve = () => {
    setPartPressed(false);
    if (withEdits) decision.approveWithChanges({ ...toolEdits }, choice);
    else decision.approve(choice);
  };
  // "Approve this change" / "Approve N selected": the accepted changes alone.
  const partVerb = perChange
    ? t("hunks.approveSelected", { n: perChange.counts.accepted })
    : null;
  const approvePart = () => {
    if (!partial) return;
    setPartPressed(true);
    decision.approveRevised(partial, choice);
  };
  if (step === "confirming" && undo) {
    return (
      <div className="flex flex-col gap-1.5">
        <ApproveConfirm
          verb={confirmPart && partVerb ? partVerb : verb}
          undo={undo}
          loading={decision.approving}
          disabled={
            busy ||
            waiting ||
            setupBlock !== null ||
            (confirmPart && partial === null)
          }
          onConfirm={confirmPart ? approvePart : approve}
          onCancel={() => {
            setStopAt(null);
            setConfirmPart(false);
            setReturnTo("approve");
            setStep("verbs");
          }}
        />
        {slowAnswer}
      </div>
    );
  }
  // Offered once the reader approved some changes and not all of them.
  const partButton =
    perChange &&
    partVerb &&
    perChange.counts.accepted > 0 &&
    perChange.counts.accepted < perChange.counts.total ? (
      <Button
        data-verb="approve-selected"
        variant="bordered"
        className="min-h-11 px-3 sm:px-4"
        startContent={<Check size={16} className="rq-lead hidden sm:block" />}
        isLoading={decision.approving && partPressed}
        isDisabled={busy || partial === null || setupBlock !== null}
        aria-describedby={partial ? undefined : "review-hunks-hint"}
        onPress={() => {
          if (approvePressAct(undo) === "confirm") {
            setConfirmPart(true);
            setStep("confirming");
          } else approvePart();
        }}
      >
        {partVerb}
      </Button>
    ) : null;
  // Every change left out: the reader's decisions say Reject all, while
  // Approve all still stands first in the row; said before a press, never a
  // surprise (as a board says it when every shape is left out).
  const partHint = !perChange
    ? null
    : plan?.kind === "unexpressible"
      ? t("hunks.unexpressible")
      : plan?.kind === "reject"
        ? t("hunks.allLeftOut")
        : plan?.kind === "undecided" && perChange.counts.accepted > 0
          ? t("hunks.decideRest", { n: perChange.counts.undecided })
          : null;
  // "Stop at <step>": approve only up to it (the named confirm first when
  // approving cannot be undone).
  const stopVerbs =
    mode.kind === "path" && !resume
      ? mode.choice.stops.map((stop) => (
          <Button
            key={stop.key}
            data-verb={`stop-at:${stop.key}`}
            data-stop-at={stop.key}
            variant="bordered"
            className="min-h-11 px-3 sm:px-4"
            isDisabled={busy || setupBlock !== null}
            onPress={() => {
              if (approvePressAct(undo) === "confirm") {
                setStopAt(stop.key);
                setStep("confirming");
              } else {
                decision.approve({ stopAt: stop.key });
              }
            }}
          >
            {stop.label}
          </Button>
        ))
      : null;
  /* Never widen autonomy beside the approval of something that acts on its
     own: that moment is for reading it, not for "always". */
  // A floor routed it: no rule can skip it, so "Always approve" is not
  // offered; its sentence says why (design c38564eb §3).
  const refused = mayRule && plainish ? alwaysRefused(p) : null;
  // A release is a person's call each time (`isReleaseAsk`): never "always".
  const mayAlways =
    mayRule &&
    plainish &&
    !refused &&
    !isReleaseAsk(p) &&
    !pageOnlyReasonActs(proposalPageOnlyReason(p));
  // "Never" narrows, so it stays beside a change that acts on its own.
  const mayNever = mayRule && plainish;
  // A tool run's policy menus are the advanced part: behind Details, never
  // in the row (main, the tool-run card).
  const menusInDetails = reviewToolRun(p.review) !== null;

  /* ONE row at every width. In a narrow bar (a phone, founder 17 Nov 2026)
     Approve and Reject are split buttons, each chevron opening its rule
     menu, and the verbs drop their glyph or the two groups wrap at 390 px.
     In a wide bar (desktop, founder 18 Nov 2026: "keep the full row with
     approve always & reject always") the four are labelled buttons. Both
     forms are rendered; the BAR's width picks one (`.rq-verbs` in
     globals.css: a container query, so the docked panel follows its own
     width, not the window's). Without a menu the verb is a plain button. */
  const ruleProps = {
    proposal: p,
    agentName: p.agentActorName ?? null,
    disabled: busy,
    onRunningChange: setRuleRunning,
    onDone: onDecided,
  };
  const rowAlways = mayAlways && !menusInDetails;
  const rowNever = mayNever && !menusInDetails;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="rq-verbs">
        <div
          data-decision-verbs=""
          className="flex flex-wrap items-center gap-2"
        >
          <ButtonGroup>
            <Button
              ref={approveRef}
              color="success"
              className="min-h-11 px-3 sm:px-4"
              startContent={
                <Check size={16} className="rq-lead hidden sm:block" />
              }
              isLoading={decision.approving && !partPressed}
              isDisabled={
                busy || waiting || setupBlock !== null || !!verbs?.blocked
              }
              aria-describedby={
                setupBlock
                  ? "review-setup-block"
                  : verbs?.blocked
                    ? "review-verbs-blocked"
                    : undefined
              }
              onPress={() =>
                approvePressAct(undo) === "confirm"
                  ? setStep("confirming")
                  : approve()
              }
            >
              {verb}
            </Button>
            {rowAlways ? (
              <AlwaysApproveMenu {...ruleProps} className="rq-split-only" />
            ) : null}
          </ButtonGroup>
          {partButton}
          {stopVerbs}
          {offersChange && (
            <Button
              ref={changeRef}
              data-verb="ask-change"
              variant="bordered"
              className="min-h-11 px-3 sm:px-4"
              isDisabled={busy}
              onPress={() => setStep("changing")}
            >
              {rt("change.ask")}
            </Button>
          )}
          <ButtonGroup>
            {rejectButton}
            {rowNever ? (
              <RejectNeverMenu {...ruleProps} className="rq-split-only" />
            ) : null}
          </ButtonGroup>
          {rowAlways ? (
            <AlwaysApproveMenu
              {...ruleProps}
              trigger="labelled"
              className="rq-full-only"
            />
          ) : null}
          {rowNever ? (
            <RejectNeverMenu
              {...ruleProps}
              trigger="labelled"
              className="rq-full-only"
            />
          ) : null}
        </div>
      </div>
      {slowAnswer}
      {menusInDetails && (mayAlways || mayNever) ? (
        <details data-tool-run-policy="" className="type-meta">
          <summary className="min-h-11 cursor-pointer select-none py-2.5 font-medium text-foreground/70">
            {t("toolRun.details")}
          </summary>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {mayAlways ? (
              <AlwaysApproveMenu {...ruleProps} trigger="labelled" />
            ) : null}
            {mayNever ? (
              <RejectNeverMenu {...ruleProps} trigger="labelled" />
            ) : null}
          </div>
        </details>
      ) : null}
      {verbOffer ? (
        <Checkbox
          data-allow-without-review=""
          size="sm"
          isSelected={allowVerb}
          onValueChange={setAllowVerb}
          isDisabled={busy}
          aria-describedby="review-allow-without-review"
        >
          <span className="flex flex-col gap-0.5">
            <span className="type-caption">
              {t("decide.allowWithoutReview", {
                action: verbDisplayName({ verbId: verbOffer.verb }),
              })}
            </span>
            <span
              id="review-allow-without-review"
              className="type-meta text-foreground/70"
            >
              {t("decide.allowWithoutReviewHint")}
            </span>
          </span>
        </Checkbox>
      ) : null}
      {refused?.sentence ? (
        <span
          data-always-refused={refused.code}
          className="type-meta text-foreground/70"
        >
          {alwaysApproveT()("sheet.refused", { sentence: refused.sentence })}
        </span>
      ) : null}
      {verbs?.blocked && (
        <span
          id="review-verbs-blocked"
          data-verbs-blocked=""
          className="type-meta text-foreground/80"
        >
          {verbs.blocked}
        </span>
      )}
      {waiting && (
        <span className="type-meta text-foreground/70">
          {t("decide.pickFirst")}
        </span>
      )}
      {perChange && (
        <span
          role="status"
          data-hunk-counts=""
          className="type-meta tabular-nums text-foreground/70"
        >
          {t("hunks.counts", {
            accepted: perChange.counts.accepted,
            rejected: perChange.counts.rejected,
            undecided: perChange.counts.undecided,
          })}
        </span>
      )}
      {partHint && (
        <span
          id="review-hunks-hint"
          data-hunk-hint=""
          className="type-meta text-foreground/70"
        >
          {partHint}
        </span>
      )}
      {setupBlock && (
        <span
          id="review-setup-block"
          data-setup-block={setupBlock.kind}
          className="type-meta text-foreground/80"
        >
          {setupBlock.kind === "fill"
            ? rt("setup.fillFirst", { name: setupBlock.name })
            : setupBlock.kind === "connect"
              ? // The hand-over above says how; the bar says only what waits.
                rt("setup.connectFirst")
              : rt("setup.cannotTell")}
        </span>
      )}
    </div>
  );
}
