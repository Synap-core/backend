/**
 * A request about a DOCUMENT drawn as the document itself (wave 7 slice 1,
 * design fe9803a4 §2.3, §2.5, §3.4): the rules the request page follows, kept
 * pure and local to pod admin until the shared `object` reading lands in
 * `@synap-core/types/proposals/readings` (slice 0).
 *
 *   frame        proposed (dashed accent: your call), applied (no outline:
 *                the object is real), set aside (muted dashed: it never
 *                happened);
 *   corner mark  what the request does to the document, glyph and words;
 *   decided line "Approved by you · 5 min ago · Undo · Open", never the
 *                request's imperative verb once it applied;
 *   title        once applied, the document's own name.
 */

import type { ProposalWho } from "@synap-core/types/proposals/ended";
import { proposalPageT } from "./copy";

/** A request whose change is now in the pod. */
export function isApplied(status: string): boolean {
  return status === "approved" || status === "auto_approved";
}

export type FrameState = "proposed" | "applied" | "set-aside";

/** How the frame around the document is drawn for this status. */
export function frameStateOf(status: string, actionable: boolean): FrameState {
  if (isApplied(status)) return "applied";
  return actionable ? "proposed" : "set-aside";
}

/** What the request does to the document: the frame's corner mark. */
export type DocumentLayerOp =
  | { op: "create" }
  | { op: "update"; changes: number }
  /** A whole page replaced by another (an HTML page's new version). */
  | { op: "replace" };

/** The corner mark's words, from the page's catalog. */
export function cornerMarkWords(layer: DocumentLayerOp): string {
  const t = proposalPageT();
  switch (layer.op) {
    case "create":
      return t("frame.create");
    case "replace":
      return t("frame.replace");
    case "update":
      return t("frame.update", { n: layer.changes });
  }
}

/**
 * The page header's title: what approving WILL do while it is to decide, the
 * document's own name once it applied (no "Create…" verb on a thing that
 * exists). Unnamed, the request's title stays.
 */
export function documentLayerTitle(input: {
  status: string;
  requestTitle: string;
  name: string | null;
}): string {
  const name = input.name?.trim();
  return isApplied(input.status) && name ? name : input.requestTitle;
}

export interface DecidedLineView {
  /** Which mark leads it: a check for an applied change, a cross for a refusal. */
  mark: "approved" | "rejected";
  /** "Approved by you", "Rejected by Grace Hopper", "Approved by a standing rule". */
  words: string;
  /** Whether the line offers Undo (the pod can take it back, and may for you). */
  undo: boolean;
}

/**
 * The one line a decided document request shows above the document, or null
 * for a status it does not cover (withdrawn, expired, failed: those keep
 * their own end line). Undo is offered only while the pod says the change can
 * be undone (`revertable`, the revert planner) and the viewer may decide it.
 */
export function decidedLineOf(input: {
  status: string;
  who: ProposalWho | null;
  /** Who the reader is signed in as: their own decision reads "you". */
  identity?: string | null;
  revertable: boolean | null | undefined;
  viewerCanReview?: boolean | null;
}): DecidedLineView | null {
  const t = proposalPageT();
  const applied = isApplied(input.status);
  if (!applied && input.status !== "rejected") return null;
  const who = input.who;
  const you =
    who?.kind === "decided" &&
    !!input.identity &&
    who.name === input.identity.trim();
  let words: string;
  if (applied) {
    words = you
      ? t("decided.approvedByYou")
      : who?.kind === "decided" && who.name
        ? t("decided.approvedBy", { who: who.name })
        : who?.kind === "rule"
          ? t("decided.approvedByRule")
          : t("decided.approved");
  } else {
    words = you
      ? t("decided.rejectedByYou")
      : who?.kind === "decided" && who.name
        ? t("decided.rejectedBy", { who: who.name })
        : t("decided.rejected");
  }
  return {
    mark: applied ? "approved" : "rejected",
    words,
    undo:
      applied && input.revertable === true && input.viewerCanReview !== false,
  };
}

/**
 * Past the receipt's Undo window, an Undo asks once before it runs
 * (design F4): a press minutes later is less likely to be meant.
 */
export function undoNeedsConfirm(
  decidedAt: string | Date | null | undefined,
  now: number,
  windowMs: number
): boolean {
  if (!decidedAt) return true;
  const at = new Date(decidedAt).getTime();
  if (Number.isNaN(at)) return true;
  return now - at > windowMs;
}

/**
 * The document an applied request made or changed: the landed document row,
 * else the request's own target when it is a document. Null while it has not
 * applied: nothing exists to read or open yet (a create's id is not a door).
 */
export function landedDocumentOf(input: {
  status: string;
  landed: readonly { id: string; kind: string }[] | null | undefined;
  targetType: string | null | undefined;
  targetId: string | null | undefined;
}): string | null {
  if (!isApplied(input.status)) return null;
  const row = (input.landed ?? []).find((o) => o.kind === "document");
  if (row) return row.id;
  return input.targetType === "document" && input.targetId
    ? input.targetId
    : null;
}
