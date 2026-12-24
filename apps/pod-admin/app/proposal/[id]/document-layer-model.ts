/**
 * A request about a DOCUMENT drawn as the document itself (wave 7 slice 1,
 * design fe9803a4 §2.3, §2.5, §3.4): pod admin's words for the proposed
 * layer, and its text diff. The model (the frame, the corner mark's op, who
 * decided it, the object's own text) is the shared one,
 * `@synap-core/types/proposals/readings` (`object.ts`, `object-text.ts`,
 * moved there in slice 6a); this file says it in the page's catalog:
 *
 *   corner mark  what the request does to the object, in words;
 *   decided line "Approved by you · 5 min ago · Undo · Open", never the
 *                request's imperative verb once it applied;
 *   text pair    an object whose one text is the object, diffed with
 *                `@synap-core/markdown-core` (the types package depends on
 *                nothing it could diff with).
 */

import {
  decidedLine,
  fenceFrontMatter,
  objectTextPath,
  type ObjectLayerOp,
} from "@synap-core/types/proposals/readings";
import {
  hasChanges,
  textChanges,
  type TextChange,
} from "../../_lib/object/content/document-changes-model";
import { proposalPageT } from "./copy";

/** The corner mark's words, from the page's catalog. */
export function cornerMarkWords(layer: ObjectLayerOp): string {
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
  /**
   * "Kept 2 of 3": approved with some of its items left out (a board
   * change's shapes, `keptOfItems`). Absent when it applied whole.
   */
  kept?: string;
}

/**
 * The one line a decided request shows above its object, in the page's
 * words, or null for a status it does not cover. Who decided it and whether
 * Undo is offered are the shared `decidedLine`'s.
 */
export function decidedLineOf(
  input: Parameters<typeof decidedLine>[0] & {
    /** Approved with items left out (`keptOfItems`). */
    kept?: { kept: number; of: number } | null;
  }
): DecidedLineView | null {
  const line = decidedLine(input);
  if (!line) return null;
  const t = proposalPageT();
  const by = line.by;
  const words =
    line.mark === "approved"
      ? by.kind === "you"
        ? t("decided.approvedByYou")
        : by.kind === "person"
          ? t("decided.approvedBy", { who: by.name })
          : by.kind === "your-rule" && line.rule
            ? t("decided.approvedByYourRule", { rule: line.rule.name })
            : by.kind === "rule"
              ? t("decided.approvedByRule")
              : t("decided.approved")
      : by.kind === "you"
        ? t("decided.rejectedByYou")
        : by.kind === "person"
          ? t("decided.rejectedBy", { who: by.name })
          : t("decided.rejected");
  return {
    mark: line.mark,
    words,
    undo: line.undo,
    rule: line.rule,
    ...(line.mark === "approved" && input.kept
      ? {
          kept: t("decided.kept", { kept: input.kept.kept, of: input.kept.of }),
        }
      : {}),
  };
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
