/**
 * Samples of the items a sync skipped (founder decision "Skipped items in the
 * feed", 16 Dec 2026, Sources design be766def §3: every skip is counted by its
 * rule, and the NEWEST 20 skipped items per rule are kept so the feed can show
 * "Skipped · 12 · see why" and a too-broad rule can be caught).
 *
 * Kept on the run state of one connection × kind (`skipSamples` of its private
 * record, `connection_sync_state`), keyed by the SAME reason key the run
 * counts the skip under (`counts.skippedBy`:
 * `intake_rule:<key>`, `skip_when:<condition>`, `no_identity`…). A disconnect
 * clears them with the rest of the run state.
 *
 * IDENTITY AND WHY: a sample is the item's id in the provider and when it was
 * skipped (the reason is its key). The run state used to live on the shared
 * provider tool row, which is why a sample carries no subject, sender or
 * title; since 0547 it is the connection's own record, read only by its owner
 * (finding b2c546a4), so what the item was may be added here.
 *
 * Only a whole item a mapping reader skipped is sampled (`intakeOutcome`): it
 * is the only skip that names one item; an item with no id is counted, never
 * sampled. Bounded: {@link SKIP_SAMPLES_PER_REASON} per reason and
 * {@link SKIP_SAMPLE_REASONS_MAX} reasons per connection × kind (the reasons
 * whose newest sample is oldest drop first). Pure.
 */

import { readText, type SyncKindMapping } from "./sync-mapping.js";

/** Newest skipped items kept per reason (founder: 20 per rule). */
export const SKIP_SAMPLES_PER_REASON = 20;
/** Reasons kept per connection × kind (a person's rules are capped at 50 per kind). */
export const SKIP_SAMPLE_REASONS_MAX = 60;
const ID_MAX = 300;

/** One item a mapping reader skipped, and the reason it is counted under. */
export interface SkippedItem {
  /** The reason key the skip is counted under (`counts.skippedBy`). */
  reason: string;
  /** The item's id in the provider (the mapping's `record.id`). */
  externalId: string;
}

/** One stored sample: a skipped item and when its run skipped it. */
export interface SkipSample {
  externalId: string;
  /** ISO time of the run that skipped it. */
  at: string;
}

/** Stored samples, per reason key, newest first. */
export type SkipSamples = Record<string, SkipSample[]>;

/** The identity of ONE item a mapping reader skipped; null when it has no id. */
export function skippedItem(
  mapping: SyncKindMapping,
  item: unknown,
  reason: string
): SkippedItem | null {
  const externalId = readText(item, mapping.record.id);
  if (!externalId || externalId.length > ID_MAX) return null;
  return { reason, externalId };
}

/**
 * The stored samples with this run's skipped items added (`at` = when the
 * run skipped them), newest first: per reason the newest
 * {@link SKIP_SAMPLES_PER_REASON}, an item already sampled under its reason
 * moved to the front instead of kept twice, at most
 * {@link SKIP_SAMPLE_REASONS_MAX} reasons. A malformed stored entry is dropped.
 */
export function mergeSkipSamples(
  stored: SkipSamples | null | undefined,
  skipped: readonly SkippedItem[],
  at: string
): SkipSamples {
  const out: SkipSamples = {};
  for (const [reason, list] of Object.entries(stored ?? {})) {
    if (!Array.isArray(list)) continue;
    out[reason] = list.filter(
      (s): s is SkipSample =>
        !!s && typeof s.externalId === "string" && typeof s.at === "string"
    );
  }
  for (const s of skipped) {
    const list = (out[s.reason] ??= []);
    const same = list.findIndex((x) => x.externalId === s.externalId);
    if (same >= 0) list.splice(same, 1);
    list.unshift({ externalId: s.externalId, at });
    if (list.length > SKIP_SAMPLES_PER_REASON) {
      list.length = SKIP_SAMPLES_PER_REASON;
    }
  }
  const reasons = Object.keys(out).filter((r) => out[r]!.length > 0);
  if (reasons.length <= SKIP_SAMPLE_REASONS_MAX) {
    return Object.fromEntries(reasons.map((r) => [r, out[r]!]));
  }
  const newest = (r: string) => out[r]![0]!.at;
  const keep = reasons
    .sort((a, b) => newest(b).localeCompare(newest(a)))
    .slice(0, SKIP_SAMPLE_REASONS_MAX);
  return Object.fromEntries(keep.map((r) => [r, out[r]!]));
}
