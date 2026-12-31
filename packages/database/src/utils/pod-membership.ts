/**
 * POD-MEMBERSHIP predicates — the ONE door for "is the caller a member of this
 * pod?" as SQL (Membership → Visibility, Wave 2), plus the audience predicates
 * of the Sites W2 guest floor (`podParticipantWhere`, `podGuestWhere`,
 * `podReaderWhere`). They are SQL, not a request-context flag, because ~265
 * floor call sites pass a bare userId and never see an AccessContext.
 *
 * It lives in `@synap/database` rather than `@synap/api` because THREE mirrors
 * need it and they must not drift:
 *   1. `accessScopeWhere` (packages/api utils/project-scope.ts) — the entity floor
 *   2. `facetVisibilityConditions` (utils/facet-visibility.ts, this package) +
 *      the `entityFacets` VisibilityRule (packages/api access/registry.ts)
 *   3. `entityQueryVisibilityWhere` (packages/jobs workers/entity-query-scope.ts)
 * `@synap/api` re-exports `podMemberWhere` from here; `@synap/jobs` imports it
 * directly (neither package may import the other).
 *
 * Emitted as `EXISTS (SELECT 1 FROM pod_members WHERE user_id = <userId>)`: a
 * membership FACT about the CALLER, bound to exactly the caller's own id and
 * independent of any row's columns. It is therefore only ever ANDed with a
 * row-shape predicate (e.g. `workspace_id IS NULL AND <shared-to-pod>`) — on its
 * own it would be a constant.
 */

import {
  and,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  not,
  notExists,
  or,
  sql as drizzleSql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../client-pg.js";
import {
  podMembers,
  workspaceMembers,
  workspaces,
} from "../schema/workspaces.js";
import { projectMembers } from "../schema/project-members.js";
import { users } from "../schema/users.js";
import { membershipHolderIds } from "./owner-person.js";
import { ownsSpaceWhere } from "./space-owner.js";
import { resourceShares } from "../schema/sharing.js";

/** The project role a guest membership carries (`project_members.role`). */
export const GUEST_PROJECT_ROLE = "guest";

// The audience predicates below are built from query-BUILDER subqueries
// (`exists(db.select()…)`), never from a raw `sql` template naming columns: a
// relational query (`db.query.<t>.findMany({ where })`, which is what scopedDb
// runs) re-qualifies columns inside a raw template with ITS OWN table alias, so
// `sql\`… FROM pod_members WHERE ${podMembers.userId} = …\`` renders as
// `"<t>"."user_id"` there. Builder subqueries keep their own qualification.
const ONE = drizzleSql`1`;

/** The person's own project seats, of one `role` when given. */
function projectSeats(userId: string | AnyColumn, role?: string) {
  return db
    .select({ one: ONE })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.userId, userId),
        role ? eq(projectMembers.role, role) : undefined
      )
    );
}

function hasGuestProjectRole(userId: string | AnyColumn) {
  return projectSeats(userId, GUEST_PROJECT_ROLE);
}

/**
 * The caller's LIVE `pod_members` row: the ONE condition every reader of the
 * table uses. A row is access only while `removed_at` is NULL (0357, founder
 * Q-B1): `workspaces.removeFromPod` stamps it when the person is left with no
 * space, a new pod invite clears it. Reading the bare row would keep a
 * removed person "in".
 */
export function livePodMemberWhere(userId: string | AnyColumn): SQL {
  return and(eq(podMembers.userId, userId), isNull(podMembers.removedAt))!;
}

/**
 * A POD PARTICIPANT: has a live `pod_members` row, a `workspace_members` row, or
 * owns a workspace. Each probe is an index lookup bound to the caller's own id
 * (`pod_members_user_unique`, `idx_workspace_members_user_id` (0276),
 * `idx_workspaces_owner_workspace_type`) and uncorrelated with the outer row,
 * so Postgres plans each EXISTS as a one-time InitPlan, never per row.
 */
export function podParticipantWhere(userId: string | AnyColumn): SQL {
  return or(
    exists(
      db.select({ one: ONE }).from(podMembers).where(livePodMemberWhere(userId))
    ),
    exists(
      db
        .select({ one: ONE })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, userId))
    ),
    exists(
      db.select({ one: ONE }).from(workspaces).where(ownsSpaceWhere(userId))
    )
  )!;
}

/**
 * A GUEST (founder decision, Sites W2): holds at least one
 * `project_members.role = 'guest'` row AND is NOT a pod participant. A guest's
 * floor is the EXPOSURE branch only: no pod-visible workspaces, no pod-wide
 * globals, no pod-personal DATA rows (see `podReaderWhere` / `accessScopeWhere`).
 *
 * Deliberately NOT "anyone who is not a participant": a project-only member
 * with a viewer/editor role (the federated `scopeKind:"project"` path) is not a
 * guest and keeps exactly the access it had before this predicate existed.
 *
 * Never NULL: EXISTS is two-valued, so `NOT (...)` over it is safe.
 *
 * `userId` may be a column (`users.id`) so a caller correlating a read rule
 * against `users` (the channel audience) excludes guests by the same predicate.
 */
export function podGuestWhere(userId: string | AnyColumn): SQL {
  return and(
    exists(hasGuestProjectRole(userId)),
    not(podParticipantWhere(userId))
  )!;
}

/**
 * A PAGE RECIPIENT (0588): was sent at least one page by name, takes part in
 * nothing on the pod and holds no project seat. The doors treat one as a guest
 * (`AccessContext.audience`): they open their page and change nothing.
 *
 * REVOKED rows count: taking a page back must never leave the person with more
 * than they had while they could read it. A participant, or a person with a
 * project seat, keeps exactly what they have: being sent a page takes no right
 * away.
 *
 * NOT in the read floors, on purpose: a person with no seat is already no pod
 * reader (`podReaderWhere`), so no floor needs to know these rows.
 */
export function podPageRecipientWhere(userId: string | AnyColumn): SQL {
  return and(
    exists(
      db
        .select({ one: ONE })
        .from(resourceShares)
        .where(eq(resourceShares.granteeUserId, userId))
    ),
    notExists(projectSeats(userId)),
    not(podParticipantWhere(userId))
  )!;
}

/**
 * A POD READER: may read the pod's common rows, the ones kept in no space
 * (kinds, link types, widgets). NOT the spaces open to the pod: those are read
 * by its members (`podVisibleWorkspaceWhere`).
 *
 *   participant                                   → reader
 *   not a participant, holds a guest role         → NOT a reader (a guest)
 *   project-only viewer / editor, no guest role   → reader
 *   a PERSON with no seat at all                  → NOT a reader: an account
 *                                                    says who someone is, not
 *                                                    that they belong here
 *                                                    (founder, 26 Dec 2026)
 *   an AGENT                                      → reader (it holds no seat of
 *                                                    its own by design; its
 *                                                    key's grant and its
 *                                                    person's seats bound it)
 *   an id with no `users` row at all              → NOT a reader (an unknown /
 *                                                    anonymous principal reads
 *                                                    nothing)
 *
 * The participant probe comes first so the common case short-circuits.
 * `userId` may be `users.id`, to list every reader (the people of the pod in no
 * space, `channelsEverybodyReads`): the user-type probe reads its own alias of
 * `users`, so it asks about the row being listed, never about the table
 * compared with itself.
 */
/** `users` under its own name, for the probe of the row `podReaderWhere` asks about. */
const readerUser = alias(users, "reader_user");

export function podReaderWhere(userId: string | AnyColumn): SQL {
  return or(
    podParticipantWhere(userId),
    and(
      notExists(hasGuestProjectRole(userId)),
      or(
        exists(projectSeats(userId)),
        // `user_type` is NOT NULL, 'human' or 'agent'.
        exists(
          db
            .select({ one: ONE })
            .from(readerUser)
            .where(
              and(
                eq(readerUser.id, userId),
                drizzleSql`${readerUser.userType} IS DISTINCT FROM 'human'`
              )
            )
        )
      )
    )
  )!;
}

/**
 * "Is the person `userId` stands for a member of the pod?" An agent holds no row
 * of its own: it is read as the person it acts for, as its seats are
 * (`membershipHolderIds`).
 */
export function podMemberPersonWhere(userId: string | AnyColumn): SQL {
  return exists(
    db
      .select({ one: ONE })
      .from(podMembers)
      .where(
        and(
          inArray(podMembers.userId, membershipHolderIds(userId)),
          isNull(podMembers.removedAt)
        )
      )
  );
}

/**
 * A PRESENT participant: a live `pod_members` row, a space seat or a space of
 * their own, and never REMOVED FROM THE POD (`removed_at`). One CONJUNCT of the
 * shared-role rule, never the whole of it: a pod-wide facet shares only with a
 * present participant who belongs to a space the facet's role is granted to
 * (`podSharedFacetGrantWhere` / `podSharedEntityIdsFor`,
 * utils/facet-visibility.ts — the ONE predicate). An un-faceted pod-wide entity
 * stays owner-private.
 *
 * REMOVED, THEN INVITED AGAIN: one seat younger than the removal makes them
 * present again, the mark itself stays. Somebody allowed to invite gave that
 * seat after the removal. A removal is stamped when no seat is left, so the
 * seats they hold then are the new ones. Older seats alone never count.
 *
 * A person invited to ONE space has a seat and no `pod_members` row, on purpose
 * (the row is the invitation to the whole pod). An agent holds neither seat nor
 * row, so for its own id this is false; it reads as its person.
 */
export function presentParticipantWhere(userId: string): SQL {
  return and(
    podParticipantWhere(userId),
    notExists(
      db
        .select({ one: ONE })
        .from(podMembers)
        .where(
          and(
            eq(podMembers.userId, userId),
            isNotNull(podMembers.removedAt),
            notExists(
              db
                .select({ one: ONE })
                .from(workspaceMembers)
                .where(
                  and(
                    // The person's seats, as `memberWorkspaceIds` reads them.
                    inArray(
                      workspaceMembers.userId,
                      membershipHolderIds(userId)
                    ),
                    gt(workspaceMembers.joinedAt, podMembers.removedAt)
                  )
                )
            )
          )
        )
    )
  )!;
}

/** "Does the caller hold a LIVE `pod_members` row?" */
export function podMemberWhere(userId: string): SQL {
  // A BUILDER subquery, not a raw template (Sites W2 S2 fix). The raw form
  // `sql\`EXISTS (SELECT 1 FROM ${podMembers} WHERE ${podMembers.userId} = …)\``
  // rendered correctly under `db.select()`, but a relational query
  // (`db.query.<t>.findMany({ where })` — every scopedDb read) re-qualifies EVERY
  // column in a raw template with its own alias (drizzle `mapColumnsInSQLToAlias`),
  // so it compiled to `… FROM "pod_members" WHERE "<t>"."user_id" = <caller>`: the
  // pod-shared branch silently read "the row's owner is the caller" there, and a
  // pod member never saw a pod-shared entity through scopedDb (fail-closed).
  return exists(
    db.select({ one: ONE }).from(podMembers).where(livePodMemberWhere(userId))
  );
}
