/**
 * Grant roles — the pod's reusable, named permission lists (2026-10-06;
 * pod-wide since 0505, founder decision 11 Dec 2026).
 *
 * A role is `{ name, description, grant }`: the same shape as the built-in
 * presets in `@synap-core/types/grants` (`GrantRole`), so a selector shows
 * presets and stored roles alike. It is NOT the profile "role" (a facet like
 * client / investor) and NOT a workspace member role.
 *
 * A role is a TEMPLATE, never a live binding: minting a key from a role copies
 * the role's grant onto the key's `grants` row and stamps `grants.role_id` as
 * lineage. Editing a role therefore never widens a key that already exists —
 * a change in reach is always a fresh, visible mint.
 *
 *   permissions       — the grant grammar (`entity.knowledge.read`, `*`).
 *   *_ids             — NULL = the role does not narrow on that axis.
 *   expires_in_days   — the lifetime it sets; NULL = it sets none (the key
 *                       keeps the mint default) unless `never_expires`.
 *   uses              — where a key made from it is used (`KEY_USES` ids of
 *                       `@synap-core/types/grants`, 0363); NULL = it sets no
 *                       door, so the role is a template of permissions only.
 *   scope             — `pod`: every person on the pod sees and uses it, pod
 *                       admins create, edit and archive it (`user_id` NULL).
 *                       `person`: the pre-0505 shape, seen only by `user_id`;
 *                       nothing creates one any more (0505 moved every role
 *                       to `pod`), the state stays readable.
 *   created_by        — who made it (0505 backfilled the old owner).
 *
 * Active pod role names are distinct (case and outer spaces ignored,
 * `grant_roles_pod_name_uniq`).
 *
 * ONE write door: `GrantRoleRepository`.
 */

import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Who sees a role for keys: everyone on the pod, or only its owner (0505).
 * `people` (0585) is not a role for keys: a person holds it by their seat, and
 * it is read through `utils/role-answers.ts` alone.
 */
export const GRANT_ROLE_SCOPES = ["pod", "person", "people"] as const;
export type GrantRoleScope = (typeof GRANT_ROLE_SCOPES)[number];

export const grantRoles = pgTable(
  "grant_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The owner of a `person` role; NULL for a `pod` role (0505). */
    userId: text("user_id"),
    /** `pod` (everyone sees, pod admins edit) or `person` (0505). */
    scope: text("scope").$type<GrantRoleScope>().notNull().default("pod"),
    /** Who made it (0505). */
    createdBy: text("created_by"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    permissions: text("permissions")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    workspaceIds: uuid("workspace_ids").array(),
    projectIds: uuid("project_ids").array(),
    entityIds: uuid("entity_ids").array(),
    expiresInDays: integer("expires_in_days"),
    neverExpires: boolean("never_expires").notNull().default(false),
    uses: text("uses").array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** `people` roles: the seat that holds it, `<place>:<role>` (0585). */
    heldAs: text("held_as"),
    /** `people` roles: named action → answer (0585). */
    answers: jsonb("answers").$type<Record<string, string>>(),
  },
  (t) => ({
    userIdx: index("grant_roles_user_idx").on(t.userId),
  })
);

export type GrantRoleRecord = typeof grantRoles.$inferSelect;
export type GrantRoleInsert = typeof grantRoles.$inferInsert;
