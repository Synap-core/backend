/**
 * GrantRoleRepository — the ONE write door for `grant_roles`.
 *
 * A role is the pod's reusable, named permission list (pod-wide since 0505).
 * Every write validates its permissions with the shared grammar, so a stored
 * role can always be applied. Roles are archived, never hard-deleted: a key
 * minted from a role keeps its lineage (`grants.role_id`).
 *
 * WHO may write is the caller's check (`grantRoles.*`: a pod admin, never an
 * agent); this door only says WHICH rows a person can see and change: every
 * `pod` role, plus their own `person` role (the pre-0505 shape).
 *
 * A role is a template, never a live binding — see `schema/grant-roles.ts`.
 */

import { and, asc, eq, isNull, or, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { assertPermissions } from "@synap/governance-policy/grants";
import { db } from "../client-pg.js";
import { grantRoles, type GrantRoleRecord } from "../schema/grant-roles.js";

export interface GrantRoleInput {
  name: string;
  description?: string;
  permissions: string[];
  workspaceIds?: string[] | null;
  projectIds?: string[] | null;
  entityIds?: string[] | null;
  /** A number of days, null = never, undefined = the role sets no lifetime. */
  expiresInDays?: number | null;
  /**
   * Where a key made from it is used (`KEY_USES` ids, validated by the door);
   * null/undefined/[] = the role sets no door.
   */
  uses?: string[] | null;
}

const emptyToNull = (v?: string[] | null) =>
  v && v.length > 0 ? [...new Set(v)] : null;

function columns(input: GrantRoleInput) {
  assertPermissions(input.permissions);
  return {
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    permissions: [...new Set(input.permissions.map((p) => p.trim()))],
    workspaceIds: emptyToNull(input.workspaceIds),
    projectIds: emptyToNull(input.projectIds),
    entityIds: emptyToNull(input.entityIds),
    expiresInDays:
      typeof input.expiresInDays === "number" ? input.expiresInDays : null,
    neverExpires: input.expiresInDays === null,
    uses: emptyToNull(input.uses),
  };
}

/** The roles `userId` can see and use: every pod role, plus their own person role. */
function visibleTo(userId: string): SQL {
  return and(
    isNull(grantRoles.archivedAt),
    or(
      eq(grantRoles.scope, "pod"),
      and(eq(grantRoles.scope, "person"), eq(grantRoles.userId, userId))
    )
  )!;
}

export class GrantRoleRepository {
  private readonly db: PostgresJsDatabase<any>;

  constructor(dbInstance: PostgresJsDatabase<any> = db) {
    this.db = dbInstance;
  }

  /** The active roles a person sees: the pod's, plus any of their own, by name. */
  async listVisible(userId: string): Promise<GrantRoleRecord[]> {
    return this.db
      .select()
      .from(grantRoles)
      .where(visibleTo(userId))
      .orderBy(asc(grantRoles.name));
  }

  /**
   * An active role the person may apply (a pod role, or their own person
   * role), or null — another person's private role reads as null.
   */
  async findUsable(
    userId: string,
    id: string
  ): Promise<GrantRoleRecord | null> {
    const [row] = await this.db
      .select()
      .from(grantRoles)
      .where(and(eq(grantRoles.id, id), visibleTo(userId)))
      .limit(1);
    return row ?? null;
  }

  /**
   * A new POD role, made by `createdBy`. A second active pod role of the same
   * name raises a unique violation (`grant_roles_pod_name_uniq`).
   */
  async create(
    createdBy: string,
    input: GrantRoleInput
  ): Promise<GrantRoleRecord> {
    const [row] = await this.db
      .insert(grantRoles)
      .values({ scope: "pod", userId: null, createdBy, ...columns(input) })
      .returning();
    return row;
  }

  /**
   * Replace a role's content: a pod role, or `actorId`'s own person role;
   * null otherwise. Only the role changes: a key minted from it keeps the
   * copy it was minted with.
   */
  async update(
    actorId: string,
    id: string,
    input: GrantRoleInput
  ): Promise<GrantRoleRecord | null> {
    const [row] = await this.db
      .update(grantRoles)
      .set({ ...columns(input), updatedAt: new Date() })
      .where(and(eq(grantRoles.id, id), visibleTo(actorId)))
      .returning();
    return row ?? null;
  }

  /** Archive a pod role, or `actorId`'s own person role; false otherwise. */
  async archive(actorId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .update(grantRoles)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(grantRoles.id, id), visibleTo(actorId)))
      .returning({ id: grantRoles.id });
    return rows.length > 0;
  }
}
