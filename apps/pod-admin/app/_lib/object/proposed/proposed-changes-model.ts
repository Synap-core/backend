/**
 * The changes waiting on ONE object, as its page draws them (wave 7 slice 4,
 * design fe9803a4 §3.2 / §3.3, founder F5 and F6). Pure.
 *
 *   - which requests wait: `proposals.list({ targetId, status: "pending" })`
 *     (the read the object's history line makes, so the two share one
 *     answer), drawn OLDEST FIRST, one at a time, never merged;
 *   - whether two of them touch the same part of the object (a field, a
 *     section of a document, a board's shape): then the chip says they
 *     overlap;
 *   - whether the object page can decide the one shown: a request that
 *     still needs a choice only its request page offers (which existing
 *     record it means, the values a tool runs with) gets a door there
 *     instead of the verbs.
 */

import {
  isProposalApplied,
  proposalOpenTarget,
  resolveProposalAction,
} from "@synap-core/types/proposals";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { boardChangeOf } from "@synap-core/types/whiteboard";
import type { DecisionMode } from "../../request/decision-bar";
import { documentChanges } from "../content/document-changes-model";

/** The slice of a `proposals.list` row the door reads. */
export interface PendingChange {
  id: string;
  createdAt?: Date | string | null;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  /** The space the request is filed in (a create's space to be). */
  workspaceId?: string | null;
  data?: unknown;
  request?: { data?: unknown; summary?: string | null } | null;
  agentUserId?: string | null;
  agentActorName?: string | null;
  authorName?: string | null;
  principal?: unknown;
}

/** How many waiting changes one read takes; more says "More than N". */
export const PENDING_READ = 10;

/** The read the object page and its history line share (one cache entry). */
export function pendingChangesInput(targetId: string) {
  return { targetId, status: "pending" as const, limit: PENDING_READ };
}

const at = (c: PendingChange): number => {
  const t = c.createdAt ? new Date(c.createdAt).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** Oldest first (the list answers newest first); ties keep the id order. */
export function oldestFirst(items: readonly PendingChange[]): PendingChange[] {
  return [...items].sort((a, b) => at(a) - at(b) || a.id.localeCompare(b.id));
}

/**
 * The top-level fields a change sets that are the OBJECT's own (its name,
 * its text, its status, a session's step and outputs): two requests that
 * set the same one overlap. Anything else in a payload is how the request
 * travels (ids, the space, a duplicate check), never a part of the object.
 */
const OBJECT_FIELDS: ReadonlySet<string> = new Set([
  "title",
  "name",
  "description",
  "content",
  "status",
  "goal",
  "currentStage",
  "criteria",
  "expectedOutputs",
  "stages",
]);

function payloadOf(c: PendingChange): Record<string, unknown> | null {
  const p = c.request?.data ?? c.data;
  return p && typeof p === "object" && !Array.isArray(p)
    ? (p as Record<string, unknown>)
    : null;
}

/**
 * The parts of the object one change touches: a document's sections (by
 * their id, else the text they replace), an entity's fields, the object's
 * own top-level fields. An unreadable payload touches nothing it can name:
 * no overlap is claimed from it.
 */
export function changedParts(c: PendingChange): Set<string> {
  const parts = new Set<string>();
  // A board change touches its shapes (`boardChangeOf`): two requests on
  // one shape overlap.
  const board = boardChangeOf(c);
  if (board) {
    for (const f of board.fields) parts.add(`board:${f.path}`);
    return parts;
  }
  const payload = payloadOf(c);
  if (!payload) return parts;
  const regions = documentChanges(payload);
  if (regions) {
    for (const r of regions)
      parts.add(
        r.key.startsWith("region-")
          ? `text:${r.before.trim()}`
          : `section:${r.key}`
      );
    return parts;
  }
  const properties = payload.properties;
  if (properties && typeof properties === "object") {
    for (const key of Object.keys(properties)) parts.add(`field:${key}`);
  }
  for (const key of Object.keys(payload)) {
    if (OBJECT_FIELDS.has(key)) parts.add(`field:${key}`);
  }
  return parts;
}

/** The ids of the waiting changes that touch a part another one touches. */
export function overlapping(items: readonly PendingChange[]): Set<string> {
  const out = new Set<string>();
  const parts = items.map((c) => ({ id: c.id, parts: changedParts(c) }));
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i]!;
      const b = parts[j]!;
      if ([...a.parts].some((p) => b.parts.has(p))) {
        out.add(a.id);
        out.add(b.id);
      }
    }
  }
  return out;
}

/**
 * Whether the object page may draw the verbs for this request (F5): not
 * while it needs a choice its request page offers. A twin (which existing
 * record it means, `DecisionMode` other than plain or a path, or a stopped approval
 * that met existing records) and a tool run (the values it runs with) are
 * decided there.
 */
export function decidesOnObject(args: {
  mode: DecisionMode["kind"];
  toolRun: boolean;
  stoppedOnTwins: boolean;
}): boolean {
  // A move of several steps: the same bar draws its Stop at verbs here too.
  return (
    (args.mode === "plain" || args.mode === "path") &&
    !args.toolRun &&
    !args.stoppedOnTwins
  );
}

/** Which waiting change is shown: the picked one while it still waits, else the oldest. */
export function shownChange(
  items: readonly PendingChange[],
  picked: string | null
): PendingChange | null {
  return items.find((c) => c.id === picked) ?? items[0] ?? null;
}

/**
 * What `?change=<id>` opens on an object's page (`/proposal/<id>` sends a
 * request about one object there). Still waiting: the change drawn in place
 * (the picker's own panel). Anything else (decided, withdrawn, a request the
 * list did not return): the request itself above the object, which draws its
 * decided line with the change folded. Nothing while the waiting list is
 * still being read, or when the address names no change.
 */
export type OpenedChange =
  | { kind: "none" }
  | { kind: "waiting"; id: string }
  | { kind: "decided"; id: string };

export function openedChange(
  changeId: string | null,
  read: { status: "loading" | "failed" | "ok"; ids: readonly string[] }
): OpenedChange {
  if (!changeId || read.status === "loading") return { kind: "none" };
  return read.ids.includes(changeId)
    ? { kind: "waiting", id: changeId }
    : { kind: "decided", id: changeId };
}

/**
 * Which object VIEW draws a waiting change INSIDE it (founder, 7 Dec 2026:
 * "the link to an update is a link to the view with, inside of it, the
 * update"; audit abacf276 slices S3 and S5). On the object's own page, a
 * change of that object the page's body can carry is drawn there, in the
 * body's place: the object as the change would leave it, its marks where they
 * apply, the decision bar on the page. No request around it.
 *
 *   document  a text document's edit (Markdown, plain text): the document
 *             itself, inserted and removed text marked where it applies
 *             (`InlineDocument` over the live body, the one placing of
 *             `place-regions.ts`). A stored HTML page's whole-page rewrite is
 *             not this: its page runs in its own frame (`HtmlPagesPanel`).
 *   entity    one entity's fields changed, or its status moved: its detail,
 *             drawn by its kind's detail cell when that cell declared the
 *             `proposed` input (frame contract v9), else the shared field
 *             layer (the object reading, `ProposedObject`).
 *   whiteboard a board's shapes changed or removed (`update_shapes`,
 *             `delete_shapes`, `boardChangeOf`): the board itself, drawn by
 *             its renderer cell with the change over it when that cell
 *             declared the `proposed` input, else the request's own body.
 *   null      everything else (a decided request, a failed approval, a
 *             capture, a session, a create, an action outside, a board
 *             placement): the request's own body on the object, as before.
 */
export type ChangeInView = "document" | "entity" | "whiteboard";

export function changeInViewOf(args: {
  place: "request" | "object";
  status: string;
  /** A document's text edit (`documentChanges` read regions from it). */
  documentEdit: boolean;
  /** That edit replaces a stored HTML page whole (`htmlReplaceCandidate`). */
  htmlPage: boolean;
  /** One existing entity's change or move, drawn as that entity. */
  entityChange: boolean;
  /** A board's shapes changed or removed (`boardChangeOf`). */
  boardChange?: boolean;
}): ChangeInView | null {
  if (args.place !== "object" || args.status !== "pending") return null;
  if (args.documentEdit) return args.htmlPage ? null : "document";
  if (args.boardChange) return "whiteboard";
  return args.entityChange ? "entity" : null;
}

/**
 * Whether this request would CREATE the document `documentId`: a create the
 * ONE open-target rule sends to that document's page while it waits (the id
 * its filer reserved, the one its approval writes). Read with the rule
 * itself, never a second reading of the request.
 */
export function createsDocument(documentId: string, c: PendingChange): boolean {
  if (
    resolveProposalAction({ proposalType: c.proposalType, data: c.data }) !==
    "create"
  )
    return false;
  const target = proposalOpenTarget({
    id: c.id,
    status: "pending",
    proposalType: c.proposalType,
    targetType: c.targetType,
    targetId: c.targetId,
    data: c.data,
  });
  return target?.page === "document" && target.id === documentId;
}

/** The name a create gives its document: the request's target name, else its title. */
export function proposedDocumentTitle(c: PendingChange): string | null {
  const named = c.targetName?.trim();
  if (named) return named;
  const title = payloadOf(c)?.title;
  return typeof title === "string" && title.trim() ? title.trim() : null;
}

/**
 * The document page of an id with no document under it (founder, 15 Dec
 * 2026: a pending create opens on the object page). A request that would
 * create it under that id makes the page the document NOT CREATED YET:
 *
 *   uncreated  waiting: a create of it waits (the waiting list, or the
 *              request the address names); the page draws it and its bar.
 *              Decided and not applied (refused, withdrawn, undone...): the
 *              request's one decided line, the document still absent.
 *   loading    a read that says which is still answering, or the document
 *              is read again right after its create was approved here:
 *              nothing is guessed, no "not found" flashes.
 *   none       the page's own states: the document exists, or nothing would
 *              create it (an approved create the reader cannot read keeps
 *              the named card, as any document they cannot read).
 */
export type UncreatedDocument =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "uncreated"; change: PendingChange; waiting: boolean };

export function uncreatedDocument(args: {
  documentId: string;
  /** `documents.get` answered NOT_FOUND: no row under this id. */
  missing: boolean;
  /** The document is being read again. */
  documentFetching: boolean;
  /** The changes waiting on this id (`pendingChangesInput`). */
  waiting:
    | { status: "loading" | "failed" }
    | { status: "ok"; items: readonly PendingChange[] };
  /**
   * The request this page names that the waiting list does not hold (decided
   * here, or by `?change=`), as its own read answers it.
   */
  named:
    | { status: "off" | "loading" }
    | { status: "ok"; change: (PendingChange & { status?: unknown }) | null };
}): UncreatedDocument {
  if (!args.missing) return { kind: "none" };
  const listed =
    args.waiting.status === "ok"
      ? args.waiting.items.find((c) => createsDocument(args.documentId, c))
      : undefined;
  if (listed) return { kind: "uncreated", change: listed, waiting: true };
  if (args.named.status === "loading") return { kind: "loading" };
  const named = args.named.status === "ok" ? args.named.change : null;
  if (named && createsDocument(args.documentId, named)) {
    const status = typeof named.status === "string" ? named.status : "";
    if (isProposalUndecided(status))
      return { kind: "uncreated", change: named, waiting: true };
    if (isProposalApplied({ status }))
      return args.documentFetching ? { kind: "loading" } : { kind: "none" };
    return { kind: "uncreated", change: named, waiting: false };
  }
  return args.waiting.status === "loading"
    ? { kind: "loading" }
    : { kind: "none" };
}

/** The reads a decided change makes stale, as `useUtils` gives them. */
interface DecisionUtils {
  proposals: { list: { invalidate: () => unknown } };
  activity: { list: { invalidate: () => unknown } };
  documents: {
    versions: {
      list: { invalidate: (input: { documentId: string }) => unknown };
    };
  };
}

/**
 * Refresh what a decision changed: the waiting list, the activity, and the
 * document's versions (an approved edit saves a revision, so the time panel's
 * list and the page's release mark read it again; one cache answers both).
 * The versions read is keyed by document id; for another kind of object it
 * matches nothing.
 */
export function invalidateAfterDecision(
  utils: DecisionUtils,
  targetId: string
): void {
  void utils.proposals.list.invalidate();
  void utils.activity.list.invalidate();
  void utils.documents.versions.list.invalidate({ documentId: targetId });
}
