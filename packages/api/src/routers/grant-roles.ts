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
 *
 * TEAM ROLES (0597; founder, 29 Dec 2026): a role `forPeople` is given to
 * people, and a person's seat points to the LIVE row (a key still gets a
 * copy). One Roles list: `list` returns both kinds, the five default rows
 * (`systemKey`) included. The checks are `services/team-roles.ts`:
 *  - `create` / `update` of a team role: a pod admin, never wider than their
 *    own role at the pod; a default row too, within its member role, Owner
 *    never. A new role hides what its maker's own role hides;
 *  - any edit that makes a role wider (`update`, `setActs`,
 *    `setHiddenFields`) changes every seat that holds it: the editor must
 *    manage each of those places (`assertMayWidenHeld`);
 *  - `setActs`: a team role's answers (a default row's too; never Owner's);
 *  - `give`: a team role on a person's seat in a space, a project or the pod,
 *    by whoever manages that place, never wider than their own role there;
 *  - reads for the Roles page: `teamRoleHolders`, `seatTeamRole` (a pod or
 *    project seat), `projectSeats` (a person's).
 */

import { syncRolesToAnswerNotices } from "../services/roles-to-answer/roles-to-answer-notice.js";
import {
  answerRoles,
  peopleToAnswer,
  ROLE_ANSWER_KEYS,
} from "../services/roles-to-answer/roles-to-answer.js";
import { placesOpenTo } from "../access/open-places.js";
import { holdsNoSeat } from "../access/pod-access.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  GrantRoleRepository,
  inArray,
  isUniqueViolation,
  projectSeatsOf,
  seatTeamRole,
  teamRoleHolders,
  renewPersonGrants,
} from "@synap/database";
import { projects, users, type GrantRoleRecord } from "@synap/database/schema";
import { isPodAdmin } from "../utils/workspace-role.js";
import { assertAnchorAdmin } from "../services/sharing/anchor-admin.js";
import {
  PlaceError,
  ROLE_ANSWERS,
  isKeyUseId,
  parsePlace,
  teamRoleBase,
  type MemberRole,
  type TeamRoleActs,
  HIDDEN_FIELDS,
  HIDDEN_FIELDS_LATER,
} from "@synap-core/types/grants";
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
import {
  assertRealFields,
  changedHiddenFields,
  queueReindexForHiddenFields,
} from "../services/hidden-fields-reindex.js";
import {
  asTrpcError,
  assertMayWidenHeld,
  assertNotWider,
  assertPersonActs,
  giveTeamRole,
  hiddenFromGiver,
  widthOf,
  type RoleConn,
  type RoleWidth,
} from "../services/team-roles.js";

/**
 * A team role's answers per act. Which acts may be answered is the write
 * door's rule (`ANSWERED_ROLE_ACTS`, refused there in words).
 */
const ActsSchema = z
  .record(z.string(), z.enum(ROLE_ANSWERS))
  .transform((acts) => acts as TeamRoleActs);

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
  /** A role given to people (a team role). Set at creation; kept on update. */
  forPeople: z.boolean().optional(),
  /** A team role's answers per act; omitted on an update keeps them. */
  acts: ActsSchema.optional(),
});

type RoleInput = z.infer<typeof RoleInputSchema>;

/**
 * A team role says WHAT, never where, for how long or through which door: it
 * is given at a place. A key template's other parts are refused on it.
 */
function assertTeamRoleShape(input: RoleInput): void {
  const g = input.grant;
  // Where it reaches, read through the one parse: anything but "unbounded"
  // (or a contradiction the parse refuses) names a place.
  let placed: boolean;
  try {
    placed = parsePlace(g, "key").kind !== "unbounded";
  } catch (err) {
    if (!(err instanceof PlaceError)) throw err;
    placed = true;
  }
  if (
    placed ||
    (g.entityIds?.length ?? 0) > 0 ||
    g.expiresInDays !== undefined ||
    (input.uses?.length ?? 0) > 0
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A role for people says what they may do, not where or for how long: it is given in a space, a project or the pod.",
    });
}

/** Run a write of the one write door, its refusals in tRPC's words. */
async function door<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    throw asTrpcError(err);
  }
}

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
    /** A role given to people (a team role, 0597). */
    forPeople: row.forPeople,
    /** One of the five default rows (`owner` … `member`), or null. */
    systemKey: row.systemKey ?? null,
    /** The member role a team role sits on; null for a key role. */
    base: row.base ?? null,
    /** A team role's own answers per act (an act not named takes its base's). */
    acts: (row.acts ?? {}) as TeamRoleActs,
    /**
     * The fields a team role never sees, `kind.field` (hidden fields);
     * absent when it hides none.
     */
    ...(row.cannotSee?.length ? { cannotSee: row.cannotSee } : {}),
    /** `system`, `template` or `person`; null for a key role. */
    cameFrom: row.cameFrom ?? null,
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

/**
 * An EDIT of a role: its row locked, read again, checked and written in one
 * transaction, so no give and no other edit falls between the check and the
 * write (`GrantRoleRepository.lock`). A refusal writes nothing.
 */
async function editRole<T>(
  id: string,
  edit: (
    current: GrantRoleRecord,
    roles: GrantRoleRepository,
    tx: RoleConn
  ) => Promise<T>
): Promise<T> {
  const edited = await door(() =>
    db.transaction(async (tx) => {
      const roles = new GrantRoleRepository(tx);
      const current = await roles.lock({ id }, "update");
      if (!current) throw new TRPCError({ code: "NOT_FOUND" });
      return edit(current, roles, tx);
    })
  );
  // What this request reads next follows the edited role.
  await renewPersonGrants(db);
  return edited;
}

/**
 * A person's seats are seen by the person themself and by a pod admin; a
 * project seat also by whoever administers the project. FORBIDDEN otherwise.
 */
async function assertMaySeeSeats(
  viewerId: string,
  userId: string,
  at: { kind: "pod" } | { kind: "project"; projectId: string }
): Promise<void> {
  if (viewerId === userId || (await isPodAdmin(viewerId))) return;
  if (at.kind === "project") {
    const [project] = await db
      .select({ workspaceId: projects.workspaceId, userId: projects.userId })
      .from(projects)
      .where(eq(projects.id, at.projectId))
      .limit(1);
    if (project) return assertAnchorAdmin(db, viewerId, project);
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Only this person and the pod's admins can see their roles.",
  });
}

export const grantRolesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) =>
    (await holdsNoSeat(ctx))
      ? []
      : toRoles(await repo().listVisible(ctx.userId))
  ),

  create: protectedProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(RoleInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertManager(ctx);
      assertGrantInput(input.grant);
      // A new role starts by hiding what its maker's own role hides.
      let cannotSee: string[] = [];
      if (input.forPeople) {
        assertTeamRoleShape(input);
        cannotSee = await hiddenFromGiver(ctx.userId, { kind: "pod" });
        await assertNotWider(
          ctx.userId,
          { kind: "pod" },
          {
            permissions: input.grant.permissions,
            base: teamRoleBase(input.grant.permissions),
            acts: input.acts ?? {},
            cannotSee,
          }
        );
      }
      const { expiresInDays, ...grant } = input.grant;
      const row = await sameNameIsConflict(() =>
        door(() =>
          repo().create(ctx.userId, {
            name: input.name,
            description: input.description,
            ...grant,
            expiresInDays,
            uses: input.uses ?? null,
            forPeople: input.forPeople ?? false,
            acts: input.acts,
            cannotSee,
          })
        )
      );
      return (await toRoles([row]))[0]!;
    }),

  /**
   * Replace a role's content. Keys made from it keep what they were given.
   * `holders` counts the agents that held it before this edit, by how:
   * `reapply` can give the `holds` ones the new content.
   */
  update: credentialProcedure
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
      if (!(await repo().findUsable(ctx.userId, input.id)))
        throw new TRPCError({ code: "NOT_FOUND" });
      const { expiresInDays, ...grant } = input.grant;
      // Read BEFORE the write: afterwards every holder differs from the role.
      const before = await agentHoldersOfRole(ctx.userId, input.id);
      const row = await sameNameIsConflict(() =>
        editRole(input.id, async (current, roles, tx) => {
          if (current.forPeople) {
            assertTeamRoleShape(input);
            const after: RoleWidth = {
              permissions: input.grant.permissions,
              // A default row keeps its base (it is its member role).
              base: current.systemKey
                ? (current.base as MemberRole)
                : teamRoleBase(input.grant.permissions),
              acts: input.acts ?? current.acts ?? {},
              cannotSee: current.cannotSee ?? [],
            };
            await assertNotWider(ctx.userId, { kind: "pod" }, after, tx);
            await assertMayWidenHeld(ctx.userId, current, after, tx);
          }
          const written = await roles.update(ctx.userId, input.id, {
            name: input.name,
            description: input.description,
            ...grant,
            expiresInDays,
            uses: input.uses ?? null,
            acts: input.acts,
          });
          // A template's role a person changed is theirs now (`template-team-roles.ts`).
          await roles.markEditedByPerson(input.id);
          return written;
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
   * A team role's answers, replaced whole (a default row's too; the Owner
   * row's never: an owner is never limited). A pod admin, signed in as
   * themself, never answering more loosely than their own role does.
   */
  setActs: protectedProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.change",
        target: { on: "row", table: "grant_roles", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid(), acts: ActsSchema }))
    .mutation(async ({ ctx, input }) => {
      await assertManager(ctx);
      if (!(await repo().findUsable(ctx.userId, input.id)))
        throw new TRPCError({ code: "NOT_FOUND" });
      const row = await editRole(input.id, async (current, roles, tx) => {
        if (!current.forPeople || !current.base)
          throw new TRPCError({ code: "NOT_FOUND" });
        const after = { ...widthOf(current), acts: input.acts };
        await assertNotWider(ctx.userId, { kind: "pod" }, after, tx);
        await assertMayWidenHeld(ctx.userId, current, after, tx);
        const written = await roles.setActs(input.id, input.acts);
        await roles.markEditedByPerson(input.id);
        return written;
      });
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      return (await toRoles([row]))[0]!;
    }),

  /**
   * The fields a team role never sees (hidden fields, step 5), replaced
   * whole: each a real field of a real kind (`kind.field`). A default row's
   * too; the Owner row's never. A pod admin, signed in as themself; showing
   * a field again only on a role within their own. What
   * search and AI recall read is queued again for every kind it changes
   * (`queueReindexForHiddenFields`): the answer says how many records.
   */
  setHiddenFields: protectedProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.change",
        target: { on: "row", table: "grant_roles", field: "id" },
      })
    )
    .input(
      z.object({
        id: z.string().uuid(),
        cannotSee: z.array(z.string().min(3).max(200)).max(200),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertManager(ctx);
      if (!HIDDEN_FIELDS.enabled)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: HIDDEN_FIELDS_LATER,
        });
      if (!(await repo().findUsable(ctx.userId, input.id)))
        throw new TRPCError({ code: "NOT_FOUND" });
      await assertRealFields(input.cannotSee);
      const saved = await editRole(input.id, async (current, roles, tx) => {
        if (!current.forPeople) throw new TRPCError({ code: "NOT_FOUND" });
        // Hiding more only narrows. Showing a field again makes the role wider.
        const after = { ...widthOf(current), cannotSee: input.cannotSee };
        if (
          (current.cannotSee ?? []).some((f) => !input.cannotSee.includes(f))
        ) {
          await assertNotWider(ctx.userId, { kind: "pod" }, after, tx);
          await assertMayWidenHeld(ctx.userId, current, after, tx);
        }
        const written = await roles.setCannotSee(input.id, input.cannotSee);
        await roles.markEditedByPerson(input.id);
        return written;
      });
      if (!saved) throw new TRPCError({ code: "NOT_FOUND" });
      const reindex = await queueReindexForHiddenFields(
        changedHiddenFields(saved.before, saved.row.cannotSee ?? [])
      );
      return { ...(await toRoles([saved.row]))[0]!, reindex };
    }),

  /**
   * Give a team role to a person on the seat they hold in a space, a project
   * or the pod: the seat points to the live role and its member role becomes
   * the role's base. A default row is given as that member role. Whoever
   * manages the place, signed in as themself, never giving a role wider than
   * their own there (`services/team-roles.ts`).
   */
  // A credential door: it changes what a person's seat may do (a device
  // token re-authenticates first, `requireFreshAuthentication`).
  give: credentialProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(
      z.object({
        roleId: z.string().uuid(),
        userId: z.string().min(1),
        at: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("pod") }),
          z.object({
            kind: z.literal("space"),
            workspaceId: z.string().uuid(),
          }),
          z.object({
            kind: z.literal("project"),
            projectId: z.string().uuid(),
          }),
        ]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertPersonActs(ctx);
      const role = await repo().findUsable(ctx.userId, input.roleId);
      if (!role) throw new TRPCError({ code: "NOT_FOUND" });
      const given = await giveTeamRole({
        actorId: ctx.userId,
        agentUserId: ctx.agentUserId,
        role,
        userId: input.userId,
        at: input.at,
      });
      return { given: true as const, seatRole: given.seatRole };
    }),

  /**
   * Write a saved role to the agents that held it exactly before its last
   * edit (`previous` = what it gave then), through `access.change`'s role
   * door. A pod admin, signed in, with the proof of presence.
   */
  reapply: credentialProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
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
      if (!(await door(() => repo().archive(ctx.userId, input.id))))
        throw new TRPCError({ code: "NOT_FOUND" });
      await renewPersonGrants(db);
      return { archived: true as const };
    }),

  /**
   * Who holds a TEAM role: the seats (pod, spaces, projects) that point to
   * one, every role or `roleId`. A pod admin sees the whole pod; anyone else
   * their own seats. A seat on a default row points to none and is not listed.
   */
  teamRoleHolders: protectedProcedure
    .input(z.object({ roleId: z.string().uuid().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const held = await teamRoleHolders(db, {
        roleId: input?.roleId,
        userId: (await isPodAdmin(ctx.userId)) ? null : ctx.userId,
      });
      // A place is named only to a reader who may open it.
      const open = await placesOpenTo(ctx.userId, {
        spaceIds: held.flatMap(({ at }) =>
          at.kind === "space" ? [at.workspaceId] : []
        ),
        projectIds: held.flatMap(({ at }) =>
          at.kind === "project" ? [at.projectId] : []
        ),
      });
      return held.map((h) => {
        if (h.at.kind === "pod") return h;
        const id = h.at.kind === "space" ? h.at.workspaceId : h.at.projectId;
        return open.has(id) ? h : { ...h, at: { ...h.at, name: null } };
      });
    }),

  /**
   * The people who joined before roles existed and wait for THIS owner's answer
   * (`services/roles-to-answer`): the pod's owner reads everybody, a space's
   * owner their space's people, anybody else nobody.
   */
  toAnswer: protectedProcedure.query(({ ctx }) => peopleToAnswer(ctx.userId)),

  /** That answer, for some of them (`keys`) or for all: take part, or only read. */
  answer: credentialProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(
      z.object({
        role: z.enum(ROLE_ANSWER_KEYS),
        keys: z.array(z.string().min(1).max(320)).min(1).max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertPersonActs(ctx);
      const done = await answerRoles({ personId: ctx.userId, ...input });
      await syncRolesToAnswerNotices();
      return done;
    }),

  /**
   * What one person's seat at the pod, or on one project, holds (a space
   * seat's pointer is on `workspaces.listMembers`): its role, its pointer,
   * the role it holds. Null: no such seat. The person themself, a pod admin,
   * or (a project) whoever administers it.
   */
  seatTeamRole: protectedProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(
      z.object({
        userId: z.string().min(1),
        at: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("pod") }),
          z.object({
            kind: z.literal("project"),
            projectId: z.string().uuid(),
          }),
        ]),
      })
    )
    .query(async ({ ctx, input }) => {
      await assertMaySeeSeats(ctx.userId, input.userId, input.at);
      return seatTeamRole(db, input.userId, input.at);
    }),

  /** A person's project seats. The person themself, or a pod admin. */
  projectSeats: protectedProcedure
    .input(z.object({ userId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      await assertMaySeeSeats(ctx.userId, input.userId, { kind: "pod" });
      const seats = await projectSeatsOf(db, input.userId);
      // A project is named only to a reader who may open it.
      const open = await placesOpenTo(ctx.userId, {
        projectIds: seats.map((s) => s.projectId),
      });
      return seats.map((s) =>
        open.has(s.projectId) ? s : { ...s, projectName: null }
      );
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
