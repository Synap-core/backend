/**
 * What a vault import proposes BEYOND its records (decision 99b638b1, the
 * founder's answers to proposal 2e8ef52e, 16 Dec 2026): the projects its
 * project folders become and the views that list what it made. Both ride in
 * the run's ONE proposal (`data.vaultStructure`), each item a composite op
 * with a `ref` the reviewer ticks or unticks through the per-item doors
 * (`proposals.rejectItem` unticks, `proposals.restoreItem` ticks).
 *
 * A project nothing confirms (no folder note, no frontmatter saying so) is
 * filed UNTICKED: a `reject` disposition with the `not_confirmed` reason,
 * which is not a reviewer's denial (`countRejectedDispositions`). Unticking a
 * project unticks its view (the approval drops a view pinned to a dropped
 * project, `applyGraphDispositions`).
 *
 * Pure: shapes and readers only; the pod plans it (`import/vault-structure.ts`)
 * and pod admin reads it (the import review's Projects and Views steps).
 */

/** What made a folder a project, strongest first. */
export const VAULT_PROJECT_SIGNALS = [
  /** The folder note's frontmatter says so (`type: project`, a status, a goal, a due date). */
  "frontmatter",
  /** The folder has a folder note (`<folder>.md`, `index.md`, `README.md`). */
  "folder-note",
  /** Only the folder's name and place (a folder under a projects folder). */
  "folder",
] as const;
export type VaultProjectSignal = (typeof VAULT_PROJECT_SIGNALS)[number];

/** A signal that confirms the folder is a project: it starts ticked. */
export function vaultProjectConfirmed(signal: VaultProjectSignal): boolean {
  return signal !== "folder";
}

export interface VaultProjectProposal {
  /** The `create_project` op's ref (the per-item doors' `itemRef`). */
  ref: string;
  name: string;
  /** The folder path, `/` separators. */
  folder: string;
  /** Notes filed under the folder (records drawn from them come too). */
  notes: number;
  signal: VaultProjectSignal;
  /** Filed ticked (confirmed) or unticked. */
  tickedByDefault: boolean;
  /** A pod project of that name already exists: approval reuses it. */
  existingProjectId: string | null;
  /** The ref of the view made for it, if any. */
  viewRef: string | null;
}

/** Why a view was proposed. */
export const VAULT_VIEW_BASES = [
  "kind",
  "project",
  "calendar",
  "folder",
] as const;
export type VaultViewBasis = (typeof VAULT_VIEW_BASES)[number];

export interface VaultViewProposal {
  /** The `create_view` op's ref (the per-item doors' `itemRef`). */
  ref: string;
  name: string;
  viewType: string;
  basis: VaultViewBasis;
  /** basis kind / calendar: the kind it lists. */
  kind?: string;
  /** basis folder: the folder path. */
  folder?: string;
  /** basis project: the project's ref (unticking it unticks this view). */
  projectRef?: string;
  /**
   * Records it lists from this import, pod records it stamps included for a
   * kind list (a filter: later imports grow it).
   */
  records: number;
  tickedByDefault: boolean;
}

export interface VaultStructure {
  projects: VaultProjectProposal[];
  views: VaultViewProposal[];
  /**
   * What was not proposed and why, in plain words (a key that may not make a
   * project, an import with no space for its views). Absent: nothing held.
   */
  withheld?: { projects?: string; views?: string };
}

/** Prefix of every import view's stable key (`views.metadata.importKey`). */
export const VAULT_VIEW_KEY_PREFIX = "import-view:";

/** The stable key of an import view: its basis and what it filters on. */
export function vaultViewKey(basis: VaultViewBasis, value: string): string {
  return `${VAULT_VIEW_KEY_PREFIX}${basis}:${value.normalize("NFC").toLowerCase()}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The vault structure a proposal carries, or null when it carries none (any
 * other proposal, an import made before 16 Dec 2026). Defensive over stored
 * JSON: a malformed row is dropped, never thrown.
 */
export function readVaultStructure(data: unknown): VaultStructure | null {
  if (!isRecord(data) || !isRecord(data.vaultStructure)) return null;
  const raw = data.vaultStructure;
  const projects = (Array.isArray(raw.projects) ? raw.projects : []).filter(
    (p): p is VaultProjectProposal =>
      isRecord(p) &&
      typeof p.ref === "string" &&
      typeof p.name === "string" &&
      typeof p.folder === "string" &&
      (VAULT_PROJECT_SIGNALS as readonly unknown[]).includes(p.signal)
  );
  const views = (Array.isArray(raw.views) ? raw.views : []).filter(
    (v): v is VaultViewProposal =>
      isRecord(v) &&
      typeof v.ref === "string" &&
      typeof v.name === "string" &&
      typeof v.viewType === "string" &&
      (VAULT_VIEW_BASES as readonly unknown[]).includes(v.basis)
  );
  const withheld = isRecord(raw.withheld)
    ? {
        ...(typeof raw.withheld.projects === "string"
          ? { projects: raw.withheld.projects }
          : {}),
        ...(typeof raw.withheld.views === "string"
          ? { views: raw.withheld.views }
          : {}),
      }
    : undefined;
  if (projects.length === 0 && views.length === 0 && !withheld) return null;
  return {
    projects,
    views,
    ...(withheld && Object.keys(withheld).length > 0 ? { withheld } : {}),
  };
}

/**
 * Whether an item (a project or a view) is ticked NOW: no `reject`
 * disposition on its ref. A view whose project is unticked is unticked too,
 * whatever its own disposition says (the approval drops it).
 */
export function vaultItemTicked(
  structure: VaultStructure,
  ref: string,
  dispositions: unknown
): boolean {
  const rejected = (r: string): boolean => {
    if (!isRecord(dispositions)) return false;
    const d = dispositions[r];
    return isRecord(d) && d.status === "reject";
  };
  if (rejected(ref)) return false;
  const view = structure.views.find((v) => v.ref === ref);
  return view?.projectRef ? !rejected(view.projectRef) : true;
}
