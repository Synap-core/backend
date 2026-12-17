/**
 * The kinds an import may type its records with: those usable in the space
 * it files into (`usableInSpace`: pod-wide, homed there, or shared with it),
 * never another space's domain kinds (finding 6dfcf36d, round 16 on the
 * founder's vault: an import into a test space typed a YouTube channel as
 * another space's 'source-soirees', tools as 'tool_request', a project as a
 * 'campaign' and an essay's imagined fund as 8 'funding-source' records).
 *
 * The person SEES those kinds (the kind floor shows a pod-scope kind homed in
 * any space they belong to), but a record of this import lands in its own
 * space, where they mean nothing. A pick outside this set is retyped `note`
 * after the AI (`import-deep.ts`, `validSlugs`), so the model's guess never
 * reaches the pod. With no target space (a pod-wide import), every visible
 * kind stays offered, as before.
 */
import { usableInSpace } from "@synap/database";

/** A kind as the profile read returns it: its id and its home. */
export interface KindHome {
  id: string;
  workspaceId?: string | null;
}

/**
 * The kinds of `rows` usable in `workspaceId`, given the spaces each is
 * shared with (`sharedWithById`; a kind absent there is shared with none).
 * Order kept. Pure.
 */
export function kindsUsableInSpace<T extends KindHome>(
  rows: ReadonlyArray<T>,
  workspaceId: string | null,
  sharedWithById: ReadonlyMap<string, readonly string[]>
): T[] {
  if (workspaceId === null) return [...rows];
  return rows.filter((r) =>
    usableInSpace(
      {
        workspaceId: r.workspaceId ?? null,
        sharedWith: sharedWithById.get(r.id) ?? null,
      },
      workspaceId
    )
  );
}

/** The kinds homed in another space than `workspaceId`: the only ones whose grants matter. Pure. */
export function kindsHomedElsewhere<T extends KindHome>(
  rows: ReadonlyArray<T>,
  workspaceId: string | null
): T[] {
  if (workspaceId === null) return [];
  return rows.filter((r) => !!r.workspaceId && r.workspaceId !== workspaceId);
}
