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
import {
  useCallback,
  Fragment,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Check, Clock, ShieldAlert, ShieldCheck, X } from "lucide-react";
import {
  deriveDuplicateReview,
  isItemPackProposal,
  needsIdentityChoice,
  proposalOpenTarget,
  proposalRequesterParts,
  readPlaceDoubles,
  type ProposalPrincipalView,
  resolveProposalAction,
  type DuplicateItemChoice,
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
import { useViewerId } from "../../../lib/viewer-id";
import { computerHref, navHref, settingsHref } from "../../../lib/console-nav";
import { proposalExpiresAt, proposalLapsed } from "../../_lib/proposal-expiry";
import { mediaAlt } from "../../_lib/media/stored-media-model";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { AdminAdvancedPanel } from "../../_lib/object/advanced-panel";
import { READS_WIDE_ATTR } from "../../_lib/receiver-shell";
import { deriveDeferredWritesReview } from "@synap-core/types/proposals/deferred-writes";
import { DocumentChanges } from "../../_lib/object/content/document-changes";
import {
  DocumentHunks,
  DocumentUpdateChanges,
  useHunkDecisions,
  type DocumentHunkReview,
} from "./DocumentUpdateChanges";
import { ProposedDocumentEditRendered } from "./ProposedDocumentEditRendered";
import { useInlineDocumentEdit } from "../../_lib/object/proposed/inline-document-edit";
import { keptOfHunks } from "./document-hunks-model";
import { UpdatedDoor } from "./UpdatedDoor";
import { DecidedLine, ProposedFrame } from "./ProposedFrame";
import { LiveOrChange, type LiveObjectRef } from "./LiveObject";
import { decidedLineOf } from "./document-layer-model";
import {
  frameStateOf,
  landedDocumentOf,
  recordTextLayer,
  updatedSessionId,
  type ObjectLayerOp,
  MARKET_INSTALL_PROPOSAL_TYPE,
} from "@synap-core/types/proposals/readings";
import { htmlReplaceCandidate } from "./document-update-model";
import { documentChanges } from "../../_lib/object/content/document-changes-model";
import {
  alwaysRuleName,
  ruleCanReachReason,
} from "@synap-core/types/trust-ladder";
import type { Locale } from "@synap-core/types/i18n";
import { proposalPageT, type OutcomeKey } from "./copy";
import { DeferredWritesList } from "./DeferredWritesList";
import { CleanupPackReview } from "./CleanupPackReview";
import { deriveCleanupPackReview, isCleanupPack } from "./cleanup-pack-model";
import { deriveDeletePackReview, isDeletePack } from "./delete-pack-model";
import { deriveUpdatePackReview } from "./update-pack-model";
import { FailedApproval, failureOwnsVerbs } from "./FailedApproval";
import { NotApplied } from "./NotApplied";
import { SetupHandOver } from "./SetupHandOver";
import {
  DuplicateUnchecked,
  ItemTwinChoice,
  TwinDoors,
} from "./DuplicateChoice";
import {
  PartEdgeList,
  ProposedItem,
  ProposedObject,
  RecordGroupList,
} from "./ProposedObject";
import { ProposedRendered } from "./ProposedRendered";
import { ProposedDocumentRendered } from "./ProposedDocumentRendered";
import { ProposedBoardRendered } from "./ProposedBoardRendered";
import { boardChangeOf, keptOfItems } from "@synap-core/types/whiteboard";
import {
  leaveOutRefs,
  leftOutRefs,
  objectLayerOf,
  proposedFrameState,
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
import {
  DecisionBar,
  type DecisionMode,
} from "../../_lib/request/decision-bar";
import { DisclosedMark } from "../../_lib/request/disclosed-mark";
import { CannotDecide, cannotDecide } from "../../_lib/request/cannot-decide";
import { DecideOnRequestPage } from "../../_lib/object/proposed/decide-on-request-page";
import { ChangeLine } from "../../_lib/object/proposed/change-line";
import {
  changeInViewOf,
  decidesOnObject,
} from "../../_lib/object/proposed/proposed-changes-model";
import { proposalSetupBlock } from "./proposal-setup-model";
import {
  compositeItems,
  updateDoorsOf,
  turnOnRecords,
  type GraphItemKey,
} from "./composite-parts-model";
import { recordGroups } from "./record-groups";
import {
  currentVaultStep,
  nextVaultStep,
  vaultRefs,
  vaultReviewOf,
  type VaultStepKey,
} from "./vault-steps-model";
import { VaultNext, VaultStepBody, VaultStepIndicator } from "./VaultSteps";
import {
  importAdditions,
  importApproveCount,
  importLeftOutCount,
  importChangesOf,
  readImportLeftOut,
  readImportQuality,
} from "./import-review-model";
import {
  ChangedByNote,
  ImportLeftOut,
  ImportReviewHeader,
} from "./ImportReviewNotes";
import { dutyRequestRecord } from "./duty-request-model";
import { PersonalityRequest } from "./PersonalityRequest";
import { KnowledgeKeyRequest } from "./KnowledgeKeyRequest";
import { RequestedGoalMove } from "../../_lib/object/goal-move/requested-goal-move";
import { personalityRequestRecord } from "./personality-request-model";
import {
  ReleaseAsk,
  useReleaseAskVerbs,
} from "../../_lib/object/time/release-ask";
import {
  MOVE_SAYS_REASON,
  SESSION_UPDATE_KEYS,
  proposalProfileSlug,
  proposalSubjectKind,
  failureHandlingView,
  fieldsView,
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
  aboutObject,
  isGraphPayload,
} from "./proposal-review-model";
import { MadeSection } from "./MadeSection";
import { StatusMoveRow } from "./StatusMoveRow";
import { EmptyChange } from "./EmptyChange";
import { RequestChange } from "./RequestChange";
import { namedRemoval, RemovalView } from "./RemovalView";
import { installRequestRecord } from "./install-request-model";
import { requestEndsLine } from "@synap-core/types/ask";
import {
  fateEndsAt,
  type ProposalFate,
} from "@synap-core/types/proposals/fate";
import { SessionUpdateView } from "./SessionUpdateView";
import { ProposedSession } from "./ProposedSession";
import { ProposedStages } from "./ProposedStages";
import { captureNote, askingComputer, proposalWhy } from "./proposal-why";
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
} from "../../_lib/approval-progress/approval-progress-model";
import { renderedRevision } from "./use-proposal-decision";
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
     automation, a playbook, an agent, a conversation or a skill opens on its
     page here. */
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
 * The door behind a request's reason mark (design c38564eb §4): the `propose`
 * rule that made it ask, opened in Approvals (a pod admin's page), else, for
 * a floor, the pod's defaults, which list the floors (an admin's page too).
 * Null when nothing behind it can be opened.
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
  if (code && admin && !ruleCanReachReason(code))
    return {
      label: pt("reason.openDefaults"),
      href: settingsHref("podDefaults"),
    };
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
function RequesterNote({
  text,
  from = null,
}: {
  text: string;
  /** Who wrote it, named when its words could be taken for what changes. */
  from?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const t = proposalPageT();
  const long =
    text.length > NOTE_CLAMP_CHARS ||
    text.split("\n").length > NOTE_CLAMP_LINES;
  return (
    <figure data-review-note="" className="flex flex-col gap-1">
      <figcaption className="type-meta font-medium text-foreground/70">
        {/* The head names who wrote it, once. */}
        {from ? t("review.noteFrom", { who: from }) : t("review.note")}
      </figcaption>
      <blockquote
        className={`whitespace-pre-line border-l-2 border-foreground/10 pl-3 type-meta leading-relaxed text-foreground/80 ${
          long && !open ? "line-clamp-3" : ""
        }`}
      >
        {text}
      </blockquote>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="self-start pl-3 type-meta text-foreground/70 underline decoration-foreground/20 underline-offset-2 hover:text-foreground"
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
        <span className="type-body font-medium text-foreground">
          {resolveStatusLabel(status)}
        </span>
        {/* An ended request says who and why ONCE (its end line), then what
            it left: never the status word a second and third time. */}
        {ended && <EndLine ended={ended} />}
        {ended && left.length > 0 ? (
          <LeftInPlace items={left} />
        ) : (
          <span className="flex flex-wrap items-baseline gap-x-2 type-caption leading-relaxed text-foreground/70">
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
      className="mt-1 flex min-w-0 flex-col gap-1 type-caption text-foreground/80"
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
      className="mt-1 flex min-w-0 flex-col gap-1 type-caption leading-relaxed text-foreground/70"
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

/** A background approval, as the decision bar shows it: title + bar + counts. */
function ApplyingNow({ run }: { run: ApprovalRun }) {
  const copy = approvalProgressCopy(run);
  return (
    <div aria-live="polite" className="flex flex-col gap-1.5">
      <span
        className={`type-row-title font-medium ${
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

type BarProps = ComponentProps<typeof DecisionBar>;

/**
 * The decision bar, and for a release ask the pod's word on whether this
 * reader may release (the read runs only here, never on other requests).
 */
function ReleaseVerbsOf({
  documentId,
  render,
}: {
  documentId: string;
  render: (verbs: ReturnType<typeof useReleaseAskVerbs>) => ReactNode;
}) {
  return <>{render(useReleaseAskVerbs(documentId || null))}</>;
}

function BarOf({
  releaseDocumentId,
  ...bar
}: BarProps & { releaseDocumentId: string | null }) {
  // ONE `<DecisionBar` (the one-decision-bar tripwire): the hook lives in a
  // child only for a release ask, so other requests never run its read.
  const draw = (verbs: BarProps["verbs"]) => (
    <DecisionBar {...bar} verbs={verbs} />
  );
  return releaseDocumentId === null ? (
    draw(bar.verbs ?? null)
  ) : (
    <ReleaseVerbsOf documentId={releaseDocumentId} render={draw} />
  );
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
  workspaceName,
  onDecided,
  barClassName = "",
  afterDecision,
  story: hostStory,
  sourceState,
  statusMark = "head",
  onStatusAt,
  place = "request",
  objectDecided = "details",
}: {
  proposal: ProposalReviewData;
  /**
   * On the object (`place="object"`), what a decided request draws above it
   * (rule 89d5beaa, founder 7 Dec 2026): ONE line, never "What it made",
   * "Start: …" or a fold. `line`: just decided on this page ("Approved by
   * you · Undo"). `details`: reached later on a page with no history line
   * (a session, a skill or rule, a document), the same line with a door to
   * the request's details page (`?details=1`).
   */
  objectDecided?: "line" | "details";
  /**
   * Where the request is drawn: its own page (and the Review drawer), or ON
   * the object it changes (`/open/document`, `/open/entity`,
   * `/open/session`; wave 7 slice 4, design fe9803a4 §3.2). On the object
   * the same layer and the same bar decide it, with three differences: no
   * door back to the object the reader is on, no Advanced (the object's own
   * is on the page), and a request that needs a choice only its page offers
   * (which existing record it means, the values a tool runs with) gets a
   * door to that page instead of the verbs (founder F5). Waiting, the change
   * is drawn with ONE line above the bar (who asked, when, the reason, the
   * note folded), never the requester chips or a reason section; a change
   * the object's own view carries (a document's text edit, an entity's
   * change: `changeInViewOf`) is drawn as that view. Decided, one line
   * (`objectDecided`).
   */
  place?: "request" | "object";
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
  /** Said by a deletion's and an install's card; the head names no space (founder, 17 Nov 2026). */
  workspaceName: string | null;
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
  const fields = reading.body.kind === "fields" ? reading.body.fields : null;
  /* An agent's ask to release a document version: one line, "Release this
     version?", and the bar's verbs named for it ("Release" / "Not now"). */
  const releaseAsk =
    reading.body.kind === "release" ? reading.body.release : null;
  /* Writes kept for later (a held-writes pack, a join's deferred writes): one
     row per write, never the payload drawn as a record ("Untitled", its day,
     its outcome ids). They sit at the top of the row's own `data`. */
  /* A cleanup pack (pod health): each item reviewed on its own, its
     decision written through the pod's per-item doors, its outcome and Undo
     once applied (`CleanupPackReview`). The pack's own Approve / Reject stay
     the decision bar's. An update pack (a batch update's items) is reviewed
     the same way, and so are many records to delete; its target is the
     pack's own id, no object to read. */
  const itemPack = !appConnect && isItemPackProposal(p);
  const cleanupPack = !itemPack
    ? null
    : isCleanupPack(p)
      ? deriveCleanupPackReview({ status, data: p.data }, new Date())
      : isDeletePack(p)
        ? deriveDeletePackReview({ status, data: p.data })
        : deriveUpdatePackReview({ status, data: p.data });
  const deferredWrites =
    appConnect || cleanupPack
      ? null
      : (deriveDeferredWritesReview(p.data) ??
        deriveDeferredWritesReview(payload));
  // An item list (held writes, a cleanup pack) IS the change.
  const itemList = !!deferredWrites || !!cleanupPack;
  // A document edit carries its own before / after: the reviewer reads the
  // change, not the request's JSON.
  const docChanges = appConnect || itemList ? null : documentChanges(payload);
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
      graph || itemPack || action === "create"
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
  /* The items an import filed for its left-out passages. One still dropped
     lives in the left-out list, never among the records; its link to its
     note is not drawn either. */
  const passageRefs = new Set(
    readImportLeftOut(p.data)?.items.flatMap((i) => (i.ref ? [i.ref] : []))
  );
  const stillOut = leftOutRefs(p.data);
  const hiddenRefs = new Set([...passageRefs].filter((r) => stillOut.has(r)));
  const graphItems =
    reviewGraph && !appConnect && !docChanges && !itemList
      ? compositeItems(
          hiddenRefs.size === 0
            ? reviewGraph
            : {
                ...reviewGraph,
                relations: reviewGraph.relations.filter(
                  (r) => !(r.sourceRef && hiddenRefs.has(r.sourceRef))
                ),
              },
          payload,
          defs.definitionsFor
        )
      : [];
  /* A request to turn skills on: each skill drawn whole (its code or
     instructions, what it can reach), never only the names the payload
     carries. */
  const turnsOn =
    !graph && !appConnect && !docChanges && !itemList
      ? (p.review as { turnsOn?: ProposalTurnsOn }).turnsOn
      : undefined;
  /* A tool run: the call it makes, every argument with its value — never the
     generic diff, which read it as "Untitled · Tool" and its arguments'
     names only (proposal 4b5e040e). */
  const toolRun =
    !graph && !appConnect && !docChanges && !itemList && !turnsOn
      ? reviewToolRun(p.review)
      : null;
  // The text changes made on a tool run's card, not yet sent.
  const [toolDrafts, setToolDrafts] = useState<Record<string, string>>({});
  const toolEdits = toolRun ? changedDrafts(toolRun, toolDrafts) : null;
  /* A text edit of a document, drawn inside the document on its own page
     while it waits (`changeInViewOf` "document"): each change decided on
     its own when its hunks are exact (`document-hunks-model.ts`), the
     reader's decisions kept here, sent by the bar. Only that body reads
     the document for its changes (`DocumentHunks`); its mount does not
     depend on the status, so the bar is not remounted when it decides. */
  const hunkDecisions = useHunkDecisions();
  const inlineEdit = useInlineDocumentEdit();
  const withHunks = (
    draw: (hunks: DocumentHunkReview | null) => ReactNode
  ): ReactNode =>
    place === "object" && !!docChanges && p.targetType === "document" ? (
      <DocumentHunks
        {...hunkDecisions}
        payload={payload}
        documentId={p.targetId}
        status={status}
        enabled={
          status === "pending" &&
          htmlReplaceCandidate(payload) === null &&
          // A partial approval revises the revision this page drew.
          renderedRevision(p) !== undefined
        }
      >
        {draw}
      </DocumentHunks>
    ) : (
      draw(null)
    );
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
  // An agent's ask to make, edit or archive a personality, from the reading.
  const personality =
    reading.body.kind === "personality" ? reading.body.personality : null;
  // An ask about a runbook kept by name: its key, space and words.
  const knowledgeKey =
    reading.body.kind === "knowledgeKey" ? reading.body.knowledgeKey : null;
  // An action on the outside world: drawn as a flow, from the reading.
  const outbound = reading.body.kind === "outbound" ? reading.body.flow : null;
  // An agent's ask to move a goal: the preview its mover would read.
  const movesTo = (payload as { movesTo?: unknown } | null)?.movesTo;
  const goalMove =
    p.targetType === "track" && typeof movesTo === "string" ? movesTo : null;
  const drafted: ProposedRecord[] =
    goalMove ||
    appConnect ||
    docChanges ||
    itemList ||
    toolRun ||
    move ||
    outbound ||
    releaseAsk ||
    personality ||
    knowledgeKey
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
        .map((r) =>
          p.proposalType === MARKET_INSTALL_PROPOSAL_TYPE
            ? installRequestRecord(r, {
                data: payload,
                workspaceId: p.workspaceId ? String(p.workspaceId) : null,
                spaceName: workspaceName,
              })
            : r
        )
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
  // The step a vault import's review stands on, once the person moved.
  const [vaultChosen, setVaultChosen] = useState<VaultStepKey | null>(null);
  // An import's left-out list: open or not, and whether its door was pressed.
  const [leftOutOpen, setLeftOutOpen] = useState(false);
  const [leftOutAsked, setLeftOutAsked] = useState(false);
  const leftOutShown = useCallback(() => setLeftOutAsked(false), []);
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
      : move?.pathChoice
        ? // A move of several steps: "Approve to Verified" or "Stop at Fixed".
          { kind: "path", choice: move.pathChoice }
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
    { status, data: p.data, sessionStatus: p.sessionStatus ?? null },
    { agentName, locale }
  );
  const verbsInFailedCard = failureOwnsVerbs(failureHandling);
  /* Not this reader's to decide (the pod's verdict): one sentence where the
     verbs would be, and no choice, edit or hand-over that only a decision
     sends. */
  const notTheirs = cannotDecide(p);
  /* On the object's page, a request that still needs a choice only its own
     page offers is decided there (F5): a door, never the verbs. */
  const decidesHere =
    !notTheirs &&
    (place === "request" ||
      decidesOnObject({
        mode: mode.kind,
        toolRun: toolRun !== null,
        stoppedOnTwins: stoppedOnTwins(run),
      }));
  /* A vault import waiting on its own page is reviewed in the order of the
     act (decision 99b638b1): its projects, then its views, then its records,
     one step at a time, ONE filled button each ("Next", then the bar's
     Approve). Anything else, or the same request decided, applying or
     stopped, is reviewed as before (`vaultReviewOf` null: the same body). */
  const vault =
    place === "request" &&
    status === "pending" &&
    actionable &&
    decidesHere &&
    !applying &&
    !stopped &&
    !verbsInFailedCard
      ? vaultReviewOf(p.data)
      : null;
  const vaultStep = vault ? currentVaultStep(vault.steps, vaultChosen) : null;
  const vaultNext =
    vault && vaultStep ? nextVaultStep(vault.steps, vaultStep) : null;
  // Its projects and views are their own steps: never drawn again as records.
  const vaultHeld = vault ? vaultRefs(vault.structure) : null;
  // The ONE head: who asked, for whom (never the reader's own name), the
  // session and the age, as one row of chips, each said once on the page.
  const viewerId = useViewerId();
  // An agent acting for the reader is said "for you", never "for <the
  // reader's own name>" (review 0d30741a): by user id, never a name against
  // an email.
  const principal = p.principal as ProposalPrincipalView | null | undefined;
  const forReader =
    principal?.kind === "delegated" &&
    !!viewerId &&
    (p as { subjectUserId?: string | null }).subjectUserId === viewerId;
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
  // A capture's summary: what its author says, under their name.
  const captureSays =
    reading.body.kind === "capture" ? captureNote(p.data, why.proposer) : null;
  const governanceReason = reasonMark(
    p.governanceReason,
    p.targetType,
    p.policyReason
  );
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
  const docLayer: ObjectLayerOp | null = docChanges
    ? htmlReplaceCandidate(payload)
      ? { op: "replace" }
      : { op: "update", changes: docChanges.length }
    : docText
      ? recordTextLayer(docText)
      : // A personality's words are its text too (none on an archive).
        personality && personality.act !== "archive"
        ? recordTextLayer(personalityRequestRecord(personality))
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
  /* On the object's own page every decided request is said as this one
     line (a session's or a playbook's too: without it the session page drew
     the whole request once decided, audit 7b470540 §2.2). */
  const decided =
    docLayer || landedEntity || place === "object"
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
          viewerUserId: viewerId,
          deciderUserId:
            (p as { reviewedBy?: string | null }).reviewedBy ?? null,
          revertable: p.revertable,
          viewerCanReview: (p as { viewerCanReview?: boolean | null })
            .viewerCanReview,
          rule: decidingRule(p.governanceRule, locale),
          kept:
            keptOfItems({
              proposalType: p.proposalType ? String(p.proposalType) : null,
              targetType: p.targetType ? String(p.targetType) : null,
              data: p.data,
              request: { data: p.request.data },
            }) ?? keptOfHunks(p.data),
        })
      : null;
  const decidedAt =
    (p as { reviewedAt?: string | Date | null }).reviewedAt ??
    (p as { updatedAt?: string | Date | null }).updatedAt ??
    null;
  /* Approved and landed, the request IS the object now: the document or the
     entity, drawn live as its own page draws it, its change folded under it.
     Pending, rejected or set aside, the request stays as it was asked. */
  const live: LiveObjectRef | null =
    // On the object's own page the reader is already on it (`place="object"`):
    // the decided line and the folded change, never the object inside itself.
    place === "object" || decided?.mark !== "approved"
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
  /* On the object's own page the reader is already on it: no door to it. */
  const objectDoor = place === "object" ? null : about;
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
  const leftOut = stillOut;
  // An update card's door to the row it rewrites, on its frame.
  const doors = updateDoorsOf(reviewGraph);
  const updateDoor = (ref: string) => {
    const door = doors.get(ref);
    return door ? (
      <UpdatedDoor
        updated={{ kind: door.kind, id: door.id }}
        kind={door.objectKind}
      />
    ) : undefined;
  };
  // One record's updates are ONE card (the pod's `refs`): its Leave out
  // writes each.
  const updateRefs = new Map(
    (reviewGraph?.updates ?? []).flatMap((u) =>
      u.refs && u.refs.length > 1 ? [[u.ref, u.refs] as const] : []
    )
  );
  const groups = recordGroups(
    records.filter((r) => !vaultHeld?.has(r.ref) && !hiddenRefs.has(r.ref)),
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
  const entityTarget = !graph && !itemPack && p.targetType === "entity";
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
  /* Waiting, on the object's own page, a change its view carries: drawn in
     the view's place with no request frame around it (the page's body is
     the object; `changeInViewOf`). */
  /* A board's shapes changed or removed: the board's own view draws it. */
  const boardRequest = {
    id: p.id,
    proposalType: p.proposalType ? String(p.proposalType) : null,
    targetType: p.targetType ? String(p.targetType) : null,
    targetId: p.targetId ?? null,
    data: p.data,
    request: { data: p.request.data },
  };
  const inView = changeInViewOf({
    place,
    status,
    documentEdit: !!docChanges && p.targetType === "document",
    htmlPage: htmlReplaceCandidate(payload) !== null,
    entityChange: entityFramed && action !== "create",
    boardChange: !graph && !itemPack && boardChangeOf(boardRequest) !== null,
  });
  /* The object's door sits on its frame while it is to decide. */
  const aboutDoor = objectDoor ? (
    <UpdatedDoor
      updated={objectDoor}
      kind={objectDoor.kind === "entity" ? defs.targetKind : null}
      // A waiting document edit: the page opens in review, on this change.
      changeId={
        status === "pending" && docChanges
          ? (proposalOpenTarget({ ...boardRequest, status })?.change ?? null)
          : null
      }
    />
  ) : undefined;
  /* An entity's change on its frame, or bare in its own view. */
  const entityEdge = (layer: ObjectLayerOp, node: ReactNode, key?: string) =>
    inView ? (
      <Fragment key={key}>{node}</Fragment>
    ) : (
      <ProposedFrame key={key} state={frame} layer={layer} aside={aboutDoor}>
        {node}
      </ProposedFrame>
    );
  /* The one object, framed: its door sits on the frame while it is to
     decide (once applied, the decided line carries it). */
  const inFrame = (node: ReactNode) =>
    docLayer && !inView ? (
      <ProposedFrame state={frame} layer={docLayer} aside={aboutDoor}>
        {node}
      </ProposedFrame>
    ) : (
      node
    );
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
  /* The entity's own renderer draws the change when its cell declared it
     draws a proposed state (frame contract v9): only the fields the request
     sets, read on the reader's floor; else the field list with its marks. */
  const rendered = (op: "update" | "delete" | "move" | "create") =>
    entityFramed
      ? proposedFrameState({
          changes: (p.review as { changes?: readonly ProposalChangeInput[] })
            .changes,
          op,
          move,
          target,
        })
      : null;
  const drawnBy = (proposed: ReturnType<typeof rendered>, own: ReactNode) => (
    <ProposedRendered
      entityId={p.targetType === "entity" ? (p.targetId ?? null) : null}
      profileSlug={defs.targetKind}
      workspaceId={p.workspaceId ? String(p.workspaceId) : null}
      title={p.targetName ? String(p.targetName) : ""}
      proposed={proposed}
    >
      {own}
    </ProposedRendered>
  );
  /* A document this request would CREATE is drawn by the document's own
     renderer while it waits (time-dimension plan 3c716c27 P1, founder 4 Dec
     2026): the person reads the real document, read-only, and decides it in
     place with this page's bar. Decided, the page draws the landed document
     (`LiveObject`) or the request as it was asked. */
  const drawDocumentFor =
    status === "pending" && singleObject
      ? (title: string | null) => (markdown: string, own: ReactNode) => (
          <ProposedDocumentRendered
            markdown={markdown}
            title={title}
            workspaceId={p.workspaceId ? String(p.workspaceId) : null}
          >
            {own}
          </ProposedDocumentRendered>
        )
      : null;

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

  /* A waiting deletion whose diff has no row: said from what the pod
     measured of it, so it is not decided blind (nor left with no bar). */
  const removal =
    actionable && records.length === 0 ? namedRemoval(p.review) : null;

  /* What is asked: the change view, drawn first while it is to decide, and
     folded once it is decided (or under the live object it landed on). */
  const hasChange =
    !!sessionUpdate ||
    !!stagesAfter ||
    !!appConnect ||
    itemList ||
    !!docChanges ||
    !!move ||
    !!toolRun ||
    !!outbound ||
    !!releaseAsk ||
    !!personality ||
    !!knowledgeKey ||
    !!goalMove ||
    !!removal ||
    records.length > 0;
  const changeView = (
    <>
      {goalMove && (
        <RequestedGoalMove
          proposalId={p.id}
          says={goalMove}
          pending={status === "pending"}
        />
      )}
      {releaseAsk && <ReleaseAsk release={releaseAsk} />}
      {personality &&
        inFrame(
          <PersonalityRequest request={personality} framed={!!docLayer} />
        )}
      {knowledgeKey && <KnowledgeKeyRequest request={knowledgeKey} />}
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
          <p className="type-caption text-foreground/90">{appConnect.access}</p>
          <ul className="flex flex-col gap-1">
            {appConnect.lines.map((line) => (
              <li
                key={line.workspaceId}
                className="type-caption text-foreground/80"
              >
                {line.text}
              </li>
            ))}
          </ul>
          <p className="type-meta text-foreground/75">
            {pt("review.keyAfterApprove")}
          </p>
        </Section>
      ) : cleanupPack ? (
        <CleanupPackReview proposalId={p.id} review={cleanupPack} />
      ) : deferredWrites ? (
        <DeferredWritesList review={deferredWrites} />
      ) : docChanges ? (
        inFrame(
          withHunks((hunks) => {
            const diffOf = (otherReadings: boolean) => (
              <DocumentUpdateChanges
                payload={payload}
                envelope={p.data}
                documentId={p.targetType === "document" ? p.targetId : null}
                workspaceId={p.workspaceId ? String(p.workspaceId) : null}
                status={status}
                actionable={actionable}
                regions={docChanges}
                fallback={<DocumentChanges changes={docChanges} />}
                // On the page's own page, while it waits: an HTML page is
                // drawn in its full-size frame there (decided, it folds).
                fill={place === "object" && !decided}
                // ...with no Before / After / Lines tabs: comparing versions
                // is the document's History (D1 v2).
                pageOnly={place === "object" && !decided}
                // Each change decided on its own, where this reader decides it.
                // The editor's "More" only reads: its marks decide.
                hunks={decidesHere && !otherReadings ? hunks : null}
                otherReadings={otherReadings}
              />
            );
            const diff = diffOf(false);
            // The document's own editor draws the edit when its page says it
            // draws the document (`InlineDocumentEditProvider`) and this
            // reader decides it here; the diff page is its fallback.
            return inlineEdit &&
              decidesHere &&
              actionable &&
              place === "object" &&
              status === "pending" &&
              p.targetType === "document" &&
              htmlReplaceCandidate(payload) === null ? (
              <ProposedDocumentEditRendered
                edit={inlineEdit}
                payload={payload}
                status={status}
                regions={docChanges}
                hunks={hunks}
                replaceDecisions={hunkDecisions.replace}
                readings={diffOf(true)}
              >
                {diff}
              </ProposedDocumentEditRendered>
            ) : (
              diff
            );
          })
        )
      ) : move && entityFramed ? (
        entityEdge(
          { op: "move" },
          drawnBy(
            rendered("move"),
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
          )
        )
      ) : move ? (
        <StatusMoveRow move={move} why={moveSays?.sentence ?? null} />
      ) : toolRun ? (
        <>
          {outbound && <OutboundFlowView flow={outbound} />}
          <ToolRunArguments
            run={toolRun}
            drafts={toolDrafts}
            onDraft={
              actionable && status === "pending" && decidesHere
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
                      drawDocument={
                        drawDocumentFor?.(record.title ?? null) ?? undefined
                      }
                    >
                      {twinsUnderCard && (
                        <div className="border-t border-foreground/[0.06] pt-3">
                          <TwinDoors
                            candidates={flatTwins}
                            truncated={duplicate?.check.truncated}
                          />
                        </div>
                      )}
                      <ChangedByNote
                        changes={importChangesOf(p.data, record.ref)}
                      />
                      {item &&
                        (actionable && decidesHere ? (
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
                        itemRefs={updateRefs.get(record.ref)}
                        door={updateDoor(record.ref)}
                        frame={frame}
                        // A passage made a record is left out again in
                        // the left-out list: its one door.
                        removable={
                          removable.has(record.ref) &&
                          !passageRefs.has(record.ref)
                        }
                        leftOut={leftOut.has(record.ref)}
                      >
                        {object}
                      </ProposedItem>
                    );
                  }
                  if (entityFramed) {
                    return entityEdge(
                      view.corner,
                      drawnBy(rendered(view.op), object(false)),
                      record.ref
                    );
                  }
                  return object(false);
                }}
              />
            ))}
          </div>
        )
      ) : removal ? (
        <ProposedFrame state={frame} layer={{ op: "delete" }}>
          <RemovalView removal={removal} spaceName={workspaceName} />
        </ProposedFrame>
      ) : null}
      {stagesAfter && p.targetId && (
        <ProposedStages
          playbookId={p.targetId}
          after={stagesAfter}
          frame={frame}
        />
      )}
    </>
  );
  /* The reason's ONE mark (its sentence on press), the computer that asked
     when the computer's pass decided, and an unchecked twin search: the same
     marks in the request's Why and on the object's one line. */
  const unchecked = duplicate?.check.status === "unchecked";
  const reasonMarks =
    (reason && !toolRun) || unchecked ? (
      <>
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
            className="text-[length:var(--synap-text-xs)] font-medium rq-ink underline underline-offset-2"
          >
            {reasonComputer.name}
          </Link>
        )}
        {unchecked && <DuplicateUnchecked />}
      </>
    ) : null;
  /* Why it needed approval: the reason's ONE mark, then the requester's own
     words, as theirs. */
  const whyView = ((reason && !toolRun) ||
    why.proposer ||
    captureSays ||
    duplicate?.check.status === "unchecked") && (
    <section aria-label={pt("review.why")} className="flex flex-col gap-3">
      {reasonMarks && (
        <div className="flex flex-wrap items-center gap-2">{reasonMarks}</div>
      )}
      {captureSays && (
        <RequesterNote text={captureSays} from={parts.actor?.name ?? null} />
      )}
      {why.proposer && <RequesterNote text={why.proposer} />}
    </section>
  );

  /* What it needs from you (B5): the hand-over, before the verbs that wait
     on it. A failed approval hands over in its own card. */
  const setupHandOver = status === "pending" &&
    setupBlock !== null &&
    !notTheirs && (
      <SetupHandOver
        proposalId={p.id}
        expectedRevision={renderedRevision(p) ?? 0}
        // The pod wrote the revision; the proposal is read again and its
        // Approve no longer waits.
        onHandedOver={() => undefined}
      />
    );

  /* Never the verbs over a change nothing draws (review 0d30741a must-fix
     1, 8a3cf0d7 must-fix 1): on EVERY layout, a waiting request whose
     change the page cannot draw gets no bar, so nobody approves what they
     cannot see. The pinned rule: `__tripwires__/no-blind-approve.test.ts`. */
  const blindChange =
    status === "pending" && !hasChange && !applying && inView !== "whiteboard";

  /* A vault import's Approve says what it applies: "Approve 41 of 46", the
     items not left out against all of them (the pod's dispositions). */
  const importQuality = place === "request" ? readImportQuality(p.data) : null;
  const importLeftOut = place === "request" ? readImportLeftOut(p.data) : null;
  const importCount =
    importQuality &&
    status === "pending" &&
    actionable &&
    decidesHere &&
    graph &&
    records.length > 0
      ? importApproveCount({
          refs: records.map((r) => r.ref),
          dispositions: (p.data as { dispositions?: unknown } | null)
            ?.dispositions,
          structure: vault?.structure ?? null,
          // A passage still left out is in its list, not an item.
          passageRefs,
        })
      : null;
  /* The passages still left out: while deciding, those the pod still holds
     dropped; once decided, as the decision recorded them. */
  const importLeftOutN = importLeftOut
    ? importLeftOutCount({
        items: importLeftOut.items,
        dispositions: (p.data as { dispositions?: unknown } | null)
          ?.dispositions,
        declined: status === "rejected" || status === "expired",
      })
    : 0;
  const importAdds = importCount
    ? importAdditions({
        records,
        dispositions: (p.data as { dispositions?: unknown } | null)
          ?.dispositions,
        structure: vault?.structure ?? null,
      })
    : [];
  const importVerbs = importCount
    ? {
        approve: pt("import.approveCount", {
          ticked: importCount.ticked,
          total: importCount.total,
        }),
      }
    : null;

  /* THE decision bar, the story's footer, pinned by its host. */
  const footer = blindChange ? null : (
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
        ) : notTheirs && actionable ? (
          <CannotDecide request={p} />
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
            {decidesHere ? (
              withHunks((hunks) => (
                <BarOf
                  releaseDocumentId={releaseAsk ? (p.targetId ?? "") : null}
                  proposal={p}
                  mode={mode}
                  undo={undo}
                  onDecided={onDecided}
                  resume={stopped}
                  stopTwins={stoppedOnTwins(run) ? run.twins : null}
                  setupBlock={status === "pending" ? setupBlock : null}
                  toolEdits={status === "pending" ? toolEdits : null}
                  hunks={status === "pending" ? hunks : null}
                  verbs={importVerbs}
                  // On the object the page draws its own line ("Approved by
                  // you · Undo") where the bar was: no toast saying it twice.
                  quietReceipt={place === "object"}
                />
              ))
            ) : (
              <DecideOnRequestPage proposalId={p.id} />
            )}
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
  );

  /* The change, as Now draws it: the change view (once it landed, the
     object it landed on, live, with the change folded under it), then what
     it turns on, the parts' edges and any record twin still owing a
     choice. The request page and the object page draw the same one. */
  /* A new project that is the twin of a space, or a space with a project's
     name: said above the change, while it can still be decided, and only to
     a person who can see that space (the pod answers per reader). */
  const doubles = actionable ? readPlaceDoubles(p) : [];
  const nowChange = (
    <>
      {fields && status === "pending" && (
        <RequestChange row={p} fields={fields} />
      )}
      {doubles.map((d) => (
        <p
          key={`${d.newName ?? ""}:${d.id}`}
          role="note"
          data-place-double={d.why}
          className="flex items-start gap-2 type-caption text-foreground"
        >
          <ShieldAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-warning"
            aria-hidden
          />
          <span>
            {doubles.length > 1 && d.newName ? `“${d.newName}”: ` : null}
            {pt(
              d.why === "doubles_space"
                ? "review.doublesSpace"
                : "review.doublesProject",
              { name: d.name }
            )}
          </span>
        </p>
      ))}
      <LiveOrChange live={live} hasChange={hasChange}>
        {changeView}
      </LiveOrChange>
      {turnsOn && turnsOn.unreadSkills > 0 && (
        <p className="type-caption text-foreground/80">
          {pt("review.turnsOnUnread", { n: turnsOn.unreadSkills })}
        </p>
      )}
      {/* Read from the tools as they are now, never from the request's words. */}
      {turnsOn?.tools?.map((tool) => (
        <p key={tool.id} className="type-caption text-foreground/80">
          {tool.hosts.length > 0
            ? pt("review.turnsOnTool", {
                name: tool.name,
                hosts: tool.hosts.join(", "),
              })
            : pt("review.turnsOnToolNoAddress", { name: tool.name })}
        </p>
      ))}
      {turnsOn?.unreadTools ? (
        <p className="type-caption text-foreground/80">
          {pt("review.turnsOnToolsUnread", { n: turnsOn.unreadTools })}
        </p>
      ) : null}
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
          {actionable && decidesHere ? (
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
    </>
  );

  /* Waiting, ON the object (rule 89d5beaa; audit 7b470540 §5): the page's
     body IS the change. A change the object's own
     view carries (`changeInViewOf`: a document's text, an entity's detail
     cell or fields) is drawn as that view; any other (a session's step, a
     skill's or a rule's text, an HTML page) keeps its own change view. Its
     metadata is ONE line above the bar (who asked, when, the reason's mark,
     the note folded), never the requester chips, a reason and note section
     or the request's story around it. A failed approval keeps its full card:
     it says what went wrong and how to fix it. A change that draws nothing
     gets no verbs (`EmptyChange`). */
  if (place === "object" && status === "pending") {
    return (
      <div
        {...(inView ? { "data-change-in-view": inView } : {})}
        data-change-on-object=""
        className="flex min-w-0 flex-col gap-4"
        {...(readsWide && !inView ? { [READS_WIDE_ATTR]: "" } : {})}
      >
        <div data-change-view="" className="flex min-w-0 flex-col gap-4">
          {inView === "whiteboard" ? (
            /* The board itself, the change drawn over it; the request's
               own body when its cell cannot draw one. */
            <ProposedBoardRendered
              proposal={boardRequest}
              leaveOut={actionable}
            >
              {hasChange ? nowChange : null}
            </ProposedBoardRendered>
          ) : hasChange ? (
            nowChange
          ) : (
            <EmptyChange proposalId={p.id} fields={fieldsView(p, payload)} />
          )}
        </div>
        {setupHandOver}
        <ChangeLine
          who={parts.actor?.name ?? null}
          at={headParts.at}
          ends={requestEndsLine(
            fateEndsAt((p as { fate?: ProposalFate | null }).fate)
          )}
          reason={reasonMarks}
          note={why.proposer ?? null}
        />
        {/* Never the verbs over a change nothing draws (`blindChange`): it is
          decided on the request's own page (`EmptyChange`'s door). A board
          change is drawn by the board, or by its own body. */}
        {blindChange && notTheirs && <CannotDecide request={p} />}
        {footer}
      </div>
    );
  }

  /* Decided, ON the object (rule 89d5beaa; audit 7b470540 §5): ONE line, who decided and when, with Undo while the pod
     can take it back. Never "What it made" (it listed the page's own object
     with a second "Needs you"), never "Start: …" (an offer about the
     object, not the request), never the request folded under it: the
     object's own page follows, and the request's details are one door
     away (`objectDecided: "details"`) or in the object's history line. */
  if (place === "object" && decided && status !== "approval_failed") {
    return (
      <div data-decided-on-object="" className="flex min-w-0 flex-col gap-1">
        <DecidedLine
          view={decided}
          proposalId={p.id}
          decidedAt={decidedAt}
          open={null}
          details={objectDecided === "details" ? p.id : null}
          takeFocus={objectDecided === "line"}
          onUndone={onDecided}
        />
      </div>
    );
  }

  /* A vault import's step before Records: the step's tick list and its one
     "Next" in the bar's place; Records is the body below, unchanged. */
  const vaultIndicator =
    vault && vaultStep ? (
      <VaultStepIndicator
        steps={vault.steps}
        current={vaultStep}
        onStep={setVaultChosen}
      />
    ) : null;
  const vaultBefore =
    vault && vaultStep && vaultStep !== "records" ? vaultStep : null;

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
          actionable &&
          !applying &&
          !flat &&
          !verbsInFailedCard &&
          !vaultBefore &&
          !notTheirs &&
          !blindChange ? (
            <p data-story-after="approve" className="type-caption">
              {rt("story.approveDoes", { change: heading })}
            </p>
          ) : undefined
        }
        footer={
          vaultBefore ? (
            <DecisionFooter
              className={`sticky ${barClassName}`}
              verbs={
                vaultNext ? (
                  <VaultNext onNext={() => setVaultChosen(vaultNext)} />
                ) : undefined
              }
            />
          ) : (
            footer
          )
        }
        depth={
          place === "object" ? undefined : (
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
          )
        }
      >
        {importQuality && (
          <ImportReviewHeader
            quality={importQuality}
            additions={importAdds}
            leftOutCount={importLeftOutN}
            onShowLeftOut={() => {
              // The list stands with the records: a vault step moves there.
              if (vault) setVaultChosen("records");
              setLeftOutOpen(true);
              setLeftOutAsked(true);
            }}
          />
        )}
        {vaultIndicator}
        {vault && vaultBefore ? (
          <VaultStepBody
            proposalId={p.id}
            step={vaultBefore}
            structure={vault.structure}
            dispositions={
              (p.data as { dispositions?: unknown } | null)?.dispositions
            }
          />
        ) : (
          <>
            {/* What it landed on is drawn live below: its door is the decided
                line's, never a "What it made" row repeating it. */}
            {!madeSubject &&
              !(live && (p.landed ?? []).every((o) => o.id === live.id)) && (
                <MadeSection landed={p.landed} />
              )}
            {objectDoor && !docLayer && !entityFramed && (
              <UpdatedDoor
                updated={objectDoor}
                kind={objectDoor.kind === "entity" ? defs.targetKind : null}
              />
            )}
            {decided && (
              <DecidedLine
                view={decided}
                proposalId={p.id}
                decidedAt={decidedAt}
                open={
                  place === "object"
                    ? null
                    : live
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

            {/* The change first; once it landed, the object it landed on, live,
                with the change folded under it. A waiting change nothing draws
                says so, with the fields it changes, and no verbs. */}
            {blindChange ? (
              <EmptyChange
                proposalId={p.id}
                fields={fieldsView(p, payload)}
                onItsPage
              />
            ) : (
              nowChange
            )}
            {importLeftOut && (
              <ImportLeftOut
                leftOut={importLeftOut}
                count={importLeftOutN}
                open={leftOutOpen}
                onOpenChange={setLeftOutOpen}
                reveal={leftOutAsked}
                onRevealed={leftOutShown}
                decide={
                  status === "pending" && actionable && decidesHere && graph
                    ? { proposalId: p.id, dropped: stillOut }
                    : null
                }
              />
            )}
            {/* No bar stands over a change nothing draws, so the reason has
                no bar to stand in: said here. */}
            {blindChange && notTheirs && <CannotDecide request={p} />}
            {/* Reject alone: nobody approves what the page cannot draw. */}
            {blindChange && !notTheirs && (
              <BarOf
                releaseDocumentId={null}
                proposal={p}
                mode={{ kind: "plain" }}
                undo={undo}
                onDecided={onDecided}
                rejectOnly
              />
            )}

            {/* Why: ONE mark (its sentence on press), then the requester's own
              words, as theirs. Worded for every status: an approved proposal
              still needed approval. */}
            {whyView}

            {/* What it needs from you (B5): the hand-over, before the verbs that
              wait on it. A failed approval hands over in its own card below. */}
            {setupHandOver}

            {/* An approved request says what of it did not apply, and why
              (the pod's receipt), never a silent skip. */}
            {(status === "approved" || status === "auto_approved") && (
              <NotApplied data={p.data} graph={reviewGraph} />
            )}

            {/* A failed approval says why, and offers the fix the pod found
              (decision fa6c8833), before the verbs. */}
            {status === "approval_failed" && (
              <FailedApproval
                proposalId={p.id}
                expectedRevision={renderedRevision(p) ?? 0}
                reason={
                  typeof (p as { rejectionReason?: unknown })
                    .rejectionReason === "string"
                    ? (p as { rejectionReason: string }).rejectionReason
                    : null
                }
                onDecided={onDecided}
                data={p.data}
                graph={reviewGraph}
                handling={failureHandling}
                notTheirs={notTheirs}
              />
            )}
          </>
        )}
      </RequestStoryView>
    </div>
  );
}
