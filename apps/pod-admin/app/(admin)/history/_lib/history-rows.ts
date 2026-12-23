/**
 * Historique's rows: one decided request, in the client's words (audit abbc7a19 PA-D-17).
 * Pure; `history-list.tsx` only draws it.
 *
 * - The title says what HAPPENED (the vocabulary's past mood: "Created
 *   contact Léa", never the imperative a pending request reads).
 * - Who asked (the actor's name, the ONE requester derivation) and who
 *   decided or ended it: the one who-line (`proposalWho`), shared with the
 *   browser, so an expiry never reads "Decided by" anyone.
 * - Undo is offered only where the pod says the effect can still be undone
 *   (`revertable`, computed by the same planner `proposals.revert` runs) and
 *   the viewer may decide it; an applied change that cannot be undone says
 *   so instead of offering nothing.
 * - Every row is a door: on the object it changed or made, the change drawn
 *   there with its decided line (`proposalOpenPath`, the ONE rule, founder
 *   7 Dec 2026); else the decision's own page, with its receipt.
 */

import { describeHeldWritesProposal } from "@synap-core/types/proposals/deferred-writes";
import { describeDevDeployProposal } from "@synap-core/types/proposals/dev-deploy";
import { describeVerbRunProposal } from "@synap-core/types/proposals/capability-run";
import {
  buildObjectActionTitle,
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import {
  proposalWho,
  type ProposalWho,
} from "@synap-core/types/proposals/ended";
import type { StatusKind } from "../../components/status-pill";
import type { WorkEntry } from "@synap-core/types/work-view";
import { decisionEntry } from "../../../_lib/timeline/timeline-model";
import {
  proposalHeading,
  proposalSubjectKind,
  proposalSubjectName,
} from "@synap-core/types/proposals/readings";
import {
  proposalOpenPath,
  proposalRequesterParts,
  type ProposalOpenFacts,
  type ProposalRequesterFacts,
} from "@synap-core/types/proposals";

/** The `proposals.list` fields a row reads, structurally. */
export interface HistoryProposal extends ProposalRequesterFacts {
  id: string;
  status: string;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  /** The changed entity's own kind, as the pod read it. */
  targetProfileSlug?: string | null;
  /** The pod's resolved refs, where an id-only target finds its name. */
  objectRefs?: unknown;
  data?: unknown;
  request?: { data?: unknown } | null;
  /** What its approval made that the viewer may open (`proposals.list`). */
  landed?: ProposalOpenFacts["landed"];
  workspaceName?: string | null;
  approverName?: string | null;
  reviewedAt?: Date | string | null;
  updatedAt?: Date | string | null;
  revertable?: boolean;
  viewerCanReview?: boolean;
}

/** Status → pill colour only; the word comes from the vocabulary. */
const STATUS_TONE: Readonly<Record<string, StatusKind>> = {
  approved: "healthy",
  auto_approved: "healthy",
  rejected: "down",
  approval_failed: "stale",
};

const APPLIED = new Set(["approved", "auto_approved"]);

/**
 * `available`: Undo is offered. `permanent`: the change is applied and the
 * pod says it cannot be undone, so the row says so. `none`: nothing to undo
 * (rejected, withdrawn, failed, reverted).
 */
export type HistoryUndo = "available" | "permanent" | "none";

export interface HistoryRow {
  id: string;
  title: string;
  status: string;
  statusLabel: string;
  tone: StatusKind;
  /** The object's kind, as a noun ("Contact"). */
  kindLabel: string;
  targetType: string | null;
  /** The name of who asked (an agent, an app, a person); null when unknown. */
  askedBy: string | null;
  /**
   * Who decided or ended it, as one sentence ("Decided by Alice", "Withdrawn
   * by Scout"); null when it names nobody (an expiry) or would only repeat
   * "Asked by" (a failed receipt nobody approved).
   */
  who: ProposalWho | null;
  decidedAt: Date | string | null;
  space: string | null;
  undo: HistoryUndo;
  /**
   * The row's door: the object it changed or made, the change drawn there
   * (`proposalOpenPath`); else the decision's own page and its receipt.
   */
  href: string;
  /** The door leads to the object, not to the decision's own page. */
  onObject: boolean;
  /** The row as the ONE timeline entry (`entryOf`): what the list draws. */
  entry: WorkEntry;
}

function pastTitle(p: HistoryProposal): string {
  const payload = p.request?.data ?? p.data;
  const { heading, appConnect } = proposalHeading(p, payload);
  // An app's access request and an agent's held writes have their own
  // sentence (the one the request read); every other decision says what
  // happened.
  if (
    appConnect ||
    describeHeldWritesProposal({
      targetType: p.targetType,
      proposalType: p.proposalType,
      targetName: p.targetName,
      agentName: p.agentActorName,
      data: payload,
    })
  ) {
    return heading;
  }
  const deploy = describeDevDeployProposal({
    proposalType: p.proposalType,
    data: payload,
  });
  // The act as a record ("Push of a524c103 to main in …"): the row's status
  // mark says whether it was approved, rejected or withdrawn, so the title
  // never claims "Approved" for a row that was not.
  if (deploy) return deploy.recordTitle;
  // A ship verb's run, as a record ("Merge of app-bases#12 into main at …").
  const verbRun = describeVerbRunProposal({
    proposalType: p.proposalType,
    data: payload,
  });
  if (verbRun) return verbRun.recordTitle;
  // The object by its kind and its name ("Updated Decision “Ship Monday”"),
  // never "Updated Session" five times (review 0d30741a).
  return buildObjectActionTitle({
    action: String(p.proposalType ?? "change"),
    objectKind: subjectKindOf(p),
    objectName: proposalSubjectName(p, payload) ?? undefined,
    mood: "past",
  });
}

/** The kind of object a decision was about: the one reading, never "Entity". */
function subjectKindOf(p: HistoryProposal): string {
  return p.targetType
    ? proposalSubjectKind(
        { ...p, targetType: String(p.targetType) },
        p.request?.data ?? p.data
      )
    : "";
}

function whoOf(p: HistoryProposal, askedBy: string | null): ProposalWho | null {
  const who = proposalWho(p);
  // "Asked by" already names the agent a failed receipt would name.
  return who?.kind === "asked" && who.name === askedBy ? null : who;
}

function undoOf(p: HistoryProposal): HistoryUndo {
  if (!APPLIED.has(p.status)) return "none";
  if (!p.revertable) return "permanent";
  // The pod re-checks the authority on revert; a row the viewer may not
  // decide never offers a button that would only be refused.
  return p.viewerCanReview === false ? "none" : "available";
}

export function historyRow(p: HistoryProposal): HistoryRow {
  const askedBy = proposalRequesterParts(p).actor?.name ?? null;
  const title = pastTitle(p);
  const who = whoOf(p, askedBy);
  const decidedAt = p.reviewedAt ?? p.updatedAt ?? null;
  const objectPath = proposalOpenPath(p);
  return {
    id: p.id,
    title,
    status: p.status,
    statusLabel: resolveStatusLabel(p.status),
    tone: STATUS_TONE[p.status] ?? "unknown",
    kindLabel: resolveObjectNoun(subjectKindOf(p) || null),
    targetType: p.targetType ?? null,
    askedBy,
    who,
    decidedAt,
    space: p.workspaceName ?? null,
    undo: undoOf(p),
    href: objectPath ?? `/proposal/${encodeURIComponent(p.id)}`,
    onObject: objectPath !== null,
    entry: decisionEntry({
      id: p.id,
      status: p.status,
      proposalType: p.proposalType ?? null,
      targetType: p.targetType ?? null,
      title,
      decidedAt,
      decidedBy: who?.kind === "decided" ? who.name : null,
      askedBy,
    }),
  };
}

/** The decided requests of a `proposals.list` page, newest first as read. */
export function historyRows(items: readonly HistoryProposal[]): HistoryRow[] {
  return items.filter((p) => p.status !== "pending").map(historyRow);
}
