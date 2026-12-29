/**
 * Where the MEMBERS of a kept record kind stand (`member-sync.ts` writes it):
 * the progress of each parent, kept in the sync state of the parent's kind,
 * and the summary every status read shows from it. Pure: no I/O, and nothing
 * here knows what the parents or the members are.
 */

import type { SyncFailure, SyncKindContext } from "./sync-kind-registry.js";
import {
  readKindMapping,
  type DeclaredRecordMapping,
  type KeptItems,
} from "./sync-mapping.js";

/** One parent's progress, kept in the sync state of the parent's kind. */
export interface MemberProgress {
  /** The last generation a read of this parent used (0: never read). */
  gen: number;
  /** The change token of the last read that was complete (and, if provable, proven). */
  done?: string | null;
  /**
   * A read in progress or stopped: where it resumes. A read is never
   * abandoned when the parent's token moves under it (a long parent that
   * changes would restart for ever and eat the whole budget): it is marked
   * `tainted` and finished from its offset. A tainted read proves nothing:
   * it leaves no `verify` and no `done`, so the parent is read again later,
   * and it stays tainted even if the token returns to its first value.
   */
  read?: {
    token: string | null;
    gen: number;
    offset: number;
    seen: number;
    tainted?: true;
  };
  /** When this parent last had its turn (ISO): the one that waited longest goes first. */
  turnAt?: string;
  /** When the last read of this parent ended (ISO). */
  finishedAt?: string;
  /** A complete, counted read waiting for the next listing to show the same token. */
  verify?: { token: string; gen: number };
  /** Complete reads in a row whose count was not the announced total. */
  mismatches?: number;
  /** Places (a record listed twice counts twice) the last complete read counted. */
  count?: number;
  /** The total the service last said this parent holds. */
  announced?: number;
  error?: string | null;
  /** Its last page failed: it goes last on the next run, once. */
  failed?: true;
  /**
   * It is not read and not counted: the person deleted its record in the pod
   * (`deleted`), a rule now leaves it out (`skipped`), or a whole listing no
   * longer shows it (`unlisted`). Its progress is kept: a parent that comes
   * back goes on from its offset and never reuses a generation.
   */
  left?: "deleted" | "skipped" | "unlisted";
}

export interface MemberState {
  /**
   * The space the member links live in (`linkSpaceOf`), chosen by the first
   * pass and kept: links are unique per space, so another space on a later run
   * would write every link a second time beside the old one.
   */
  linkSpace?: string | null;
  parents: Record<string, MemberProgress>;
  /** The pass could not run (or was stopped): its named reason. Parents are unaffected. */
  error?: string | null;
  failure?: SyncFailure | null;
  lastRunAt?: string;
}

/** What a kept kind's mapping says about its members, or null when it declares none. */
export interface MemberPlan {
  mapping: DeclaredRecordMapping;
  items: KeptItems;
}

export function memberPlanOf(
  ctx: Pick<SyncKindContext, "provider" | "kind" | "toolMetadata"> & {
    connectionSync?: { intake?: unknown };
  }
): MemberPlan | null {
  const read = readKindMapping(
    ctx.provider,
    ctx.kind,
    ctx.toolMetadata,
    ctx.connectionSync?.intake
  );
  if (read.status !== "declared") return null;
  const { mapping } = read;
  if (mapping.form !== "declared" || mapping.mode !== "keep") return null;
  const items = mapping.read.items;
  if (!items || !("linkType" in items)) return null;
  return { mapping, items };
}

/** Every member of this parent was read, as far as its last listing shows. */
export function parentComplete(p: MemberProgress | undefined): boolean {
  return !!p && !p.read && (p.verify !== undefined || p.done !== undefined);
}

/** Places read of this parent: a re-read never shows less than the read before it. */
function placesRead(p: MemberProgress): number {
  return Math.max(p.count ?? 0, p.read?.seen ?? 0);
}

/** Where a kind's members stand, as every status read shows it. */
export interface MembersSummary {
  /** Parents whose members are all read, of the parents known. */
  parents: { done: number; known: number };
  /** Member places read so far. */
  read: number;
  /** What the service says all the parents hold; null until it said so for each. */
  announced: number | null;
  /** Members are still missing (or none was ever read). */
  filling: boolean;
  /** Parents whose last read failed: they are tried again. */
  failed: number;
}

export function membersSummary(
  state: MemberState | null | undefined
): MembersSummary {
  const parents = Object.values(state?.parents ?? {}).filter((p) => !p.left);
  const done = parents.filter(parentComplete).length;
  return {
    parents: { done, known: parents.length },
    read: parents.reduce((n, p) => n + placesRead(p), 0),
    announced:
      parents.length > 0 && parents.every((p) => p.announced !== undefined)
        ? parents.reduce((n, p) => n + p.announced!, 0)
        : null,
    filling: !state || done < parents.length,
    failed: parents.filter((p) => !!p.error && !parentComplete(p)).length,
  };
}
