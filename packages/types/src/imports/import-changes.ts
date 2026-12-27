/**
 * What the import itself changed on a record it proposes, and why (the review
 * shows it behind ONE disclosure on the card). The import's rules
 * (`packages/api/src/import/extracted-records.ts`) fold, drop or retype things;
 * each rule that touches a record that is still made leaves one entry here,
 * recorded at structuring time in the run's stats and filed on the proposal as
 * `data.changedBy` (op ref -> entries). The sentence is built ONCE, here, so
 * the writer and every reader say it the same way; kinds and fields go through
 * the vocabulary door, never a hand-written label map.
 */
import { humanizeToken, resolveObjectNoun } from "../vocabulary/index.js";

/** The import rules that leave a mark on a record that is made. */
export const IMPORT_CHANGE_RULES = [
  /** The kind was corrected (rule 4). */
  "kind-corrected",
  /** A copied section of the note was taken out (rule 2). */
  "section-copy-removed",
  /** A status, confidence or verdict nothing states was dropped (rule 8). */
  "invented-fields-dropped",
  /** A field that only said again what the record says was left out. */
  "repeated-fields-dropped",
  /** Another record of the same name was folded into this one. */
  "duplicate-merged",
  /** A record that only restated this note was folded into it (rule 6). */
  "restatement-folded",
] as const;

export type ImportChangeRule = (typeof IMPORT_CHANGE_RULES)[number];

export interface ImportChange {
  rule: ImportChangeRule;
  /** One human sentence: what changed and why. */
  why: string;
}

/** `data.changedBy`: op ref -> what the import changed on it. */
export type ImportChangedBy = Record<string, ImportChange[]>;

function list(words: readonly string[]): string {
  return words.join(", ");
}

/** The sentence for one change; `detail` carries what the rule names. */
export function importChangeWhy(
  rule: ImportChangeRule,
  detail: { from?: string; to?: string; fields?: readonly string[] } = {}
): string {
  switch (rule) {
    case "kind-corrected":
      return `Made a ${resolveObjectNoun(detail.to)} instead of a ${resolveObjectNoun(detail.from)}: what the note says fits that kind better.`;
    case "section-copy-removed":
      return "Took out a passage copied from the note: the note keeps that text and this record links to it.";
    case "invented-fields-dropped":
      return `Left out ${list((detail.fields ?? []).map(humanizeToken))}: the note does not state it, so the record starts at its kind's default.`;
    case "repeated-fields-dropped":
      return `Left out ${list((detail.fields ?? []).map(humanizeToken))}: the record already says it.`;
    case "duplicate-merged":
      return "Folded in another record with the same name from the same import: one record, not two.";
    case "restatement-folded":
      return "Took in the description of a record that only restated this note: the note says it already.";
  }
}

/** Add one change to a run's map (several rules can touch one record). */
export function addImportChange(
  into: ImportChangedBy,
  ref: string,
  rule: ImportChangeRule,
  detail?: Parameters<typeof importChangeWhy>[1]
): void {
  const list = (into[ref] ??= []);
  if (list.some((c) => c.rule === rule)) return;
  list.push({ rule, why: importChangeWhy(rule, detail) });
}

/** The proposal's `changedBy`, read defensively; empty when absent or malformed. */
export function readImportChangedBy(data: unknown): ImportChangedBy {
  const raw =
    data && typeof data === "object"
      ? (data as { changedBy?: unknown }).changedBy
      : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ImportChangedBy = {};
  for (const [ref, entries] of Object.entries(raw)) {
    if (!Array.isArray(entries)) continue;
    const ok = entries.flatMap((e): ImportChange[] =>
      e &&
      typeof e === "object" &&
      typeof (e as ImportChange).rule === "string" &&
      typeof (e as ImportChange).why === "string"
        ? [e as ImportChange]
        : []
    );
    if (ok.length > 0) out[ref] = ok;
  }
  return out;
}
