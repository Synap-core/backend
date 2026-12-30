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
 * TEAM ROLES (0597, founder 29 Dec 2026). A role with `for_people` is a team
 * role: a person's seat (`workspace_members`, `project_members`,
 * `pod_members`.`team_role_id`) points to the LIVE row, where a key gets a
 * copy. NULL on a seat = the system row of the seat's `role`.
 *   for_people  — a role given to people.
 *   system_key  — one of the five rows every pod has (`TEAM_ROLE_SYSTEM_KEYS`):
 *                 its base is its member role; owners and admins
 *                 narrow its permissions within that role; Owner never changes.
 *   base        — the member role it sits on, derived on save
 *                 (`teamRoleBase`); giving the role writes it into the seat's
 *                 `role`, so every role check reads the seat as before.
 *   acts        — its answers per act (`ROLE_ACTS`); an act it does not name
 *                 takes its base's default (`defaultRoleAnswer`).
 *   cannot_see, template_slug, template_key — later PRs (hidden fields,
 *                 templates); stored, read by nothing yet.
 *   came_from   — `system`, `template` or `person`.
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
import type {
  MemberRole,
  TeamRoleActs,
  TeamRoleOrigin,
  TeamRoleSystemKey,
} from "@synap-core/types/grants";

/** Who sees a role: everyone on the pod, or only its owner (0505). */
export const GRANT_ROLE_SCOPES = ["pod", "person"] as const;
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
    /** A role given to people: a team role (0597). */
    forPeople: boolean("for_people").notNull().default(false),
    /** One of the five rows every pod has, or NULL (0597). */
    systemKey: text("system_key").$type<TeamRoleSystemKey>(),
    /** The member role it sits on, derived on save; NULL unless for people (0597). */
    base: text("base").$type<MemberRole>(),
    /** Its answers per act; an act it does not name takes its base's (0597). */
    acts: jsonb("acts").$type<TeamRoleActs>().notNull().default({}),
    /** Fields it never sees, `kind.field` (0597; read by nothing yet). */
    cannotSee: text("cannot_see").array(),
    /** The template that ships it, and its key there (0597; templates PR). */
    templateSlug: text("template_slug"),
    templateKey: text("template_key"),
    /** `system`, `template` or `person` (0597). */
    cameFrom: text("came_from").$type<TeamRoleOrigin>(),
    /**
     * A DEFAULT row's explicit edit (0607): when an owner or admin last set its
     * permissions to something other than its member role's. NULL: the row
     * holds its member role's permissions as the code says today
     * (`heldPermissions`), so a permission added in code reaches it with no
     * migration; its stored `permissions` are then not read.
     */
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (t) => ({
    userIdx: index("grant_roles_user_idx").on(t.userId),
  })
);

export type GrantRoleRecord = typeof grantRoles.$inferSelect;
export type GrantRoleInsert = typeof grantRoles.$inferInsert;
