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
 * A role is a template for a key, never a live binding — see
 * `schema/grant-roles.ts`. A TEAM role (`for_people`, 0597) is also the live
 * row a person's seat points to: this door is the one writer of the pointer
 * (`team_role_id` on workspace_members, project_members, pod_members) and of
 * what giving a role writes into the seat's `role` (the role's base, in the
 * words of the place: `seatRoleOfBase`). WHO may give one is the caller's
 * check (`services/team-roles.ts`).
 *
 * Team role rules held HERE, for every caller:
 *  - its base is derived from its permissions on every save (`teamRoleBase`);
 *  - its acts name only acts a check reads (`ANSWERED_ROLE_ACTS`), each with a
 *    known answer;
 *  - a system row (`system_key`) keeps its name and its base; its
 *    permissions change only within its member role, and the Owner row never
 *    changes (an owner is never limited); it is never archived;
 *  - a team role someone holds is not archived;
 *  - a change of base rewrites every seat that holds the role, in the same
 *    transaction, and is refused where a seat cannot carry the new base (a
 *    project has no admin seat; making or unmaking a pod admin is the pod
 *    owner's own door).
 */

import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { assertPermissions } from "@synap/governance-policy/grants";
import {
  ROLE_ANSWERS,
  answerWithin,
  isAnsweredRoleAct,
  isNoAskRoleAct,
  baseOfSystemKey,
  maxRoleAnswer,
  systemKeyOfSeatRole,
  systemRolePermissions,
  permissionWithin,
  seatRoleOfBase,
  teamRoleBase,
  type MemberRole,
  type RoleAct,
  type RoleAnswer,
  type TeamRoleActs,
  type TeamRolePlaceKind,
  type TeamRoleSystemKey,
} from "@synap-core/types/grants";
import { db } from "../client-pg.js";
import { grantRoles, type GrantRoleRecord } from "../schema/grant-roles.js";
import { projectMembers } from "../schema/project-members.js";
import { podMembers, workspaceMembers } from "../schema/workspaces.js";
import { podSeatRoleWrite, seatRoleWrite } from "../utils/seat-role-write.js";
import { membershipHolderIds } from "../utils/owner-person.js";
import { heldPermissions } from "../utils/team-roles.js";

/**
 * A role as read: a default row nobody edited holds its member role's
 * permissions from the code (`heldPermissions`), never its stored copy.
 */
function asHeld(row: GrantRoleRecord): GrantRoleRecord {
  return row.systemKey ? { ...row, permissions: heldPermissions(row) } : row;
}

/** A team role rule refused the write; nothing was stored. */
export class TeamRoleRefusal extends Error {
  constructor(
    readonly code: "BAD_REQUEST" | "CONFLICT" | "NOT_FOUND",
    message: string
  ) {
    super(message);
    this.name = "TeamRoleRefusal";
  }
}

/** A seat a team role can be given on. */
export type TeamRoleSeat =
  | { kind: "space"; workspaceId: string; userId: string }
  | { kind: "project"; projectId: string; userId: string }
  | { kind: "pod"; userId: string };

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
  /** A role given to people (a team role). Set at creation only. */
  forPeople?: boolean;
  /** A team role's answers per act; undefined on an update keeps them. */
  acts?: TeamRoleActs;
  /**
   * The fields a new team role hides (`kind.field`). Read at creation only:
   * `setCannotSee` and a template's update change them later.
   */
  cannotSee?: readonly string[];
}

/**
 * Acts as stored: only acts a check reads, each with a known answer, none
 * looser than the role's base can carry (`maxRoleAnswer`: a role never widens
 * past its base member role).
 */
export function validTeamRoleActs(
  acts: TeamRoleActs,
  base: MemberRole,
  systemKey?: string | null
): TeamRoleActs {
  const out: TeamRoleActs = {};
  for (const [act, answer] of Object.entries(acts)) {
    if (!isAnsweredRoleAct(act))
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        `A role cannot answer for "${act}": nothing reads that answer yet.`
      );
    if (!(ROLE_ANSWERS as readonly string[]).includes(String(answer)))
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        `"${String(answer)}" is not an answer. Use never, asks_first or goes_ahead.`
      );
    if (isNoAskRoleAct(act) && answer === "asks_first")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        `"${act}" is allowed or not: a role may say never or goes_ahead, there is no asking first for it.`
      );
    if (
      !answerWithin(
        answer as RoleAnswer,
        maxRoleAnswer(base, act as RoleAct, systemKey)
      )
    )
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        `A role on the ${base} base cannot say "${String(answer)}" for "${act}": a role never goes beyond its base. Give it permissions that reach a wider base first.`
      );
    out[act] = answer;
  }
  return out;
}

const emptyToNull = (v?: string[] | null) =>
  v && v.length > 0 ? [...new Set(v)] : null;

function columns(input: GrantRoleInput) {
  assertPermissions(input.permissions);
  if (!input.forPeople && input.acts && Object.keys(input.acts).length > 0)
    throw new TeamRoleRefusal(
      "BAD_REQUEST",
      "Only a role given to people answers for acts."
    );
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

  /** A row read elsewhere, as this door answers it (`heldPermissions`). */
  asRead(row: GrantRoleRecord): GrantRoleRecord {
    return asHeld(row);
  }

  /**
   * The role's row LOCKED for the rest of the caller's transaction, read after
   * the lock: what it says until that transaction ends. `share` for a door
   * that GIVES the role (gives do not wait for each other), `update` for one
   * that EDITS it (waits for every give and edit, and they for it). Null: no
   * such active role.
   */
  async lock(
    which: { id: string } | { systemKey: TeamRoleSystemKey },
    mode: "share" | "update"
  ): Promise<GrantRoleRecord | null> {
    const [row] = await this.db
      .select()
      .from(grantRoles)
      .where(
        and(
          "id" in which
            ? eq(grantRoles.id, which.id)
            : eq(grantRoles.systemKey, which.systemKey),
          isNull(grantRoles.archivedAt)
        )
      )
      .limit(1)
      .for(mode);
    return row ? asHeld(row) : null;
  }

  /** The active roles a person sees: the pod's, plus any of their own, by name. */
  async listVisible(userId: string): Promise<GrantRoleRecord[]> {
    const rows: GrantRoleRecord[] = await this.db
      .select()
      .from(grantRoles)
      .where(visibleTo(userId))
      .orderBy(asc(grantRoles.name));
    return rows.map(asHeld);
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
    return row ? asHeld(row) : null;
  }

  /**
   * A new POD role, made by `createdBy`. A second active pod role of the same
   * name raises a unique violation (`grant_roles_pod_name_uniq`).
   */
  async create(
    createdBy: string,
    input: GrantRoleInput
  ): Promise<GrantRoleRecord> {
    const people = input.forPeople === true;
    const base = people ? teamRoleBase(input.permissions) : null;
    const [row] = await this.db
      .insert(grantRoles)
      .values({
        scope: "pod",
        userId: null,
        createdBy,
        ...columns(input),
        forPeople: people,
        base,
        acts: people ? validTeamRoleActs(input.acts ?? {}, base!) : {},
        ...(people && input.cannotSee?.length
          ? { cannotSee: [...new Set(input.cannotSee)].sort() }
          : {}),
        cameFrom: people ? "person" : null,
      })
      .returning();
    return row;
  }

  /**
   * Replace a role's content: a pod role, or `actorId`'s own person role;
   * null otherwise. A key minted from it keeps the copy it was minted with.
   * A team role's seats hold the LIVE row: a change of base rewrites them, in
   * the same transaction (see the head for what is refused). A system row is
   * not replaced: only its acts change (`setActs`).
   */
  async update(
    actorId: string,
    id: string,
    input: GrantRoleInput
  ): Promise<GrantRoleRecord | null> {
    const [current] = await this.db
      .select()
      .from(grantRoles)
      .where(and(eq(grantRoles.id, id), visibleTo(actorId)))
      .limit(1);
    if (!current) return null;
    if (current.systemKey) return this.updateDefaultRow(current, input);
    const people = current.forPeople;
    const content = columns({ ...input, forPeople: people });
    if (!people) return this.write(id, { ...content, updatedAt: new Date() });
    const base = teamRoleBase(input.permissions);
    const acts =
      input.acts === undefined
        ? current.acts
        : validTeamRoleActs(input.acts, base);
    return this.db.transaction(async (tx: PostgresJsDatabase<any>) => {
      if (base !== current.base) await rewriteHolders(tx, id, base);
      const [row] = await tx
        .update(grantRoles)
        .set({ ...content, base, acts, updatedAt: new Date() })
        .where(eq(grantRoles.id, id))
        .returning();
      return row ?? null;
    });
  }

  /**
   * A DEFAULT row (founder, 29 Dec 2026: owners and admins edit the default
   * roles, Owner is locked). Its permissions may change, but only within its
   * member role: every seat that holds the role by default holds it through
   * that member role, so its base never moves and a default row only ever
   * narrows it. Its name stays (it names the member role). WHO may, and never
   * wider than their own, is the caller's check.
   */
  private async updateDefaultRow(
    current: GrantRoleRecord,
    input: GrantRoleInput
  ): Promise<GrantRoleRecord | null> {
    const key = current.systemKey!;
    if (key === "owner")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "An owner is never limited: the Owner role cannot be changed."
      );
    if (input.name.trim().toLowerCase() !== current.name.trim().toLowerCase())
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "A default role keeps its name. Make a new role to use another name."
      );
    const content = columns({ ...input, forPeople: true });
    // The row's own seed is its bound: its member role's, and for Editor the
    // deletion it asks first for (`systemRolePermissions`).
    const member = systemRolePermissions(key);
    const wider = content.permissions.filter(
      (p) => !permissionWithin(p, member)
    );
    if (wider.length > 0)
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        `A default role can only narrow its member role: ${wider.slice(0, 3).join(", ")} is more than ${current.name} allows. Make a new role for more.`
      );
    // The edit is marked, never inferred (`isEditedDefault`); saving exactly
    // the member role's permissions is no edit: the row follows the code again.
    const same =
      new Set(content.permissions).size === new Set(member).size &&
      member.every((p) => content.permissions.includes(p));
    return this.write(current.id, {
      description: content.description,
      permissions: content.permissions,
      editedAt: same ? null : new Date(),
      ...(input.acts === undefined
        ? {}
        : {
            acts: validTeamRoleActs(
              input.acts,
              baseOfSystemKey(key as TeamRoleSystemKey),
              key
            ),
          }),
      updatedAt: new Date(),
    });
  }

  /**
   * A team role's answers (system rows included, the Owner row never: an
   * owner is never limited). Replaces them whole; null = no such team role.
   */
  async setActs(
    id: string,
    acts: TeamRoleActs
  ): Promise<GrantRoleRecord | null> {
    const [current] = await this.db
      .select({ systemKey: grantRoles.systemKey, base: grantRoles.base })
      .from(grantRoles)
      .where(
        and(
          eq(grantRoles.id, id),
          eq(grantRoles.forPeople, true),
          isNull(grantRoles.archivedAt)
        )
      )
      .limit(1);
    if (!current) return null;
    if (current.systemKey === "owner")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "An owner is never limited: the Owner role has nothing to change."
      );
    const base: MemberRole | null = current.systemKey
      ? baseOfSystemKey(current.systemKey as TeamRoleSystemKey)
      : (current.base as MemberRole | null);
    if (!base)
      throw new TeamRoleRefusal("BAD_REQUEST", "This role has no base.");
    return this.write(id, {
      acts: validTeamRoleActs(acts, base, current.systemKey),
      updatedAt: new Date(),
    });
  }

  /**
   * The fields a team role never sees (`kind.field`, hidden fields, step 5),
   * replaced whole (system rows included, the Owner row never). Returns the
   * row and what it hid before; null = no such team role. The caller checks
   * each field is real (`grantRoles.setHiddenFields`).
   */
  async setCannotSee(
    id: string,
    cannotSee: readonly string[]
  ): Promise<{ row: GrantRoleRecord; before: string[] } | null> {
    const [current] = await this.db
      .select({
        systemKey: grantRoles.systemKey,
        cannotSee: grantRoles.cannotSee,
      })
      .from(grantRoles)
      .where(
        and(
          eq(grantRoles.id, id),
          eq(grantRoles.forPeople, true),
          isNull(grantRoles.archivedAt)
        )
      )
      .limit(1);
    if (!current) return null;
    if (current.systemKey === "owner")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "An owner is never limited: the Owner role hides nothing."
      );
    const row = await this.write(id, {
      cannotSee: [...new Set(cannotSee)].sort(),
      updatedAt: new Date(),
    });
    return row ? { row, before: current.cannotSee ?? [] } : null;
  }

  // ── A template's team roles (templates, 0597) ───────────────────────────

  /**
   * The live team role shipped under `templateKey` by ANY template: one role
   * per key in the pod. A pack layered on a base template that ships the same
   * key adds to the base's role, never a second one. The one `templateSlug`
   * shipped wins a tie, else the oldest.
   */
  async findTemplateRoleByKey(
    templateKey: string,
    templateSlug: string
  ): Promise<GrantRoleRecord | null> {
    const rows: GrantRoleRecord[] = await this.db
      .select()
      .from(grantRoles)
      .where(
        and(
          eq(grantRoles.templateKey, templateKey),
          eq(grantRoles.forPeople, true),
          isNull(grantRoles.archivedAt)
        )
      )
      .orderBy(asc(grantRoles.createdAt));
    return rows.find((r) => r.templateSlug === templateSlug) ?? rows[0] ?? null;
  }

  /**
   * A team role a template ships: made as `create` makes one, then stamped
   * with where it came from (`came_from` template, its slug and key) and the
   * fields it never sees.
   */
  async createFromTemplate(
    createdBy: string,
    input: GrantRoleInput & {
      templateSlug: string;
      templateKey: string;
      cannotSee: readonly string[];
    }
  ): Promise<GrantRoleRecord> {
    const row = await this.create(createdBy, { ...input, forPeople: true });
    return (await this.write(row.id, {
      cameFrom: "template",
      templateSlug: input.templateSlug,
      templateKey: input.templateKey,
      cannotSee: [...new Set(input.cannotSee)].sort(),
      updatedAt: new Date(),
    }))!;
  }

  /**
   * A template's newer version of a role no person has edited: its content
   * replaced as `update` replaces it (holders rewritten on a change of base),
   * its hidden fields too. It stays the template's.
   */
  async updateFromTemplate(
    actorId: string,
    id: string,
    input: GrantRoleInput & { cannotSee: readonly string[] }
  ): Promise<GrantRoleRecord | null> {
    const row = await this.update(actorId, id, input);
    if (!row) return null;
    return this.write(id, {
      cannotSee: [...new Set(input.cannotSee)].sort(),
      cameFrom: "template",
      updatedAt: new Date(),
    });
  }

  /**
   * A person changed a role a template shipped: it is theirs now, and a
   * template update never overwrites it (it asks instead).
   */
  async markEditedByPerson(id: string): Promise<void> {
    await this.db
      .update(grantRoles)
      .set({ cameFrom: "person" })
      .where(and(eq(grantRoles.id, id), eq(grantRoles.cameFrom, "template")));
  }

  private async write(
    id: string,
    set: Partial<typeof grantRoles.$inferInsert>
  ): Promise<GrantRoleRecord | null> {
    const [row] = await this.db
      .update(grantRoles)
      .set(set)
      .where(eq(grantRoles.id, id))
      .returning();
    return row ? asHeld(row) : null;
  }

  /** How many seats hold a team role (pod, spaces and projects together). */
  async holderCount(id: string): Promise<number> {
    const counted = await Promise.all(
      // Each seat store as one plain shape: the read is typed once, not over
      // the union of the three tables.
      (
        [workspaceMembers, projectMembers, podMembers] as Array<
          PgTable & { teamRoleId: AnyPgColumn }
        >
      ).map(async (table) => {
        const [row] = await this.db
          .select({ n: count() })
          .from(table)
          .where(eq(table.teamRoleId, id));
        return Number(row?.n ?? 0);
      })
    );
    return counted.reduce((a, b) => a + b, 0);
  }

  /**
   * Give a team role on a seat the person already holds: the seat points to
   * the live row and its `role` becomes the role's base in the words of the
   * place. A SYSTEM row the seat's role names is given as that role
   * (`seatRoleWrite`: the seat says it was chosen); Member in a space or a
   * project, and Viewer at the pod, point to their row. Returns the seat's new
   * role, or null when the person holds no such seat. With `ifUnchosen`, only a
   * seat whose role nobody has chosen is written (null otherwise), decided by
   * the write itself. WHO may is the caller's check.
   */
  async assignToSeat(
    seat: TeamRoleSeat,
    role: Pick<
      GrantRoleRecord,
      "id" | "base" | "forPeople" | "systemKey" | "archivedAt"
    >,
    options: { ifUnchosen?: boolean } = {}
  ): Promise<{ seatRole: string } | null> {
    if (!role.forPeople || !role.base || role.archivedAt)
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "Only an active role for people can be given to a person."
      );
    if (role.systemKey === "owner")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "Making someone an owner has its own door: Change the owner, or add an owner in Members."
      );
    const current = await seatRoleOf(this.db, seat);
    if (current === null) return null;
    if (options.ifUnchosen && seat.kind !== "pod" && current !== "viewer")
      return null;
    if (current === "owner")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "An owner is never limited: an owner's seat holds no other role."
      );
    if (current === "guest")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "A guest sees only what is shared with them. Make them a member of the project first."
      );
    const seatRole = seatRoleOfBase(role.base as MemberRole, seat.kind);
    if (!seatRole)
      throw new TeamRoleRefusal("BAD_REQUEST", noSeatFor(seat.kind));
    if (seat.kind === "pod" && (current === "admin") !== (seatRole === "admin"))
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "This would make or unmake a pod admin. Only the pod's owner does that, in Members."
      );
    // A system row the seat's role names (Editor on an editor seat) is that
    // role's own row. In a space or a project, one it does not name points to
    // it: Member, on a viewer's seat, is a viewer who interacts. A pod seat is
    // Member or an admin: Viewer there points to its row (it only views,
    // wherever no nearer seat answers), Editor is refused.
    const reads = systemKeyOfSeatRole(seatRole, seat.kind);
    if (role.systemKey === "editor" && seat.kind === "pod")
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        `Given at the ${seat.kind}, the ${role.systemKey} role would read as ${reads}. Give the ${reads} role, or a role made for this place.`
      );
    const teamRoleId = role.systemKey === reads ? null : role.id;
    const rows = await writeSeat(
      this.db,
      seat,
      seatRole,
      teamRoleId,
      options.ifUnchosen
    );
    return rows > 0 ? { seatRole } : null;
  }
  /**
   * Archive a pod role, or `actorId`'s own person role; false otherwise. A
   * system row is never archived, nor a team role somebody holds.
   */
  async archive(actorId: string, id: string): Promise<boolean> {
    const [current] = await this.db
      .select({
        systemKey: grantRoles.systemKey,
        forPeople: grantRoles.forPeople,
      })
      .from(grantRoles)
      .where(and(eq(grantRoles.id, id), visibleTo(actorId)))
      .limit(1);
    if (!current) return false;
    if (current.systemKey)
      throw new TeamRoleRefusal(
        "BAD_REQUEST",
        "A default role cannot be deleted."
      );
    if (current.forPeople && (await this.holderCount(id)) > 0)
      throw new TeamRoleRefusal(
        "CONFLICT",
        "People hold this role. Give them another role first."
      );
    const rows = await this.db
      .update(grantRoles)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(grantRoles.id, id), visibleTo(actorId)))
      .returning({ id: grantRoles.id });
    return rows.length > 0;
  }
}

function noSeatFor(kind: TeamRolePlaceKind): string {
  return kind === "project"
    ? "A project has no admin seat: give this role on the space instead."
    : "This role cannot be given here.";
}

/** The role a seat holds as stored, or null when the person holds none. */
async function seatRoleOf(
  database: any,
  seat: TeamRoleSeat
): Promise<string | null> {
  const rows: Array<{ role: string }> =
    seat.kind === "space"
      ? await database
          .select({ role: workspaceMembers.role })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, seat.workspaceId),
              inArray(workspaceMembers.userId, membershipHolderIds(seat.userId))
            )
          )
      : seat.kind === "project"
        ? await database
            .select({ role: projectMembers.role })
            .from(projectMembers)
            .where(
              and(
                eq(projectMembers.projectId, seat.projectId),
                inArray(projectMembers.userId, membershipHolderIds(seat.userId))
              )
            )
        : await database
            .select({ role: podMembers.podRole })
            .from(podMembers)
            .where(
              and(
                eq(podMembers.userId, seat.userId),
                isNull(podMembers.removedAt)
              )
            );
  return rows[0]?.role ?? null;
}

/** Write a seat's role and pointer; the number of rows written. */
async function writeSeat(
  database: any,
  seat: TeamRoleSeat,
  seatRole: string,
  teamRoleId: string | null,
  ifUnchosen = false
): Promise<number> {
  if (seat.kind === "space")
    return (
      await database
        .update(workspaceMembers)
        .set(seatRoleWrite(workspaceMembers, seatRole, teamRoleId))
        .where(
          and(
            eq(workspaceMembers.workspaceId, seat.workspaceId),
            inArray(workspaceMembers.userId, membershipHolderIds(seat.userId)),
            ifUnchosen
              ? and(
                  eq(workspaceMembers.role, "viewer"),
                  isNull(workspaceMembers.teamRoleId)
                )
              : undefined
          )
        )
        .returning({ id: workspaceMembers.id })
    ).length;
  if (seat.kind === "project")
    return (
      await database
        .update(projectMembers)
        .set(seatRoleWrite(projectMembers, seatRole, teamRoleId))
        .where(
          and(
            eq(projectMembers.projectId, seat.projectId),
            inArray(projectMembers.userId, membershipHolderIds(seat.userId)),
            ifUnchosen
              ? and(
                  eq(projectMembers.role, "viewer"),
                  isNull(projectMembers.teamRoleId)
                )
              : undefined
          )
        )
        .returning({ id: projectMembers.id })
    ).length;
  return (
    await database
      .update(podMembers)
      .set(podSeatRoleWrite(seatRole, teamRoleId))
      .where(
        and(
          eq(podMembers.userId, seat.userId),
          isNull(podMembers.removedAt),
          ifUnchosen ? isNull(podMembers.teamRoleId) : undefined
        )
      )
      .returning({ id: podMembers.id })
  ).length;
}

/**
 * A held team role's base changed: every seat holding it gets the new base
 * in the words of its place. Refused, nothing written, where a seat cannot
 * carry it: a project seat as admin, a pod seat that would become or stop
 * being a pod admin (the pod owner's own door).
 */
async function rewriteHolders(
  tx: any,
  id: string,
  base: MemberRole
): Promise<void> {
  const onProjects = await tx
    .select({ id: projectMembers.id })
    .from(projectMembers)
    .where(eq(projectMembers.teamRoleId, id))
    .limit(1);
  if (onProjects.length > 0 && !seatRoleOfBase(base, "project"))
    throw new TeamRoleRefusal(
      "BAD_REQUEST",
      "This role is given on a project, which has no admin seat. Keep it below admin, or give it on the space."
    );
  const podSeats: Array<{ podRole: string }> = await tx
    .select({ podRole: podMembers.podRole })
    .from(podMembers)
    .where(eq(podMembers.teamRoleId, id));
  const podRole = seatRoleOfBase(base, "pod");
  if (podSeats.some((seat) => seat.podRole !== podRole))
    throw new TeamRoleRefusal(
      "BAD_REQUEST",
      "This change would make or unmake a pod admin. Only the pod's owner does that, in Members."
    );
  await tx
    .update(workspaceMembers)
    .set(seatRoleWrite(workspaceMembers, seatRoleOfBase(base, "space")!, id))
    .where(eq(workspaceMembers.teamRoleId, id));
  if (onProjects.length > 0)
    await tx
      .update(projectMembers)
      .set(seatRoleWrite(projectMembers, seatRoleOfBase(base, "project")!, id))
      .where(eq(projectMembers.teamRoleId, id));
}
