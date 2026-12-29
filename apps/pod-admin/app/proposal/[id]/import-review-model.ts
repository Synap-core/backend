/**
 * An import's review, apart from the markup: the quality line the pod filed
 * (`data.quality`, read as filed, never recomputed), the count the approve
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

/** A passage the import left out, as the reviewer reads it. */
export interface ImportLeftOutItem {
  title: string;
  reason: string;
  file: string;
  /** Null: filed before passages were kept. */
  text: string | null;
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
    const { title, reason, file, text } = r;
    if (
      typeof title !== "string" ||
      typeof reason !== "string" ||
      typeof file !== "string"
    )
      return [];
    return [
      {
        title,
        file,
        // The line above says "left out": the row gives only why.
        reason: reason.replace(/^left out: /, ""),
        text: typeof text === "string" && text ? text : null,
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
  const rejected = (ref: string) => {
    if (!isRecord(dispositions)) return false;
    const d = dispositions[ref];
    return isRecord(d) && d.status === "reject";
  };
  let ticked = 0;
  for (const ref of refs) {
    const on = structure
      ? vaultItemTicked(structure, ref, dispositions) && !rejected(ref)
      : !rejected(ref);
    if (on) ticked++;
  }
  return { ticked, total: refs.length };
}

/** What the import changed on one record, and why (empty: nothing). */
export function importChangesOf(data: unknown, ref: string): ImportChange[] {
  return readImportChangedBy(data)[ref] ?? [];
}
