/**
 * An import's review, apart from the markup: the quality the pod filed
 * (`data.quality`, read as filed, never recomputed), what the approval adds,
 * the passages left out, the count the approve
 * button states ("Approve 41 of 46"), and what the import changed on a card
 * (`data.changedBy`, `readImportChangedBy`).
 */
import {
  readImportChangedBy,
  vaultItemTicked,
  type ImportChange,
  type VaultStructure,
} from "@synap-core/types/imports";

export interface ImportQualityView {
  score: number;
  /** The pod's own sentence ("Quality 85/100 — 2 warning(s); …"). */
  summary: string;
  /** Findings worth reading (warn, blocker), blockers first. */
  findings: { id: string; severity: "warn" | "blocker"; message: string }[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const isSeverity = (v: unknown): v is "warn" | "blocker" =>
  v === "warn" || v === "blocker";

/** The import's quality as filed, or null when the proposal carries none. */
export function readImportQuality(data: unknown): ImportQualityView | null {
  const q = isRecord(data) ? data.quality : null;
  if (!isRecord(q)) return null;
  if (typeof q.score !== "number" || typeof q.summary !== "string") return null;
  const raw = Array.isArray(q.findings) ? q.findings : [];
  const findings = raw.flatMap<ImportQualityView["findings"][number]>(
    (f, i) => {
      if (!isRecord(f) || typeof f.message !== "string") return [];
      const severity = f.severity;
      if (!isSeverity(severity)) return [];
      return [
        {
          id: typeof f.id === "string" ? f.id : `finding-${i}`,
          severity,
          message: f.message,
        },
      ];
    }
  );
  findings.sort(
    (a, b) =>
      Number(b.severity === "blocker") - Number(a.severity === "blocker")
  );
  return { score: q.score, summary: q.summary, findings };
}

/** A heading underline (===, ---) or mark (#), and runs of space, taken out. */
function plainLine(s: string): string {
  return s
    .replace(/^[ \t]*-{3,}[ \t]*$/gm, " ")
    .replace(/={3,}|-{3,}/g, " ")
    .replace(/(^|[\s"“(])#{1,6}[ \t]+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** "unit 3", "units 2, 3 and 4": the engine's own numbering. */
const UNIT_NUMBERS =
  /\bunits?\s*#?\d+(?:\s*(?:,|&|and\b|or\b|to\b|-|–)\s*#?\d+)*/gi;
const UNIT_MARK = "§unit§";

/**
 * Why a passage was left out, fit to read: no markdown marks, no check code,
 * and no clause that names a unit by its number. Nothing is rewritten, only
 * dropped; "" when nothing readable is left.
 */
export function cleanLeftOutReason(reason: string): string {
  const parts = plainLine(reason.replace(/^left out: /, ""))
    .replace(/\s*\(\s*[a-z]+(?:-[a-z]+)+\s*\)/g, "")
    .replace(UNIT_NUMBERS, UNIT_MARK)
    // Clauses at even places, what separates them at odd ones.
    .split(/([.;!?,]\s+|\s+[—–-]\s+)/);
  let kept = "";
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i] ?? "";
    if (clause.includes(UNIT_MARK)) continue;
    kept += kept ? `${parts[i - 1] ?? " "}${clause}` : clause;
  }
  return kept.replace(/(?<![\s,;:—–-])[\s,;:—–-]+$/, "");
}

/** A passage and its title as compared: what each says, marks aside. */
const said = (s: string) => plainLine(s).replace(/(?<![\s.…:])[\s.…:]+$/, "");

/** A passage the import left out, as the reviewer reads it. */
export interface ImportLeftOutItem {
  title: string;
  reason: string;
  file: string;
  /**
   * The passage, when it says more than the title. Null too when it was
   * filed before passages were kept.
   */
  text: string | null;
  /**
   * The item filed for the passage, dropped until someone makes it a record
   * (`restoreItem`). Null when the pod filed none.
   */
  ref: string | null;
}

/**
 * The passages the import left out (`data.quality.foldedRecords` that name a
 * unit; a record folded into its note names none), or null when there is none.
 */
export function readImportLeftOut(
  data: unknown
): { count: number; items: ImportLeftOutItem[] } | null {
  const q = isRecord(data) ? data.quality : null;
  const raw = isRecord(q) ? q.foldedRecords : null;
  if (!Array.isArray(raw)) return null;
  const items = raw.flatMap<ImportLeftOutItem>((r) => {
    if (!isRecord(r) || typeof r.unit !== "number") return [];
    const { title, reason, file, text, ref } = r;
    if (
      typeof title !== "string" ||
      typeof reason !== "string" ||
      typeof file !== "string"
    )
      return [];
    return [
      {
        title: plainLine(title),
        file,
        // The line above says "left out": the row gives only why.
        reason: cleanLeftOutReason(reason),
        text:
          typeof text === "string" && text && said(text) !== said(title)
            ? text
            : null,
        ref: typeof ref === "string" && ref ? ref : null,
      },
    ];
  });
  return items.length > 0 ? { count: items.length, items } : null;
}

/**
 * How many of an import's items the approval applies: those not left out
 * (a `reject` disposition on the ref), a view whose project is left out
 * counting as left out too.
 */
export function importApproveCount(input: {
  refs: readonly string[];
  dispositions: unknown;
  structure: VaultStructure | null;
}): { ticked: number; total: number } {
  const { refs, dispositions, structure } = input;
  let ticked = 0;
  for (const ref of refs) {
    if (itemWillApply(ref, dispositions, structure)) ticked++;
  }
  return { ticked, total: refs.length };
}

/** Whether the approval applies an item: not left out, nor is its project. */
function itemWillApply(
  ref: string,
  dispositions: unknown,
  structure: VaultStructure | null
): boolean {
  const d = isRecord(dispositions) ? dispositions[ref] : null;
  if (isRecord(d) && d.status === "reject") return false;
  return structure ? vaultItemTicked(structure, ref, dispositions) : true;
}

/**
 * What the approval adds, counted by kind, most first: the items it creates
 * and applies (a change to something the pod holds is not an addition).
 */
export function importAdditions(input: {
  records: readonly { ref: string; kind: string | null; op: string }[];
  dispositions: unknown;
  structure: VaultStructure | null;
}): { kind: string | null; n: number }[] {
  const { records, dispositions, structure } = input;
  const byKind = new Map<string | null, number>();
  for (const r of records) {
    if (r.op !== "create" || !itemWillApply(r.ref, dispositions, structure))
      continue;
    byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);
  }
  return [...byKind]
    .map(([kind, n]) => ({ kind, n }))
    .sort((a, b) => b.n - a.n);
}

/** What the import changed on one record, and why (empty: nothing). */
export function importChangesOf(data: unknown, ref: string): ImportChange[] {
  return readImportChangedBy(data)[ref] ?? [];
}
