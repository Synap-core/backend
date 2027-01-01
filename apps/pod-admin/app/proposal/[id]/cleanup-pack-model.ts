/**
 * A CLEANUP PACK as its owner reviews it on pod admin, item by item (pod
 * health W3 lane E; the W3 brief's ask 4). PURE: (the stored proposal, now)
 * → what each row shows and which per-item door it offers.
 *
 * Every rule is read from its one door, never re-derived here:
 *   - the items, their caption ("Idle 41 days · …", with an analysis claim),
 *     their group heading and their subject kind: `@synap-core/types/pod-hygiene`;
 *   - the reviewer's per-item decisions (`data.dispositions`, "accepted" =
 *     keep it as it is) and what applying each did (`data.outcomes`):
 *     `@synap-core/types/proposals/item-pack`;
 *   - whether only a person's approval applies an item:
 *     `CLEANUP_ACTION_HUMAN_APPROVAL_ONLY` (pinned to the executor's handlers);
 *   - where an item's subject opens: `objectPage`, the one door of `/open`.
 *
 * Unreadable is not empty: the pod never files an empty pack, so a pack with
 * no item that reads is a FAILED read (`readFailed`), never "nothing to tidy".
 */

import {
  CLEANUP_ACTION_HUMAN_APPROVAL_ONLY,
  CLEANUP_PACK_ACTIONS,
  LEGACY_CLEANUP_PACK_ACTIONS,
  cleanupItemReason,
  describeCleanupAction,
  readPackItems,
  type CleanupItemOrigin,
  type CleanupPackAction,
  type LegacyCleanupPackAction,
  type ReadCleanupPackItem,
} from "@synap-core/types/pod-hygiene";
import {
  readItemDispositions,
  readItemOutcomes,
  type DeletePackSpaceCount,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { objectPage } from "../../_lib/object/content/markdown-model";

/** The exact pair the pod files a pack with. */
export function isCleanupPack(p: {
  targetType?: unknown;
  proposalType?: unknown;
}): boolean {
  return p.targetType === "pod_hygiene" && p.proposalType === "cleanup_pack";
}

/**
 * The reviewer's choice for one item while the pack waits: apply it (no
 * disposition), leave it out (`rejectItem`), or keep it as it is
 * (`rejectItem` with `accepted`: never proposed again).
 */
export type PackItemDecision = "apply" | "leave_out" | "keep";

export const PACK_ITEM_DECISIONS: readonly PackItemDecision[] = [
  "apply",
  "leave_out",
  "keep",
];

/** One measured fact of an item. Unmeasured is `null`, never 0. */
export interface PackItemFact {
  key: string;
  /** The key through the one token door ("days_idle" → "Days idle"). */
  label: string;
  value: number | string | null;
}

/**
 * What a group of rows does: a cleanup action, an update pack's one group
 * (`update-pack-model.ts`: the same review, its items field changes), or a
 * removal's (`delete-pack-model.ts`: its items records to delete).
 */
export type PackGroupAction =
  | CleanupPackAction
  | LegacyCleanupPackAction
  | "update_entities"
  | "delete_entities";

/**
 * An `add_link` item read as a link: the verb in words, the thing it links
 * to (a door to its page), and the agent's evidence. The row's subject is
 * the link's source, so the page draws `[source] verb → [target]`.
 */
export interface PackLink {
  /** The relation's slug through the one token door ("relates_to" → "Relates to"). */
  verb: string;
  target: { id: string; name: string; href: string | null };
  /** The agent could not confirm it: drawn dashed, and said in words. */
  doubtful: boolean;
}

export interface CleanupPackRow {
  ref: string;
  action: PackGroupAction;
  /** Read from a cleanup item, or an update pack item (its kind a profile). */
  subject: Pick<ReadCleanupPackItem["subject"], "id" | "name"> & {
    kind: string;
  };
  /** The subject's page, or null when pod admin has none for its kind. */
  href: string | null;
  /** The one-glance evidence line, ending with the analysis claim when an agent filed it. */
  reasonLine: string;
  /** Who found it; null for an item an agent filed as a plain change. */
  origin: CleanupItemOrigin | null;
  facts: PackItemFact[];
  /** Only a person's approval applies it: an automatic approval refuses it. */
  humanOnly: boolean;
  legacy: boolean;
  decision: PackItemDecision;
  /** What applying it did, once the pod recorded it; null before. */
  outcome: StoredItemOutcome | null;
  /** Applied, and its action has a user-reachable undo (`proposals.revertItem`). */
  canUndo: boolean;
  /** Set for an `add_link` item whose params read; null for every other row. */
  link: PackLink | null;
}

export interface CleanupPackGroup {
  action: PackGroupAction;
  /** "Merge 2 duplicate entities", from the one heading door. */
  heading: string;
  rows: CleanupPackRow[];
}

export interface CleanupPackReview {
  /** The pack waits: each item's decision can still change. */
  decidable: boolean;
  /** The decisions an item offers: an update pack has no "keep as it is". */
  decisions: readonly PackItemDecision[];
  /** The pack was applied: rows carry outcomes, applied ones may be undone. */
  applied: boolean;
  groups: CleanupPackGroup[];
  /** Every readable row, in group order (what the cap counts). */
  rows: CleanupPackRow[];
  total: number;
  leftOut: number;
  kept: number;
  /** Rows approving will try to apply. */
  willApply: number;
  /** Entries present but unreadable: counted, never dropped. */
  unreadable: number;
  /** No item could be read: a failed read, never an empty pack. */
  readFailed: boolean;
  /**
   * Many records to delete: what goes and what stays, in sentences. They take
   * the place of the pack's counts, and an item's words are Delete and Keep.
   */
  removal?: {
    lines: string[];
    /** The spaces a waiting one spans, named where it is drawn; else empty. */
    spaces: DeletePackSpaceCount[];
    /**
     * It never finished (failed, rejected, withdrawn, expired) and records are
     * gone: its own Undo. A finished one is undone from its decided line.
     */
    undoes: boolean;
  };
}

const APPLIED_STATUSES: ReadonlySet<string> = new Set([
  "approved",
  "auto_approved",
]);

const GROUP_ORDER: ReadonlyArray<CleanupPackAction | LegacyCleanupPackAction> =
  [...CLEANUP_PACK_ACTIONS, ...LEGACY_CLEANUP_PACK_ACTIONS];

function isV3Action(
  action: CleanupPackAction | LegacyCleanupPackAction
): action is CleanupPackAction {
  return (CLEANUP_PACK_ACTIONS as readonly string[]).includes(action);
}

/**
 * An `add_link` item as a link, or null (another action, a legacy row, or
 * params that do not read). The target's kind is not stored with the item,
 * so its door opens the object page by id (`/open/entity/<id>`).
 */
function readLink(it: ReadCleanupPackItem): PackLink | null {
  const item = it.item;
  if (!item || item.action !== "add_link") return null;
  const p = item.params as
    | { relationType?: unknown; targetId?: unknown; targetName?: unknown }
    | undefined;
  if (
    !p ||
    typeof p.relationType !== "string" ||
    typeof p.targetId !== "string" ||
    typeof p.targetName !== "string"
  ) {
    return null;
  }
  return {
    verb: humanizeToken(p.relationType),
    target: {
      id: p.targetId,
      name: p.targetName,
      href: objectPage("entity", p.targetId),
    },
    doubtful:
      item.origin === "analysis" && item.analysis?.verdict === "inconclusive",
  };
}

/**
 * What a link row says under its line: only the agent's claim. The verb and
 * the target are the line itself, so the cleanup caption ("Relates to X · …")
 * would say them twice.
 */
function linkEvidence(it: ReadCleanupPackItem): string {
  const item = it.item;
  if (!item || item.origin !== "analysis" || !item.analysis) return "";
  return item.analysis.verdict === "inconclusive"
    ? `not confirmed: ${item.analysis.claim}`
    : item.analysis.claim;
}

/** PURE: a stored cleanup pack → its item-by-item review. Never throws. */
export function deriveCleanupPackReview(
  proposal: { status: string; data: unknown },
  now: Date
): CleanupPackReview {
  const { data, status } = proposal;
  const read = readPackItems(data);
  const dispositions = readItemDispositions(data);
  const outcomes = readItemOutcomes(data);
  const applied = APPLIED_STATUSES.has(status);

  const byAction = new Map<string, CleanupPackRow[]>();
  for (const it of read.items) {
    const d = dispositions[it.ref];
    const decision: PackItemDecision =
      d?.status === "reject"
        ? d.reasonCode === "accepted"
          ? "keep"
          : "leave_out"
        : "apply";
    const outcome = outcomes[it.ref] ?? null;
    const link = readLink(it);
    const row: CleanupPackRow = {
      ref: it.ref,
      action: it.action,
      subject: it.subject,
      href: objectPage(it.subject.kind, it.subject.id),
      // A legacy row's stored reason may promise an undo no door gives: the
      // heading alone says what it does.
      reasonLine: link
        ? linkEvidence(it)
        : it.item
          ? cleanupItemReason(it.item, now)
          : "",
      origin: it.origin,
      facts: (it.item?.evidence.facts ?? []).map((f) => ({
        key: f.key,
        label: humanizeToken(f.key),
        value: f.value,
      })),
      humanOnly: isV3Action(it.action)
        ? CLEANUP_ACTION_HUMAN_APPROVAL_ONLY[it.action]
        : false,
      legacy: it.legacy,
      decision,
      outcome,
      canUndo:
        applied &&
        outcome?.outcome === "applied" &&
        !it.legacy &&
        it.item?.reversible === true,
      link,
    };
    const list = byAction.get(it.action) ?? [];
    list.push(row);
    byAction.set(it.action, list);
  }

  const groups: CleanupPackGroup[] = GROUP_ORDER.filter((a) =>
    byAction.has(a)
  ).map((action) => {
    const rows = byAction.get(action)!;
    return {
      action,
      heading: describeCleanupAction(action, rows.length),
      rows,
    };
  });
  const rows = groups.flatMap((g) => g.rows);
  const leftOut = rows.filter((r) => r.decision === "leave_out").length;
  const kept = rows.filter((r) => r.decision === "keep").length;
  return {
    decidable: status === "pending",
    decisions: PACK_ITEM_DECISIONS,
    applied,
    groups,
    rows,
    total: rows.length,
    leftOut,
    kept,
    willApply: rows.length - leftOut - kept,
    unreadable: read.unreadable,
    readFailed: rows.length === 0,
  };
}

/** Rows drawn before "Show all N items" (the screen budget: two controls a row). */
export const PACK_ROWS_SHOWN = 5;
/** Rows one press adds: a removal can hold thousands, never drawn at once. */
export const PACK_ROWS_STEP = 100;

/** PURE: the rows drawn now, group by group, at most `limit` in all. */
export function shownGroups(
  groups: readonly CleanupPackGroup[],
  limit: number
): CleanupPackGroup[] {
  const out: CleanupPackGroup[] = [];
  let left = limit;
  for (const g of groups) {
    if (left <= 0) break;
    const rows = g.rows.slice(0, left);
    left -= rows.length;
    out.push({ ...g, rows });
  }
  return out;
}

/**
 * The per-item door a change of decision calls: `restoreItem` takes a
 * disposition away; `rejectItem` writes one (with `accepted` for a keep). A
 * change to the same decision calls nothing.
 */
export type PackDecisionWrite =
  | { door: "restoreItem" }
  | { door: "rejectItem"; reasonCode?: "accepted" }
  | null;

export function decisionWrite(
  from: PackItemDecision,
  to: PackItemDecision
): PackDecisionWrite {
  if (from === to) return null;
  if (to === "apply") return { door: "restoreItem" };
  return to === "keep"
    ? { door: "rejectItem", reasonCode: "accepted" }
    : { door: "rejectItem" };
}

/**
 * The mark a decided row wears: what the pod recorded for it. An item the
 * pack applied with no outcome yet is still being applied (`null`: the page
 * says the pack is applying).
 */
export function rowOutcomeState(
  row: Pick<CleanupPackRow, "outcome" | "decision">
): StoredItemOutcome["outcome"] | null {
  if (row.outcome) return row.outcome.outcome;
  return row.decision === "apply" ? null : "skipped_by_reviewer";
}
