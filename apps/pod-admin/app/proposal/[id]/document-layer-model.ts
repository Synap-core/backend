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
import {
  hasChanges,
  textChanges,
  type ChangeLine,
  type TextChange,
} from "../../_lib/object/content/document-changes-model";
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

/**
 * What the request does to the object: the frame's corner mark (a document,
 * and since slice 2 an entity: its status moved, or it is removed).
 */
export type DocumentLayerOp =
  | { op: "create" }
  | { op: "update"; changes: number }
  /** A whole page replaced by another (an HTML page's new version). */
  | { op: "replace" }
  /** An entity's status moved. */
  | { op: "move" }
  /** An entity removed. */
  | { op: "delete" };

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
    case "move":
      return t("frame.move");
    case "delete":
      return t("frame.delete");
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
  /**
   * The person's rule that decided it ("Approved by your rule '…'"), named
   * from the receipt's `_autoApprove.governanceRuleId`: the line offers to
   * take it back and to open it. Null when no named rule decided it.
   */
  rule: { id: string; name: string } | null;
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
  /** The rule that let it run, already named (`alwaysRuleName`). */
  rule?: { id: string; name: string | null } | null;
}): DecidedLineView | null {
  const t = proposalPageT();
  const applied = isApplied(input.status);
  if (!applied && input.status !== "rejected") return null;
  const who = input.who;
  const you =
    who?.kind === "decided" &&
    !!input.identity &&
    who.name === input.identity.trim();
  const rule =
    applied && who?.kind === "rule" && input.rule?.name
      ? { id: input.rule.id, name: input.rule.name }
      : null;
  let words: string;
  if (applied) {
    words = you
      ? t("decided.approvedByYou")
      : who?.kind === "decided" && who.name
        ? t("decided.approvedBy", { who: who.name })
        : rule
          ? t("decided.approvedByYourRule", { rule: rule.name })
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
    rule,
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

/* ── A TEXT PAIR: an object whose one text is the object (slice 1b) ─────────
   A rule or a skill IS its instruction text: an edit to it is drawn like a
   Markdown document's (design fe9803a4 slice 1b), the text itself in the
   proposed frame with its changes inline. Unlike a document, both sides ride
   the request's own row (`review.changes`, path `body`: `before` read by the
   pod while it is to decide), so nothing is read live. */

/** Which field holds the text that IS the object, per kind. */
const OBJECT_TEXT_PATH: Readonly<Record<string, string>> = {
  skill: "body",
};

/**
 * What runs, when a request carries it: a code skill or a card is its code,
 * read line by line first, and its `body` stays one field beside it.
 */
const RUNNABLE_PATHS: ReadonlySet<string> = new Set(["code", "rendererSource"]);

/**
 * The request's field that is the object's own text (an instruction skill's
 * or a rule's `body`), or null: another kind, or a request carrying code.
 */
export function objectTextPath(
  kind: string | null | undefined,
  changes: readonly { path: string }[] | undefined
): string | null {
  const path = kind ? OBJECT_TEXT_PATH[kind] : undefined;
  if (!path) return null;
  return (changes ?? []).some((c) => RUNNABLE_PATHS.has(c.path)) ? null : path;
}

/** The kind's text is the object: read whole, and before any other field. */
export function textIsObject(kind: string | null | undefined): boolean {
  return !!kind && kind in OBJECT_TEXT_PATH;
}

/**
 * A rule's YAML front matter (`---` … `---` opening the text) drawn as the
 * code it is: read as Markdown, its `---` became a rule line and a heading
 * and its globs turned bold.
 */
export function fenceFrontMatter(text: string): string {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
    text
  );
  if (!m) return text;
  const rest = text.slice(m[0].length).replace(/^\s*\n/, "");
  return `\`\`\`yaml\n${m[1]}\n\`\`\`\n${rest ? `\n${rest}` : ""}`;
}

/**
 * One text, both sides on the request's row, as the document layer reads it:
 *   whole   a create's text, or an update whose `before` the pod did not
 *           send (it read nothing, or the change already applied): drawn
 *           whole, as a create would be;
 *   change  an update with both sides: the whole text, changes in place.
 * Null when there is no text to draw (a removal, an empty text, no change).
 */
export type TextPair = { whole: string } | { change: TextChange };

export function textPairOf(input: {
  op: "create" | "update" | "delete";
  before: unknown;
  after: unknown;
}): TextPair | null {
  const { op, before, after } = input;
  if (op === "delete" || typeof after !== "string" || after.trim() === "") {
    return null;
  }
  const next = fenceFrontMatter(after);
  if (op === "create" || typeof before !== "string" || before.trim() === "") {
    return { whole: next };
  }
  const prior = fenceFrontMatter(before);
  const lines = textChanges(prior, next);
  return hasChanges(lines)
    ? { change: { before: prior, after: next, lines } }
    : null;
}

/** How many places a text changes: each run of changed blocks is one. */
export function changeRuns(lines: readonly ChangeLine[]): number {
  let runs = 0;
  let inRun = false;
  for (const line of lines) {
    const changed = line.op !== "same";
    if (changed && !inRun) runs += 1;
    inRun = changed;
  }
  return runs;
}

/**
 * The layer a record carrying its text is drawn as: a create's text is new,
 * an update with both sides is its changes, an update known only by its new
 * text is a new version. Null when the record carries no text.
 */
export function recordTextLayer(record: {
  op: "create" | "update" | "delete";
  body?: string;
  bodyChange?: TextChange;
}): DocumentLayerOp | null {
  if (record.bodyChange) {
    return { op: "update", changes: changeRuns(record.bodyChange.lines) };
  }
  if (record.body === undefined) return null;
  return record.op === "create" ? { op: "create" } : { op: "replace" };
}

/**
 * The request carries the object's own text (a rule's or a skill's body) the
 * layer draws: the header then names the object once it applied, as a
 * document's does (`documentLayerTitle`).
 */
export function carriesObjectText(input: {
  kind: string | null | undefined;
  action: string;
  changes:
    readonly { path: string; before?: unknown; after?: unknown }[] | undefined;
}): boolean {
  const op =
    input.action === "create" || input.action === "delete"
      ? input.action
      : "update";
  const path = objectTextPath(input.kind, input.changes);
  return (input.changes ?? []).some(
    (c) =>
      c.path === path &&
      textPairOf({ op, before: c.before, after: c.after }) !== null
  );
}
