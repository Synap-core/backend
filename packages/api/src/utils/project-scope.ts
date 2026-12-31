/**
 * `project-scope` — the EXPOSURE axis of the unified access seam.
 *
 * The deliberate mirror of `user-visible-where.ts` (the WORKSPACE axis). Where
 * workspace is a lens keyed on `workspace_id`, exposure is a cross-cutting data
 * scope keyed on the entity graph: an entity is "exposed to" an anchor iff it IS
 * that anchor entity, or it has a **whitelisted exposure edge** pointing at it
 * (source = exposed row, target = anchor entity). Anchor membership lives in the
 * `project_members` table (keyed on `projects.id`), so it is a fast indexed
 * access-join — exactly like `workspace_members` for the workspace axis.
 *
 * Two whitelisted exposure edges (`EXPOSURE_RELATION_TYPES`):
 *   - `belongs_to_project` — an entity belongs to a project (the original axis).
 *   - `visible_to`         — the GENERIC exposure edge: expose ANY entity (a page,
 *      a deal, a doc, an artifact) to ANY anchor (a client, a portal). This is the
 *      substrate for client portals / multi-tenant. ONLY these explicit edges
 *      grant exposure — an incidental `mentions`/`related_to` link does NOT
 *      (relation-type whitelist = the safety guarantee).
 *
 * Two roles, both as composable Drizzle predicates over an ENTITY-ID column:
 *   - `exposureMemberWhere` — the FLOOR's third access source: rows the user may
 *      see because they are a member of the owning anchor. ORed into the access
 *      floor alongside the workspace union + pod-personal branch.
 *   - `exposureLensWhere`   — the optional NARROWING lens to a single anchor.
 *      PURE: it must be ANDed with the access floor by the caller
 *      (`accessScopeWhere`); on its own it only narrows and can never widen.
 *
 * `projectMemberWhere` / `projectLensWhere` are kept as behaviour-preserving
 * presets (relationType = `belongs_to_project`) so the project axis is unchanged.
 *
 * Both operate on whichever entity-id column the table exposes (e.g.
 * `entities.id`). DOCUMENTS carry no exposure edge of their own: a document
 * FOLLOWS ITS ENTITY (`exposureDocumentWhere`: the document is visible when an
 * entity whose `document_id` it is, is exposed). No writer ever put a document
 * id on an exposure edge, so the old `exposureMemberWhere(documents.id, …)`
 * shape matched nothing (Sites W2). Tables without an entity-graph identity
 * (LENS-CONFIG tables like views/property_defs) do NOT use this axis — views
 * get their own member branch (`utils/view-visibility.ts`).
 *
 * GUESTS (Sites W2). A `project_members.role = 'guest'` membership admits
 * EXPLICIT shares only (`visible_to`), never `belongs_to_project` and never the
 * legacy anchor twin entity. Any other role keeps today's semantics.
 */

import { grantReadPredicate } from "../access/grant-read.js";
import { projectVisibleWhere } from "../access/project-visibility.js";
import { AccessContext } from "../access/context.js";
import {
  and,
  eq,
  inArray,
  isNull,
  isNotNull,
  or,
  membershipHolderIds,
} from "@synap/database";
import { not, sql as drizzleSql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  db,
  memberWorkspaceIds,
  podSharedEntityIdsFor,
  podSharedEntityIdsForSpaces,
  podSharedFacetForSpacesWhere,
  homeSpaceSharedWhere,
  homeSpaceInLensWhere,
  homeSpaceInSpacesWhere,
  type SpaceIds,
} from "@synap/database";
import { sessionDocumentReadableWhere } from "../access/session-visibility.js";
import {
  projectMembers,
  projects,
  liveRelationWhere,
  relations,
  entities,
  entityFacets,
  workspaceMembers,
} from "@synap/database/schema";
import {
  userVisibleWhere,
  workspaceLensWhere,
  podGuestWhere,
  GUEST_PROJECT_ROLE,
  type WorkspaceLens,
} from "./user-visible-where.js";

export { GUEST_PROJECT_ROLE };

/** The canonical relation type that expresses project membership of an entity. */
export const BELONGS_TO_PROJECT = "belongs_to_project";

/**
 * The GENERIC exposure edge — "this entity is exposed to that anchor". The
 * generalization of project membership to ANY anchor entity (a client, a portal).
 * Source = exposed row, target = anchor. Only this whitelisted edge grants
 * exposure; an incidental link (`mentions`, `related_to`, …) does NOT.
 */
export const VISIBLE_TO = "visible_to";

/**
 * The relation types that grant access through the EXPOSURE axis. Anchor
 * membership admits (a) the anchor entity itself and (b) any row carrying one of
 * these edges to it. `belongs_to_project` keeps projects working; `visible_to` is
 * the generic client/portal exposure edge. Whitelist = the leak guardrail: adding
 * a type here is a deliberate, reviewable widening of what counts as "exposed".
 */
export const EXPOSURE_RELATION_TYPES = [
  BELONGS_TO_PROJECT,
  VISIBLE_TO,
] as const;

/**
 * The whitelist as a TYPE — so the type system (not just a runtime default)
 * refuses an arbitrary relation (`"mentions"`, `"related_to"`) at every call
 * site. Widening exposure = adding a member to `EXPOSURE_RELATION_TYPES`, a
 * deliberate + reviewable edit. A caller CANNOT pass an off-whitelist edge.
 */
export type ExposureRelationType = (typeof EXPOSURE_RELATION_TYPES)[number];

/** A GUEST membership admits explicit shares only. */
export const GUEST_EXPOSURE_RELATION_TYPES = [
  VISIBLE_TO,
] as const satisfies readonly ExposureRelationType[];

/**
 * Subquery: the anchor ids the user is a member of (via `project_members`, keyed
 * on `projects.id`), split by role. Correlated/optimisable as a semi-join by
 * Postgres — one round-trip regardless of how many anchors.
 *   - `member`: every role except `guest` (`IS DISTINCT FROM`, so a NULL role
 *     can never silently drop a row);
 *   - `guest`:  `role = 'guest'` only.
 */
function userAnchorIdsSubquery(userId: string, which: "member" | "guest") {
  return db
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        inArray(projectMembers.userId, membershipHolderIds(userId)),
        which === "guest"
          ? eq(projectMembers.role, GUEST_PROJECT_ROLE)
          : drizzleSql`${projectMembers.role} IS DISTINCT FROM ${GUEST_PROJECT_ROLE}`
      )
    );
}

/**
 * `projectIdColumn` is a project the user holds a `project_members` row on,
 * whatever the role (guests included). The member branch of the `projects`,
 * `project_tracks` and exposed-`views` rules: being a member of a project shows
 * you the project.
 */
export function projectMembershipWhere(
  projectIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return inArray(
    projectIdColumn,
    db
      .select({ id: projectMembers.projectId })
      .from(projectMembers)
      .where(inArray(projectMembers.userId, membershipHolderIds(userId)))
  );
}

/**
 * Subquery: entity ids that carry one of `relationTypes` (an exposure edge) to
 * one of the anchors in `anchorIds`. Exposure edges are source=exposed-row →
 * target=anchor, so the exposed-row ids are the `source_entity_id`s.
 */
function exposedByAnyAnchorSubquery(
  anchorIds: ReturnType<typeof userAnchorIdsSubquery>,
  relationTypes: readonly ExposureRelationType[]
) {
  return db
    .select({ id: relations.sourceEntityId })
    .from(relations)
    .where(
      and(
        inArray(relations.type, [...relationTypes]),
        inArray(relations.targetEntityId, anchorIds),
        liveRelationWhere()
      )
    );
}

/**
 * FLOOR BRANCH — rows (by entity id) the user can see THROUGH anchor membership,
 * over the given exposure `relationTypes` (default: both project + visible_to).
 * Two cases, ORed:
 *   (a) the entity IS an anchor the user is a member of, or
 *   (b) the entity has an exposure edge to an anchor the user is a member of.
 *
 * This is the third access source in the security floor (alongside the workspace
 * union and the pod-personal branch). It WIDENS access by design: an anchor
 * member sees that anchor's exposed data even in workspaces they are not a member
 * of — and nothing else there (the branch only admits rows exposed to their
 * anchors).
 *
 * Project exposure is live: anchors are `projects.id` (`project_members.projectId`
 * → `projects.id`), and exposure edges target that same id.
 *
 * GUEST anchors (`role = 'guest'`) admit only the `visible_to` subset of
 * `relationTypes`, and never case (a): least privilege — the project row itself
 * reaches a guest through the `projects` member branch, not through its twin.
 */
export function exposureMemberWhere(
  entityIdColumn: AnyPgColumn,
  userId: string,
  relationTypes: readonly ExposureRelationType[] = EXPOSURE_RELATION_TYPES
): SQL {
  // Build the user's anchor-id subquery ONCE and reuse it for both branches —
  // distinct Drizzle subquery instances emit duplicate SQL (a second redundant
  // scan of project_members on a predicate that runs on every entity read).
  const memberAnchors = userAnchorIdsSubquery(userId, "member");
  const branches: SQL[] = [
    inArray(entityIdColumn, memberAnchors),
    inArray(
      entityIdColumn,
      exposedByAnyAnchorSubquery(memberAnchors, relationTypes)
    ),
  ];
  const guestTypes = relationTypes.filter((t) =>
    (GUEST_EXPOSURE_RELATION_TYPES as readonly string[]).includes(t)
  );
  if (guestTypes.length > 0) {
    branches.push(
      inArray(
        entityIdColumn,
        exposedByAnyAnchorSubquery(
          userAnchorIdsSubquery(userId, "guest"),
          guestTypes
        )
      )
    );
  }
  return or(...branches)!;
}

/**
 * Subquery: the `document_id`s of live entities matching `entityWhere`. The one
 * shape by which a DOCUMENT follows its ENTITY on the exposure axis (floor and
 * project lens alike). `document_id IS NOT NULL` keeps the id set NULL-free.
 */
function entityDocumentIdsSubquery(entityWhere: SQL) {
  return db
    .select({ id: entities.documentId })
    .from(entities)
    .where(
      and(
        isNull(entities.deletedAt),
        isNotNull(entities.documentId),
        entityWhere
      )
    );
}

/**
 * FLOOR BRANCH — a DOCUMENT FOLLOWS ITS ENTITY on the exposure axis (Sites W2):
 * the document is visible through anchor membership exactly when an entity
 * whose body it is (`entities.document_id`) is. The SAME `exposureMemberWhere`
 * predicate, evaluated on the entity — not a copy. A standalone document (no
 * entity points at it) is never exposed.
 */
export function exposureDocumentWhere(
  documentIdColumn: AnyPgColumn,
  userId: string,
  relationTypes: readonly ExposureRelationType[] = EXPOSURE_RELATION_TYPES
): SQL {
  return inArray(
    documentIdColumn,
    entityDocumentIdsSubquery(
      exposureMemberWhere(entities.id, userId, relationTypes)
    )
  );
}

/**
 * SPACE-KEYED subquery: entity ids that carry a LIVE facet (a role/overlay)
 * stamped in one of `spaces`. A NULL facet workspace is in no set (NULL IN (…)
 * is not TRUE), so pod-wide facets are not matched here — decision B
 * (`podSharedFacetInSpacesWhere`) is their door. The user-keyed lenses below
 * pass the caller's spaces; a key grant passes its own `workspaceIds`
 * (access/grant-read.ts), so the app and the member read ONE rule.
 */
function liveFacetEntityIdsInSpaces(spaces: SpaceIds) {
  return (
    db
      .select({ id: entityFacets.entityId })
      .from(entityFacets)
      // `entity_facets` is soft-delete only (detach sets `deletedAt`, never hard
      // deletes). Without this, a REVOKED role would keep granting the lens forever
      // — every other reader filters it; this is the access-revocation gate.
      .where(
        and(
          inArray(entityFacets.workspaceId, spaces),
          isNull(entityFacets.deletedAt)
        )
      )
  );
}

/**
 * Subquery: entity ids that carry a facet (a role/overlay) in a workspace the
 * user is a MEMBER of — the space-keyed form over `workspace_members`. A NULL
 * facet workspace never matches, so pod-wide facets grant no lens access.
 * Semi-join, one round-trip regardless of facet count.
 */
function facetLensedEntityIdsSubquery(userId: string) {
  return liveFacetEntityIdsInSpaces(memberWorkspaceIds(userId));
}

/**
 * FLOOR BRANCH — the ROLE-AS-LENS share grant (Membership → Visibility). An
 * entity is visible to `userId` when it carries a facet (a role/overlay) in a
 * workspace `userId` is a member of. This is the mechanism behind "entity =
 * pod-wide identity; roles = the workspace lens": attaching a role to an entity
 * in a shared workspace both curates it into that workspace's view AND grants
 * that workspace's members read — while an un-roled pod-wide entity stays
 * owner-private (this branch admits nothing for it).
 *
 * WIDENING-ONLY, by construction: it is ORed into the floor and can only ADD an
 * entity the owner EXPLICITLY gave a workspace-role. It never removes a row, and
 * it never admits a private (un-faceted, NULL-workspace) entity — so it cannot
 * leak a solo user's private corpus. Gated on real `workspace_members`
 * membership, symmetric across users (binds the caller's id, never a row owner).
 *
 * Applied ONLY where an entity-id column actually maps to `entity_facets.entity_id`
 * (the `entities` rule) — opt-in via `accessScopeWhere({ facetLens: true })`, so
 * tables without entity-facet identity (documents, …) are unaffected.
 */
export function facetLensMemberWhere(
  entityIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return inArray(entityIdColumn, facetLensedEntityIdsSubquery(userId));
}

/**
 * FLOOR BRANCH — the POD-LEVEL twin of `facetLensMemberWhere` (Membership →
 * Visibility, Wave 2). `facetLensMemberWhere` grants a WORKSPACE's members read
 * on an entity that carries a facet in THAT workspace; a POD-WIDE facet
 * (`entity_facets.workspace_id IS NULL`) joins no workspace, so before this
 * branch it granted nobody anything and a pod-wide role (a `client` facet on a
 * pod-scoped company, say) was visible only to the run owner.
 *
 * SHARED is defined as (founder decision B, 2026-09-27): the ENTITY is itself
 * pod-wide (`workspace_id IS NULL`) AND it carries a LIVE pod-wide facet whose
 * ROLE is granted to a space the caller belongs to (a seat, or their own
 * space), AND the caller was not removed from the pod. The seat is enough: a
 * person invited to one space has no `pod_members` row — the ONE predicate
 * `podSharedEntityIdsFor`
 * (@synap/database utils/facet-visibility.ts). Never "every pod member": a
 * role's facet shares its entity only with the spaces the role is granted to.
 *
 * WIDENING-ONLY and NARROW BY CONSTRUCTION:
 *   - it is ORed into the floor — it never removes a row;
 *   - it requires a pod-wide row, so it can NEVER admit a workspace-scoped
 *     (`workspace_id` non-null) row — no workspace data is widened;
 *   - it requires an explicit, live facet attachment, so an UN-FACETED pod-wide
 *     entity stays owner-private under `podPersonal`;
 *   - it binds the CALLER's id only (symmetric across users, never a row owner);
 *   - a guest, someone with no seat, or someone removed from the pod matches
 *     nothing — fail closed.
 */
export function podSharedFacetWhere(
  workspaceIdColumn: AnyPgColumn,
  entityIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return and(
    isNull(workspaceIdColumn),
    // Live pod-wide facet + role granted to a caller's space + not removed
    // (decision B) — the shared builder, never a local copy.
    inArray(entityIdColumn, podSharedEntityIdsFor(userId))
  )!;
}

/**
 * SPACE-KEYED twin of `podSharedFacetWhere`: a POD-WIDE entity wearing a LIVE
 * pod-wide facet whose role is granted to one of `spaces` (decision B over a
 * given set of spaces — `podSharedEntityIdsForSpaces`). No presence gate: a
 * key grant reads under the person's floor, which carries it.
 */
export function podSharedFacetInSpacesWhere(
  workspaceIdColumn: AnyPgColumn,
  entityIdColumn: AnyPgColumn,
  spaces: SpaceIds
): SQL {
  return and(
    isNull(workspaceIdColumn),
    inArray(entityIdColumn, podSharedEntityIdsForSpaces(spaces))
  )!;
}

/**
 * The ROLE reach of a set of spaces over entities — what a member of `spaces`
 * sees beyond the rows stamped there: (a) an entity with a LIVE facet stamped
 * in one of them (`facetLensMemberWhere`'s rule), or (b) a pod-wide entity
 * wearing a live pod-wide facet whose role is granted to one of them
 * (`podSharedFacetWhere`'s rule). Used by a space-restricted key grant
 * (access/grant-read.ts), ORed with its own workspace match.
 */
export function roleInSpacesWhere(
  workspaceIdColumn: AnyPgColumn,
  entityIdColumn: AnyPgColumn,
  spaces: SpaceIds
): SQL {
  return or(
    inArray(entityIdColumn, liveFacetEntityIdsInSpaces(spaces)),
    podSharedFacetInSpacesWhere(workspaceIdColumn, entityIdColumn, spaces)
  )!;
}

/**
 * FLOOR BRANCH — a DOCUMENT FOLLOWS ITS ENTITY (founder decision 2026-09-25).
 * A pod-wide document attached to an entity (`entities.document_id`) that is
 * POD-SHARED (`podSharedFacetWhere`, evaluated on the ENTITY) is shared with the
 * pod's members too — reading the body of a note you can see is the point of
 * seeing it. The SAME predicate as the entity branch, not a copy: the entity
 * subquery runs `podSharedFacetWhere(entities.workspace_id, entities.id, …)`.
 *
 * NARROW BY CONSTRUCTION: pod-wide documents only (a workspace document is the
 * workspace floor's business); a standalone document (no entity points at it)
 * or one whose entity is not pod-shared matches nothing and stays owner-only
 * under `podPersonal`. No new share flag: the entity's pod-wide facet is the
 * signal. Someone with no seat matches nothing.
 */
export function podSharedDocumentWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return podWideBodyOfWhere(
    documentWorkspaceIdColumn,
    documentIdColumn,
    podSharedFacetWhere(entities.workspaceId, entities.id, userId)
  );
}

/**
 * SPACE-KEYED twin of `podSharedDocumentWhere`: a pod-wide document that is
 * the body of a live POD-SHARED entity of `spaces` (decision B,
 * `podSharedFacetInSpacesWhere`). Exactly the member document rule: a body is
 * NOT shared on branch (a) (a facet stamped in the space), for a member or a
 * key alike (rv-security B-4); widen both together if ever.
 */
export function podSharedDocumentInSpacesWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  spaces: SpaceIds
): SQL {
  return podWideBodyOfWhere(
    documentWorkspaceIdColumn,
    documentIdColumn,
    podSharedFacetInSpacesWhere(entities.workspaceId, entities.id, spaces)
  );
}

/**
 * FLOOR BRANCH — A PART FOLLOWS ITS WHOLE (founder decision 22226da5,
 * 2026-11-09): a pod-wide document that is the body of a live entity STORED
 * in a space the caller reads is readable by them, exactly as the entity is
 * (the workspace branch of the entity floor: `userVisibleWhere` on the
 * ENTITY's `workspace_id`). Agent-written bodies landed pod-wide while their
 * entity sat in a space, so a member, or a key limited to that space, read
 * the record and got not_found on its body.
 *
 * NARROW BY CONSTRUCTION (the `podSharedDocumentWhere` rules): pod-wide
 * documents only (a document stored in a space is that space's business); a
 * standalone document, the body of a pod-wide entity, or the body of a trashed
 * one matches nothing and stays owner-only under `podPersonal`; it binds the
 * caller's id only; a guest holds no member or owned space and is no pod
 * reader, so it matches nothing for them. A body is never a FILED document
 * (`filedDocumentWhere`), so no list starts showing bodies.
 */
export function spaceEntityBodyDocumentWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return podWideBodyOfWhere(
    documentWorkspaceIdColumn,
    documentIdColumn,
    storedInVisibleSpaceWhere(entities.workspaceId, userId)
  );
}

/**
 * The LENS form of `spaceEntityBodyDocumentWhere`: browsing space(s) `lens`
 * also surfaces the pod-wide body of an entity stored there. Self-gating on
 * the caller's read of the entity's space; still a narrow, ANDed with the
 * floor.
 */
export function spaceEntityBodyInLensWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  userId: string,
  lens: string | string[]
): SQL {
  const ids = Array.isArray(lens) ? lens : [lens];
  return podWideBodyOfWhere(
    documentWorkspaceIdColumn,
    documentIdColumn,
    and(
      inArray(entities.workspaceId, ids),
      storedInVisibleSpaceWhere(entities.workspaceId, userId)
    )!
  );
}

/**
 * A row STORED in a space the caller reads: the workspace branch of the
 * entity floor (`accessScopeWhere`). The `isNotNull` guard is the point:
 * `userVisibleWhere` alone admits every NULL-workspace row owner-blind.
 */
function storedInVisibleSpaceWhere(
  workspaceIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return and(
    isNotNull(workspaceIdColumn),
    userVisibleWhere(workspaceIdColumn, userId)
  )!;
}

/**
 * SPACE-KEYED twin of `spaceEntityBodyDocumentWhere`, for a key grant limited
 * to `spaces` (access/grant-read.ts): the pod-wide body of a live entity
 * stored in one of them. Those are the rows the same key reads once the body
 * is stored in the space, so the grant reads a body wherever it was left.
 */
export function spaceEntityBodyInSpacesWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  spaces: readonly string[]
): SQL {
  return podWideBodyOfWhere(
    documentWorkspaceIdColumn,
    documentIdColumn,
    inArray(entities.workspaceId, [...spaces])
  );
}

/** A pod-wide document that is the body of a live entity matching `entityWhere`. */
function podWideBodyOfWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  entityWhere: SQL
): SQL {
  const entityDocumentIds = db
    .select({ id: entities.documentId })
    .from(entities)
    .where(
      and(
        // A trashed entity no longer shares its body.
        isNull(entities.deletedAt),
        entityWhere
      )
    );
  return and(
    isNull(documentWorkspaceIdColumn),
    inArray(documentIdColumn, entityDocumentIds)
  )!;
}

/**
 * FLOOR BRANCH — the HOME-SPACE share (founder decision 2026-10-22, pod issue
 * 2a743336). A pod-scope kind written from a space lands pod-wide and records
 * that space as `entities.home_workspace_id`; the space's MEMBERS may read it.
 * The ONE predicate is `homeSpaceSharedWhere` (@synap/database
 * utils/home-space-visibility.ts) — never a local copy.
 *
 * WIDENING-ONLY and NARROW BY CONSTRUCTION (the `podSharedFacetWhere` rules):
 * pod-wide rows only, so it can never admit a workspace row; an un-homed
 * pod-wide entity matches nothing and stays owner-only under `podPersonal`;
 * it binds the caller's id only; a caller in no space (a guest) matches
 * nothing. READ ONLY: `entityWriteVisibleWhere` does not pass `facetLens`, so
 * it never gains this branch — a member can read the row, never target it.
 *
 * `entities` only (the `facetLens` precondition): it reads
 * `entities.home_workspace_id` directly.
 */
export function homeSpaceMemberWhere(
  workspaceIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return homeSpaceSharedWhere(
    workspaceIdColumn,
    entities.homeWorkspaceId,
    userId
  );
}

/**
 * FLOOR BRANCH — a DOCUMENT FOLLOWS ITS ENTITY on the home-space share: the
 * pod-wide body of an entity a member reads through `homeSpaceMemberWhere` is
 * readable by them too. The SAME predicate evaluated on the entity, the
 * `podSharedDocumentWhere` shape. Pod-wide documents only; a standalone
 * document, or the body of an un-homed / trashed entity, matches nothing.
 * Reading only — `document-edit-access.ts` keeps a pod-wide document's write
 * floor at its owner (and the pod-shared branch), so a member can read the
 * body, never save it.
 */
export function homeSpaceDocumentWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  userId: string,
  lens?: string | string[]
): SQL {
  const homedEntityDocumentIds = db
    .select({ id: entities.documentId })
    .from(entities)
    .where(
      and(
        isNull(entities.deletedAt),
        lens === undefined
          ? homeSpaceSharedWhere(
              entities.workspaceId,
              entities.homeWorkspaceId,
              userId
            )
          : homeSpaceInLensWhere(
              entities.workspaceId,
              entities.homeWorkspaceId,
              userId,
              lens
            )
      )
    );
  return and(
    isNull(documentWorkspaceIdColumn),
    inArray(documentIdColumn, homedEntityDocumentIds)
  )!;
}

/**
 * The HOME-SPACE reach of a set of spaces over entities, for a key grant
 * limited to them (access/grant-read.ts `spaceReach`, founder decision
 * e1b59d38 "A", 2026-10-30): a pod-wide entity filed for one of `spaces`
 * (`home_workspace_id`), which a member of that space reads through
 * `homeSpaceMemberWhere`. THE predicate is `homeSpaceInSpacesWhere`
 * (@synap/database utils/home-space-visibility.ts). Read only.
 */
export function homeSpaceInSpacesMemberWhere(
  workspaceIdColumn: AnyPgColumn,
  spaces: readonly string[]
): SQL {
  return homeSpaceInSpacesWhere(
    workspaceIdColumn,
    entities.homeWorkspaceId,
    spaces
  );
}

/**
 * SPACE-KEYED twin of `homeSpaceDocumentWhere`: the pod-wide body of a live
 * entity homed in one of `spaces` (a document follows its entity, as for a
 * member). Pod-wide documents only; a standalone document, or the body of an
 * un-homed or trashed entity, matches nothing.
 */
export function homeSpaceDocumentInSpacesWhere(
  documentWorkspaceIdColumn: AnyPgColumn,
  documentIdColumn: AnyPgColumn,
  spaces: readonly string[]
): SQL {
  return podWideBodyOfWhere(
    documentWorkspaceIdColumn,
    documentIdColumn,
    homeSpaceInSpacesWhere(
      entities.workspaceId,
      entities.homeWorkspaceId,
      spaces
    )
  );
}

/**
 * NARROW COMPANION to `facetLensMemberWhere` — entity ids that carry a facet in
 * one of the lens workspace(s). Used to make the workspace LENS facet-aware for
 * entities: browsing workspace W surfaces a pod-wide entity that has a role in W
 * (not just entities whose OWN `workspace_id = W`). PURE narrow — it is ORed into
 * the workspace narrow, which is itself ANDed with the membership-gated floor, so
 * SELF-GATING: it joins `workspace_members` on the LENS workspace(s) for
 * `userId`, so it only surfaces an entity role-attached to a lens workspace the
 * caller is ACTUALLY a member of. This must NOT rely on the outer floor for
 * membership: the floor's `facetLensMemberWhere` admits an entity with a facet in
 * ANY member workspace, which may differ from the lens workspace — so without this
 * join, a caller could pass a forged `input.workspaceId` (never membership-checked
 * on `podProcedure`) for a workspace W they are NOT in and surface an entity that
 * merely has a role in W, as long as it also has a role in some workspace they ARE
 * in. Gating on lens-workspace membership here closes that cross-boundary leak.
 */
export function facetInWorkspaceLensWhere(
  entityIdColumn: AnyPgColumn,
  userId: string,
  lens: string | string[]
): SQL {
  return inArray(
    entityIdColumn,
    liveFacetEntityIdsInSpaces(lensSpacesImIn(userId, lens))
  );
}

/**
 * The lens workspace(s) the caller is a MEMBER of: the lens ∩ the caller's
 * `workspace_members` rows. A forged lens of a space the caller is not in
 * keys nothing.
 */
function lensSpacesImIn(userId: string, lens: string | string[]) {
  const ids = Array.isArray(lens) ? lens : [lens];
  return db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        inArray(workspaceMembers.workspaceId, ids)
      )
    );
}

/**
 * The ROLE form of `facetInWorkspaceLensWhere`: what wears a role in the lens
 * space(s) the caller is a member of, in BOTH forms `roleInSpacesWhere`
 * covers: (a) a live facet stamped in the space, or (b) a pod-wide entity
 * wearing a live POD-WIDE facet whose role is granted to the space (decision
 * B). Use it for "the people of this space" (a lead list, a space's
 * conversations): `facetInWorkspaceLensWhere` alone drops every pod-wide
 * lead, whose facet carries no workspace. Same self-gating on the caller's
 * membership of the lens space; still a narrow, ANDed with the read floor.
 */
export function roleInWorkspaceLensWhere(
  workspaceIdColumn: AnyPgColumn,
  entityIdColumn: AnyPgColumn,
  userId: string,
  lens: string | string[]
): SQL {
  return roleInSpacesWhere(
    workspaceIdColumn,
    entityIdColumn,
    lensSpacesImIn(userId, lens)
  );
}

/**
 * The FACET form of `roleInWorkspaceLensWhere`: a row predicate over
 * `entity_facets` (joined to its entity, whose `workspace_id` column is
 * `entityWorkspaceIdColumn`) for the live role facets that make an entity
 * wear a role in the lens space(s) the caller is a member of: (a) a facet
 * stamped in the space, or (b) a pod-wide facet whose role is granted to it,
 * on a pod-wide entity. An entity matches `roleInWorkspaceLensWhere` exactly
 * when one of its facets matches this, so a reader that needs the role
 * itself (its status: a lead's stage) reads the same rule. Still a narrow:
 * AND it with the entity's read floor.
 */
export function roleFacetInWorkspaceLensWhere(
  entityWorkspaceIdColumn: AnyPgColumn,
  userId: string,
  lens: string | string[]
): SQL {
  const spaces = lensSpacesImIn(userId, lens);
  return and(
    isNull(entityFacets.deletedAt),
    or(
      inArray(entityFacets.workspaceId, spaces),
      and(isNull(entityWorkspaceIdColumn), podSharedFacetForSpacesWhere(spaces))
    )
  )!;
}

/**
 * NARROWING LENS — restrict to a single anchor over the given exposure
 * `relationTypes`. Matches the anchor entity itself plus everything with an
 * exposure edge to it.
 *
 * PURE narrowing: this MUST be ANDed with the access floor by the caller
 * (`accessScopeWhere`). On its own it does not enforce access — a forged/stale
 * anchor id only restricts the result set; intersected with the floor it can
 * never reveal a row the user could not already see. Mirrors the
 * "lens only narrows" contract of `workspaceLensWhere`.
 */
export function exposureLensWhere(
  entityIdColumn: AnyPgColumn,
  anchorLens: string | string[],
  relationTypes: readonly ExposureRelationType[] = EXPOSURE_RELATION_TYPES
): SQL {
  // Multi-valued: a SET of anchors = OR (union) — match any of them, plus
  // anything exposed to any of them. A single id keeps the original eq path.
  const anchors = Array.isArray(anchorLens) ? anchorLens : [anchorLens];
  const exposedToAnchor = db
    .select({ id: relations.sourceEntityId })
    .from(relations)
    .where(
      and(
        inArray(relations.type, [...relationTypes]),
        inArray(relations.targetEntityId, anchors),
        liveRelationWhere()
      )
    );
  return or(
    inArray(entityIdColumn, anchors),
    inArray(entityIdColumn, exposedToAnchor)
  )!;
}

/**
 * PROJECT-axis preset of `exposureMemberWhere` (relationType =
 * `belongs_to_project`). Behaviour-preserving — kept so existing callers and the
 * project-centric-scope semantics are unchanged.
 */
export function projectMemberWhere(
  entityIdColumn: AnyPgColumn,
  userId: string
): SQL {
  return exposureMemberWhere(entityIdColumn, userId, [BELONGS_TO_PROJECT]);
}

/**
 * PROJECT-axis preset of `exposureLensWhere` (relationType =
 * `belongs_to_project`). Behaviour-preserving.
 */
export function projectLensWhere(
  entityIdColumn: AnyPgColumn,
  projectLens: string | string[]
): SQL {
  return exposureLensWhere(entityIdColumn, projectLens, [BELONGS_TO_PROJECT]);
}

/**
 * NARROWING LENS — "Not in a project": the entity is filed into no project
 * THE VIEWER CAN SEE, i.e. it carries no `belongs_to_project` edge to a
 * project that still exists and is visible to `userId` (`projectVisibleWhere`,
 * the `projects` rule `projects.forEntity` reads through — no lens). The other
 * half of `projectLensWhere`, and like it PURE narrowing — the caller ANDs it
 * with the access floor; on its own it never grants a row.
 *
 * Viewer-relative on purpose: a thing filed only into projects the viewer
 * cannot see shows them no project chip, so it must sit in THEIR inbox —
 * otherwise it is hidden from both places at once.
 *
 * Only an edge to a LIVE `projects` row counts. Projects are hard-deleted and
 * their edges are left behind (`ProjectRepository.delete`), so a bare
 * "has any edge" test would hide a thing whose only project was deleted from
 * BOTH places at once — in no project, and not in the inbox either. An
 * archived project still holds its things.
 *
 * The ONE predicate: `entities.countWithoutProject`, `entities.list
 * ({withoutProject})` and `entities.listMulti({withoutProject})` all read it,
 * so a count of N opens a list of N.
 */
export function notInAnyProjectWhere(
  entityIdColumn: AnyPgColumn,
  userId: string
): SQL {
  const filed = db
    .select({ id: relations.sourceEntityId })
    .from(relations)
    .innerJoin(projects, eq(projects.id, relations.targetEntityId))
    .where(
      and(
        eq(relations.type, BELONGS_TO_PROJECT),
        isNotNull(relations.sourceEntityId),
        liveRelationWhere(),
        projectVisibleWhere(AccessContext.operator({ userId }))
      )
    );
  return not(inArray(entityIdColumn, filed));
}

/**
 * THE SEAM — the one unified access predicate for a DATA table (entities is the
 * canonical caller; documents/artifacts share the shape). Every DATA-table read
 * passes through this. Composition:
 *
 *   floor  (security — ALWAYS):  pod-personal OR workspace-access OR exposure-membership
 *   AND workspace lens (optional narrow)
 *   AND project/anchor lens   (optional narrow)
 *
 * The floor is the existing entity floor (pod-personal + workspace union)
 * EXTENDED with the EXPOSURE-membership branch (both `belongs_to_project` and
 * `visible_to`) — so an anchor member (project member OR client) sees their
 * anchor's exposed data across workspaces. Both lenses ONLY narrow (intersected
 * with the floor, never widening). This replaces the ad-hoc
 * `entityVisibleWhere` / `entityLensWhere` once entities adopt it (Phase 1);
 * LENS-CONFIG tables do NOT use this — they scope on workspace only via scopedDb.
 *
 * PRECONDITION — DATA tables only, where `workspaceId IS NULL` means "personal to
 * `ownerColumn`" (entities, documents, artifacts all satisfy this). The
 * pod-personal floor branch and the `workspaceLens === null` ("globals-only")
 * narrow both gate null-workspace rows by `ownerColumn`; a table where a null
 * workspace does NOT imply owner-personal must NOT use this resolver.
 *
 * @param ownerColumn   the per-user owner column (e.g. `entities.userId`) — gates
 *                      the pod-personal (workspaceId IS NULL) rows to their owner.
 * @param workspaceLens 3-state: `undefined` = no narrow · `null` = pod-personal
 *                      only · `"<id>"` = that workspace (+ the user floor).
 * @param projectLens   `undefined`/`null` = no narrow · `"<anchorEntityId>"` =
 *                      that anchor (the anchor entity + everything exposed to it).
 */
export function accessScopeWhere(args: {
  workspaceIdColumn: AnyPgColumn;
  entityIdColumn: AnyPgColumn;
  ownerColumn: AnyPgColumn;
  userId: string;
  workspaceLens?: WorkspaceLens;
  /**
   * `undefined`/`null` = no narrow · `"<id>"` or `string[]` = that anchor (or
   * SET of anchors, OR/union) — the anchor entity(s) + everything exposed to
   * them. Multi-valued so a caller can fetch across several projects at once.
   */
  projectLens?: string | string[] | null | undefined;
  /**
   * OPTIONAL floor restriction — narrow the EXPOSURE branch of the floor to a
   * SUBSET of `EXPOSURE_RELATION_TYPES` (e.g. `[VISIBLE_TO]` for a portal
   * guest whose access is explicit-share only). Default = the full whitelist,
   * so every existing caller is behavior-preserving. Unlike the lenses this is
   * part of the FLOOR: it can only REMOVE an access source, never add one —
   * enforced by the `ExposureRelationType` type plus a runtime subset check.
   */
  exposureRelationTypes?: readonly ExposureRelationType[];
  /**
   * Opt-in (default OFF) — add the ROLE-AS-LENS floor branch: an entity is
   * visible when it carries a facet in a workspace the caller is a member of
   * (`facetLensMemberWhere`). Enable ONLY on tables whose `entityIdColumn` maps
   * to `entity_facets.entity_id` (the `entities` rule). Widening-only: it can
   * add a role-shared entity, never remove a row nor admit an un-faceted private
   * one.
   */
  facetLens?: boolean;
  /**
   * Opt-in (default OFF) — when a SPECIFIC workspace lens is set, ALSO include
   * pod-wide globals (`workspace_id IS NULL`) in the narrow, instead of that
   * workspace only. Reproduces the hand-rolled `includePodWide` union
   * (`or(pod-personal, that-workspace)`) some entity readers used. Threads
   * `{ includeGlobals: true }` into `workspaceLensWhere`; no effect when the lens
   * is `undefined` (already user-wide) or `null` (globals-only).
   */
  includeGlobalsInLens?: boolean;
  /**
   * Opt-in (default OFF, `documents` only) — the pod-shared branch for a table
   * whose rows are an ENTITY'S BODY: a pod-wide row is shared with pod members
   * when the entity it is attached to is pod-shared (`podSharedDocumentWhere`).
   * Plays the role `facetLens`'s pod branch plays for `entities`, in the floor
   * AND the `null` (pod) lens alike. Mutually exclusive with `facetLens`.
   * It ALSO routes the exposure floor branch and the project lens through the
   * entity (`exposureDocumentWhere`): `entityIdColumn` is then the DOCUMENT id
   * column, and a document is exposed exactly when its entity is.
   */
  documentFollowsEntity?: boolean;
  /**
   * With `documentFollowsEntity`: honour the session ROSTER branch when
   * deciding whether a SESSION's designated document is readable (decision
   * D1 — see `sessionDocumentReadableWhere`). A human door passes
   * `rosterReadFor(ctx)`; default false = owner-only.
   */
  sessionRoster?: boolean;
}): SQL {
  const {
    workspaceIdColumn,
    entityIdColumn,
    ownerColumn,
    userId,
    workspaceLens,
    projectLens,
    exposureRelationTypes = EXPOSURE_RELATION_TYPES,
    facetLens = false,
    includeGlobalsInLens = false,
    documentFollowsEntity = false,
    sessionRoster = false,
  } = args;

  // Narrow-only guard. The type already refuses off-whitelist strings at every
  // TS call site; this runtime check holds the line for untyped (JS / cast)
  // callers, and refuses an EMPTY list (which would silently drop the exposure
  // branch — omit the option instead if you want the default whitelist).
  if (exposureRelationTypes.length === 0) {
    throw new Error(
      "accessScopeWhere: exposureRelationTypes must not be empty — omit the option for the default whitelist"
    );
  }
  for (const t of exposureRelationTypes) {
    if (!EXPOSURE_RELATION_TYPES.includes(t)) {
      throw new Error(
        `accessScopeWhere: exposureRelationTypes may only narrow the exposure whitelist (got "${t}")`
      );
    }
  }

  // ── Floor (security) — the union of all the ways the user may see a row. ──
  // GUEST FLOOR (Sites W2): for a guest (`podGuestWhere`) the floor is the
  // EXPOSURE branch only. The other branches are closed for a guest as follows:
  //   - pod-personal: gated here explicitly (`NOT guest`);
  //   - workspace union: a guest has no member/owned workspace, and
  //     `userVisibleWhere` admits pod-visible workspaces only to a pod READER;
  //   - role-as-lens: needs a `workspace_members` row (a guest has none);
  //   - pod-shared: needs a space seat (a guest has none);
  //   - home-space: needs a member/owned workspace (a guest has none).
  const podPersonal = and(
    and(isNull(workspaceIdColumn), eq(ownerColumn, userId)),
    not(podGuestWhere(userId))
  )!;
  const floorBranches: SQL[] = [
    podPersonal,
    // `isNotNull` guard so the workspace union doesn't re-admit the NULL rows
    // the pod-personal branch already (correctly, owner-gated) covers.
    and(
      isNotNull(workspaceIdColumn),
      userVisibleWhere(workspaceIdColumn, userId)
    )!,
    // Exposure membership — admits rows the user sees via anchor membership
    // (`projects.id`) + exposure edges. Default = BOTH axes (project +
    // visible_to); a caller-supplied `exposureRelationTypes` NARROWS this
    // branch. A `documents` row follows its ENTITY's exposure (there is no
    // document-id exposure edge).
    documentFollowsEntity
      ? exposureDocumentWhere(entityIdColumn, userId, exposureRelationTypes)
      : exposureMemberWhere(entityIdColumn, userId, exposureRelationTypes),
  ];
  // Role-as-lens (opt-in, `entities` only): a pod-wide entity becomes visible to
  // a workspace's members once it carries a facet there. Widening-only; an
  // un-faceted NULL-workspace entity stays owner-gated by `podPersonal` above.
  if (facetLens) {
    floorBranches.push(facetLensMemberWhere(entityIdColumn, userId));
  }
  // POD-shared (Wave 2): the pod-level twin of role-as-lens — a pod-wide entity
  // carrying a LIVE pod-wide facet is shared with the pod's members. Same opt-in
  // gate as `facetLens` (it reads `entity_facets.entity_id`, so it is only valid
  // where `entityIdColumn` maps to it). Widening-only, pod-wide rows only; an
  // un-faceted pod-wide entity stays owner-gated by `podPersonal`.
  // `documents`: the same pod-shared signal, read through the entity the
  // document is the body of (a document follows its entity).
  const podShared = facetLens
    ? podSharedFacetWhere(workspaceIdColumn, entityIdColumn, userId)
    : documentFollowsEntity
      ? podSharedDocumentWhere(workspaceIdColumn, entityIdColumn, userId)
      : undefined;
  if (podShared) floorBranches.push(podShared);
  // HOME-SPACE share (0355): a pod-wide entity filed FOR a space is readable by
  // that space's members — and its body document with it. Same opt-in gates as
  // `podShared` (`facetLens` = the `entities` table, `documentFollowsEntity` =
  // `documents`), so the WRITE floor, which passes neither, never gains it.
  // Widening-only, pod-wide rows only; an un-homed one stays owner-gated.
  const homeShared = facetLens
    ? homeSpaceMemberWhere(workspaceIdColumn, userId)
    : documentFollowsEntity
      ? homeSpaceDocumentWhere(workspaceIdColumn, entityIdColumn, userId)
      : undefined;
  if (homeShared) floorBranches.push(homeShared);
  // A PART FOLLOWS ITS WHOLE (decision 22226da5): the pod-wide body of an
  // entity stored in a space the caller reads. `documents` only. A read
  // branch: who may SAVE such a body is `document-edit-access.ts`.
  if (documentFollowsEntity) {
    floorBranches.push(
      spaceEntityBodyDocumentWhere(workspaceIdColumn, entityIdColumn, userId)
    );
  }
  const floor = or(...floorBranches)!;

  // ── Workspace lens (optional narrow) ──────────────────────────────────────
  // `null` = globals-only (pod-personal rows). An empty array = no narrow (the
  // floor), matching workspaceLensWhere — an empty filter must never match zero.
  const wsEmpty = Array.isArray(workspaceLens) && workspaceLens.length === 0;
  let workspaceNarrow: SQL | undefined;
  if (workspaceLens === null) {
    // `null` lens = the POD view. Historically this was the owner's pod-personal
    // rows ONLY, which re-imposed the owner floor on top of the (already
    // widened) floor and hid pod-SHARED rows from every non-owner. The narrow is
    // now "pod-wide rows I may see": my own, plus the pod-shared ones. Still a
    // NARROW — both branches require `workspace_id IS NULL`, and it is ANDed with
    // the floor, which carries the identical `podShared` branch.
    // The home-space share is pod-wide too, so it belongs to the POD view.
    workspaceNarrow = or(
      podPersonal,
      ...(podShared ? [podShared] : []),
      ...(homeShared ? [homeShared] : [])
    )!;
  } else if (workspaceLens !== undefined && !wsEmpty) {
    const lensNarrow = workspaceLensWhere(
      workspaceIdColumn,
      userId,
      workspaceLens,
      includeGlobalsInLens ? { includeGlobals: true } : undefined
    );
    // Role-as-lens (entities only): a workspace's view also surfaces a pod-wide
    // entity that carries a facet in that workspace — not just entities whose own
    // `workspace_id` matches. ORed narrow, still ANDed with the membership-gated
    // floor, so it can only surface an entity the floor already admits.
    // `workspaceLens` is neither undefined nor null here (handled above), so the
    // facet-aware narrow applies whenever facetLens is on.
    // Home-space (0355): the space's view also surfaces what was FILED FOR it
    // — a pod-wide row homed there. Self-gating on the caller's membership of
    // the home space (`homeSpaceInLensWhere`), like the facet narrow above; a
    // document follows its entity.
    workspaceNarrow = facetLens
      ? or(
          lensNarrow,
          facetInWorkspaceLensWhere(entityIdColumn, userId, workspaceLens),
          homeSpaceInLensWhere(
            workspaceIdColumn,
            entities.homeWorkspaceId,
            userId,
            workspaceLens
          )
        )!
      : documentFollowsEntity
        ? or(
            lensNarrow,
            homeSpaceDocumentWhere(
              workspaceIdColumn,
              entityIdColumn,
              userId,
              workspaceLens
            ),
            // The space's view also holds the pod-wide body of an entity
            // stored there (a part follows its whole, 22226da5).
            spaceEntityBodyInLensWhere(
              workspaceIdColumn,
              entityIdColumn,
              userId,
              workspaceLens
            )
          )!
        : lensNarrow;
  }

  // ── Project/anchor lens (optional narrow) ─────────────────────────────────
  const projEmpty = Array.isArray(projectLens) && projectLens.length === 0;
  const projectNarrow =
    projectLens == null || projEmpty
      ? undefined
      : documentFollowsEntity
        ? inArray(
            entityIdColumn,
            entityDocumentIdsSubquery(
              exposureLensWhere(
                entities.id,
                projectLens,
                EXPOSURE_RELATION_TYPES
              )
            )
          )
        : exposureLensWhere(
            entityIdColumn,
            projectLens,
            EXPOSURE_RELATION_TYPES
          );

  // A document that is a SESSION's designated document is session content
  // (decision D1): readable only when that session is, whatever the workspace
  // rule says. Every documents read predicate passes `documentFollowsEntity`,
  // so this is the one place it lands. Narrow-only.
  const sessionDocNarrow = documentFollowsEntity
    ? sessionDocumentReadableWhere(entityIdColumn, {
        userId,
        roster: sessionRoster,
      })
    : undefined;

  // W1 — the calling key's grant, for the table this predicate scopes (found
  // from its id column). Narrow-only: grant ∩ floor. The same clause scopedDb
  // applies, so a door that reads through this seam directly is bounded too.
  const grantNarrow = grantReadPredicate(
    (entityIdColumn as unknown as { table: object }).table,
    userId
  );

  return and(
    floor,
    workspaceNarrow,
    projectNarrow,
    sessionDocNarrow,
    grantNarrow
  )!;
}
