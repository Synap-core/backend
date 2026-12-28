/**
 * WHO WRITES A RECORD THAT IS KEPT IN NO SPACE. A record in a space is judged
 * by the gate, on the caller's role there. One in no space has no role to ask,
 * so the doors ask here, on the loaded row, before the gate:
 *
 *   - what decides about the record itself (delete, restore, move, look):
 *     its owner, or a role of the pod ({@link mayDecideOnRecord});
 *   - what a project's people work on (its status, its roles): its owner, or
 *     a role in a project it is filed in ({@link mayWorkOnRecord});
 *   - a lead or a client: whoever may edit in a space that uses it corrects
 *     it and moves its status ({@link spaceToWorkFrom});
 *   - "do not contact": a role in any space or project they reach the person
 *     through ({@link maySetOptOut}). It only stops messages.
 *
 * This file answers how they REACH the record. Which roles may do what then
 * is `record-actions.ts`, by the name of the action.
 *
 * An AI does no more than its person, and a pod admin's asks them first.
 */
import {
  db,
  and,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  getWorkspaceMembership,
  inArray,
  isNull,
  liveRelationWhere,
  membershipHolderIds,
  or,
  personOfOwner,
  podSharedFacetForSpacesWhere,
  profiles,
  PROVIDER_ID_PROPERTY_KEYS,
  projectMembers,
  relations,
  users,
  workspaceMembers,
  workspaces,
  type SpaceIds,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { DO_NOT_CONTACT_FIELDS } from "../services/channels/do-not-contact-fields.js";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";
import { spacesWithinRequestGrant } from "./grant-spaces.js";
import { BELONGS_TO_PROJECT, roleInSpacesWhere } from "./project-scope.js";
import { roleMay, rolesThatMay, type RecordAction } from "./record-actions.js";
import { getPodAdminRole } from "./workspace-role.js";

export interface RecordOwnership {
  id: string;
  userId: string;
  workspaceId: string | null;
}
type Owned = Pick<RecordOwnership, "userId" | "workspaceId">;

/** Is it `userId`'s: their own, or made by an AI that works for them? */
export async function isOwnRecord(
  record: Pick<RecordOwnership, "userId">,
  userId: string
): Promise<boolean> {
  return (
    record.userId === userId ||
    (await personOfOwner(db, record.userId)) === userId
  );
}

/** Somebody else's record, kept in no space: its owner's to decide about. */
export async function isOthersUnplacedRecord(
  record: Owned,
  userId: string
): Promise<boolean> {
  return record.workspaceId === null && !(await isOwnRecord(record, userId));
}

/** The owner's name, for a reader who works with them; else null. */
async function ownerNameFor(
  ownerId: string,
  readerId: string
): Promise<string | null> {
  const reader = membershipHolderIds(readerId);
  // A record an AI made is its person's: they are the one to name.
  const person = (await personOfOwner(db, ownerId)) ?? ownerId;
  const owner = membershipHolderIds(person);
  const projects = db
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(inArray(projectMembers.userId, reader));
  const spaces = db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, reader));
  const [inProject] = await db
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        inArray(projectMembers.userId, owner),
        inArray(projectMembers.projectId, projects)
      )
    )
    .limit(1);
  const [inSpace] = inProject
    ? [inProject]
    : await db
        .select({ id: workspaceMembers.workspaceId })
        .from(workspaceMembers)
        .where(
          and(
            inArray(workspaceMembers.userId, owner),
            inArray(workspaceMembers.workspaceId, spaces)
          )
        )
        .limit(1);
  if (!inSpace) return null;
  const [named] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, person))
    .limit(1);
  return named?.name?.trim() || null;
}

/** What somebody who may not decide about a record is told, person or AI. */
export async function ownerDecidesMessage(
  record: Owned,
  readerId: string
): Promise<string> {
  const owner = (await ownerNameFor(record.userId, readerId)) ?? "its owner";
  return record.workspaceId
    ? `Only ${owner} can take this record out of its space. Ask them.`
    : `Only ${owner} can change this record. Ask them, or have it put into a space you share.`;
}

export const ownerDecidesError = async (record: Owned, readerId: string) =>
  new TRPCError({
    code: "FORBIDDEN",
    message: await ownerDecidesMessage(record, readerId),
  });

/** What somebody who may not make it a lead or a client is told. */
export async function ownerGivesRoleMessage(
  record: Owned,
  readerId: string
): Promise<string> {
  const owner = (await ownerNameFor(record.userId, readerId)) ?? "its owner";
  return `Only ${owner} can make this record a lead or a client. Ask them. Nothing was changed.`;
}

/** What somebody who corrects a lead or client is told about the rest of it. */
export async function ownerKeepsMessage(
  record: Owned,
  readerId: string
): Promise<string> {
  const owner = (await ownerNameFor(record.userId, readerId)) ?? "its owner";
  return `Only ${owner} can change this part of the record. You can correct its name, description and other fields. Nothing was changed.`;
}

/** May `userId` do this with anybody's record, by their role in the pod? */
export async function podRoleMay(
  userId: string,
  action: RecordAction
): Promise<boolean> {
  // Nobody in the pod may: no read is needed.
  if (rolesThatMay(action, "pod").length === 0) return false;
  return roleMay(await getPodAdminRole(userId), action, "pod");
}

/**
 * Refuses, in words, a decision about somebody else's record in no space,
 * unless a pod admin makes it. True: it is an AI's (`byAi`), so the pod admin
 * it acts for is asked first. Anybody else's AI is refused as they are: a
 * request would wait for nobody who can say yes to it.
 */
export async function mayDecideOnRecord(
  record: Owned,
  userId: string,
  action: RecordAction,
  byAi = false
): Promise<boolean> {
  if (!(await isOthersUnplacedRecord(record, userId))) return false;
  if (await podRoleMay(userId, action)) return byAi;
  throw await ownerDecidesError(record, userId);
}

/** The spaces where `userId` may do this. */
const spacesWhere = (userId: string, action: RecordAction) =>
  db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        inArray(workspaceMembers.role, [...rolesThatMay(action, "space")])
      )
    );

/** Records `userId` reads, used by a space where they may note an opt-out. */
export function reachedForOptOut(userId: string) {
  const spaces = spacesWhere(userId, "record.opt_out");
  return and(
    scopedDb(AccessContext.operator({ userId })).predicate(entities),
    or(
      inArray(entities.workspaceId, spaces),
      inArray(entities.homeWorkspaceId, spaces),
      roleInSpacesWhere(entities.workspaceId, entities.id, spaces)
    )
  );
}

/** May `userId` note that this person does not want to be contacted? */
export async function maySetOptOut(
  record: RecordOwnership,
  userId: string
): Promise<boolean> {
  if (await mayWorkOnRecord(record, userId, "record.opt_out")) return true;
  const [reached] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, record.id), reachedForOptOut(userId)))
    .limit(1);
  return Boolean(reached);
}

/** The person's name, for a line their colleague reads. */
export async function personNameOf(userId: string): Promise<string> {
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.name?.trim() || "a colleague";
}

/**
 * May `userId` do this, reaching the record through the space that keeps it,
 * or (in no space) as its owner or through a project it is filed in?
 */
export async function mayWorkOnRecord(
  record: RecordOwnership,
  userId: string,
  action: RecordAction
): Promise<boolean> {
  if (record.workspaceId) {
    const seat = await getWorkspaceMembership(db, record.workspaceId, userId);
    if (seat) return roleMay(seat.role, action, "space");
    // Whoever owns the space may hold no seat row in it.
    const [owned] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, record.workspaceId),
          eq(workspaces.ownerId, userId)
        )
      )
      .limit(1);
    return Boolean(owned) && roleMay("owner", action, "space");
  }
  if (await isOwnRecord(record, userId)) return true;
  const [member] = await db
    .select({ projectId: projectMembers.projectId })
    .from(relations)
    .innerJoin(
      projectMembers,
      eq(projectMembers.projectId, relations.targetEntityId)
    )
    .where(
      and(
        eq(relations.sourceEntityId, record.id),
        eq(relations.type, BELONGS_TO_PROJECT),
        liveRelationWhere(),
        inArray(projectMembers.userId, membershipHolderIds(userId)),
        inArray(projectMembers.role, [...rolesThatMay(action, "project")])
      )
    )
    .limit(1);
  return Boolean(member);
}

/**
 * The roles that bring a record in no space to the people of the spaces that
 * use them. Founder, 25 Dec 2026: "Yes, whoever may edit in a space that uses
 * them" (decision 64e4cc2b) and, for phone, e-mail and name, "Yes, the same
 * people. Only while it is a lead or client in their space. Deleting stays with
 * its owner" (decision cde0243f). Nobody was asked about other roles.
 */
const WORKED_ON_ROLES = ["lead", "client"];
/** Does this role bring a record to the people of the spaces that use it? */
export const isWorkedOnRole = (slug: string) => WORKED_ON_ROLES.includes(slug);
/**
 * Does a person or company count for its home space too, without such a role?
 * Not decided: the founder is asked. Until then only its owner changes it.
 */
const HOME_COUNTS: boolean = false;

/**
 * What a correction may write, by name: anything else sent, also a key added to
 * the door later, is not one. The rest of the call says who asks and why.
 */
const CORRECTED = ["title", "description", "properties", "deleteProperties"];
const SAID_WITH_IT = [
  "id",
  "source",
  "reasoning",
  "agentUserId",
  "batchId",
  "viewContext",
  "forcePropose",
  "targetWorkspaceId",
  "expectedStatus",
  "hold",
  "occurredAt",
];
/** Fields that are not a correction: consent, whose account it is, its body. */
const OWNER_KEPT_FIELDS = new Set([
  ...DO_NOT_CONTACT_FIELDS,
  ...Object.keys(PROVIDER_ID_PROPERTY_KEYS),
  "content",
  "sourceFileDocumentId",
]);

/** Does this change only correct a record's name, description and fields? */
export function isCorrection(change: {
  properties?: Record<string, unknown>;
  deleteProperties?: string[];
}): boolean {
  return (
    Object.entries(change).every(
      ([key, value]) =>
        value === undefined ||
        CORRECTED.includes(key) ||
        SAID_WITH_IT.includes(key)
    ) &&
    ![
      ...Object.keys(change.properties ?? {}),
      ...(change.deleteProperties ?? []),
    ].some((field) => OWNER_KEPT_FIELDS.has(field))
  );
}

/** What the people of such a space may do; the rest stays its owner's. */
export type WorkAct = Extract<
  RecordAction,
  "record.correct" | "record.status" | "role.change"
>;

/**
 * Of these spaces, one uses the record: the rule its readers read it by. With
 * `roleId`, uses it by that very role.
 */
function usedInWhere(spaces: SpaceIds, roleId?: string): SQL {
  const worn = db
    .select({ id: entityFacets.entityId })
    .from(entityFacets)
    .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
    .where(
      and(
        isNull(entityFacets.deletedAt),
        inArray(profiles.slug, WORKED_ON_ROLES),
        roleId ? eq(entityFacets.id, roleId) : undefined,
        or(
          inArray(entityFacets.workspaceId, spaces),
          podSharedFacetForSpacesWhere(spaces)
        )
      )
    );
  return and(
    isNull(entities.workspaceId),
    isNull(entities.deletedAt),
    or(
      inArray(entities.id, worn),
      HOME_COUNTS && !roleId
        ? and(
            inArray(entities.type, ["person", "company"]),
            inArray(entities.homeWorkspaceId, spaces)
          )
        : undefined
    )
  )!;
}

/**
 * The live spaces where `userId`'s seat lets them do this and the calling key
 * reaches, the oldest first. By the seat only, as the gate that decides there:
 * a space's owner who holds none is refused by both.
 */
async function spacesToWorkIn(userId: string, act: WorkAct): Promise<string[]> {
  const rows = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        isNull(workspaces.archivedAt),
        inArray(workspaces.id, spacesWhere(userId, act))
      )
    )
    .orderBy(workspaces.createdAt, workspaces.id);
  return spacesWithinRequestGrant(rows.map((row) => row.id));
}

/**
 * The records in no space `userId` may do this to because a space of theirs
 * uses them: {@link spaceToWorkFrom} for a list. Never one they cannot read,
 * nor one in the trash.
 */
export async function workedOnWhere(
  userId: string,
  act: WorkAct
): Promise<SQL> {
  const spaces = await spacesToWorkIn(userId, act);
  if (spaces.length === 0) return drizzleSql`false`;
  return and(
    usedInWhere(spaces),
    scopedDb(AccessContext.operator({ userId })).predicate(entities)
  )!;
}

/**
 * The space `userId` may do this in to a record kept in no space, or null: it is
 * not theirs to work on. The gate decides there, and an AI's request is filed
 * there. Of several: the one they look from (`lookedFrom`: the request's
 * checked lens, never a raw input), else one whose own role it wears (a shared
 * role is kept in no space), else the oldest. To change one of its roles, name
 * it (`roleId`): being a client somewhere lends nobody its other roles.
 *
 * Asked again when a request is approved, as whoever approves it. A role taken
 * off between this answer and the write is not seen: the window of one request.
 */
export async function spaceToWorkFrom(
  recordId: string,
  userId: string,
  act: WorkAct,
  lookedFrom: string | null,
  roleId?: string
): Promise<string | null> {
  const spaces = await spacesToWorkIn(userId, act);
  if (spaces.length === 0) return null;
  const thisOne = drizzleSql`(${workspaces.id})`;
  const rows = await db
    .select({
      id: workspaces.id,
      keepsRole: drizzleSql<boolean>`exists ${db
        .select({ one: drizzleSql`1` })
        .from(entityFacets)
        .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
        .where(
          and(
            eq(entityFacets.entityId, entities.id),
            eq(entityFacets.workspaceId, workspaces.id),
            isNull(entityFacets.deletedAt),
            inArray(profiles.slug, WORKED_ON_ROLES)
          )
        )}`,
    })
    .from(entities)
    .innerJoin(workspaces, inArray(workspaces.id, spaces))
    .where(
      and(
        eq(entities.id, recordId),
        usedInWhere(thisOne, roleId),
        scopedDb(AccessContext.operator({ userId })).predicate(entities)
      )
    );
  const uses = new Map(rows.map((row) => [row.id, row.keepsRole]));
  if (lookedFrom && uses.has(lookedFrom)) return lookedFrom;
  return (
    spaces.find((id) => uses.get(id)) ??
    spaces.find((id) => uses.has(id)) ??
    null
  );
}
