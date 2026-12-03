"use client";

/**
 * The proposal REVIEW, shared by the `/proposal/[id]` receiver page and the
 * console's Review drawer: the same reads, the same marks, the same verbs —
 * one component, so the two can never disagree.
 *
 *   `useProposalReview`  — the proposal, where it came from, and its space.
 *   `ProposalReviewBody` — the Review template (page-grammar §1), top → down:
 *       who is asking, as ONE row of chips at the top (agent · for whom ·
 *         session · when, `RequestHead`), each a door, said once on the
 *         page; what the session is FOR is behind its door (pod admin is
 *         not a work surface);
 *       once applied, what it MADE leads (`MadeSection`): each object it
 *         landed, with its next step's one act (Turn on, or a door);
 *       the change first: the RECORD approving creates or changes (its name
 *         as the heading, its kind beside it, its fields in a grid —
 *         `proposal-record-model.ts`), a document's diff, an app's access
 *         lines; a possible twin under it, each a door ("Looks like");
 *       why, as ONE mark (the reason's short label, its sentence on press),
 *         then the requester's own note, labelled as theirs and clamped;
 *       the decision bar, pinned to the bottom: ONE row of verbs, Approve
 *         and Reject as split buttons whose chevrons hold "always allow" /
 *         "never allow" (founder, 17 Nov 2026, on a phone). A create with a
 *         record twin has no plain Approve: its verbs ARE the approve (Fill
 *         empty fields · Use existing · Overwrite · Keep both); a capture
 *         graph's Approve sends one choice per item. "Can't be undone" is
 *         said on the first press of Approve (`ApproveConfirm`) — undo is
 *         the default;
 *       Advanced (ids + raw request), collapsed, last.
 *
 * This file owns provenance and the ONE "Advanced". Hosts draw only their
 * frame: the page its card header, the drawer its title. Before 2026-10-23
 * the drawer drew its own "who / when / where" rows AND embedded the decision,
 * which drew a second provenance box and a second "Advanced" — provenance
 * three times, Advanced twice, in one panel.
 *
 * Founder dogfood of v1 (2026-10-23, proposal "Create Léa Dogfoodprobe"): the
 * change was one narrow column of chipped values with `ResolvedWorkspaceId`
 * among them; "Always asks a person" and "Can be undone" each came with a
 * paragraph; the agent's words sat unlabelled; and the twin the pod had found
 * was never shown — the plain Approve kept both without asking.
 */

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  ButtonGroup,
  Checkbox,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@heroui/react";
import {
  Check,
  Clock,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  deriveDuplicateReview,
  identityResolutionByRefFor,
  needsIdentityChoice,
  pageOnlyReasonActs,
  proposalPageOnlyReason,
  proposalRequesterParts,
  type ProposalPrincipalView,
  resolveProposalAction,
  type DuplicateItemChoice,
  type ProposalDuplicateReview,
  type ProposalReviewGraph,
  type ProposalTurnsOn,
} from "@synap-core/types/proposals";
import {
  resolveActionLabel,
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { openIn } from "../../../lib/open-in";
import { ExitLink } from "../../../lib/exit-link";
/* The pod's own uuid predicate, not a fourth regex. `workspaceId` is a TEXT
   column while `workspaces.get` takes `.uuid()` — without this guard a
   non-uuid workspace ref would fire a request that can only fail. */
import { isUuid } from "../../../lib/format";
import { trpc } from "../../../lib/trpc";
import { computerHref, navHref } from "../../../lib/console-nav";
import { proposalExpiresAt, proposalLapsed } from "../../_lib/proposal-expiry";
import { mediaAlt } from "../../_lib/media/stored-media-model";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { AdminAdvancedPanel } from "../../_lib/object/advanced-panel";
import { toneMarkClass } from "../../_lib/tone";
import { READS_WIDE_ATTR } from "../../_lib/receiver-shell";
import { deriveDeferredWritesReview } from "@synap-core/types/proposals/deferred-writes";
import { DocumentChanges } from "../../_lib/object/content/document-changes";
import { DocumentUpdateChanges } from "./DocumentUpdateChanges";
import { UpdatedDoor } from "./UpdatedDoor";
import { DecidedLine, ProposedFrame } from "./ProposedFrame";
import { StartWorkExit } from "./StartWorkExit";
import { LiveOrChange, type LiveObjectRef } from "./LiveObject";
import {
  decidedLineOf,
  frameStateOf,
  landedDocumentOf,
  recordTextLayer,
  type DocumentLayerOp,
} from "./document-layer-model";
import { htmlReplaceCandidate } from "./document-update-model";
import { documentChanges } from "../../_lib/object/content/document-changes-model";
import { AlwaysApproveMenu, RejectNeverMenu } from "./AlwaysApproveMenu";
import { alwaysRefused } from "./always-sheet-model";
import {
  alwaysRuleName,
  ruleCanReachReason,
} from "@synap-core/types/trust-ladder";
import type { Locale } from "@synap-core/types/i18n";
import { ApproveConfirm, approvePressAct } from "./ApproveConfirm";
import { alwaysApproveT, proposalPageT, type OutcomeKey } from "./copy";
import { verbDisplayName } from "../../../lib/governance-rules/tool-approvals-model";
import { DeferredWritesList } from "./DeferredWritesList";
import { FailedApproval, failureOwnsVerbs } from "./FailedApproval";
import { SetupHandOver } from "./SetupHandOver";
import {
  DuplicateUnchecked,
  ItemTwinChoice,
  TwinDoors,
  TwinStopVerbs,
  TwinVerbs,
} from "./DuplicateChoice";
import {
  PartEdgeList,
  ProposedItem,
  ProposedObject,
  RecordGroupList,
} from "./ProposedObject";
import {
  leaveOutRefs,
  leftOutRefs,
  objectLayerOf,
} from "./proposed-object-model";
import type { RequestStory } from "@synap-core/types/needs-you";
import {
  RequestStoryView,
  RequestHead,
  StoryStatusMark,
  storyIsFlat,
  storyStatusOf,
  type RequestHeadParts,
  type StoryRead,
} from "../../_lib/request/request-story-view";
import { useProposalStory } from "../../_lib/request/use-proposal-story";
import { REQUEST_CATALOGS } from "../../_lib/request/copy";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import {
  DecisionFooter,
  RecordedInAuditLog,
} from "../../_lib/request/decision-footer";
import { RefuseSheet, RefuseTrigger } from "../../_lib/request/refuse-sheet";
import { proposalSetupBlock, type SetupBlock } from "./proposal-setup-model";
import {
  compositeItems,
  turnOnRecords,
  type GraphItemKey,
} from "./composite-parts-model";
import { recordGroups } from "./record-groups";
import { dutyRequestRecord } from "./duty-request-model";
import {
  MOVE_SAYS_REASON,
  SESSION_UPDATE_KEYS,
  proposalProfileSlug,
  proposalSubjectKind,
  failureHandlingView,
  readProposal,
} from "@synap-core/types/proposals/readings";
import {
  graphRecords,
  proposedEntityMedia,
  proposedRecord,
  recordHasContent,
  surfaceCreateRecord,
  withoutSelfRefs,
  type ProposedRecord,
  type ResolvedRef,
} from "./proposal-record-model";
import {
  landedEntityOf,
  landedOnlySubject,
  reasonMark,
  reviewReadsWide,
  undoMark,
  type ProposalChangeInput,
  type ReviewMark,
  aboutObject,
} from "./proposal-review-model";
import { MadeSection } from "./MadeSection";
import { StatusMoveRow } from "./StatusMoveRow";
import { SessionUpdateView } from "./SessionUpdateView";
import { ProposedSession } from "./ProposedSession";
import { ProposedStages } from "./ProposedStages";
import { updatedSessionId } from "./session-layer-model";
import { askingComputer, proposalWhy } from "./proposal-why";
import {
  ApprovalProgressLines,
  showApprovalProgressToast,
  useApprovalProgress,
} from "../../_lib/approval-progress/approval-progress-toast";
import {
  approvalProgressCopy,
  isApplying,
  progressUnavailable,
  stoppedOnTwins,
  type ApprovalRun,
  type ApprovalRunTwin,
} from "../../_lib/approval-progress/approval-progress-model";
import {
  renderedRevision,
  useProposalDecision,
  type ApproveChoice,
} from "./use-proposal-decision";
import { useRecordDefinitions } from "./use-record-definitions";
import { RunResult, ToolRunArguments } from "./ToolRunArguments";
import { OutboundFlowView } from "./OutboundFlow";
import { changedDrafts, toolRunArguments } from "./tool-run-model";
import {
  reviewToolRun,
  toolRunEdits,
} from "@synap-core/types/proposals/capability-run";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import {
  proposalEndLine,
  proposalItemsLeft,
  proposalWho,
  type ProposalEndLine,
  type ProposalItemLeft,
} from "@synap-core/types/proposals/ended";

/**
 * Can a reviewer still decide it? The one predicate (`isProposalUndecided`:
 * pending, or an approval that failed); everything else is terminal.
 */
export function isActionable(status: string): boolean {
  return isProposalUndecided(status);
}

/**
 * The status the review draws: a pending proposal whose moment passed is
 * Expired — history, with no Approve — even before the pod's expiry sweep
 * writes it (`proposal-expiry.ts`).
 */
export function reviewStatus(
  p: { status?: unknown; createdAt?: unknown; lifetimeHours?: unknown },
  now: number = Date.now()
): string {
  const status = String(p.status ?? "pending");
  if (status !== "pending") return status;
  const at =
    typeof p.createdAt === "string" || p.createdAt instanceof Date
      ? p.createdAt
      : null;
  const lifetime = typeof p.lifetimeHours === "number" ? p.lifetimeHours : null;
  return proposalLapsed(proposalExpiresAt(at, lifetime), now)
    ? "expired"
    : status;
}

/** The reads one proposal review needs. */
export function useProposalReview(proposalId: string) {
  const query = trpc.proposals.get.useQuery({ proposalId });

  /* WHERE the request came from. `proposals.source` enforces the SAME access
     gate as `get`, so this adds no exposure — it only names objects the reader
     is already allowed to see. Gated on `query.data` so a proposal that does
     not exist (or that this reader may not see) does not fire a second call
     that can only 404/403. `retry: false`: a provenance panel is evidence, and
     evidence that is absent must stay absent rather than retry into view. */
  const source = trpc.proposals.source.useQuery(
    { proposalId },
    { enabled: !!query.data, retry: false }
  );

  /* WHICH workspace. The proposal row carries only `workspaceId`; the name is
     a separate read, member-gated exactly like the review itself. A pod-wide
     proposal has no workspace at all (measured: ~70% of recent rows) — hence
     `enabled`, and hence the segment is OMITTED rather than filled with an id.*/
  const workspaceId = query.data?.workspaceId ?? undefined;
  const workspace = trpc.workspaces.get.useQuery(
    { id: workspaceId ?? "" },
    { enabled: !!workspaceId && isUuid(workspaceId), retry: false }
  );

  /* Provenance targets, resolved through the ONE exit door. A session, an
     automation, a playbook, an agent or a conversation opens on its web
     page; a skill lives in the desktop app. */
  const sourceExits = (source.data?.targets ?? []).map((target) => ({
    target,
    exit: openIn({ kind: "object", objectKind: target.kind, id: target.id }),
  }));

  return {
    query,
    sourceExits,
    /** Whether the source read answered: the story waits on it (S4). */
    sourceState: {
      settled: source.isFetched || source.isError,
      failed: source.isError,
      retry: () => void source.refetch(),
    },
    workspaceName: workspace.data?.name ?? null,
  };
}

/** Where the proposal came from, as the review's story needs it. */
export type ProposalSourceState = ReturnType<
  typeof useProposalReview
>["sourceState"];

export type ProposalReviewData = NonNullable<
  ReturnType<typeof useProposalReview>["query"]["data"]
>;

export type ProposalSourceExit = ReturnType<
  typeof useProposalReview
>["sourceExits"][number];

// ─── Marks ───────────────────────────────────────────────────────────────────

/**
 * A state as ONE mark: colour + icon + a few words. Its sentence is disclosed
 * on press (a popover, so it reaches touch and keyboard, not only hover) —
 * never a chip with a paragraph beside it.
 */
function DisclosedMark({
  mark,
  icon: Icon,
  door,
}: {
  mark: ReviewMark;
  icon: LucideIcon;
  /** The rule or setting behind it, where one can be opened. */
  door?: { label: string; href: string } | null;
}) {
  return (
    <Popover placement="bottom-start">
      <PopoverTrigger>
        <button
          type="button"
          data-review-mark={mark.label}
          aria-label={`${mark.label}: why`}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium ring-1 ring-inset transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${toneMarkClass(mark.tone)}`}
        >
          <Icon aria-hidden className="h-3.5 w-3.5" strokeWidth={2} />
          {mark.label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-w-[300px] items-start px-3 py-2">
        <p className="text-[12.5px] leading-relaxed text-foreground/80">
          {mark.sentence}
        </p>
        {door ? (
          <Link
            data-reason-door={door.href}
            href={door.href}
            className="mt-1 self-start text-[12.5px] font-medium rq-ink underline underline-offset-2"
          >
            {door.label}
          </Link>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The door behind a request's reason mark (design c38564eb §4): the `propose`
 * rule that made it ask, opened in Approvals (a pod admin's page), else, for
 * a floor, the approval settings that list the floors. Null when nothing
 * behind it can be opened.
 */
function reasonDoor(
  code: string | null | undefined,
  ruleId: string | null,
  admin: boolean,
  pt: ReturnType<typeof proposalPageT>
): { label: string; href: string } | null {
  if (ruleId && admin)
    return {
      label: pt("reason.openRule"),
      href: navHref("approvals", { focus: ruleId }),
    };
  if (code && !ruleCanReachReason(code))
    return { label: pt("reason.openDefaults"), href: navHref("settings") };
  return null;
}

/** The person's rule that let a receipt run, named in its "Always" words. */
function decidingRule(
  rule:
    | {
        id: string;
        targetPattern: string;
        agentName?: string;
        principalKind?: string;
        targetKind?: string;
        targetProfile?: string;
        verdict?: string;
      }
    | null
    | undefined,
  locale: Locale
): { id: string; name: string | null } | null {
  if (!rule?.principalKind || !rule.targetKind || !rule.verdict) return null;
  return {
    id: rule.id,
    name: alwaysRuleName(
      {
        principalKind: rule.principalKind,
        targetKind: rule.targetKind,
        targetPattern: rule.targetPattern,
        targetProfile: rule.targetProfile ?? null,
        verdict: rule.verdict,
      },
      { agentName: rule.agentName ?? null, locale }
    ),
  };
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-3 rounded-lg bg-foreground/[0.03] px-4 py-3 ring-1 ring-inset ring-foreground/10"
    >
      {children}
    </section>
  );
}

// ─── The requester's note ────────────────────────────────────────────────────

/** A note past this length (or this many lines) clamps, with "Show more". */
const NOTE_CLAMP_CHARS = 220;
const NOTE_CLAMP_LINES = 3;

/**
 * The requester's own words — theirs, not the system's: labelled with who
 * wrote them, quiet, clamped to three lines.
 */
function RequesterNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const t = proposalPageT();
  const long =
    text.length > NOTE_CLAMP_CHARS ||
    text.split("\n").length > NOTE_CLAMP_LINES;
  return (
    <figure data-review-note="" className="flex flex-col gap-1">
      <figcaption className="text-[12.5px] font-medium text-foreground/70">
        {/* The head names who wrote it, once. */}
        {t("review.note")}
      </figcaption>
      <blockquote
        className={`whitespace-pre-line border-l-2 border-foreground/10 pl-3 text-[12.5px] leading-relaxed text-foreground/80 ${
          long && !open ? "line-clamp-3" : ""
        }`}
      >
        {text}
      </blockquote>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="self-start pl-3 text-[12px] text-foreground/70 underline decoration-foreground/20 underline-offset-2 hover:text-foreground"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </figure>
  );
}

// ─── The decision ────────────────────────────────────────────────────────────

/**
 * Terminal-state payoff — mirrors the `Outcome` pattern in ApproveForm.tsx.
 * Its title is the status's own label, from the vocabulary door.
 */
function terminalOutcome(status: string): {
  tone: "success" | "danger" | "muted";
  icon: ReactNode;
  messageKey: OutcomeKey;
} {
  switch (status) {
    case "approved":
      return {
        tone: "success",
        icon: <Check className="h-6 w-6" strokeWidth={2.2} />,
        messageKey: "outcome.approved",
      };
    case "auto_approved":
      return {
        tone: "success",
        icon: <Check className="h-6 w-6" strokeWidth={2.2} />,
        messageKey: "outcome.auto_approved",
      };
    case "rejected":
      return {
        tone: "danger",
        icon: <X className="h-6 w-6" strokeWidth={2.2} />,
        messageKey: "outcome.rejected",
      };
    case "reverted":
      return {
        tone: "muted",
        icon: <X className="h-6 w-6" strokeWidth={2.2} />,
        messageKey: "outcome.reverted",
      };
    case "expired":
      return {
        tone: "muted",
        icon: <Clock className="h-6 w-6" strokeWidth={2.2} />,
        messageKey: "outcome.expired",
      };
    default:
      return {
        tone: "muted",
        icon: <X className="h-6 w-6" strokeWidth={2.2} />,
        messageKey: "outcome.withdrawn",
      };
  }
}

const OUTCOME_TONE: Record<
  "success" | "danger" | "muted",
  { ring: string; bg: string; text: string }
> = {
  success: {
    ring: "ring-success/25",
    bg: "bg-success/10",
    text: "text-success",
  },
  danger: { ring: "ring-danger/25", bg: "bg-danger/10", text: "text-danger" },
  muted: {
    ring: "ring-foreground/15",
    bg: "bg-foreground/[0.05]",
    text: "text-foreground/70",
  },
};

function Outcome({
  status,
  ended,
  left = [],
  open = null,
}: {
  status: string;
  /**
   * The one object it changed, when the header already names it: its door
   * sits here instead of a "What it made" row repeating the name.
   */
  open?: { kind: string; id: string } | null;
  /** Why a withdrawn or expired request ended, and who (`proposalEndLine`). */
  ended?: ProposalEndLine | null;
  /** What a failed plan applied and could not roll back (`proposalItemsLeft`). */
  left?: readonly ProposalItemLeft[];
}) {
  const o = terminalOutcome(status);
  const tone = OUTCOME_TONE[o.tone];
  const t = proposalPageT();
  return (
    <div aria-live="polite" className="flex items-center gap-3">
      <span
        aria-hidden
        className={`flex h-10 w-10 items-center justify-center rounded-full ring-1 ring-inset ${tone.bg} ${tone.ring} ${tone.text}`}
      >
        {o.icon}
      </span>
      <div className="flex flex-col">
        <span className="text-[15px] font-medium text-foreground">
          {resolveStatusLabel(status)}
        </span>
        {/* An ended request says who and why ONCE (its end line), then what
            it left: never the status word a second and third time. */}
        {ended && <EndLine ended={ended} />}
        {ended && left.length > 0 ? (
          <LeftInPlace items={left} />
        ) : (
          <span className="flex flex-wrap items-baseline gap-x-2 text-[13px] leading-relaxed text-foreground/70">
            {t(o.messageKey)}
            {open && (
              <span data-outcome-open={open.id}>
                <ExitLink
                  exit={openIn({
                    kind: "object",
                    objectKind: open.kind,
                    id: open.id,
                  })}
                  label={resolveActionLabel("open", "imperative")}
                />
              </span>
            )}
          </span>
        )}
        {/* Where the decision is kept, said once it is made (it left the
            bar before it, founder 17 Nov 2026). */}
        <RecordedInAuditLog />
      </div>
    </div>
  );
}

/**
 * Why it ended with nobody deciding it: the one end line (who took it back,
 * or why it ended), the words its author gave (theirs, quoted), and the door
 * to what it names: the newer version, the record that already exists, the
 * session or goal that ended.
 */
function EndLine({ ended }: { ended: ProposalEndLine }) {
  const door = ended.door;
  return (
    <span
      data-end-reason={ended.reason}
      className="mt-1 flex min-w-0 flex-col gap-1 text-[13px] text-foreground/80"
    >
      <span>{ended.text}</span>
      {ended.withdrawReason && (
        <q className="min-w-0 break-words text-foreground/70">
          {ended.withdrawReason}
        </q>
      )}
      {door?.kind === "proposal" ? (
        <Link
          href={`/proposal/${encodeURIComponent(door.id)}`}
          data-superseded-by={door.id}
          className="self-start font-medium rq-ink underline underline-offset-2"
        >
          {door.label}
        </Link>
      ) : door ? (
        <span className="self-start" data-end-door={door.kind}>
          <ExitLink
            exit={openIn({
              kind: "object",
              objectKind: door.kind,
              id: door.id,
            })}
            label={door.label}
          />
        </span>
      ) : null}
    </span>
  );
}

/** The kinds a left item opens as (the rest are named, with no door). */
const LEFT_ITEM_KIND: Readonly<Record<string, string>> = {
  entity: "entity",
  document: "document",
  session: "session",
  skill: "skill",
  automation: "automation",
  playbook: "playbook",
};
const LEFT_ITEMS_SHOWN = 5;

/**
 * A failed plan that could not roll back everything it applied: "nothing was
 * applied" would be false, so it says how many items are still in place and
 * opens each one.
 */
function LeftInPlace({ items }: { items: readonly ProposalItemLeft[] }) {
  const t = proposalPageT();
  const doors = items.filter((i) => LEFT_ITEM_KIND[i.kind]);
  return (
    <span
      data-items-left={items.length}
      className="mt-1 flex min-w-0 flex-col gap-1 text-[13px] leading-relaxed text-foreground/70"
    >
      <span>{t("outcome.partlyLeft", { n: items.length })}</span>
      {doors.length > 0 && (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {doors.slice(0, LEFT_ITEMS_SHOWN).map((item) => (
            <ExitLink
              key={`${item.kind}:${item.id}`}
              exit={openIn({
                kind: "object",
                objectKind: LEFT_ITEM_KIND[item.kind]!,
                id: item.id,
              })}
              label={resolveObjectNoun(LEFT_ITEM_KIND[item.kind]!)}
            />
          ))}
        </span>
      )}
    </span>
  );
}

/** What the decision bar offers: the verbs a twin needs, or a plain Approve. */
type DecisionMode =
  | { kind: "plain" }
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
function DecisionButtons({
  proposal: p,
  mode,
  undo,
  onDecided,
  resume = false,
  stopTwins = null,
  setupBlock = null,
  toolEdits = null,
}: {
  proposal: ProposalReviewData;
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
  const [rejecting, setRejecting] = useState(false);
  // An irreversible Approve, pressed once: the verbs become its named confirm.
  const [confirming, setConfirming] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  // The person's "allow without review" tick on an AI-made verb's request.
  const [allowVerb, setAllowVerb] = useState(false);
  // A rule menu decides through its own calls (approve or reject, then a
  // rule): the bar holds every verb while either it or a menu is deciding.
  const [ruleRunning, setRuleRunning] = useState(false);
  const decision = useProposalDecision(p.id, onDecided, {
    onRejected: () => setRejecting(false),
    expectedRevision: renderedRevision(p),
    revertable: p.revertable,
  });
  const busy = decision.busy || ruleRunning;
  const t = proposalPageT();
  const rt = useT(REQUEST_CATALOGS);
  // A rule is a pod admin's to set (`assertCanManageRule`): anyone else would
  // decide, then be refused the rule they chose, so the menus are not offered.
  const mayRule = useConsoleRole() === "admin";

  // ONE Refuse for every request (M2 / S8): the same trigger beside the
  // primary verb, the same sheet.
  if (rejecting) {
    return (
      <RefuseSheet
        kind="proposal"
        busy={busy}
        pending={decision.rejecting}
        onRefuse={(why) => decision.reject(why ?? "")}
        onCancel={() => setRejecting(false)}
      />
    );
  }

  const rejectButton = (
    <RefuseTrigger
      kind="proposal"
      isDisabled={busy}
      onPress={() => setRejecting(true)}
    />
  );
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
    : resolveActionLabel(resume ? "resume" : "approve");
  const approve = () =>
    withEdits
      ? decision.approveWithChanges({ ...toolEdits }, choice)
      : decision.approve(choice);
  if (confirming && undo) {
    return (
      <ApproveConfirm
        verb={verb}
        undo={undo}
        loading={decision.approving}
        disabled={busy || waiting || setupBlock !== null}
        onConfirm={approve}
        onCancel={() => setConfirming(false)}
      />
    );
  }
  /* Never widen autonomy beside the approval of something that acts on its
     own: that moment is for reading it, not for "always". */
  // A floor routed it: no rule can skip it, so "Always approve" is not
  // offered; its sentence says why (design c38564eb §3).
  const refused = mayRule && mode.kind === "plain" ? alwaysRefused(p) : null;
  const mayAlways =
    mayRule &&
    mode.kind === "plain" &&
    !refused &&
    !pageOnlyReasonActs(proposalPageOnlyReason(p));
  // "Never" narrows, so it stays beside a change that acts on its own.
  const mayNever = mayRule && mode.kind === "plain";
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
              color="success"
              className="min-h-11 px-3 sm:px-4"
              startContent={
                <Check size={16} className="rq-lead hidden sm:block" />
              }
              isLoading={decision.approving}
              isDisabled={busy || waiting || setupBlock !== null}
              aria-describedby={setupBlock ? "review-setup-block" : undefined}
              onPress={() =>
                approvePressAct(undo) === "confirm"
                  ? setConfirming(true)
                  : approve()
              }
            >
              {verb}
            </Button>
            {rowAlways ? (
              <AlwaysApproveMenu {...ruleProps} className="rq-split-only" />
            ) : null}
          </ButtonGroup>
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
      {menusInDetails && (mayAlways || mayNever) ? (
        <details data-tool-run-policy="" className="text-[12.5px]">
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
            <span className="text-[13px]">
              {t("decide.allowWithoutReview", {
                action: verbDisplayName({ verbId: verbOffer.verb }),
              })}
            </span>
            <span
              id="review-allow-without-review"
              className="text-[12px] text-foreground/70"
            >
              {t("decide.allowWithoutReviewHint")}
            </span>
          </span>
        </Checkbox>
      ) : null}
      {refused?.sentence ? (
        <span
          data-always-refused={refused.code}
          className="text-[12px] text-foreground/70"
        >
          {alwaysApproveT()("sheet.refused", { sentence: refused.sentence })}
        </span>
      ) : null}
      {waiting && (
        <span className="text-[12px] text-foreground/70">
          {t("decide.pickFirst")}
        </span>
      )}
      {setupBlock && (
        <span
          id="review-setup-block"
          data-setup-block={setupBlock.kind}
          className="text-[12.5px] text-foreground/80"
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

/** A background approval, as the decision bar shows it: title + bar + counts. */
function ApplyingNow({ run }: { run: ApprovalRun }) {
  const copy = approvalProgressCopy(run);
  return (
    <div aria-live="polite" className="flex flex-col gap-1.5">
      <span
        className={`text-[14px] font-medium ${
          copy.tone === "danger" ? "text-danger" : "text-foreground"
        }`}
      >
        {copy.title}
      </span>
      <ApprovalProgressLines copy={copy} />
    </div>
  );
}

// ─── The review ──────────────────────────────────────────────────────────────

/** The graph parts that act on their own once approved: never folded. */
const ACTING_SOURCES: ReadonlySet<GraphItemKey> = new Set<GraphItemKey>([
  "skills",
  "automations",
  "rules",
  "updates",
]);

/** The stored payload's capture-graph operations, when it is a graph. */
function isGraphPayload(payload: unknown): boolean {
  return (
    !!payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { operations?: unknown }).operations)
  );
}

function graphKindsOf(payload: unknown): string[] {
  if (!isGraphPayload(payload)) return [];
  const kinds = new Set<string>();
  for (const op of (payload as { operations: unknown[] }).operations) {
    const o = op as { op?: unknown; profileSlug?: unknown };
    if (o?.op === "create_entity" && typeof o.profileSlug === "string") {
      kinds.add(o.profileSlug);
    }
  }
  return [...kinds];
}

/**
 * The whole review of one proposal. `onDecided` fires after an approve or
 * reject lands (the page refetches; the drawer refreshes Review).
 * `barClassName` places the pinned decision bar in its host's scroll box
 * (its `bottom`, padding and ground).
 */
export function ProposalReviewBody({
  proposal: p,
  sourceExits,
  identity,
  onDecided,
  barClassName = "",
  afterDecision,
  story: hostStory,
  sourceState,
  statusMark = "head",
  onStatusAt,
}: {
  proposal: ProposalReviewData;
  /**
   * Who draws the folded status ("Approval failed · 8h ago", the story's
   * `status`): the head here, or the host's own status mark (the page).
   */
  statusMark?: "head" | "host";
  /** With `statusMark: "host"`: when the status event happened (null = none). */
  onStatusAt?: (at: string | null) => void;
  /**
   * Whether `proposals.source` answered (`useProposalReview`). The body's own
   * story read waits on it, so it is narrowed to the proposal's session once,
   * never pod-wide first; a failed source read is a failed story read.
   */
  sourceState?: ProposalSourceState;
  /**
   * The request's story when the host already read it (Review's page-wide
   * context read); absent, the body reads its own (`useProposalStory`).
   */
  story?: { story: RequestStory | null; read: StoryRead };
  sourceExits: ProposalSourceExit[];
  /** Kept for the hosts' call; the head names no space (founder, 17 Nov 2026). */
  workspaceName: string | null;
  /** Who the reader is signed in as, when the host knows it. */
  identity?: string;
  onDecided: () => void;
  barClassName?: string;
  /**
   * The page's door to what is next — drawn under the outcome, or under a
   * background approval's progress. Never beside the verbs: a proposal the
   * reader must still (re)decide — `approval_failed`, a stopped run — gets
   * no second primary inviting them to leave it.
   */
  afterDecision?: ReactNode;
}) {
  const status = reviewStatus(p);
  const payload = p.request.data ?? p.data;
  /* The request's ONE reading (`@synap-core/types/proposals/readings`): its
     title, and its body when the pod projected what it reads. */
  const reading = readProposal(p);
  const { appConnect, heading } = reading.heading;
  /* Writes kept for later (a held-writes pack, a join's deferred writes): one
     row per write, never the payload drawn as a record ("Untitled", its day,
     its outcome ids). They sit at the top of the row's own `data`. */
  const deferredWrites = appConnect
    ? null
    : (deriveDeferredWritesReview(p.data) ??
      deriveDeferredWritesReview(payload));
  // A document edit carries its own before / after: the reviewer reads the
  // change, not the request's JSON.
  const docChanges =
    appConnect || deferredWrites ? null : documentChanges(payload);
  const action = resolveProposalAction({
    proposalType: p.proposalType,
    data: p.data,
  });
  const graph = isGraphPayload(payload);
  // What it is about, a door until it applies; then its "Made" rows.
  const about = aboutObject({
    status,
    proposalType: p.proposalType,
    targetType: p.targetType ? String(p.targetType) : null,
    targetId: p.targetId ?? null,
    data: p.data,
  });
  const createKind =
    !graph && action === "create" && payload && typeof payload === "object"
      ? proposalProfileSlug(payload)
      : null;
  const graphKinds = graphKindsOf(payload);
  const defs = useRecordDefinitions({
    createKind,
    targetEntityId:
      graph || action === "create"
        ? null
        : p.targetType === "entity"
          ? (p.targetId ?? null)
          : about?.kind === "entity"
            ? about.id
            : null,
    graphKinds,
  });

  /* The record(s) approving creates or changes. A graph: one card per part
     the pod's projection lists (skills, automations, rules, records, the
     process, updates — `composite-parts-model.ts`), and its links as one
     list; nobody approves a part they cannot see. Otherwise the pod's diff
     as one record — absent when it has nothing readable (the raw request is
     still in Advanced). */
  const objectRefs = (p as { objectRefs?: Record<string, ResolvedRef> })
    .objectRefs;
  const reviewGraph = graph
    ? (p.review as { graph?: ProposalReviewGraph }).graph
    : undefined;
  const graphItems =
    reviewGraph && !appConnect && !docChanges && !deferredWrites
      ? compositeItems(reviewGraph, payload, defs.definitionsFor)
      : [];
  /* A request to turn skills on: each skill drawn whole (its code or
     instructions, what it can reach), never only the names the payload
     carries. */
  const turnsOn =
    !graph && !appConnect && !docChanges && !deferredWrites
      ? (p.review as { turnsOn?: ProposalTurnsOn }).turnsOn
      : undefined;
  /* A tool run: the call it makes, every argument with its value — never the
     generic diff, which read it as "Untitled · Tool" and its arguments'
     names only (proposal 4b5e040e). */
  const toolRun =
    !graph && !appConnect && !docChanges && !deferredWrites && !turnsOn
      ? reviewToolRun(p.review)
      : null;
  // The text changes made on a tool run's card, not yet sent.
  const [toolDrafts, setToolDrafts] = useState<Record<string, string>>({});
  const toolEdits = toolRun ? changedDrafts(toolRun, toolDrafts) : null;
  const edges = graphItems.flatMap((item) =>
    item.shape === "edge" ? [item.edge] : []
  );
  // An entity create carrying an upload: the reviewer sees the image itself.
  const recordMedia =
    !graph && action === "create" && p.targetType === "entity"
      ? proposedEntityMedia(payload)
      : null;
  const recordMediaAlt = recordMedia
    ? mediaAlt(
        (payload as { title?: unknown }).title,
        (payload as { properties?: Record<string, unknown> | null }).properties
      )
    : undefined;
  // A surface create carrying its body's text is read as the document it
  // makes, not as its request's plumbing.
  const surfaceDraft =
    !graph && p.targetType === "surface" && action === "create"
      ? surfaceCreateRecord(
          payload,
          proposalSubjectKind({ targetType: "surface" }, payload)
        )
      : null;
  // A lifecycle move as the pod resolved it: from → to, in the kind's words.
  const move = reading.body.kind === "statusMove" ? reading.body.move : null;
  // An agent's ask to add a duty: the duty it creates, from the reading.
  const dutyAsk = reading.body.kind === "duty" ? reading.body.duty : null;
  // An action on the outside world: drawn as a flow, from the reading.
  const outbound = reading.body.kind === "outbound" ? reading.body.flow : null;
  const drafted: ProposedRecord[] =
    appConnect || docChanges || deferredWrites || toolRun || move || outbound
      ? []
      : dutyAsk
        ? [dutyRequestRecord(dutyAsk)]
        : surfaceDraft
          ? [surfaceDraft]
          : graph
            ? reviewGraph
              ? graphItems.flatMap((item) =>
                  item.shape === "record" ? [item.record] : []
                )
              : graphRecords(payload, defs.definitionsFor)
            : turnsOn
              ? turnOnRecords(turnsOn)
              : (() => {
                  const record = proposedRecord({
                    changes: (
                      p.review as { changes?: readonly ProposalChangeInput[] }
                    ).changes,
                    action,
                    targetName: p.targetName ? String(p.targetName) : null,
                    kind:
                      p.targetType === "entity"
                        ? defs.targetKind
                        : p.targetType
                          ? String(p.targetType)
                          : null,
                    // A facet's entity is read for its noun, not its fields.
                    definitions:
                      createKind || p.targetType === "entity"
                        ? defs.definitions
                        : undefined,
                    objectRefs,
                  });
                  return record ? [record] : [];
                })();
  /* ONE object is drawn on the page's own surface, never a card inside the
     card (page-grammar §8; founder, 29 Nov 2026): the header names it and
     draws its kind, so it loses its box and heading, and a field that only
     points back at it is dropped. Several objects keep one section each. */
  const singleObject = !graph && drafted.length === 1;
  /* A session update read as what it changes on the session (its step, the
     outputs it marks done, the outputs and criteria it adds or rewrites),
     never "ExpectedOutputs" as a raw array; the fields it does not own stay
     plain fields below it. */
  const sessionUpdate =
    reading.body.kind === "sessionUpdate" ? reading.body.update : null;
  /* Pending, the update is drawn ON the session (wave 7 slice 3): read as
     it is now, by the viewer. Decided, the session already holds it. */
  const sessionLayerId =
    sessionUpdate && status === "pending"
      ? updatedSessionId({
          targetType: p.targetType ? String(p.targetType) : null,
          targetId: p.targetId ?? null,
          payload,
        })
      : null;
  /* A pending process update that rewrites its steps: drawn on the steps
     (wave 7 slice 3); its other fields stay the record's. */
  const stagesAfter =
    p.targetType === "playbook" &&
    action === "update" &&
    status === "pending" &&
    p.targetId &&
    Array.isArray((payload as { stages?: unknown } | null)?.stages)
      ? (payload as { stages: unknown[] }).stages
      : null;
  const records: ProposedRecord[] = singleObject
    ? drafted
        .map((r) => withoutSelfRefs(r, p.targetId ?? null))
        // An upload alone is still something to see.
        .map((r) =>
          sessionUpdate || stagesAfter
            ? {
                ...r,
                fields: r.fields.filter((f) => {
                  const head = f.key.split(".")[0] ?? "";
                  return sessionUpdate
                    ? !SESSION_UPDATE_KEYS.has(head)
                    : head !== "stages";
                }),
              }
            : r
        )
        .filter((r) => recordHasContent(r) || !!recordMedia)
    : drafted;

  /* The twin(s) the pod's duplicate door found, read with the ONE derivation.
     `duplicateCheck` rides the TOP of the stored payload (`p.data`), beside
     the request envelope. */
  const duplicate = deriveDuplicateReview(p.data, {
    singleEntityCreate:
      !graph && p.targetType === "entity" && action === "create",
  });
  const [itemChoices, setItemChoices] = useState<
    Record<string, DuplicateItemChoice | undefined>
  >({});
  const actionable = isActionable(status);
  // A large approval applies in the background: while it runs, the bar shows
  // its progress instead of the verbs, for anyone who opens the proposal.
  const progress = useApprovalProgress(p.id, actionable);
  const run = progress.data as ApprovalRun | null | undefined;
  const applying = actionable && isApplying(run);
  const stopped =
    actionable && (run?.state === "failed" || run?.state === "stalled");
  useEffect(() => {
    if (applying) showApprovalProgressToast(p.id);
  }, [applying, p.id]);
  const mode: DecisionMode =
    duplicate && needsIdentityChoice({ duplicate })
      ? duplicate.resolvable.length > 0
        ? { kind: "twin-verbs", review: duplicate }
        : { kind: "graph-choices", review: duplicate, choices: itemChoices }
      : { kind: "plain" };
  const itemByRef = new Map(
    (duplicate?.items ?? []).map((item) => [item.forRef, item])
  );
  // Twins drawn under their graph item are not repeated in the flat list.
  const flatTwins = (duplicate?.candidates ?? []).filter(
    (c) => !(c.ref === "record" && c.forRef && itemByRef.has(c.forRef))
  );

  // Present only when `proposals.source` named it: a session the reader may
  // read (the session floor, decision D1).
  const session = sourceExits.find((s) => s.target.kind === "session");
  const ownStory = useProposalStory({
    proposalId: p.id,
    sessionId: session?.target.id ?? null,
    sessionTitle: session?.target.label ?? null,
    enabled:
      actionable && hostStory === undefined && (sourceState?.settled ?? true),
  });
  const story =
    hostStory ??
    (sourceState?.failed
      ? {
          story: null,
          read: { status: "error" as const, retry: sourceState.retry },
        }
      : ownStory);
  const rt = useT(REQUEST_CATALOGS);
  const pt = proposalPageT();
  const locale = useConsoleLocale();
  const role = useConsoleRole();
  const agentSource = sourceExits.find((s) => s.target.kind === "agent");
  // ONE name for the requesting agent everywhere on the page (head,
  // timeline, its note, what refusing does): the agent as the story names it
  // ("Claude Code on MacBook"), else the proposal's own actor name.
  const agentName = story.story?.head.by?.label ?? p.agentActorName ?? null;
  // Who fixes a failed approval now (decision A1): the ONE reader of the
  // pod's stamp. Sent back to the AI, or the person's one action: either way
  // the failed card holds the verbs, not the bar.
  const failureHandling = failureHandlingView(
    { status, data: p.data },
    { agentName, locale }
  );
  const verbsInFailedCard = failureOwnsVerbs(failureHandling);
  // The ONE head (founder, 17 Nov 2026): who asked, for whom ("for you"
  // when it is the reader), the session and the age, as one row of chips,
  // each said once on the page.
  const principal = p.principal as ProposalPrincipalView | null | undefined;
  const forReader =
    principal?.kind === "delegated" &&
    !!identity &&
    principal.name === identity;
  const parts = proposalRequesterParts(
    { ...p, agentActorName: agentName },
    { locale }
  );
  const headParts: RequestHeadParts = {
    agent: parts.actor
      ? {
          name: parts.actor.name,
          role: parts.actor.role,
          door:
            parts.actor.role === "agent" && agentSource
              ? { kind: "agent", id: agentSource.target.id }
              : parts.actor.role === "automation" && p.automationId
                ? { kind: "automation", id: p.automationId }
                : null,
        }
      : null,
    // A person's automation an AI set off: the AI is named as its cause.
    forWhom: parts.setOffBy
      ? {
          name: null,
          text: rt("head.setOffBy", { agent: parts.setOffBy }),
          you: false,
        }
      : parts.forWhom
        ? forReader
          ? { name: null, text: rt("head.forYou"), you: true }
          : { name: parts.forWhom.name, text: parts.forWhom.text, you: false }
        : null,
    session: session
      ? {
          title: session.target.label,
          door: { kind: "session", id: session.target.id },
        }
      : null,
    at: p.createdAt ? String(p.createdAt) : null,
  };
  const flat = storyIsFlat(story.story, story.read);
  const folded = storyStatusOf(story.story);
  const foldedAt = folded?.at ?? null;
  useEffect(() => {
    if (statusMark === "host") onStatusAt?.(foldedAt);
  }, [statusMark, onStatusAt, foldedAt]);
  // What it still needs before it can apply (B5): the first required row.
  const setupBlock = proposalSetupBlock(p.setup);

  const why = proposalWhy({
    governanceReason: p.governanceReason,
    reasoning: p.review.reasoning,
  });
  const governanceReason = reasonMark(p.governanceReason);
  /* A move's pills already say what "Closes it" / "Reopens it" said: the
     reason's sentence sits behind the pill, never a second mark. */
  const moveSays =
    move && p.governanceReason && MOVE_SAYS_REASON.has(p.governanceReason)
      ? governanceReason
      : null;
  const reason = moveSays ? null : governanceReason;
  /* Applied, and it landed only the object the header names: no "What it
     made" section repeating it; the outcome carries its one door. */
  const madeSubject = landedOnlySubject(p.landed, p.targetId ?? null);
  const reasonComputer = askingComputer(p);
  const undo = undoMark(p.revertable);

  /* A request about a DOCUMENT draws the document itself, its proposed
     change on it, inside one frame (wave 7 slice 1, design fe9803a4): a
     create is the document as it will read, an edit the whole document with
     its changes in place. Once decided, one line says who and when, with
     Undo while the pod can take it back; never the request's verb. A rule or
     a skill is its text: the same layer, both sides from the row (slice 1b). */
  const docText =
    !docChanges && singleObject && records.length === 1
      ? (records.find(
          (r) => r.body !== undefined || r.bodyChange !== undefined
        ) ?? null)
      : null;
  const docLayer: DocumentLayerOp | null = docChanges
    ? htmlReplaceCandidate(payload)
      ? { op: "replace" }
      : { op: "update", changes: docChanges.length }
    : docText
      ? recordTextLayer(docText)
      : null;
  const frame = frameStateOf(status, actionable);
  const landedDocument = docLayer
    ? landedDocumentOf({
        status,
        landed: p.landed,
        targetType: p.targetType ? String(p.targetType) : null,
        targetId: p.targetId ?? null,
      })
    : null;
  /* Not a document or a text: the one entity it landed on (a create, an
     update, a status move), read from the pod's landed read. */
  const landedEntity = docLayer ? null : landedEntityOf(status, p.landed);
  const decided =
    docLayer || landedEntity
      ? decidedLineOf({
          status,
          who: proposalWho(
            {
              status,
              data: p.data,
              approverName: p.approverName ?? null,
              agentActorName: agentName,
              authorName: p.authorName ?? null,
            },
            locale
          ),
          identity,
          revertable: p.revertable,
          viewerCanReview: (p as { viewerCanReview?: boolean | null })
            .viewerCanReview,
          rule: decidingRule(p.governanceRule, locale),
        })
      : null;
  const decidedAt =
    (p as { reviewedAt?: string | Date | null }).reviewedAt ??
    (p as { updatedAt?: string | Date | null }).updatedAt ??
    null;
  /* Approved and landed, the request IS the object now (founder, 30 Nov
     and 1 Dec 2026): the document or the entity, drawn live as its own page
     draws it, its change folded under it. Pending, rejected or set aside,
     the request stays as it was asked. */
  const live: LiveObjectRef | null =
    decided?.mark !== "approved"
      ? null
      : landedDocument
        ? { kind: "document", id: landedDocument }
        : landedEntity
          ? {
              kind: "entity",
              id: landedEntity.id,
              profileSlug: landedEntity.profileSlug,
            }
          : null;
  /* The one object, framed: its door sits on the frame while it is to
     decide (once applied, the decided line carries it). */
  const inFrame = (node: ReactNode) =>
    docLayer ? (
      <ProposedFrame
        state={frame}
        layer={docLayer}
        aside={
          about ? (
            <UpdatedDoor
              updated={about}
              kind={about.kind === "entity" ? defs.targetKind : null}
            />
          ) : undefined
        }
      >
        {node}
      </ProposedFrame>
    ) : (
      node
    );

  /* A single create's twins sit under its own card; a graph item's sit inside
     that item's card, with its choice. */
  const twinsUnderCard = flatTwins.length > 0 && records.length === 1;
  /* One group per kind, capped; what acts on its own and what still owes a
     choice are never folded. */
  const actingRefs = new Set([
    ...graphItems.flatMap((item) =>
      item.shape === "record" && ACTING_SOURCES.has(item.source)
        ? [item.record.ref]
        : []
    ),
    ...(turnsOn ? records.map((r) => r.ref) : []),
  ]);
  // The items a person left out of a capture (`rejectItem`).
  const leftOut = leftOutRefs(p.data);
  const groups = recordGroups(
    records,
    (record) =>
      actingRefs.has(record.ref) ||
      itemByRef.has(record.ref) ||
      leftOut.has(record.ref)
  );
  const orphanItems = (duplicate?.items ?? []).filter(
    (item) => !records.some((r) => r.ref === item.forRef)
  );

  /* A request about an ENTITY draws the entity, its change on it, inside
     the frame (wave 7 slice 2, design fe9803a4 §2.4): its fields as its own
     page plans them, each change marked in place, a move in its status
     slot, a removal struck. While it is to decide, the entity as it is now
     is read on the reader's floor: a reader it refuses sees only what the
     request sets. A capture draws one frame per item, each with Leave out. */
  const entityTarget = !graph && p.targetType === "entity";
  const target = actionable ? defs.target : null;
  const sourceByRef = new Map(
    graphItems.flatMap((item) =>
      item.shape === "record" ? [[item.record.ref, item.source] as const] : []
    )
  );
  const entityFramed =
    !docLayer &&
    entityTarget &&
    ((singleObject && records.length === 1) || (!!move && !records.length));
  const itemsFramed = !docLayer && graph;
  const removable = leaveOutRefs({
    pending: actionable && status === "pending",
    operations: (payload as { operations?: unknown } | null)?.operations,
    items: graph
      ? records.map((r) => ({
          ref: r.ref,
          op: r.op,
          ...(reviewGraph ? { source: sourceByRef.get(r.ref) ?? "" } : {}),
        }))
      : [],
  });
  const layerOf = (record: ProposedRecord) => {
    const isEntity = graph
      ? !reviewGraph || sourceByRef.get(record.ref) === "entities"
      : entityTarget;
    return objectLayerOf({
      record,
      entity: isEntity,
      definitions: !isEntity
        ? undefined
        : graph
          ? record.kind
            ? defs.definitionsFor(record.kind)
            : undefined
          : defs.definitions,
      target: entityTarget ? target : null,
    });
  };
  /* The object's door sits on its frame while it is to decide. */
  const aboutDoor = about ? (
    <UpdatedDoor
      updated={about}
      kind={about.kind === "entity" ? defs.targetKind : null}
    />
  ) : undefined;

  /* A review of a document, or one that shows text (code, prose), reads at
     a document's width; the receiver card widens on this mark. */
  const readsWide = reviewReadsWide({
    subjectKind: p.targetType
      ? proposalSubjectKind({ targetType: String(p.targetType) }, payload)
      : null,
    documentChanges: !!docChanges || !!docLayer,
    toolArguments: toolRun ? toolRunArguments(toolRun) : [],
    records,
  });

  return (
    <div
      className="flex flex-col gap-5"
      {...(readsWide ? { [READS_WIDE_ATTR]: "" } : {})}
    >
      <RequestStoryView
        story={story.story}
        read={story.read}
        // A proposal's change IS what is decided: drawn first in Now, it is
        // the subject (`UpdatedDoor` opens the object an update changes).
        showSubject={false}
        // ONE head for every request: one row of chips, each said once.
        statusMark={statusMark}
        head={
          <RequestHead
            parts={headParts}
            status={
              statusMark === "head" && folded ? (
                <StoryStatusMark status={folded.status} at={folded.at} />
              ) : undefined
            }
          />
        }
        afterExtra={
          actionable && !applying && !flat && !verbsInFailedCard ? (
            <p data-story-after="approve" className="text-[13.5px]">
              {rt("story.approveDoes", { change: heading })}
            </p>
          ) : undefined
        }
        footer={
          <DecisionFooter
            className={`${actionable ? "sticky" : ""} ${barClassName}`}
            /* No sentence under the verbs (founder, 17 Nov 2026): what
               approving does is the title and the head; what rejecting does
               is said in the Reject step. */
            verbs={
              applying && run ? (
                <>
                  <ApplyingNow run={run} />
                  {afterDecision}
                </>
              ) : verbsInFailedCard ? null : actionable ? (
                <>
                  {/* A failed READ of progress is said, never read as
                      "nothing running"; the approve door itself still
                      refuses or joins a run that is in fact applying. */}
                  {progress.isError && (
                    <ApprovalProgressLines
                      copy={progressUnavailable()}
                      onRetry={() => void progress.refetch()}
                    />
                  )}
                  {stopped && run && <ApplyingNow run={run} />}
                  <DecisionButtons
                    proposal={p}
                    mode={mode}
                    undo={undo}
                    onDecided={onDecided}
                    resume={stopped}
                    stopTwins={stoppedOnTwins(run) ? run.twins : null}
                    setupBlock={status === "pending" ? setupBlock : null}
                    toolEdits={status === "pending" ? toolEdits : null}
                  />
                </>
              ) : decided ? (
                /* A decided document, or the entity an approval landed on:
                   its one line (and its one Open) sits above the object;
                   only the next door stays here. */
                afterDecision
              ) : (
                <>
                  <Outcome
                    status={status}
                    ended={proposalEndLine(
                      {
                        status,
                        data: p.data,
                        approverName: p.approverName ?? null,
                        agentActorName: agentName,
                        authorName: p.authorName ?? null,
                        sessionId: p.sessionId ?? null,
                        targetType: p.targetType ? String(p.targetType) : null,
                        targetId: p.targetId ?? null,
                      },
                      locale
                    )}
                    left={proposalItemsLeft(p.data)}
                    open={
                      madeSubject
                        ? { kind: madeSubject.openKind, id: madeSubject.id }
                        : null
                    }
                  />
                  {afterDecision}
                </>
              )
            }
          />
        }
        depth={
          <>
            {/* The ONE Advanced: ids and the raw request, collapsed, last —
                the reader decides on the change, not on the JSON. */}
            <AdminAdvancedPanel
              ids={[
                { label: pt("advanced.proposalId"), value: p.id },
                {
                  label: pt("advanced.change"),
                  value: `${p.targetType} · ${p.proposalType}`,
                },
                ...(p.targetId
                  ? [{ label: pt("advanced.targetId"), value: p.targetId }]
                  : []),
              ]}
              raw={p.request}
            />
          </>
        }
      >
        {/* What it landed on is drawn live below: its door is the decided
            line's, never a "What it made" row repeating it. */}
        {!madeSubject &&
          !(live && (p.landed ?? []).every((o) => o.id === live.id)) && (
            <MadeSection landed={p.landed} />
          )}
        {about && !docLayer && !entityFramed && (
          <UpdatedDoor
            updated={about}
            kind={about.kind === "entity" ? defs.targetKind : null}
          />
        )}
        {decided && (
          <DecidedLine
            view={decided}
            proposalId={p.id}
            decidedAt={decidedAt}
            open={
              live
                ? { kind: live.kind, id: live.id }
                : landedDocument
                  ? { kind: "document", id: landedDocument }
                  : madeSubject
                    ? { kind: madeSubject.openKind, id: madeSubject.id }
                    : null
            }
            // An undone decision is a new state: read the request again, the
            // same way a decision does.
            onUndone={onDecided}
          />
        )}
        <StartWorkExit proposalId={p.id} status={p.status} />

        {/* The change first; once it landed, the object it landed on, live,
            with the change folded under it. */}
        <LiveOrChange
          live={live}
          hasChange={
            !!sessionUpdate ||
            !!stagesAfter ||
            !!appConnect ||
            !!deferredWrites ||
            !!docChanges ||
            !!move ||
            !!toolRun ||
            !!outbound ||
            records.length > 0
          }
        >
          {sessionUpdate &&
            (sessionLayerId ? (
              <ProposedSession
                sessionId={sessionLayerId}
                view={sessionUpdate}
                frame={frame}
              />
            ) : (
              <SessionUpdateView view={sessionUpdate} />
            ))}
          {appConnect ? (
            <Section label={pt("review.asksFor")}>
              {/* The ONE access sentence: what approving lets it do, as its
              page will say it once approved (access model B). */}
              <p className="text-[13px] text-foreground/90">
                {appConnect.access}
              </p>
              <ul className="flex flex-col gap-1">
                {appConnect.lines.map((line) => (
                  <li
                    key={line.workspaceId}
                    className="text-[13px] text-foreground/80"
                  >
                    {line.text}
                  </li>
                ))}
              </ul>
              <p className="text-[12.5px] text-foreground/75">
                {pt("review.keyAfterApprove")}
              </p>
            </Section>
          ) : deferredWrites ? (
            <DeferredWritesList review={deferredWrites} />
          ) : docChanges ? (
            inFrame(
              <DocumentUpdateChanges
                payload={payload}
                envelope={p.data}
                documentId={p.targetType === "document" ? p.targetId : null}
                workspaceId={p.workspaceId ? String(p.workspaceId) : null}
                status={status}
                actionable={actionable}
                regions={docChanges}
                fallback={<DocumentChanges changes={docChanges} />}
              />
            )
          ) : move && entityFramed ? (
            <ProposedFrame
              state={frame}
              layer={{ op: "move" }}
              aside={aboutDoor}
            >
              <ProposedObject
                view={objectLayerOf({
                  record: null,
                  move,
                  name: p.targetName ? String(p.targetName) : null,
                  kind: defs.targetKind,
                  entity: true,
                  definitions: defs.definitions,
                  target,
                })}
                inline
                framed
                why={moveSays?.sentence ?? null}
                onRetry={defs.retryTarget}
              />
            </ProposedFrame>
          ) : move ? (
            <StatusMoveRow move={move} why={moveSays?.sentence ?? null} />
          ) : toolRun ? (
            <>
              {outbound && <OutboundFlowView flow={outbound} />}
              <ToolRunArguments
                run={toolRun}
                drafts={toolDrafts}
                onDraft={
                  actionable && status === "pending"
                    ? (key, text) =>
                        setToolDrafts((d) => {
                          const { [key]: _gone, ...rest } = d;
                          return text === undefined
                            ? rest
                            : { ...rest, [key]: text };
                        })
                    : null
                }
                recorded={toolRunEdits(p.revisionHistory, {
                  isSecretName: () => false,
                  secretKeys: new Set(
                    toolRun.parameters.filter((x) => x.secret).map((x) => x.key)
                  ),
                })}
              >
                {/* The reason it needed approval: said once, in Details. */}
                {reason && <DisclosedMark mark={reason} icon={ShieldCheck} />}
              </ToolRunArguments>
              {/* Once it ran: what it handed back (report 48dbf93b). */}
              {!actionable && <RunResult data={p.data} />}
            </>
          ) : outbound ? (
            <OutboundFlowView
              flow={outbound}
              requester={p.authorName ? String(p.authorName) : null}
            />
          ) : records.length > 0 ? (
            inFrame(
              <div className="flex flex-col gap-3">
                {groups.map((group) => (
                  <RecordGroupList
                    key={group.kind ?? ""}
                    group={group}
                    render={(record) => {
                      const item = itemByRef.get(record.ref);
                      const view = layerOf(record);
                      const object = (itemLeftOut: boolean) => (
                        <ProposedObject
                          key={record.ref}
                          view={view}
                          media={recordMedia}
                          mediaAlt={recordMediaAlt}
                          inline={singleObject}
                          framed={entityFramed || itemsFramed}
                          leftOut={itemLeftOut}
                          onRetry={defs.retryTarget}
                        >
                          {twinsUnderCard && (
                            <div className="border-t border-foreground/[0.06] pt-3">
                              <TwinDoors
                                candidates={flatTwins}
                                truncated={duplicate?.check.truncated}
                              />
                            </div>
                          )}
                          {item &&
                            (actionable ? (
                              <ItemTwinChoice
                                item={item}
                                choice={itemChoices[item.forRef]}
                                onChoice={(choice) =>
                                  setItemChoices((prev) => ({
                                    ...prev,
                                    [item.forRef]: choice,
                                  }))
                                }
                                busy={false}
                              />
                            ) : (
                              <div className="border-t border-foreground/[0.06] pt-3">
                                <TwinDoors
                                  candidates={item.resolvable}
                                  withFor={false}
                                />
                              </div>
                            ))}
                        </ProposedObject>
                      );
                      if (itemsFramed) {
                        return (
                          <ProposedItem
                            key={record.ref}
                            proposalId={p.id}
                            view={view}
                            frame={frame}
                            removable={removable.has(record.ref)}
                            leftOut={leftOut.has(record.ref)}
                          >
                            {object}
                          </ProposedItem>
                        );
                      }
                      if (entityFramed) {
                        return (
                          <ProposedFrame
                            key={record.ref}
                            state={frame}
                            layer={view.corner}
                            aside={aboutDoor}
                          >
                            {object(false)}
                          </ProposedFrame>
                        );
                      }
                      return object(false);
                    }}
                  />
                ))}
              </div>
            )
          ) : null}
          {stagesAfter && p.targetId && (
            <ProposedStages
              playbookId={p.targetId}
              after={stagesAfter}
              frame={frame}
            />
          )}
        </LiveOrChange>
        {turnsOn && turnsOn.unreadSkills > 0 && (
          <p className="text-[13px] text-foreground/80">
            {pt("review.turnsOnUnread", { n: turnsOn.unreadSkills })}
          </p>
        )}
        {edges.length > 0 && <PartEdgeList edges={edges} />}
        {/* A graph item whose card is not drawn still owes its choice: it is
          never sent on a default nobody saw. */}
        {orphanItems.map((item) => (
          <ProposedObject
            key={item.forRef}
            view={objectLayerOf({
              record: {
                ref: item.forRef,
                title: item.forTitle,
                kind: item.resolvable[0]?.kind ?? null,
                op: "create",
                fields: [],
              },
              entity: false,
            })}
          >
            {actionable ? (
              <ItemTwinChoice
                item={item}
                choice={itemChoices[item.forRef]}
                onChoice={(choice) =>
                  setItemChoices((prev) => ({ ...prev, [item.forRef]: choice }))
                }
                busy={false}
              />
            ) : (
              <TwinDoors candidates={item.resolvable} withFor={false} />
            )}
          </ProposedObject>
        ))}
        {flatTwins.length > 0 && !twinsUnderCard && (
          <TwinDoors
            candidates={flatTwins}
            truncated={duplicate?.check.truncated}
          />
        )}

        {/* Why: ONE mark (its sentence on press), then the requester's own
          words, as theirs. Worded for every status: an approved proposal
          still needed approval. */}
        {((reason && !toolRun) ||
          why.proposer ||
          duplicate?.check.status === "unchecked") && (
          <section
            aria-label={pt("review.why")}
            className="flex flex-col gap-3"
          >
            {((reason && !toolRun) ||
              duplicate?.check.status === "unchecked") && (
              <div className="flex flex-wrap items-center gap-2">
                {reason && !toolRun && (
                  <DisclosedMark
                    mark={reason}
                    icon={reason.tone === "warning" ? ShieldAlert : ShieldCheck}
                    door={reasonDoor(
                      p.governanceReason,
                      p.askedBy?.governanceRule?.id ?? null,
                      role === "admin",
                      pt
                    )}
                  />
                )}
                {reason && !toolRun && reasonComputer && (
                  <Link
                    href={computerHref(reasonComputer.id)}
                    className="text-[12.5px] font-medium rq-ink underline underline-offset-2"
                  >
                    {reasonComputer.name}
                  </Link>
                )}
                {duplicate?.check.status === "unchecked" && (
                  <DuplicateUnchecked />
                )}
              </div>
            )}
            {why.proposer && <RequesterNote text={why.proposer} />}
          </section>
        )}

        {/* What it needs from you (B5): the hand-over, before the verbs that
          wait on it. A failed approval hands over in its own card below. */}
        {status === "pending" && setupBlock !== null && (
          <SetupHandOver
            proposalId={p.id}
            expectedRevision={renderedRevision(p) ?? 0}
            // The pod wrote the revision; the proposal is read again and its
            // Approve no longer waits.
            onHandedOver={() => undefined}
          />
        )}

        {/* A failed approval says why, and offers the fix the pod found
          (decision fa6c8833), before the verbs. */}
        {status === "approval_failed" && (
          <FailedApproval
            proposalId={p.id}
            expectedRevision={renderedRevision(p) ?? 0}
            reason={
              typeof (p as { rejectionReason?: unknown }).rejectionReason ===
              "string"
                ? (p as { rejectionReason: string }).rejectionReason
                : null
            }
            onDecided={onDecided}
            data={p.data}
            graph={reviewGraph}
            handling={failureHandling}
          />
        )}
      </RequestStoryView>
    </div>
  );
}
