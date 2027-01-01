"use client";

/**
 * "Always approve…" and "Always reject…": the triggers beside Approve and
 * Reject, each opening the "Always" SHEET (design c38564eb, founder-validated
 * 3 Dec 2026, B1/B5/B6) in place of the floating menu that named neither the
 * change nor the AI and saved space-scoped rules that read "your AIs".
 *
 * What the sheet offers is the ONE derivation (`deriveAlwaysRuleOptions`,
 * `@synap-core/types/trust-ladder`, through the shared sheet model in
 * `@synap-core/types/proposals/readings`, `always-sheet.ts`):
 *   - two levels, the AI first and preselected ("Always let Claude Code update
 *     changes"), then every AI ("Always let your AIs update changes"), both
 *     pod-wide, no space row; a "never" writes the same target, so it refuses
 *     updates of changes, never every kind;
 *   - what still asks (sending, publishing, deleting);
 *   - for an approve, "Also approve the N waiting like this one", OFF by
 *     default, N from the pod's dry run (`governanceRules.alwaysFor`); ticked,
 *     each is approved through the normal approve door with its own receipt.
 * A tool run keeps its own pair: the tool's run mode ("Always let your AIs
 * use …", `setActionMode`) and this AI's never. A request a floor routed
 * offers no "Always approve" at all (`ProposalReviewCard` draws the floor's
 * sentence instead); its "Always reject" stays (a deny is above the floors).
 *
 * Every word of the decision speaks through the receipt door
 * (`decision-receipt.ts`); the saved rule's receipt names it and opens it in
 * Approvals, and Settings › How I review lists it (both levels) to take it back.
 * Pod admin runs the pod: both triggers are offered to a pod admin only
 * (`ProposalReviewCard`), and the rule door refuses anyone else.
 *
 * Two trigger forms (founder, 18 Nov 2026): `chevron`, the segment of its
 * verb's split button in a narrow bar, named by `aria-label`; `labelled`,
 * the button with its words in a wide bar. The bar renders both and its
 * width picks one (`.rq-verbs` in globals.css). The sheet's queries and
 * doors live in its content, mounted only while it is open.
 */

import { useState } from "react";
import {
  Button,
  Checkbox,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  Radio,
  RadioGroup,
} from "@heroui/react";
import Link from "next/link";
import { Ban, ChevronDown, Repeat } from "lucide-react";
import { resolveCapabilityTarget } from "@synap-core/types";
import type {
  AlwaysRuleLevel,
  AlwaysRuleOption,
  AlwaysRuleOptions,
} from "@synap-core/types/trust-ladder";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { showApprovalProgressToast } from "../../_lib/approval-progress/approval-progress-toast";
import {
  useApproveProposal,
  useBatchApproveProposals,
} from "../../_lib/presence/use-approve";
import {
  useCreateGovernanceRule,
  useSetActionMode,
  type CreateGovernanceRuleInput,
} from "../../_lib/presence/use-sensitive-actions";
import {
  batchApproveReceipt,
  decisionFailure,
  decisionReceipt,
  readApproveAnswer,
  unmailedIn,
  readRejectAnswer,
  typedDetail,
  type DecisionError,
  type DecisionOutcome,
  type Receipt,
} from "../../_lib/receipt/decision-receipt";
import { showReceipt } from "../../_lib/receipt/decision-receipt-toast";
import { alwaysApproveT } from "./copy";
import {
  alwaysOffered,
  alwaysOptionsOf,
  saveAlways,
  filingFor,
  waitingFor,
  type AlwaysRuleRequest,
} from "@synap-core/types/proposals/readings";
import type { FilingCount } from "@synap-core/types/proposals";
import { FilingCountLines } from "../../_lib/object/views/filing-count";
import { approveInput, renderedRevision } from "./use-proposal-decision";
import { ResourceRowError } from "../../(admin)/components/resource-row";

/**
 * The request as pod admin renders it: the shared sheet's fields
 * (`AlwaysRuleRequest`), plus what approving it from the sheet sends.
 */
export interface ProposalForRule extends AlwaysRuleRequest {
  targetId?: string | null;
  workspaceId?: string | null;
  revisionHistory?: unknown;
}
// The model, for the page's tests (one import for the sheet and its order).
export {
  alwaysOffered,
  alwaysOptionsOf,
  alwaysRefused,
  saveAlways,
  waitingFor,
} from "@synap-core/types/proposals/readings";

/** Which trigger opens the sheet: the split button's chevron, or the
 *  labelled button of the wide bar. */
export type RuleTriggerForm = "chevron" | "labelled";

type Verdict = "auto" | "deny";

interface MenuProps {
  proposal: ProposalForRule;
  /** The AI's name as the page draws it: the options name it. */
  agentName?: string | null;
  disabled?: boolean;
  trigger?: RuleTriggerForm;
  /** Where the bar shows this form (a width class from globals.css). */
  className?: string;
  /** Tells the bar a decision is in flight, so it holds every other verb. */
  onRunningChange?: (running: boolean) => void;
  onDone: () => void;
}

type T = ReturnType<typeof alwaysApproveT>;

/** The sheet's words for one verdict. */
function verdictWords(t: T, verdict: Verdict) {
  return verdict === "auto"
    ? {
        trigger: t("always.trigger"),
        title: t("always.title"),
        save: t("always.save"),
      }
    : {
        trigger: t("never.trigger"),
        title: t("never.title"),
        save: t("never.save"),
      };
}

/**
 * The sheet's body, drawn from its facts alone (no query, no door): what the
 * page renders, and what the tests render.
 */
export function AlwaysSheetBody({
  verdict,
  options,
  read,
  onRetry,
  level,
  onLevel,
  waitingCount,
  filing = null,
  alsoWaiting,
  onAlsoWaiting,
  saving,
  onSave,
  onCancel,
}: {
  verdict: Verdict;
  options: AlwaysRuleOptions;
  /** The pod's answer: the kind and the waiting ones. */
  read: "loading" | "error" | "ready";
  onRetry: () => void;
  level: AlwaysRuleLevel;
  onLevel: (level: AlwaysRuleLevel) => void;
  waitingCount: number;
  /** What approving the waiting ones files in projects. */
  filing?: FilingCount | null;
  alsoWaiting: boolean;
  onAlsoWaiting: (on: boolean) => void;
  saving: boolean;
  onSave: (option: AlwaysRuleOption) => void;
  onCancel: () => void;
}) {
  const t = alwaysApproveT();
  const words = verdictWords(t, verdict);
  const list = verdict === "auto" ? options.approve : options.reject;
  const chosen = list.find((o) => o.level === level) ?? list[0] ?? null;
  return (
    <div data-always-sheet={verdict} className="flex flex-col gap-3">
      {read === "ready" && options.change ? (
        <p data-always-change="" className="type-caption text-foreground/70">
          {options.change}
        </p>
      ) : null}
      {read === "loading" ? (
        <p role="status" className="type-caption text-foreground/70">
          {t("sheet.loading")}
        </p>
      ) : read === "error" ? (
        <ResourceRowError message={t("sheet.failed")} onRetry={onRetry} />
      ) : list.length === 0 ? (
        <p data-always-none="" className="type-caption text-foreground/80">
          {verdict === "auto" && options.refused?.sentence
            ? t("sheet.refused", { sentence: options.refused.sentence })
            : t("sheet.none")}
        </p>
      ) : (
        <>
          <RadioGroup
            aria-label={t("sheet.levels")}
            value={chosen?.level ?? null}
            onValueChange={(v) => onLevel(v as AlwaysRuleLevel)}
            isDisabled={saving}
          >
            {list.map((o) => (
              <Radio key={o.level} value={o.level} data-always-level={o.level}>
                {o.label}
              </Radio>
            ))}
          </RadioGroup>
          {options.stillAsks ? (
            <p className="type-meta text-foreground/70">{options.stillAsks}</p>
          ) : null}
          {verdict === "auto" && waitingCount > 0 ? (
            <Checkbox
              data-always-waiting={waitingCount}
              size="sm"
              isSelected={alsoWaiting}
              onValueChange={onAlsoWaiting}
              isDisabled={saving}
            >
              <span className="type-caption">
                {t("always.alsoWaiting", { n: waitingCount })}
              </span>
            </Checkbox>
          ) : null}
          {verdict === "auto" && waitingCount > 0 && filing ? (
            <FilingCountLines filing={filing} />
          ) : null}
        </>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="light" onPress={onCancel} isDisabled={saving}>
          {t("sheet.cancel")}
        </Button>
        <Button
          color={verdict === "auto" ? "success" : "danger"}
          data-always-save=""
          isLoading={saving}
          isDisabled={read !== "ready" || !chosen || saving}
          onPress={() => chosen && onSave(chosen)}
        >
          {words.save}
        </Button>
      </div>
      <Link
        href={navHref("approvals")}
        className="type-meta text-foreground/60 underline-offset-2 hover:underline"
      >
        {t("sheet.changeLater")}
      </Link>
    </div>
  );
}

/** The saved rule's receipt: the decision's, plus the rule it saved. */
function ruleReceipt(
  outcome: DecisionOutcome | null,
  body: string,
  ruleId: string | null,
  t: T
): Receipt {
  const action = ruleId
    ? {
        label: t("always.editRule"),
        href: navHref("approvals", { focus: ruleId }),
      }
    : undefined;
  if (!outcome) {
    return {
      title: t("always.ruleSaved"),
      description: body,
      tone: "success",
      undo: false,
      ...(action ? { action } : {}),
    };
  }
  const receipt = decisionReceipt(outcome);
  const said = receipt.undo ? undefined : receipt.description;
  return {
    ...receipt,
    description: [said, body].filter(Boolean).join(" "),
    undo: false,
    ...(action ? { action } : {}),
  };
}

/** The sheet's content: its reads and its doors, mounted while open. */
function AlwaysSheetContent({
  verdict,
  proposal,
  agentName,
  close,
  onRunningChange,
  onDone,
}: {
  verdict: Verdict;
  proposal: ProposalForRule;
  agentName?: string | null;
  close: () => void;
  onRunningChange?: (running: boolean) => void;
  onDone: () => void;
}) {
  const t = alwaysApproveT();
  const [level, setLevel] = useState<AlwaysRuleLevel>("agent");
  const [alsoWaiting, setAlsoWaiting] = useState(false);
  const [saving, setSavingState] = useState(false);
  const setSaving = (value: boolean) => {
    setSavingState(value);
    onRunningChange?.(value);
  };

  // The kind the rule names and the waiting ones each level would decide.
  const alwaysFor = trpc.governanceRules.alwaysFor.useQuery({
    proposalId: proposal.id,
  });
  // May this tool run on its own at all (a public post never may)?
  const tool = resolveCapabilityTarget(proposal.request?.data);
  const toolMode = trpc.governanceRules.actionModes.useQuery(
    { actions: tool ? [tool] : [] },
    { enabled: !!tool }
  );
  const read: "loading" | "error" | "ready" =
    alwaysFor.isError || toolMode.isError
      ? "error"
      : alwaysFor.isLoading || (!!tool && toolMode.isLoading)
        ? "loading"
        : "ready";
  const options = alwaysOptionsOf(proposal, {
    agentName,
    kind: alwaysFor.data?.kind ?? null,
    capabilityMayRunOnItsOwn: toolMode.data?.modes[0]?.mayRunOnItsOwn ?? false,
  });
  const list = verdict === "auto" ? options.approve : options.reject;
  const chosenLevel =
    (list.find((o) => o.level === level) ?? list[0])?.level ?? level;
  const waiting =
    verdict === "auto" ? waitingFor(alwaysFor.data, chosenLevel) : [];

  // With the proof of presence when the pod asks for one (W3).
  const approve = useApproveProposal();
  const batch = useBatchApproveProposals();
  const reject = trpc.proposals.reject.useMutation();
  const createRule = useCreateGovernanceRule();
  const setActionMode = useSetActionMode();

  async function save(option: AlwaysRuleOption) {
    setSaving(true);
    // Set by the decide door below; read once the rule is saved.
    let outcome = null as DecisionOutcome | null;
    try {
      const saved = await saveAlways(
        { option, alsoWaiting, waitingIds: waiting },
        {
          decide: async () => {
            if (verdict === "deny") {
              try {
                outcome = readRejectAnswer(
                  await reject.mutateAsync({
                    proposalId: proposal.id,
                    reason: t("never.reason"),
                  })
                );
              } catch (err) {
                outcome = decisionFailure("reject", err as DecisionError);
              }
              if (outcome.state === "failed") {
                showReceipt({
                  ...decisionReceipt(outcome),
                  title: t("never.rejectFailed"),
                });
                return false;
              }
              return true;
            }
            try {
              const answer = await approve.mutateAsync(
                approveInput(proposal.id, {}, renderedRevision(proposal))
              );
              // A large graph applies in the background; its own toast says
              // when, and this receipt then speaks only of the rule.
              if ((answer as { queued?: boolean }).queued) {
                showApprovalProgressToast(proposal.id);
                outcome = null;
              } else outcome = readApproveAnswer(answer);
            } catch (err) {
              outcome = decisionFailure("approve", err as DecisionError);
            }
            if (outcome?.state === "failed") {
              showReceipt(decisionReceipt(outcome));
              return false;
            }
            return true;
          },
          saveRule: async (o) => {
            // A tool's run mode: every AI, pod-wide, the same mode its
            // tool's page sets and takes back.
            if (o.via === "action-mode") {
              await setActionMode.mutateAsync({
                action: o.rule.targetPattern,
                mode: "auto",
                sourceProposalId: proposal.id,
              });
              return null;
            }
            const answer = await createRule.mutateAsync(
              o.rule as CreateGovernanceRuleInput
            );
            return (
              (answer as { rule?: { id?: string } | null })?.rule?.id ?? null
            );
          },
          approveWaiting: async (ids) => {
            try {
              const answer = await batch.mutateAsync({ proposalIds: ids });
              const approved = answer.results.filter((r) => r.success).length;
              showReceipt(
                batchApproveReceipt({
                  approved,
                  failed: answer.results.length - approved,
                  unmailed: unmailedIn(answer.results),
                })
              );
            } catch (err) {
              showReceipt({
                ...batchApproveReceipt({ approved: 0, failed: ids.length }),
                description:
                  typedDetail(err as DecisionError) ??
                  batchApproveReceipt({ approved: 0, failed: ids.length })
                    .description,
              });
            }
          },
        }
      );
      if (saved.state === "not-decided") return;
      if (saved.state === "rule-failed") {
        showReceipt({
          title:
            verdict === "auto" ? t("always.ruleFailed") : t("never.ruleFailed"),
          description:
            typedDetail(saved.error as DecisionError) ??
            (verdict === "auto"
              ? t("always.ruleFailedHint")
              : t("never.ruleFailedHint")),
          tone: "danger",
          undo: false,
        });
        if (verdict === "auto") {
          close();
          onDone();
        }
        return;
      }
      const body =
        verdict === "auto"
          ? t("always.done.body", { name: option.name })
          : t("never.done.body", { name: option.name });
      showReceipt(ruleReceipt(outcome, body, saved.ruleId, t));
      close();
      onDone();
    } finally {
      setSaving(false);
    }
  }

  return (
    <AlwaysSheetBody
      verdict={verdict}
      options={options}
      read={read}
      onRetry={() => {
        void alwaysFor.refetch();
        if (tool) void toolMode.refetch();
      }}
      level={chosenLevel}
      onLevel={setLevel}
      waitingCount={waiting.length}
      filing={filingFor(alwaysFor.data, chosenLevel)}
      alsoWaiting={alsoWaiting}
      onAlsoWaiting={setAlsoWaiting}
      saving={saving}
      onSave={(o) => void save(o)}
      onCancel={close}
    />
  );
}

/** A trigger and the sheet it opens. */
function AlwaysTrigger({
  verdict,
  proposal,
  agentName,
  disabled,
  onRunningChange,
  onDone,
  trigger = "chevron",
  className = "",
}: MenuProps & { verdict: Verdict }) {
  const t = alwaysApproveT();
  const words = verdictWords(t, verdict);
  const [open, setOpen] = useState(false);
  const [running, setRunningState] = useState(false);
  const setRunning = (value: boolean) => {
    setRunningState(value);
    onRunningChange?.(value);
  };
  const approve = verdict === "auto";
  const Icon = approve ? Repeat : Ban;
  return (
    <>
      {trigger === "labelled" ? (
        <Button
          color={approve ? "default" : "danger"}
          variant={approve ? "flat" : "light"}
          className={`h-auto min-h-10 max-w-full whitespace-normal py-2 text-left ${className}`}
          startContent={<Icon size={14} />}
          endContent={<ChevronDown size={14} />}
          data-rule-menu={approve ? "always" : "never"}
          data-rule-trigger="labelled"
          isLoading={running}
          isDisabled={disabled || running}
          onPress={() => setOpen(true)}
        >
          {words.trigger}
        </Button>
      ) : (
        /* The chevron segment of its verb's split button: its name says
           which sheet it opens; 44 px square on a phone. */
        <Button
          isIconOnly
          {...(approve
            ? { color: "success" as const }
            : { variant: "bordered" as const })}
          className={`${approve ? "" : "rq-refuse "}min-h-11 min-w-11 ${className}`}
          aria-label={words.trigger}
          data-rule-menu={approve ? "always" : "never"}
          data-rule-trigger="chevron"
          isLoading={running}
          isDisabled={disabled || running}
          onPress={() => setOpen(true)}
        >
          <ChevronDown aria-hidden size={16} />
        </Button>
      )}
      {/* A bottom sheet on a phone, a dialog on desktop. */}
      <Modal
        isOpen={open}
        onOpenChange={(next) => {
          if (!running) setOpen(next);
        }}
        placement="auto"
        size="md"
      >
        <ModalContent>
          {(close) => (
            <>
              <ModalHeader className="pb-0 type-body">
                {words.title}
              </ModalHeader>
              <ModalBody className="pb-4">
                <AlwaysSheetContent
                  verdict={verdict}
                  proposal={proposal}
                  agentName={agentName}
                  close={close}
                  onRunningChange={setRunning}
                  onDone={onDone}
                />
              </ModalBody>
            </>
          )}
        </ModalContent>
      </Modal>
    </>
  );
}

/**
 * "Always approve…": its sheet saves an `auto` rule (or a tool's run mode).
 * Absent where "Always reject…" is; the bar also leaves it out on a request
 * a floor routed (`alwaysRefused`).
 */
export function AlwaysApproveMenu(props: MenuProps) {
  if (!alwaysOffered(props.proposal)) return null;
  return <AlwaysTrigger {...props} verdict="auto" />;
}

/**
 * "Always reject…": its sheet saves a `deny` rule on the same target, then
 * rejects. Absent when the request names no AI (a person is never refused)
 * or no single act.
 */
export function RejectNeverMenu(props: MenuProps) {
  if (!alwaysOffered(props.proposal)) return null;
  return <AlwaysTrigger {...props} verdict="deny" />;
}
