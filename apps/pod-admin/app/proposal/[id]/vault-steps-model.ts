/**
 * A vault import's review in the order of the act (decision 99b638b1): the
 * projects its folders become, the views that list what it made, then its
 * records — ONE step at a time, a step not reached not drawn — pure, so the
 * steps and the tick state are tested apart from the markup.
 *
 * What the pod proposed rides in the run's ONE proposal (`data.vaultStructure`,
 * `readVaultStructure`); whether an item is ticked is the pod's disposition
 * (`vaultItemTicked`: no `reject` on its ref, and a view whose project is
 * unticked is unticked too). Ticking and unticking go through the per-item
 * doors (`restoreItem` / `rejectItem`), never a door of this page's own.
 */
import {
  readVaultStructure,
  vaultItemTicked,
  type VaultProjectSignal,
  type VaultStructure,
} from "@synap-core/types/imports";

/** The steps of a vault import's review, in the order of the act. */
export type VaultStepKey = "projects" | "views" | "records";

export interface VaultReview {
  structure: VaultStructure;
  /** The steps drawn, ending with "records"; a step with nothing is OMITTED. */
  steps: VaultStepKey[];
}

/** Rows of one step drawn before "Show all N". */
export const VAULT_ROWS_SHOWN = 5;

/**
 * The steps of a proposal's review, or null when it is reviewed as today: no
 * vault structure, or one with no project, no view and nothing withheld. A
 * step is drawn when it lists something or says why nothing was proposed.
 */
export function vaultReviewOf(data: unknown): VaultReview | null {
  const structure = readVaultStructure(data);
  if (!structure) return null;
  const steps: VaultStepKey[] = [];
  if (structure.projects.length > 0 || structure.withheld?.projects) {
    steps.push("projects");
  }
  if (structure.views.length > 0 || structure.withheld?.views) {
    steps.push("views");
  }
  if (steps.length === 0) return null;
  steps.push("records");
  return { structure, steps };
}

/** The step the review stands on: the one chosen if it is drawn, else the first. */
export function currentVaultStep(
  steps: readonly VaultStepKey[],
  chosen: VaultStepKey | null
): VaultStepKey {
  return chosen && steps.includes(chosen) ? chosen : (steps[0] ?? "records");
}

/** The step after `current`, null on the last (Records: the bar's Approve). */
export function nextVaultStep(
  steps: readonly VaultStepKey[],
  current: VaultStepKey
): VaultStepKey | null {
  const i = steps.indexOf(current);
  return i >= 0 && i < steps.length - 1 ? (steps[i + 1] ?? null) : null;
}

/** The refs the Projects and Views steps hold: never drawn again in Records. */
export function vaultRefs(structure: VaultStructure): Set<string> {
  return new Set([
    ...structure.projects.map((p) => p.ref),
    ...structure.views.map((v) => v.ref),
  ]);
}

/**
 * The dispositions as the page reads them: the pod's, with the person's
 * presses whose answer is not read back yet (`ticks`: ref → ticked). An
 * untick is a `reject`; a tick takes the disposition away.
 */
export function withTicks(
  dispositions: unknown,
  ticks: Readonly<Record<string, boolean>>
): Record<string, unknown> {
  const base =
    dispositions &&
    typeof dispositions === "object" &&
    !Array.isArray(dispositions)
      ? { ...(dispositions as Record<string, unknown>) }
      : {};
  for (const [ref, ticked] of Object.entries(ticks)) {
    if (ticked) delete base[ref];
    else base[ref] = { status: "reject" };
  }
  return base;
}

/** The per-item door a tick writes: ticked → `restoreItem`, unticked → `rejectItem`. */
export function tickDoor(ticked: boolean): "restoreItem" | "rejectItem" {
  return ticked ? "restoreItem" : "rejectItem";
}

export interface VaultProjectRow {
  ref: string;
  name: string;
  folder: string;
  notes: number;
  /** What made the folder a project: said in words on the row. */
  signal: VaultProjectSignal;
  ticked: boolean;
  /** A pod project of that name: approval reuses it (a door to it). */
  existingProjectId: string | null;
}

/**
 * The rows in the order the person reads them: ticked first, then unticked,
 * then the ones that cannot be ticked on their own (a view whose project is
 * left out); the pod's order kept within each (S3 run 6121331d: the three
 * ticked projects came 5th and behind "Show all 9"). Ranked by the state the
 * page OPENED with (`opened`), never the live one, so a press never moves a
 * row from under the pointer.
 */
function inReadingOrder<R>(rows: readonly R[], rank: (row: R) => number): R[] {
  return rows
    .map((row, i) => ({ row, i, r: rank(row) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.row);
}

export function vaultProjectRows(
  structure: VaultStructure,
  dispositions: unknown,
  /** The dispositions the page opened with: what orders the rows. */
  opened: unknown = dispositions
): VaultProjectRow[] {
  const ordered = inReadingOrder(structure.projects, (p) =>
    vaultItemTicked(structure, p.ref, opened) ? 0 : 1
  );
  return ordered.map((p) => ({
    ref: p.ref,
    name: p.name,
    folder: p.folder,
    notes: typeof p.notes === "number" ? p.notes : 0,
    signal: p.signal,
    ticked: vaultItemTicked(structure, p.ref, dispositions),
    existingProjectId: p.existingProjectId ?? null,
  }));
}

/** What a view lists, as its row says it. */
export type VaultViewLists =
  | { by: "kind"; kind: string | null }
  | { by: "folder"; folder: string | null }
  | { by: "project"; project: string | null };

export interface VaultViewRow {
  ref: string;
  name: string;
  viewType: string;
  lists: VaultViewLists;
  records: number;
  ticked: boolean;
  /**
   * Its project is unticked: the view is unticked with it and cannot be
   * ticked on its own (the approval drops a view pinned to a dropped
   * project). Ticking the project back brings it back.
   */
  projectLeftOut: boolean;
}

export function vaultViewRows(
  structure: VaultStructure,
  dispositions: unknown,
  /** The dispositions the page opened with: what orders the rows. */
  opened: unknown = dispositions
): VaultViewRow[] {
  const projectName = new Map(structure.projects.map((p) => [p.ref, p.name]));
  const ordered = inReadingOrder(structure.views, (v) =>
    v.projectRef && !vaultItemTicked(structure, v.projectRef, opened)
      ? 2
      : vaultItemTicked(structure, v.ref, opened)
        ? 0
        : 1
  );
  return ordered.map((v) => ({
    ref: v.ref,
    name: v.name,
    viewType: v.viewType,
    lists:
      v.basis === "folder"
        ? { by: "folder", folder: v.folder ?? null }
        : v.basis === "project"
          ? {
              by: "project",
              project: v.projectRef
                ? (projectName.get(v.projectRef) ?? null)
                : null,
            }
          : { by: "kind", kind: v.kind ?? null },
    records: typeof v.records === "number" ? v.records : 0,
    ticked: vaultItemTicked(structure, v.ref, dispositions),
    projectLeftOut:
      !!v.projectRef && !vaultItemTicked(structure, v.projectRef, dispositions),
  }));
}
