/**
 * grantRoles — the pod's reusable, named permission lists (pod-wide since
 * 0505, founder decision 11 Dec 2026).
 *
 * A role is `{ id, name, description, grant }` — the `GrantRole` shape the
 * grant selector already shows for the built-in presets
 * (`@synap-core/types/grants`), so presets and stored roles render alike.
 * Minting from a role copies its grant and stamps `grants.role_id` (lineage);
 * editing a role never changes a key that already exists.
 *
 *  - `list`: every pod role (and any pre-0505 `person` role of the caller),
 *    for everyone on the pod, people and their agents alike.
 *  - `create` / `update` / `archive`: a POD ADMIN, signed in as themself. An
 *    agent key never authors or edits one — a role a person later picks by
 *    name must say what a person last saw it say.
 *  - `reapply`: an edited role written to the agents that held it exactly
 *    (`services/grant-role-reapply.ts`); a sensitive action, like
 *    `access.change`.
 *  - `holders`: who holds each role (`services/grant-role-holders.ts`).
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  db,
  GrantRoleRepository,
  inArray,
  isUniqueViolation,
} from "@synap/database";
import { users, type GrantRoleRecord } from "@synap/database/schema";
import { isKeyUseId } from "@synap-core/types/grants";
import {
  router,
  protectedProcedure,
  credentialProcedure,
  assertPodAdmin,
} from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import { presenceInput } from "../utils/presence-input.js";
import { assertSignedIn } from "./access-shared.js";
import {
  agentHoldersOfRole,
  namedSpaces,
  reapplyGrantRole,
} from "../services/grant-role-reapply.js";
import { listGrantRoleHolders } from "../services/grant-role-holders.js";
import {
  GrantInputSchema,
  ExpiresInDaysSchema,
  KeyUsesSchema,
  assertGrantInput,
} from "../services/key-grant.js";

const RoleInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400).optional(),
  grant: GrantInputSchema.omit({
    label: true,
    roleId: true,
    presetId: true,
  }).extend({
    /** A number of days, null = never, omitted = the role sets no lifetime. */
    expiresInDays: ExpiresInDaysSchema,
  }),
  /**
   * Where a key made from it is used (keys plan §3.4: a role used as a key
   * TEMPLATE). Omitted = the role sets no door.
   */
  uses: KeyUsesSchema.optional(),
});

type Maker = { id: string; name: string | null };

/** The wire shape — `GrantRole` from `@synap-core/types/grants`, plus scope, maker and dates. */
function toRole(row: GrantRoleRecord, makers: ReadonlyMap<string, Maker>) {
  // The column is `text[]`; writes go through KeyUsesSchema, so this only
  // narrows the type (`GrantRole.uses` is `KeyUseId[]`).
  const uses = (row.uses ?? []).filter(isKeyUseId);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    stored: true as const,
    grant: {
      permissions: row.permissions,
      ...(row.workspaceIds ? { workspaceIds: row.workspaceIds } : {}),
      ...(row.projectIds ? { projectIds: row.projectIds } : {}),
      ...(row.entityIds ? { entityIds: row.entityIds } : {}),
      ...(row.neverExpires
        ? { expiresInDays: null }
        : row.expiresInDays !== null
          ? { expiresInDays: row.expiresInDays }
          : {}),
    },
    ...(uses.length > 0 ? { uses } : {}),
    /** `pod`: everyone sees it, pod admins edit it; `person`: only its owner sees it. */
    scope: row.scope,
    /** Who made it (null when unknown). */
    createdBy: row.createdBy
      ? (makers.get(row.createdBy) ?? { id: row.createdBy, name: null })
      : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The names of the people who made these roles, in one read. */
async function makersOf(
  rows: readonly GrantRoleRecord[]
): Promise<Map<string, Maker>> {
  const ids = [
    ...new Set(rows.map((r) => r.createdBy).filter((id): id is string => !!id)),
  ];
  if (ids.length === 0) return new Map();
  const found = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(found.map((u) => [u.id, u]));
}

async function toRoles(rows: readonly GrantRoleRecord[]) {
  const makers = await makersOf(rows);
  return rows.map((r) => toRole(r, makers));
}

/** Create, edit and archive: a pod admin, signed in as themself (never an agent key). */
async function assertManager(ctx: {
  userId: string;
  agentUserId?: string | null;
}): Promise<void> {
  if (ctx.agentUserId)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a person can create or change an access role.",
    });
  await assertPodAdmin(ctx.userId);
}

/** A second active role of the same name: CONFLICT, nothing stored. */
async function sameNameIsConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isUniqueViolation(err))
      throw new TRPCError({
        code: "CONFLICT",
        message: "A role with that name already exists. Choose another name.",
      });
    throw err;
  }
}

const repo = () => new GrantRoleRepository(db);

export const grantRolesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) =>
    toRoles(await repo().listVisible(ctx.userId))
  ),

  create: protectedProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(RoleInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertManager(ctx);
      assertGrantInput(input.grant);
      const { expiresInDays, ...grant } = input.grant;
      const row = await sameNameIsConflict(() =>
        repo().create(ctx.userId, {
          name: input.name,
          description: input.description,
          ...grant,
          expiresInDays,
          uses: input.uses ?? null,
        })
      );
      return (await toRoles([row]))[0]!;
    }),

  /**
   * Replace a role's content. Keys made from it keep what they were given.
   * `holders` counts the agents that held it before this edit, by how:
   * `reapply` can give the `holds` ones the new content.
   */
  update: protectedProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.change",
        target: { on: "row", table: "grant_roles", field: "id" },
      })
    )
    .input(RoleInputSchema.extend({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await assertManager(ctx);
      assertGrantInput(input.grant);
      const { expiresInDays, ...grant } = input.grant;
      // Read BEFORE the write: afterwards every holder differs from the role.
      const before = await agentHoldersOfRole(ctx.userId, input.id);
      const row = await sameNameIsConflict(() =>
        repo().update(ctx.userId, input.id, {
          name: input.name,
          description: input.description,
          ...grant,
          expiresInDays,
          uses: input.uses ?? null,
        })
      );
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      const count = (state: string) =>
        before.filter((h) => h.state === state).length;
      return {
        ...(await toRoles([row]))[0]!,
        holders: {
          holds: count("holds"),
          customised: count("customised"),
          narrowed: count("narrowed"),
        },
      };
    }),

  /**
   * Write a saved role to the agents that held it exactly before its last
   * edit (`previous` = what it gave then), through `access.change`'s role
   * door. A pod admin, signed in, with the proof of presence.
   */
  reapply: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        id: z.string().uuid(),
        previous: GrantInputSchema.pick({
          permissions: true,
          workspaceIds: true,
          projectIds: true,
          entityIds: true,
        }),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      await assertManager(ctx);
      const role = await repo().findUsable(ctx.userId, input.id);
      if (!role) throw new TRPCError({ code: "NOT_FOUND" });
      return reapplyGrantRole({
        roleId: role.id,
        previous: input.previous,
        roleNamesSpaces: namedSpaces(role).length > 0,
        actorId: ctx.userId,
      });
    }),

  /** Delete (archive) a role. Keys made from it keep what they were given. */
  archive: protectedProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.delete",
        target: { on: "row", table: "grant_roles", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await assertManager(ctx);
      if (!(await repo().archive(ctx.userId, input.id)))
        throw new TRPCError({ code: "NOT_FOUND" });
      return { archived: true as const };
    }),

  /**
   * Who holds each role: per role (presets first, then stored roles), the
   * agents, computers, apps and people's keys whose live grant came from it,
   * and how that was found (`lineage` for a stored role, `value` for a
   * preset). A pod admin sees the whole pod; anyone else their own holders.
   * `canManage` says whether the viewer may create and edit roles.
   */
  holders: protectedProcedure
    .input(
      z.object({ roleId: z.string().min(1).max(80).optional() }).optional()
    )
    .query(async ({ ctx, input }) =>
      listGrantRoleHolders({
        viewerId: ctx.userId,
        viaAgent: !!ctx.agentUserId,
        roleId: input?.roleId,
      })
    ),
});
