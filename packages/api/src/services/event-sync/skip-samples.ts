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
 * WHAT IT WAS: a sample is the item's id in the provider, when it was skipped
 * (the reason is its key) and what lets its owner recognise it: its `title`
 * (a thread's subject, an event's title, a contact's name) and who it is
 * `from` (a thread's first sender, an event's organiser), each read from the
 * item the run already holds through the mapping's own record paths (never a
 * second provider read) and bounded. This is only possible because the run
 * state is the connection's own record since 0547 (`connection_sync_state`),
 * returned only to its owner (`connectors.sourceFeed`): it never sits on the
 * shared provider tool row (finding b2c546a4, guard
 * `tools.sync-state-privacy.pglite.test.ts`). A sample stored before carries
 * neither: the feed then names it by its id.
 *
 * Only a whole item a mapping reader skipped is sampled (`intakeOutcome`): it
 * is the only skip that names one item; an item with no id is counted, never
 * sampled. Bounded: {@link SKIP_SAMPLES_PER_REASON} per reason and
 * {@link SKIP_SAMPLE_REASONS_MAX} reasons per connection × kind (the reasons
 * whose newest sample is oldest drop first). Pure.
 */

import {
  readList,
  readRawString,
  readText,
  type SyncKindMapping,
} from "./sync-mapping.js";
import { parseAddressList } from "./sync-graph.js";

/** Newest skipped items kept per reason (founder: 20 per rule). */
export const SKIP_SAMPLES_PER_REASON = 20;
/** Reasons kept per connection × kind (a person's rules are capped at 50 per kind). */
export const SKIP_SAMPLE_REASONS_MAX = 60;
const ID_MAX = 300;
/** Longest `title` kept (a longer subject is cut, ending "…"). */
export const SKIP_SAMPLE_TITLE_MAX = 160;
/** Longest `from` kept. */
export const SKIP_SAMPLE_FROM_MAX = 120;

/** What names a skipped item for its owner; each absent when the item has none. */
export interface SkippedItemNames {
  /** A thread's subject, an event's title, a contact's name. */
  title?: string;
  /** Who it is from: a thread's first sender, an event's organiser. */
  from?: string;
}

/** One item a mapping reader skipped, and the reason it is counted under. */
export interface SkippedItem extends SkippedItemNames {
  /** The reason key the skip is counted under (`counts.skippedBy`). */
  reason: string;
  /** The item's id in the provider (the mapping's `record.id`). */
  externalId: string;
}

/** One stored sample: a skipped item and when its run skipped it. */
export interface SkipSample extends SkippedItemNames {
  externalId: string;
  /** ISO time of the run that skipped it. */
  at: string;
}

/** One line, at most `max` characters (cut ending "…"); undefined when empty. */
function bounded(value: string | undefined, max: number): string | undefined {
  const line = value?.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** A sender header as a person reads it: the first address's name, else its address. */
function senderOf(raw: string | undefined): string | undefined {
  const first = parseAddressList(raw)[0];
  return first ? first.name || first.email : raw;
}

/**
 * What names ONE item, read through the mapping's own record paths from the
 * item the run already holds: a thread's subject (its first message that has
 * one, as the thread writer titles it) and first sender; an event's title and
 * organiser; a contact's name, else its address.
 */
function itemNames(mapping: SyncKindMapping, item: unknown): SkippedItemNames {
  switch (mapping.form) {
    case "record":
      return {
        title: readText(item, mapping.record.title),
        from: readText(item, mapping.record.organizer),
      };
    case "contact":
      return {
        title:
          readText(item, mapping.record.name) ??
          readText(item, mapping.record.email),
      };
    case "declared":
      return { title: readText(item, mapping.record.title) };
    case "correspondents": {
      const m = mapping.record.message;
      const first = readList(item, mapping.record.messages)[0];
      return { from: senderOf(readRawString(first, m.from)) };
    }
    case "thread": {
      const m = mapping.record.message;
      const messages = readList(item, mapping.record.messages);
      let title: string | undefined;
      for (const msg of messages) {
        title = readText(msg, m.subject);
        if (title) break;
      }
      return { title, from: senderOf(readRawString(messages[0], m.from)) };
    }
  }
}

/** The names kept with a sample: bounded, absent ones left out. */
function keptNames(names: SkippedItemNames): SkippedItemNames {
  const title = bounded(names.title, SKIP_SAMPLE_TITLE_MAX);
  const from = bounded(names.from, SKIP_SAMPLE_FROM_MAX);
  return { ...(title ? { title } : {}), ...(from ? { from } : {}) };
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
  return { reason, externalId, ...keptNames(itemNames(mapping, item)) };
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
    out[reason] = list
      .filter(
        (s): s is SkipSample =>
          !!s && typeof s.externalId === "string" && typeof s.at === "string"
      )
      .map((s) => ({
        externalId: s.externalId,
        at: s.at,
        ...keptNames({
          title: typeof s.title === "string" ? s.title : undefined,
          from: typeof s.from === "string" ? s.from : undefined,
        }),
      }));
  }
  for (const s of skipped) {
    const list = (out[s.reason] ??= []);
    const same = list.findIndex((x) => x.externalId === s.externalId);
    if (same >= 0) list.splice(same, 1);
    list.unshift({
      externalId: s.externalId,
      at,
      ...keptNames({ title: s.title, from: s.from }),
    });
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
