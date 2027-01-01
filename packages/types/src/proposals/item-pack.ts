/**
 * ITEM PACK — one proposal that carries N independent items, each reviewed on
 * its own. Three packs use it today:
 *
 *   - `pod_hygiene/cleanup_pack` (items at the TOP LEVEL of `proposals.data`,
 *     shape in `../pod-hygiene/cleanup-pack.ts`);
 *   - `entity/update_pack` (filed through the gate, so its items sit inside
 *     the request-shaped envelope at `proposals.data.data`; shape below);
 *   - `entity/delete_pack` (filed the same way): many existing records to
 *     remove with one approval; shape at the end.
 *
 * A board change (`whiteboard/update_shapes`, `delete_shapes`) shares its
 * review mechanic, its shapes as items (`proposalItemRefs`), but applies
 * the kept ones in ONE write, never one by one.
 *
 * Both share ONE review mechanic, decided here so the pod, desktop and relay
 * cannot fork it:
 *   - every item has a `ref`, unique in its pack;
 *   - a reviewer's per-item reject is `data.dispositions[ref]` (written by
 *     `proposals.rejectItem`, removed by `proposals.restoreItem`);
 *   - approval applies every item that is not rejected, independently (never
 *     all-or-none), and records `data.outcomes[ref]` as each one lands.
 *
 * Pure + dependency-free (same contract as `../vocabulary`).
 */

import type { ProposalItemDisposition } from "./index.js";

// ── The shared model ─────────────────────────────────────────────────────────

/**
 * What applying one pack item did. `reverted`: it was applied, then undone on
 * its own (`proposals.revertItem`, cleanup pack v3); the pack stays approved.
 * `reverting`: an undo holds the item right now (a claim stamped `at`; it is
 * still applied until the undo succeeds, and a lapsed claim is taken again).
 */
export const ITEM_PACK_OUTCOMES = [
  "applied",
  "skipped_by_reviewer",
  "refused",
  "reverting",
  "reverted",
] as const;
export type ItemPackOutcome = (typeof ITEM_PACK_OUTCOMES)[number];

/** One item's outcome, stored on `data.outcomes[ref]` the moment it happens. */
export interface StoredItemOutcome {
  outcome: ItemPackOutcome;
  /** Why it was refused (a stale item, a door that said no). */
  reason?: string;
  /** ISO. For `reverted`, when it was undone. */
  at: string;
  /** `reverting` / `reverted` only: who undoes it, and when it had been applied (ISO). */
  revertedBy?: string;
  appliedAt?: string;
  /** `applied` only: an undo could not put it back (purged, removed again). */
  lost?: true;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The reviewer's per-item decisions, keyed by ref. Absent ⇒ `{}`. */
export function readItemDispositions(
  data: unknown
): Record<string, ProposalItemDisposition> {
  const dispositions = asRecord(asRecord(data)?.dispositions);
  return (dispositions ?? {}) as Record<string, ProposalItemDisposition>;
}

/** True when the reviewer rejected this item (`proposals.rejectItem`). */
export function isItemRejected(data: unknown, ref: string): boolean {
  return readItemDispositions(data)[ref]?.status === "reject";
}

/**
 * True when the reviewer left this item out as ACCEPTED ("keep it as it is",
 * reason code `accepted`): what it points at is fine, and it is never
 * proposed again.
 */
export function isItemAccepted(data: unknown, ref: string): boolean {
  const d = readItemDispositions(data)[ref];
  return d?.status === "reject" && d.reasonCode === "accepted";
}

/**
 * What a pack's handler recorded when it applied an item, so its undo needs
 * no guess (`data.materialized.byItem[ref]`). Absent ⇒ nothing was recorded.
 */
export function readItemMaterialized(data: unknown, ref: string): unknown {
  const byItem = asRecord(asRecord(asRecord(data)?.materialized)?.byItem);
  return byItem && Object.hasOwn(byItem, ref) ? byItem[ref] : undefined;
}

/**
 * Outcomes already recorded, keyed by ref. A legacy array (cleanup pack v1)
 * reads as none: it is replaced by the keyed object on the next write.
 */
export function readItemOutcomes(
  data: unknown
): Record<string, StoredItemOutcome> {
  const outcomes = asRecord(asRecord(data)?.outcomes);
  const out: Record<string, StoredItemOutcome> = {};
  for (const [ref, raw] of Object.entries(outcomes ?? {})) {
    const o = asRecord(raw);
    if (
      o &&
      typeof o.outcome === "string" &&
      (ITEM_PACK_OUTCOMES as readonly string[]).includes(o.outcome) &&
      typeof o.at === "string"
    ) {
      out[ref] = {
        outcome: o.outcome as ItemPackOutcome,
        ...(typeof o.reason === "string" ? { reason: o.reason } : {}),
        at: o.at,
        ...(typeof o.revertedBy === "string"
          ? { revertedBy: o.revertedBy }
          : {}),
        ...(typeof o.appliedAt === "string" ? { appliedAt: o.appliedAt } : {}),
        ...(o.lost === true ? { lost: true as const } : {}),
      };
    }
  }
  return out;
}

/** Counts a review surface needs ("Apply 409 of 412", the receipt). */
export interface ItemPackTally {
  total: number;
  rejected: number;
  /** Not rejected — what Approve will try to apply. */
  toApply: number;
  applied: number;
  refused: number;
}

/** PURE: tally a pack's items against its dispositions and outcomes. */
export function tallyItemPack(
  data: unknown,
  refs: readonly string[]
): ItemPackTally {
  const dispositions = readItemDispositions(data);
  const outcomes = readItemOutcomes(data);
  let rejected = 0;
  let applied = 0;
  let refused = 0;
  for (const ref of refs) {
    if (dispositions[ref]?.status === "reject") rejected++;
    if (outcomes[ref]?.outcome === "applied") applied++;
    if (outcomes[ref]?.outcome === "refused") refused++;
  }
  return {
    total: refs.length,
    rejected,
    toApply: refs.length - rejected,
    applied,
    refused,
  };
}

/**
 * The refs a per-item door may write a disposition for: a cleanup pack's
 * top-level `items[].ref`, or an update pack's (inside the request-shaped
 * envelope). Empty when the proposal is neither — the door then leaves the ref
 * unchecked (a composite graph keys its own `$opN` refs). The per-item doors
 * read `proposalItemRefs` (`../whiteboard/proposed-board`), which adds a
 * board change's shapes to these.
 */
export function readItemPackRefs(data: unknown): string[] {
  const top = asRecord(data);
  // A held-writes pack keeps the agent's writes on `deferredWrites` (each
  // with a `ref`), so a per-item drop on a pack is checked too.
  const items = Array.isArray(top?.items)
    ? top.items
    : isUpdatePackData(top?.data) || isDeletePackData(top?.data)
      ? ((top!.data as { items?: unknown[] }).items ?? [])
      : Array.isArray(top?.deferredWrites)
        ? top.deferredWrites
        : [];
  return items
    .map((item) => asRecord(item)?.ref)
    .filter((ref): ref is string => typeof ref === "string");
}

/**
 * The records that already EXIST which a pack's items change, each once, in
 * the pack's order; null when `data` is no pack (the same packs as
 * {@link readItemPackRefs}). An update pack's `items[].id`, a delete pack's
 * `items[].ref`, a cleanup item whose subject is a record (and the record a
 * merge keeps), a held write that updates a record. Never an id an item MAKES:
 * a new record's id says nothing when it is not there.
 */
export function packRecordIds(data: unknown): string[] | null {
  const top = asRecord(data);
  const ids = (found: unknown[]): string[] => [
    ...new Set(
      found.filter((id): id is string => typeof id === "string" && id !== "")
    ),
  ];
  // The recognisers of `readItemPackRefs`, each with its records (a
  // tripwire holds the two together).
  if (isUpdatePackData(top) || isUpdatePackData(top?.data)) {
    return ids(readUpdatePackItems(data).items.map((item) => item.id));
  }
  if (isDeletePackData(top) || isDeletePackData(top?.data)) {
    return ids(readDeletePack(data)?.items.map((item) => item.ref) ?? []);
  }
  if (Array.isArray(top?.items)) {
    return ids(
      top.items.flatMap((raw) => {
        const item = asRecord(raw);
        const subject = asRecord(item?.subject);
        return [
          subject?.kind === "entity" ? subject.id : undefined,
          item?.action === "merge_entities"
            ? asRecord(item.params)?.winnerId
            : undefined,
        ];
      })
    );
  }
  if (Array.isArray(top?.deferredWrites)) {
    return ids(
      top.deferredWrites.map((raw) => {
        const write = asRecord(raw);
        if (write?.subjectType !== "entity" || write.action !== "update") {
          return undefined;
        }
        const payload = asRecord(write.data);
        return payload?.id ?? asRecord(payload?.data)?.id;
      })
    );
  }
  return null;
}

// ── The update pack (`entity/update_pack`) ───────────────────────────────────

export const UPDATE_PACK_SCHEMA = 1;
/** Items per batch call, and so per pack (the filing/move precedent). */
export const UPDATE_PACK_MAX_ITEMS = 500;

/**
 * The fields a batch update may change (founder D3). No kind change, no
 * document content, no placement: those keep their own reviewed doors.
 */
export interface EntityUpdatePatch {
  title?: string;
  description?: string;
  properties?: Record<string, unknown>;
  deleteProperties?: string[];
  /** The lifecycle status the caller saw — compare-and-set on a status move. */
  expectedStatus?: string | null;
}

export const ENTITY_UPDATE_PATCH_FIELDS = [
  "title",
  "description",
  "properties",
  "deleteProperties",
  "expectedStatus",
] as const satisfies ReadonlyArray<keyof EntityUpdatePatch>;
type _PatchFieldsClassified =
  Exclude<
    keyof EntityUpdatePatch,
    (typeof ENTITY_UPDATE_PATCH_FIELDS)[number]
  > extends never
    ? true
    : never;
const _patchFieldsClassified: _PatchFieldsClassified = true;
void _patchFieldsClassified;

/**
 * What the item's touched fields held when the pack was filed. Approval
 * refuses an item whose current values no longer match (someone edited it
 * meanwhile). A property that did not exist is `null`.
 */
export interface EntityUpdateBefore {
  title?: string | null;
  description?: string | null;
  properties?: Record<string, unknown>;
}

export interface UpdatePackItem {
  /** The entity id — unique per pack, and the `rejectItem` key. */
  ref: string;
  id: string;
  /** For the review surface: the record's kind and name at filing. */
  subject: { kind: string | null; name: string | null };
  patch: EntityUpdatePatch;
  before: EntityUpdateBefore;
}

/** The gate payload of an `entity/update_pack` proposal (`proposals.data.data`). */
export interface UpdatePackData {
  schema: typeof UPDATE_PACK_SCHEMA;
  /** The batch call that filed it; its auto-applied receipts carry it too. */
  batchId: string;
  items: UpdatePackItem[];
}

/** True for an update pack's gate payload. */
export function isUpdatePackData(data: unknown): data is UpdatePackData {
  const d = asRecord(data);
  return (
    d?.schema === UPDATE_PACK_SCHEMA &&
    typeof d.batchId === "string" &&
    Array.isArray(d.items)
  );
}

/**
 * Read an update pack from a stored proposal row's `data` (the request-shaped
 * envelope) or from the bare gate payload. Items that do not parse are counted
 * in `unreadable`, never dropped silently.
 */
export function readUpdatePackItems(stored: unknown): {
  batchId: string | null;
  items: UpdatePackItem[];
  unreadable: number;
} {
  const top = asRecord(stored);
  const pack = isUpdatePackData(top)
    ? top
    : isUpdatePackData(top?.data)
      ? (top.data as UpdatePackData)
      : null;
  if (!pack) return { batchId: null, items: [], unreadable: 0 };
  const items: UpdatePackItem[] = [];
  let unreadable = 0;
  for (const raw of pack.items as unknown[]) {
    const item = asRecord(raw);
    if (
      item &&
      typeof item.ref === "string" &&
      typeof item.id === "string" &&
      asRecord(item.patch) &&
      asRecord(item.before)
    ) {
      const subject = asRecord(item.subject);
      items.push({
        ref: item.ref,
        id: item.id,
        subject: {
          kind: typeof subject?.kind === "string" ? subject.kind : null,
          name: typeof subject?.name === "string" ? subject.name : null,
        },
        patch: item.patch as EntityUpdatePatch,
        before: item.before as EntityUpdateBefore,
      });
    } else {
      unreadable++;
    }
  }
  return { batchId: pack.batchId, items, unreadable };
}

// ── The delete pack (`entity/delete_pack`) ───────────────────────────────────

export const DELETE_PACK_SCHEMA = "delete_pack/1";
/** The proposal type it is filed under (target type `entity`). */
export const DELETE_PACK_PROPOSAL_TYPE = "delete_pack";

/**
 * Records one removal request may hold. The bound is the stored request, not
 * the apply (which goes chunk by chunk in the approval worker): an item is
 * about 100 bytes and its outcome about as much, so 10,000 is a row of about
 * 2 MB that the review page reads whole and every chunk rewrites. The body
 * limit of the doors (10 MB) and the worker's 4 hours are both far beyond it.
 */
export const DELETE_PACK_MAX_ITEMS = 10_000;

/** A record's name on its item is cut here: it is a label, never the record. */
export const DELETE_PACK_NAME_MAX = 120;

/**
 * Why a record was left as it is at approval (`outcomes[ref].reason` of a
 * `refused` item). Codes: each surface says them in the reader's language.
 */
export const DELETE_PACK_KEPT_REASONS = [
  /** It was removed (or purged) by somebody else meanwhile. */
  "gone",
  /** A person changed it after the request was filed. */
  "changed",
  /** The approver may not remove it. */
  "not_allowed",
] as const;
export type DeletePackKeptReason = (typeof DELETE_PACK_KEPT_REASONS)[number];

export interface DeletePackItem {
  /** The record's id: unique per pack, and the `rejectItem` key. */
  ref: string;
  /** Its name and kind when the request was filed, for the review surface. */
  name: string | null;
  kind: string | null;
}

export interface DeletePackKindCount {
  kind: string | null;
  count: number;
  /** The kind's own display name when the request was filed. */
  name?: string;
}

/** The records of one space (`id` null: in no space). Named by the reader. */
export interface DeletePackSpaceCount {
  id: string | null;
  count: number;
}

/** The records a connected source brought and still syncs, and which sources. */
export interface DeletePackSynced {
  count: number;
  providers: string[];
}

/** The gate payload of an `entity/delete_pack` proposal (`proposals.data.data`). */
export interface DeletePackData {
  schema: typeof DELETE_PACK_SCHEMA;
  batchId: string;
  /** ISO: a person's change after it keeps the record. */
  filedAt: string;
  /** Counted at filing, so a list row says them without the items. */
  total: number;
  /** Most records first. */
  kinds: DeletePackKindCount[];
  /** Most records first; absent when they all share one place. */
  spaces?: DeletePackSpaceCount[];
  /** Absent when no source syncs any of them. */
  synced?: DeletePackSynced;
  items: DeletePackItem[];
}

/** True for a delete pack's gate payload (a lean list row's has no `items`). */
export function isDeletePackData(
  data: unknown
): data is Omit<DeletePackData, "items"> & { items?: DeletePackItem[] } {
  const d = asRecord(data);
  return d?.schema === DELETE_PACK_SCHEMA && typeof d.batchId === "string";
}

/** The records counted by kind, most first; the kind's slug breaks a tie. */
export function countDeletePackKinds(
  items: readonly Pick<DeletePackItem, "kind">[]
): DeletePackKindCount[] {
  const counts = new Map<string | null, number>();
  for (const { kind } of items) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort(
      (a, b) => b.count - a.count || (a.kind ?? "").localeCompare(b.kind ?? "")
    );
}

export interface ReadDeletePack {
  filedAt: string | null;
  total: number;
  kinds: DeletePackKindCount[];
  /** Empty when they all share one place. */
  spaces: DeletePackSpaceCount[];
  synced: DeletePackSynced | null;
  items: DeletePackItem[];
  /** Entries present but unreadable: counted, never dropped silently. */
  unreadable: number;
}

/**
 * Read a delete pack from a stored proposal row's `data` or from the bare gate
 * payload; null when it is neither.
 */
export function readDeletePack(stored: unknown): ReadDeletePack | null {
  const top = asRecord(stored);
  const pack = isDeletePackData(top)
    ? top
    : isDeletePackData(top?.data)
      ? top.data
      : null;
  if (!pack) return null;
  const raw = Array.isArray(pack.items) ? (pack.items as unknown[]) : [];
  const items: DeletePackItem[] = [];
  for (const entry of raw) {
    const item = asRecord(entry);
    if (typeof item?.ref !== "string") continue;
    items.push({
      ref: item.ref,
      name: typeof item.name === "string" ? item.name : null,
      kind: typeof item.kind === "string" ? item.kind : null,
    });
  }
  // What is shown is what would go: the stored counts speak only for a copy
  // that left its records out (a list row).
  const counted = Array.isArray(pack.items);
  const kindRows = Array.isArray(pack.kinds) ? pack.kinds : [];
  const named = (row: DeletePackKindCount): DeletePackKindCount => {
    const name = kindRows.find((k) => k?.kind === row.kind)?.name;
    return typeof name === "string" ? { ...row, name } : row;
  };
  return {
    filedAt: typeof pack.filedAt === "string" ? pack.filedAt : null,
    total:
      !counted && typeof pack.total === "number" ? pack.total : items.length,
    kinds:
      !counted && Array.isArray(pack.kinds)
        ? pack.kinds
        : countDeletePackKinds(items).map(named),
    spaces: Array.isArray(pack.spaces) ? pack.spaces : [],
    synced: Array.isArray(pack.synced?.providers) ? pack.synced : null,
    items,
    unreadable: raw.length - items.length,
  };
}

/**
 * The kinds of the records a many-record request (`entity/update_pack`,
 * `entity/delete_pack`) touches, each once; null when `action` is no such
 * request. Its own id is a batch's, so nothing stored names a kind: a limit by
 * kind must hold for EACH of these. A record with no kind reads as null.
 */
export function packKinds(
  action: string,
  data: unknown
): (string | null)[] | null {
  const kinds =
    action === DELETE_PACK_PROPOSAL_TYPE
      ? readDeletePack(data)?.items.map((item) => item.kind)
      : action === "update_pack"
        ? readUpdatePackItems(data).items.map((item) => item.subject.kind)
        : undefined;
  return kinds?.length ? [...new Set(kinds)] : null;
}

/**
 * Did an approval apply part of this pack, whatever became of the request?
 * What an undo already tried and could not put back no longer counts. SQL
 * twin: `NOT_PARTLY_APPLIED` (`proposal-transition.ts`).
 */
export function hasAppliedItems(data: unknown): boolean {
  return Object.values(readItemOutcomes(data)).some(
    (o) => o.outcome === "applied" && !o.lost
  );
}

/** A record the act removed, and the instant it wrote on it. */
export interface RemovedRecord {
  id: string;
  at: string;
}

/** What a pack's approval removed and has not put back, from its outcomes. */
export function removedByDeletePack(data: unknown): RemovedRecord[] {
  return Object.entries(readItemOutcomes(data))
    .filter(([, o]) => o.outcome === "applied" && !o.lost)
    .map(([id, o]) => ({ id, at: o.at }));
}

/**
 * The outcomes after an undo: each restored record reads undone, each one that
 * could not come back is `lost`, so Undo is not offered for it for ever; a request
 * that goes back to review (`reopen`) starts with none, so approving it again
 * removes them again.
 */
export function outcomesAfterRestore(
  data: unknown,
  args: {
    restored: readonly string[];
    lost?: readonly string[];
    userId: string;
    reopen: boolean;
  }
): Record<string, StoredItemOutcome> {
  if (args.reopen) return {};
  const outcomes = readItemOutcomes(data);
  const at = new Date().toISOString();
  for (const id of args.restored) {
    const was = outcomes[id];
    if (!was) continue;
    outcomes[id] = {
      outcome: "reverted",
      at,
      revertedBy: args.userId,
      appliedAt: was.at,
    };
  }
  for (const id of args.lost ?? []) {
    const was = outcomes[id];
    if (was) outcomes[id] = { ...was, lost: true };
  }
  return outcomes;
}
