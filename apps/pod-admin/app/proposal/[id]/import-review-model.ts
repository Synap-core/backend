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
  findings: ImportFinding[];
}

export interface ImportFinding {
  id: string;
  severity: "warn" | "blocker";
  /** The pod's own sentence, in English: said only for an id we do not know. */
  message: string;
  /** What the finding counts, when it counts something. */
  metric: number | null;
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
  const findings = raw.flatMap<ImportFinding>((f, i) => {
    if (!isRecord(f) || typeof f.message !== "string") return [];
    const severity = f.severity;
    if (!isSeverity(severity)) return [];
    return [
      {
        id: typeof f.id === "string" ? f.id : `finding-${i}`,
        severity,
        message: f.message,
        metric:
          typeof f.metric === "number" && Number.isFinite(f.metric)
            ? f.metric
            : null,
      },
    ];
  });
  findings.sort(
    (a, b) =>
      Number(b.severity === "blocker") - Number(a.severity === "blocker")
  );
  return { score: q.score, summary: q.summary, findings };
}

/**
 * The findings the pod files on an import (`quality-report.ts`), each said in
 * the reader's words by the catalog (`import.finding.<id>`). Those that count
 * something carry the count in `metric`.
 */
export const IMPORT_FINDING_IDS = [
  "empty-graph",
  "structure-failures",
  "not-structured",
  "ai-unavailable",
  "empty-files",
  "all-pod-wide",
  "multi-home",
  "low-type-diversity",
  "schema-degraded-to-note",
  "no-entity-fill",
  "lost-bodies",
  "proposed-updates",
  "folded-files",
  "path-twins",
  "empty-extracted",
  "claim-repeats-title",
  "drawn-as-note",
  "empty-records",
  "hollow-extracted",
  "invented-fields",
  "restated-notes",
  "units-grouping-failed",
  "units-left-out",
  "folded-records",
  "drawn-unaccounted",
  "engine-fallback",
  "units-not-labelled",
  "units-invalid-kinds",
  "kind-disagreements",
  "ai-links-dropped",
  "mentions-by-rule",
  "folded-into-note",
  "drawn-before",
  "linked-existing",
  "match-reads-failed",
] as const;
export type ImportFindingId = (typeof IMPORT_FINDING_IDS)[number];

/** The findings that count nothing: their sentence has no number. */
export const IMPORT_FINDINGS_UNCOUNTED: ReadonlySet<ImportFindingId> =
  new Set<ImportFindingId>([
    "empty-graph",
    "ai-unavailable",
    "multi-home",
    "low-type-diversity",
    "engine-fallback",
    "match-reads-failed",
  ]);

const FINDING_IDS: ReadonlySet<string> = new Set(IMPORT_FINDING_IDS);

/**
 * The catalog sentence for a finding: its key, and the count it says. Null
 * when the catalog does not know the id, or the finding lacks the count its
 * sentence needs: the pod's own sentence is said then, never nothing (a
 * finding may be serious).
 */
export function importFindingWords(f: {
  id: string;
  metric: number | null;
}): { key: `import.finding.${ImportFindingId}`; n: number | null } | null {
  if (!FINDING_IDS.has(f.id)) return null;
  const id = f.id as ImportFindingId;
  const key = `import.finding.${id}` as const;
  if (IMPORT_FINDINGS_UNCOUNTED.has(id)) return { key, n: null };
  return f.metric === null ? null : { key, n: f.metric };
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
 * counting as left out too. A passage the import left out (`passageRefs`) is
 * an item only once someone made it a record: while still dropped it is in
 * the left-out list, and counts in neither number.
 */
export function importApproveCount(input: {
  refs: readonly string[];
  dispositions: unknown;
  structure: VaultStructure | null;
  passageRefs?: ReadonlySet<string>;
}): { ticked: number; total: number } {
  const { refs, dispositions, structure, passageRefs } = input;
  let ticked = 0;
  let total = 0;
  for (const ref of refs) {
    if (passageRefs?.has(ref) && isRejected(ref, dispositions)) continue;
    total++;
    if (itemWillApply(ref, dispositions, structure)) ticked++;
  }
  return { ticked, total };
}

/**
 * How many passages are still left out: those whose item is still dropped
 * (the pod's dispositions, as filed or as the decision recorded them), and
 * those the pod filed no item for. An import rejected (or lapsed) left them
 * all out.
 */
export function importLeftOutCount(input: {
  items: readonly { ref: string | null }[];
  dispositions: unknown;
  declined: boolean;
}): number {
  const { items, dispositions, declined } = input;
  if (declined) return items.length;
  return items.filter((i) => !i.ref || isRejected(i.ref, dispositions)).length;
}

const isRejected = (ref: string, dispositions: unknown): boolean => {
  const d = isRecord(dispositions) ? dispositions[ref] : null;
  return isRecord(d) && d.status === "reject";
};

/** Whether the approval applies an item: not left out, nor is its project. */
function itemWillApply(
  ref: string,
  dispositions: unknown,
  structure: VaultStructure | null
): boolean {
  if (isRejected(ref, dispositions)) return false;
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

/**
 * What a per-item write's failure is (`restoreItem`, `rejectItem`): the
 * request was decided meanwhile (CONFLICT, PRECONDITION_FAILED), the pod
 * refused this reader (FORBIDDEN, NOT_FOUND), or it did not go through and
 * may be tried again.
 */
export type ItemWriteFailure = "decided" | "refused" | "failed";

export function itemWriteFailure(err: unknown): ItemWriteFailure {
  const data = isRecord(err) ? err.data : null;
  const code = isRecord(data) ? data.code : null;
  if (code === "CONFLICT" || code === "PRECONDITION_FAILED") return "decided";
  if (code === "FORBIDDEN" || code === "NOT_FOUND") return "refused";
  return "failed";
}
