/**
 * Where ONE import item lands (its home): moved out of `import-deep.ts` so the
 * default (deterministic) path and the key fence read the same rule as the AI
 * path without importing the structurer (`services/import/item-homes.ts`).
 * `import-deep.ts` re-exports these names.
 */

/** Optional multi-home pin applied to create_entity ops for one import note. */
export interface ItemHome {
  targetWorkspaceId?: string;
  projectId?: string;
}

/**
 * Case-insensitive segment match of `item.path` / `item.title` against
 * available workspace **names**. Prefers longer names so a more specific
 * workspace wins over a shorter substring-equal name. Backend-agnostic: only
 * uses names from `availableWorkspaces`, never hardcodes product labels.
 */
export function matchWorkspaceFromPath(
  item: { path?: string[]; title?: string },
  availableWorkspaces: Array<{ id: string; name: string }>
): string | undefined {
  if (!availableWorkspaces.length) return undefined;

  const segments: string[] = [];
  for (const seg of item.path ?? []) {
    const n = String(seg ?? "")
      .toLowerCase()
      .trim();
    if (n) segments.push(n);
  }
  const title = String(item.title ?? "")
    .toLowerCase()
    .trim();
  if (title) {
    segments.push(title);
    for (const part of title.split(/[/\\|>]+/)) {
      const n = part.trim();
      if (n) segments.push(n);
    }
  }
  if (segments.length === 0) return undefined;

  // Longer names first so "Work Stuff" beats "Work" when both would match.
  const sorted = [...availableWorkspaces].sort(
    (a, b) => b.name.length - a.name.length
  );
  for (const ws of sorted) {
    const name = String(ws.name ?? "")
      .toLowerCase()
      .trim();
    if (!name) continue;
    if (segments.some((seg) => seg === name)) return ws.id;
  }
  return undefined;
}

/**
 * Resolve multi-home destination for one import note.
 *
 * Precedence:
 *   0. The item's own `homeWorkspaceId` (the caller named it; checked against
 *      the key's reach before structuring, `refuseItemWorkspacesOutsideReach`)
 *   1. Structure result `targetWorkspaceId` if it is a known available workspace id
 *   2. Path/title segment match against available workspace names (longer first)
 *   3. Omit (pod-wide / ambient default)
 *
 * `projectId` is only set when the structure result supplies a project id.
 */
export function resolveItemHome(
  item: { path?: string[]; title?: string; homeWorkspaceId?: string },
  structure: {
    targetWorkspaceId?: string | null;
    targetProjectId?: string | null;
  },
  availableWorkspaces?: Array<{ id: string; name: string }>
): ItemHome {
  const home: ItemHome = {};
  const wsList = availableWorkspaces ?? [];
  const validIds = new Set(wsList.map((w) => w.id));

  if (item.homeWorkspaceId) {
    home.targetWorkspaceId = item.homeWorkspaceId;
  } else if (
    structure.targetWorkspaceId &&
    validIds.has(structure.targetWorkspaceId)
  ) {
    home.targetWorkspaceId = structure.targetWorkspaceId;
  } else {
    const fromPath = matchWorkspaceFromPath(item, wsList);
    if (fromPath) home.targetWorkspaceId = fromPath;
  }

  if (structure.targetProjectId) {
    home.projectId = structure.targetProjectId;
  }

  return home;
}

/**
 * A pod project as the structuring model may be offered it, with the spaces
 * it spans: its home space and the spaces it uses (`uses` edges). Absent
 * `spaceIds` = not known (the pick is then checked against the list only).
 */
export interface ImportProjectCandidate {
  id: string;
  name: string;
  description?: string;
  spaceIds?: string[];
}

/** Projects sent to the structuring model (the prompt stays small). */
export const PROJECTS_FOR_MODEL_MAX = 20;

/**
 * The projects an import may file into, as offered to the model (finding
 * d6f57783: offered the pod's 20 newest projects whatever their space, the
 * model filed a vault essay into "Soirées Bordeaux", a nightlife map of
 * another space). A run that names its space offers only the projects of
 * that space (home or used); a run that names none offers every visible
 * project, and each pick is then checked against its note's space
 * (`fitProjectPick`). Newest first as given, at most PROJECTS_FOR_MODEL_MAX.
 * Pure.
 */
export function projectsForImport(
  projects: ReadonlyArray<ImportProjectCandidate>,
  runWorkspaceId: string | null | undefined
): ImportProjectCandidate[] {
  const fits = runWorkspaceId
    ? projects.filter((p) => p.spaceIds?.includes(runWorkspaceId))
    : projects;
  return fits.slice(0, PROJECTS_FOR_MODEL_MAX);
}

/** What a note says of itself, for `noteNamesProject`. */
type NoteEvidence = {
  path?: string[];
  title?: string;
  body?: string;
  metadata?: Record<string, unknown>;
  links?: Array<{ targetName: string }>;
};

const foldName = (s: string): string =>
  s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether the note itself names the project, as whole words: in a folder of its
 * path, its title, its text, a frontmatter value or a link. Pure.
 */
function noteNamesProject(note: NoteEvidence, name: string): boolean {
  const wanted = foldName(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!wanted) return false;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${wanted}(?![\\p{L}\\p{N}])`, "u");
  return [
    ...(note.path ?? []),
    note.title,
    note.body,
    ...Object.values(note.metadata ?? {}).flat(),
    ...(note.links ?? []).map((l) => l.targetName),
  ].some((v) => typeof v === "string" && re.test(foldName(v)));
}

/**
 * The model's project pick for one note, kept only when it is a project the
 * import offered, the note itself names it (`noteNamesProject`: the pick alone
 * is a guess) AND it spans the note's space: a project of another space is
 * dropped, never applied. A project that spans no space (pod-wide), or whose
 * spaces are not known, fits any note; a note whose space is not settled yet
 * (no run space, no pick) keeps an offered pick. Pure.
 */
export function fitProjectPick(
  pick: string | null | undefined,
  itemSpaceId: string | null | undefined,
  offered: ReadonlyArray<ImportProjectCandidate> | undefined,
  note: NoteEvidence
): string | null {
  if (!pick) return null;
  const project = offered?.find((p) => p.id === pick);
  if (!project || !noteNamesProject(note, project.name)) return null;
  const spaces = project.spaceIds;
  if (!spaces || spaces.length === 0 || !itemSpaceId) return pick;
  return spaces.includes(itemSpaceId) ? pick : null;
}
