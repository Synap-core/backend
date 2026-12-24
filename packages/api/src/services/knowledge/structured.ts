/**
 * Structured substrate — the ENUMERATIVE lane of the unified knowledge router.
 *
 * When a query is list-shaped ("what are my tasks", "list my companies") and
 * names a typed profile, relevance recall is the wrong tool: the user wants the
 * COMPLETE typed set, not the top-k fuzzy matches (and with the embedding
 * provider down, fuzzy recall degrades to keyword-only — worse still). This
 * dispatches a scoped, TYPED entity query through the SAME access doors
 * `entities.list` uses — the `workspaceLensWhere`/`accessScopeWhere` floor plus
 * the `profileSlugScopeConditionFromRows` polymorphic type match — never a hand-rolled
 * scope. Minimal by design: a profile + one optional status filter (tasks); no
 * general query language.
 */
import {
  db,
  entities,
  and,
  isNull,
  desc,
  drizzleSql,
  profileSlugScopeConditionFromRows,
  listableEntityWhere,
} from "@synap/database";
import {
  accessScopeWhere,
  projectLensWhere,
} from "../../utils/project-scope.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { inSpaceEntityWhere } from "../retrieval/space-lens.js";
import { assertKnownProfileSlug } from "../../utils/assert-known-profile-slug.js";
import {
  recallWindowWhere,
  type RecallWindow,
} from "../retrieval/recall-window.js";

export interface StructuredParams {
  /** Catalog-resolved profile slug the enumerative query named. */
  profileSlug: string;
  userId: string;
  workspaceId?: string | null;
  projectId?: string | null;
  /** Optional status word — applied to the task lane only (see TASK_STATUS_SYNONYMS). */
  status?: string;
  limit: number;
  /** A time window on `updatedAt` (`retrieval/recall-window.ts`). */
  window?: RecallWindow | null;
}

/**
 * Spoken task-status words → the seeded `task.status` enum values
 * (todo / in-progress / done / cancelled — see ensure-system-profiles). Only the
 * words T1 supports; an unmapped word yields NO filter (return all of the
 * profile, honestly, rather than silently matching zero).
 */
const TASK_STATUS_SYNONYMS: Record<string, string> = {
  open: "todo",
  pending: "todo",
  todo: "todo",
  done: "done",
  complete: "done",
  completed: "done",
};

/**
 * Run the typed enumerative query. Returns raw entity rows (same shape the
 * semantic substrate surfaces) so the router can present them alongside the
 * other substrates with an identical item shape.
 */
export async function structuredLookup(
  params: StructuredParams
): Promise<Record<string, unknown>[]> {
  const { profileSlug, userId, workspaceId, projectId, status, limit } = params;

  // SAME floor doors as entities.list, and the SAME space lens: under an
  // explicit `workspaceId` the enumeration lists what is IN that space (its
  // rows, plus pod-wide rows wearing a facet there or filed for it —
  // `services/retrieval/space-lens.ts`), never the caller's other pod-wide
  // rows. This lane used to add pod-wide globals under a lens
  // (`includeGlobalsInLens`), which made a space-scoped ask enumerate
  // pod-wide personal records (report fd03bd6d). A lens is now only ever the
  // caller's explicit filter (decision 756c740f; a declared focus is a boost
  // and never reaches here), so "list my tasks" with no space still reads
  // every task the caller can see (`workspaceLens: undefined`).
  const floor = projectId
    ? accessScopeWhere({
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
      })
    : accessScopeWhere({
        // The non-project branch previously floored on bare
        // `workspaceLensWhere(entities.workspaceId, ...)`, whose `userVisibleWhere`
        // NULL clause treats `workspace_id IS NULL` as pod-wide-visible-to-ALL.
        // For `entities`, a NULL workspace means owner-PRIVATE, so that leaked
        // every user's pod-wide entities. accessScopeWhere's pod-personal branch
        // gates NULL rows to their owner. `includeGlobalsInLens` reproduces the
        // old `includeGlobals: true`, and is OFF now (see above);
        // `facetLens` honors role-as-lens on this READ path.
        workspaceIdColumn: entities.workspaceId,
        entityIdColumn: entities.id,
        ownerColumn: entities.userId,
        userId,
        workspaceLens: workspaceId ?? undefined,
        facetLens: true,
      });

  // `workspaceId ?? undefined` — the SAME coercion the entity floor does two
  // statements up (`workspaceLens: workspaceId ?? undefined`), and it must
  // match or the two halves of this query disagree about what "no lens" means.
  //
  // `ask`'s hub route defaults an unpinned query to `workspaceId = null`
  // meaning "pod-wide query / no lens" (rest/knowledge.ts:717). But
  // `resolveFacetVisibilityScope` reads `null` as its OWN narrower thing —
  // "the caller's pod-wide roles ONLY" — which compiles to
  // `isNull(entity_facets.workspace_id)`. So a pod-wide `ask` floored the
  // ENTITY half at "everything the caller can see" while flooring the FACET
  // half at "facets attached with no workspace", and every role-profile facet
  // attached under a real workspace vanished.
  //
  // Live proof on the team pod: pod-wide "list our companies" (a KIND slug →
  // `entities.type`, no facet predicate) returned 200 rows, while "list our
  // clients" (a ROLE slug → facet EXISTS) returned 0 — over a pod holding 20
  // `client` facets. Only the facet branch differed. `undefined` gives the
  // identity-wide floor (`allowedWorkspaceIds`), which is what a lens-less
  // enumeration means and what the entity half already used.
  const facetVisibilityScope = await resolveFacetVisibilityScope(
    userId,
    projectId ? undefined : (workspaceId ?? undefined)
  );

  // Fail closed on a slug this pod has no profile for — the enumerative lane
  // must not answer "you have none" to a question about vocabulary that does
  // not exist here (see assertKnownProfileSlug).
  const slugRows = await assertKnownProfileSlug(db, profileSlug);

  const conditions = [
    isNull(entities.deletedAt),
    floor,
    // THE listing rule: an enumeration ("list our deals") leaves probe and
    // demo rows out, unless the ask is lensed on a project (the demo toggle).
    listableEntityWhere({ projectLens: projectId }),
    // Polymorphic type match (kind → entities.type; role → facet EXISTS) — the
    // one door entities.list resolves a single caller-supplied slug through,
    // built from the rows the assert above already resolved (one lookup).
    profileSlugScopeConditionFromRows(
      db,
      profileSlug,
      slugRows,
      facetVisibilityScope
    ),
  ];

  if (projectId) conditions.push(projectLensWhere(entities.id, projectId));
  // Both lenses compose (`synap_ask`: "orthogonal to workspaceId"): the
  // project floor above carries no space, so the space narrows it here.
  if (projectId && workspaceId)
    conditions.push(inSpaceEntityWhere(userId, workspaceId));
  const inWindow = recallWindowWhere(entities.updatedAt, params.window);
  if (inWindow) conditions.push(inWindow);

  // Optional status filter (task lane only). Map the spoken word to the seeded
  // enum; an unrecognized word or a non-task profile → no filter (return all).
  if (status && profileSlug === "task") {
    const mapped = TASK_STATUS_SYNONYMS[status.toLowerCase()];
    if (mapped) {
      conditions.push(
        drizzleSql`${entities.properties}->>'status' = ${mapped}`
      );
    }
  }

  const rows = await db.query.entities.findMany({
    where: and(...conditions),
    orderBy: [desc(entities.createdAt)],
    limit,
  });
  return rows as Record<string, unknown>[];
}
