/**
 * Canonical channel READ visibility — the SINGLE predicate every channel read
 * scopes by, AND the one realtime delivery scopes by (who may join a
 * `channel:<id>` socket room, who a message is pushed to). It lives here, below
 * both `@synap/api` and `@synap/realtime`, because the realtime server cannot
 * import the api package; `@synap/api` re-exports it from
 * `utils/channel-visibility.ts` (the precedent is `podMemberWhere`). A second
 * copy anywhere would be a second rule.
 *
 * A caller may see a channel when ANY of these holds:
 *
 *   1. they OWN it (`channels.userId = me`). A shared room of a space (3) is
 *      the space's: its creator reads it through 3, like everybody there, OR
 *   2. they are an explicit member (a `channel_members` row). In a room of a
 *      space, a person's seat holds while they belong to that space
 *      (`belongsToRoomSpace`), and the seat of an agent that acts for somebody
 *      while that person does. With no space, in an outside conversation, or
 *      for an agent that acts for nobody, the seat is enough, OR
 *   3. it is a SHARED-type channel (agent_collab / group / an outside channel
 *      treated as its space's) that lives in a workspace the caller BELONGS to
 *      (member of, or owner of), OR
 *   4. it is a SHARED-type channel with a NULL workspace — a "pod-wide-shared"
 *      channel, distinguished from a personal NULL-workspace channel purely by
 *      its type — personal channels stay branch-1 owner-only. The pod's
 *      members read it (`wholePodReaderWhere`), not whoever has only a seat in
 *      one space or a project, OR
 *   5. it is an object room whose object they may read (below), OR
 *   6. it is an outside channel treated as part of the record it is filed on,
 *      and they may read that record (by branch 5's registered floors).
 *
 * AN OUTSIDE CONVERSATION IS PRIVATE (founder decision eff3f76e, 2026-12-26,
 * "Only what is shared"). An EXTERNAL channel stays with whoever has it: its owner (1) and its
 * roster (2). Reading the person it is with, or belonging to the workspace it is
 * stamped with, opens nothing. What is treated otherwise (a Discord server's
 * room, a meeting's transcript) is named in ONE place, `outside-conversations.ts`;
 * this rule asks it and names no source.
 *
 * Branch 3 deliberately does NOT use `userVisibleWhere` — that helper also
 * matches pod-visible workspaces, which would leak shared channels to pod-wide
 * bystanders who aren't workspace members. Channel visibility is membership-
 * gated, not discoverability-gated.
 *
 * Personal / thread / sub_thread / feed channels are deliberately NOT
 * workspace-broadcast — they stay owner-or-member only.
 *
 * SESSION ROOMS ARE ROSTER-ONLY, whatever their type. A focus session's room
 * (`contextObjectType = 'focus_session'`, stamped at insert by the one mint,
 * `ensureSessionChannel`) is a GROUP room since 2026-09-24 so several humans
 * and agents can work in it — but GROUP is a SHARED type, so without this
 * carve-out branches 3/4 would hand every session room to the whole workspace,
 * and a pod-scoped (NULL-workspace) one to the WHOLE POD. A session room is
 * visible to its owner (1) and its roster (2, `channel_members`) only.
 *
 * Why the context stamp and not `focus_sessions.channel_id`: a session may
 * BORROW an existing channel (`createSession({ channelId })`, a playbook run's
 * `targetChannelId`) — a client's team channel, the chat a session started in.
 * Keying on the FK would silently narrow those shared channels to the owner.
 * The stamp is written only by the mint, atomically with the row, so it is
 * true for every minted session room from its first instant and for nothing
 * else. Migration 0273 converts exactly the rows carrying it.
 *
 * Why this is a `custom` access rule and not the flat `workspace` rule: for the
 * non-shared channel types a channel's `workspace_id = NULL` means "personal"
 * (owner-private), but the generic `workspace` VisibilityRule treats a NULL
 * workspace column as a pod-wide GLOBAL (visible to everyone). Using that rule
 * for channels would leak every user's personal channels to the whole pod. This
 * predicate encodes the correct channel semantics instead: only branch 4's
 * SHARED-type NULL-workspace channels are pod-wide, never personal ones.
 *
 * OBJECT ROOMS FOLLOW THEIR OBJECT (Documents v2, 2026-09-26). An object's ONE
 * linked channel (`channel_type = group`, `context_object_type` in
 * {@link OBJECT_ROOM_CONTEXT_TYPES}, minted only by
 * `ChannelRepository.ensureObjectChannel`) is visible exactly when the OBJECT is
 * visible — branch 5 below evaluates the object's own read floor, REGISTERED by
 * the layer that owns it (`registerObjectRoomFloor`; the api registers the
 * `documents` / `entities` VisibilityRules in `utils/object-room-floors.ts`).
 * Like a session room it is carved OUT of the broadcast branches 3/4: GROUP is
 * a shared type, and without the carve-out a pod-wide document's room would be
 * visible to the whole pod, and a workspace document's room to members the
 * document itself excludes (a project-exposed doc, a private pod-wide doc).
 * An unregistered type FAILS CLOSED: owner (1) and roster (2) only.
 *
 * `userId` may be a literal id OR a column (`users.id`): the realtime audience
 * of a channel is "every user this predicate admits", computed by correlating
 * it against `users` — derived from the rule, never a hand-listed roster. A
 * registered object floor takes a literal id only, so for an object room the
 * audience is completed per user through the same predicate
 * (`listChannelAudienceUserIds`).
 */
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  not,
  or,
  sql as drizzleSql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias, QueryBuilder } from "drizzle-orm/pg-core";
import { channels, channelMembers, ChannelType } from "../schema/channels.js";
import { projectMembers } from "../schema/project-members.js";
import { workspaceMembers, workspaces } from "../schema/workspaces.js";
import { users } from "../schema/users.js";
import { entities } from "../schema/entities.js";
import { documents } from "../schema/documents.js";
import { projectTracks } from "../schema/project-tracks.js";
import { focusSessions } from "../schema/focus-sessions.js";
import type { db as Db } from "../client-pg.js";
import { treatedAs } from "./outside-conversations.js";
import { podGuestWhere, podReaderWhere } from "./pod-membership.js";
import { actsForNobody, membershipHolderIds } from "./owner-person.js";
import {
  podVisibleWorkspaceWhere,
  wholePodReaderWhere,
} from "./user-visible-where.js";
import { ownsSpaceWhere, personOwnsSpaceWhere } from "./space-owner.js";
import {
  getRequestPersonGrant,
  runOutsideRequestContext,
} from "./request-write-context.js";
import { grantReadClauseFor } from "./grant-read-hook.js";
import {
  personGrantsForEach,
  seatedWithARole,
  withPersonGrantOf,
} from "./team-roles.js";

/**
 * Shared-type channels, visible to all members of their workspace. An EXTERNAL
 * channel is not one by its type: see `outside-conversations.ts`.
 */
const SHARED_CHANNEL_TYPES = [
  ChannelType.AGENT_COLLAB,
  ChannelType.GROUP,
] as const;

/** The `contextObjectType` the session-room mint stamps — the roster-only key. */
export const SESSION_ROOM_CONTEXT_TYPE = "focus_session";

/** Subqueries only — never executed on their own, so no client is needed. */
const qb = new QueryBuilder();

/**
 * The object kinds that own ONE linked channel (an "object room"). Mirrors the
 * partial unique index `channels_object_room_lens_uniq` (migration 0279) — a type
 * added here needs the index widened in the same change.
 */
export const OBJECT_ROOM_CONTEXT_TYPES = [
  "document",
  "entity",
  // A GOAL (`project_tracks`).
  "track",
] as const;
export type ObjectRoomType = (typeof OBJECT_ROOM_CONTEXT_TYPES)[number];

export function isObjectRoomType(value: unknown): value is ObjectRoomType {
  return (
    typeof value === "string" &&
    (OBJECT_ROOM_CONTEXT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * An object's read floor as SQL, correlated to the object id expression it is
 * handed (`channels.context_object_id`). Must admit exactly the rows the
 * object's own read door admits — the api builds it from the registered
 * VisibilityRule, never a copy.
 */
export type ObjectRoomFloor = (userId: string, objectId: AnyColumn) => SQL;

/**
 * What a reader below the API may ask a read floor of: the objects that own a
 * room, and a session. A session's own room is roster-only
 * ({@link SESSION_ROOM_CONTEXT_TYPE}): its floor never opens a channel.
 */
export type ReadFloorType = ObjectRoomType | "focus_session";

const objectRoomFloors = new Map<ReadFloorType, ObjectRoomFloor>();

/** Register the read floor of `type`, which its object room follows (idempotent). */
export function registerObjectRoomFloor(
  type: ReadFloorType,
  floor: ObjectRoomFloor
): void {
  objectRoomFloors.set(type, floor);
}

/** Is a floor registered for `type`? (Diagnostics + tests.) */
export function hasObjectRoomFloor(type: ReadFloorType): boolean {
  return objectRoomFloors.has(type);
}

const OBJECT_ROOM_TABLES = {
  document: documents,
  entity: entities,
  track: projectTracks,
  focus_session: focusSessions,
} satisfies Record<ReadFloorType, unknown>;

/** The registered floor of `type`; none in this process throws. */
function floorOf(type: ReadFloorType): ObjectRoomFloor {
  const floor = objectRoomFloors.get(type);
  if (floor) return floor;
  throw new Error(
    `No read floor is registered for ${type} in this process: who reads it cannot be judged.`
  );
}

/**
 * Which of `ids` `userId` may read, by the registered floor of `type`: a
 * person's own rule for a reader below the API (an automation run), under
 * their own team roles (0597), whoever asks. No floor registered in this
 * process THROWS: an unread rule is never "nobody".
 */
export async function readableObjectIds(
  database: Pick<typeof Db, "select">,
  type: ReadFloorType,
  userId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const floor = floorOf(type);
  // Aliased: the floor queries the object's own table, which would otherwise
  // shadow the id it correlates to and admit every row.
  // Every table keys on a uuid `id`, the only column read here.
  const table = OBJECT_ROOM_TABLES[type] as typeof entities;
  const asked = alias(table, "asked");
  const rows = await withPersonGrantOf(database, userId, async () =>
    database
      .select({ id: asked.id })
      .from(asked)
      .where(and(inArray(asked.id, [...ids]), floor(userId, asked.id)))
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * The objects of `type` EVERYBODY reads who reads what a run writes, as SQL
 * over `objectId`: by the registered floor of `type`, the one
 * {@link readableObjectIds} asks, for each of them. What an automation run
 * in a space reads is what everybody in that space may read (the record
 * twin of {@link channelsEverybodyReads}, founder decision eff3f76e).
 *
 * Everybody is {@link readersOf}. `knownReader`, whose own floor the caller
 * already applies, is not asked again. Undefined: nobody else, nothing to
 * narrow. No floor registered in this process THROWS: an unread rule is
 * never an empty answer.
 */
export async function everybodyReadsWhere(
  database: SelectDb,
  type: ReadFloorType,
  objectId: AnyColumn,
  where: { readers: { space: string } | "pod"; knownReader: string | null }
): Promise<SQL | undefined> {
  const others = (await readersOf(database, where.readers)).filter(
    (id) => id !== where.knownReader
  );
  return others.length === 0
    ? undefined
    : await everybodyReadsClause(database, type, objectId, others);
}

/**
 * WHO reads what a run writes: in a space, its people ({@link peopleOf}); on
 * the pod, the pod's members (`wholePodReaderWhere`). Agents are not counted,
 * each reads as its person.
 */
export async function readersOf(
  database: SelectDb,
  readers: { space: string } | "pod"
): Promise<string[]> {
  if (readers !== "pod") return peopleOf(database, readers.space);
  const rows = await database
    .select({ id: users.id })
    .from(users)
    .where(and(ne(users.userType, "agent"), wholePodReaderWhere(users.id)));
  return rows.map((r) => r.id);
}

/**
 * What each of `people` reads, built under THEIR OWN team roles (0597): the
 * grant a read clause follows is the one entered when the SQL is built, so each
 * person's clause is built with theirs entered, never the request's. A person
 * holding a role has theirs read (one read for them all); the others build with
 * none entered, so the roles of whoever is asking do not count for them. The
 * key's grant is left as it is: it narrows on top. The clauses are returned to
 * be ANDed into ONE statement, so a page, an order and a count stay right.
 *
 * `build` is the person's read as a clause: `(person) => floor(person, column)`.
 */
export async function buildUnderEachOwnRole<T>(
  database: SelectDb,
  people: readonly string[],
  build: (person: string) => T
): Promise<T[]> {
  const enter = await personGrantsForEach(database, people);
  const built: T[] = [];
  for (const person of people)
    built.push(await enter(person, async () => build(person)));
  return built;
}

/**
 * The object `objectId` names is read by every one of `people`, by the
 * registered floor of `type`: correlated to the row it is asked about, so a
 * query pays for its candidate rows only. `people` must not be empty (the
 * caller decides what nobody means). No floor registered THROWS. Each person's
 * floor is built under their own team roles ({@link buildUnderEachOwnRole}).
 */
export async function everybodyReadsClause(
  database: SelectDb,
  type: ReadFloorType,
  objectId: AnyColumn,
  people: readonly string[]
): Promise<SQL> {
  if (people.length === 0) {
    throw new Error("everybodyReadsClause: nobody to ask is no answer.");
  }
  const floor = floorOf(type);
  // Aliased, as in `readableObjectIds`: the floor queries the object's own
  // table, which would otherwise shadow the id it is handed. The alias is the
  // only table of its level, so `objectId` reaches the outer row.
  const table = OBJECT_ROOM_TABLES[type] as typeof entities;
  const asked = alias(table, "everybody_reads");
  const floors = await buildUnderEachOwnRole(database, people, (person) =>
    floor(person, asked.id)
  );
  return exists(
    qb
      .select({ one: drizzleSql`1` })
      .from(asked)
      .where(and(eq(asked.id, objectId), ...floors))
  );
}

/**
 * The LENS of an object room (founder decision 2026-09-27): absent → the
 * object's SHARED room (comments, pod-wide recaps); a workspace id → a
 * workspace-scoped recap room, readable only through that workspace. Written
 * only by `ChannelRepository.ensureObjectChannel`, part of its dedup key.
 */
export const OBJECT_ROOM_LENS_KEY = "lensWorkspaceId";

/** The row's lens, as SQL text (NULL for the shared room). */
function lensOf(): SQL {
  return drizzleSql`(${channels.metadata} ->> ${OBJECT_ROOM_LENS_KEY})`;
}

/** The row IS an object room (GROUP + a bindable object stamp). */
function objectRoomWhere(): SQL {
  return and(
    eq(channels.channelType, ChannelType.GROUP),
    inArray(channels.contextObjectType, [...OBJECT_ROOM_CONTEXT_TYPES])
  )!;
}

/** NOT an object room — gates the broadcast branches (3, 4). */
function notObjectRoom(): SQL {
  return or(
    ne(channels.channelType, ChannelType.GROUP),
    isNull(channels.contextObjectType),
    not(inArray(channels.contextObjectType, [...OBJECT_ROOM_CONTEXT_TYPES]))
  )!;
}

/**
 * The row's object, of a type with a registered floor, is one the caller may
 * read. Literal ids only; nothing registered, or a column, is FALSE (fail
 * closed: an `undefined` conjunct would be dropped and admit the row).
 */
function followsItsObject(userId: string | AnyColumn): SQL {
  if (typeof userId !== "string") return drizzleSql`false`;
  const arms = [...objectRoomFloors]
    .filter(([type]) => isObjectRoomType(type))
    .map(([type, floor]) =>
      and(
        eq(channels.contextObjectType, type),
        floor(userId, channels.contextObjectId)
      )
    );
  return or(...arms) ?? drizzleSql`false`;
}

/**
 * Branches 5 and 6: an object room, or an outside channel treated as part of
 * its record, whose object the caller may read. Literal ids only (see the
 * audience note in the docblock); an unregistered type contributes nothing
 * (fail closed).
 */
function followingBranch(userId: string | AnyColumn): SQL | undefined {
  if (typeof userId !== "string") return;
  // A lens room is read ONLY through its workspace: the object's floor AND
  // membership (or ownership) of the lens workspace. The shared room has none.
  const lensMember = or(
    exists(
      qb
        .select({ one: drizzleSql`1` })
        .from(workspaceMembers)
        .where(
          and(
            drizzleSql`${workspaceMembers.workspaceId}::text = ${lensOf()}`,
            inArray(workspaceMembers.userId, membershipHolderIds(userId))
          )
        )
    ),
    exists(
      qb
        .select({ one: drizzleSql`1` })
        .from(workspaces)
        .where(
          and(
            drizzleSql`${workspaces.id}::text = ${lensOf()}`,
            ownsSpaceWhere(userId)
          )
        )
    )
  );
  // One probe of the object for the two of them: the floors are the costly part.
  return and(
    or(
      and(
        eq(channels.channelType, ChannelType.GROUP),
        or(drizzleSql`${lensOf()} IS NULL`, lensMember)
      ),
      treatedAs("with_the_record")
    ),
    followsItsObject(userId)
  );
}

/**
 * NOT a session room. Gates the two broadcast branches (3, 4) so a session room
 * is reachable only through ownership or the roster.
 */
function notSessionRoom(): SQL {
  return or(
    isNull(channels.contextObjectType),
    ne(channels.contextObjectType, SESSION_ROOM_CONTEXT_TYPE)
  )!;
}

/**
 * `userId` belongs to the space of the `channels` row: its member, or its
 * owner; an agent, while a person it acts for does. The session rule asks it too (`access/session-visibility.ts`).
 */
export function belongsToRoomSpace(userId: string | AnyColumn): SQL {
  const memberOfWs = qb
    .select({ one: drizzleSql`1` })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, channels.workspaceId),
        inArray(workspaceMembers.userId, membershipHolderIds(userId))
      )
    );
  const ownerOfWs = qb
    .select({ one: drizzleSql`1` })
    .from(workspaces)
    .where(
      and(eq(workspaces.id, channels.workspaceId), personOwnsSpaceWhere(userId))
    );
  return or(exists(memberOfWs), exists(ownerOfWs))!;
}

export function channelVisibilityWhere(userId: string | AnyColumn): SQL {
  const owns = eq(channels.userId, userId);
  const seated = exists(
    qb
      .select({ one: drizzleSql`1` })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channels.id),
          eq(channelMembers.memberId, userId)
        )
      )
  );
  const sharedType = inArray(channels.channelType, [...SHARED_CHANNEL_TYPES]);

  const visible = or(
    // 1. Own it, unless it is a shared room of a space (3). A Discord server's
    //    room keeps its owner: the account that keeps the bridge reads it.
    and(
      owns,
      or(
        isNull(channels.workspaceId),
        not(sharedType),
        not(notSessionRoom()),
        not(notObjectRoom())
      )
    ),
    // 2. A seat that needs no space (or the room of an agent acting for nobody).
    and(
      or(owns, seated),
      or(
        isNull(channels.workspaceId),
        and(
          eq(channels.channelType, ChannelType.EXTERNAL),
          not(treatedAs("with_the_space"))
        ),
        actsForNobody(userId)
      )
    ),
    // 2 and 3. In a room of a space, for who belongs to it (member OR owner,
    //    NOT pod-visible, which would leak channels to bystanders): a seat, or
    //    a shared-type channel. One probe of the space for the two of them.
    and(
      or(
        seated,
        and(
          or(sharedType, treatedAs("with_the_space")),
          notSessionRoom(),
          notObjectRoom()
        )
      ),
      belongsToRoomSpace(userId)
    ),
    // 4. Pod-wide-shared: a SHARED-type channel with a NULL workspace. The type
    //    gate keeps personal NULL-workspace channels (branch 1) owner-only.
    //    Pod-wide is the pod's members, the same people a space open to the pod
    //    is open to; a seat in one space or a project does not reach it.
    and(
      isNull(channels.workspaceId),
      wholePodReaderWhere(userId),
      or(sharedType, treatedAs("with_the_space")),
      notSessionRoom(),
      notObjectRoom()
    ),
    // 5 and 6. An object room, or an outside channel treated as part of its
    //    record, whose OBJECT the caller may read (see the docblock).
    followingBranch(userId)
  );
  // A GUEST (`podGuestWhere`: a guest project role, no pod participation) reads
  // NO channel through any branch. Guests were let in to read what an owner
  // shared; branch 4 alone would otherwise hand them every pod-wide Discord
  // server room and group channel, and this one predicate also gates message reads,
  // `sendMessage` and the realtime `channel:<id>` join.
  return and(visible, not(podGuestWhere(userId)), roleReadsTheRecord(userId))!;
}

/**
 * A record's own room follows the record for somebody a team role (0597)
 * narrows, even when they opened it or were seated in it: what is said there is
 * about a record they do not read. Only for the person whose role is in force;
 * an outside conversation stays with whoever has it.
 */
function roleReadsTheRecord(userId: string | AnyColumn): SQL | undefined {
  if (typeof userId !== "string") return;
  if (getRequestPersonGrant()?.personId !== userId) return;
  return or(notObjectRoom(), followsItsObject(userId));
}

/** `db` from this package, or a test's PGlite drizzle handle (cast). */
type SelectDb = Pick<typeof Db, "select">;

/** Can `userId` read channel `channelId`? The realtime `channel:<id>` join gate. */
export async function canUserSeeChannel(
  database: SelectDb,
  channelId: string,
  userId: string
): Promise<boolean> {
  const rows = await database
    .select({ id: channels.id })
    .from(channels)
    .where(channelReadBy(channelId, userId))
    .limit(1);
  return rows.length > 0;
}

/**
 * The read of channel `channelId` by `userId`, as a clause on `channels`. Build
 * it with the person's own roles entered: they are read as it is built.
 */
function channelReadBy(channelId: string, userId: string): SQL {
  return and(
    eq(channels.id, channelId),
    channelVisibilityWhere(userId),
    // The person's own team role, when theirs is the one entered: a role
    // that does not read `channel` reads no room (0597).
    grantReadClauseFor(channels.id, userId)
  )!;
}

/**
 * Of `people`, those who read channel `channelId`, each under their OWN team
 * roles: what they hold is read at once (`personGrantsForEach`) and they are
 * all judged in one statement.
 */
async function readersUnderOwnRoles(
  database: SelectDb,
  channelId: string,
  people: readonly string[]
): Promise<string[]> {
  if (people.length === 0) return [];
  const enter = await personGrantsForEach(database, people);
  const asked: SQL[] = [];
  for (const person of people) {
    asked.push(
      await enter(person, () =>
        and(
          eq(users.id, person),
          exists(
            qb
              .select({ one: drizzleSql`1` })
              .from(channels)
              .where(channelReadBy(channelId, person))
          )
        )!
      )
    );
  }
  const rows = await database
    .select({ id: users.id })
    .from(users)
    .where(or(...asked));
  return rows.map((r) => r.id);
}

/**
 * Can `personId` read channel `channelId`, by their OWN team roles and nobody
 * else's: asked outside the request (neither the key nor the roles of whoever
 * is acting count), for a reader below the API (an automation's person).
 */
export async function canPersonSeeChannel(
  database: SelectDb,
  channelId: string,
  personId: string
): Promise<boolean> {
  return runOutsideRequestContext(() =>
    withPersonGrantOf(database, personId, () =>
      canUserSeeChannel(database, channelId, personId)
    )
  );
}

/**
 * Every user who may read channel `channelId` — the realtime AUDIENCE of its
 * content. Correlates {@link channelVisibilityWhere} against `users`, so the set
 * is exactly the read rule's, by construction.
 */
export async function listChannelAudienceUserIds(
  database: SelectDb,
  channelId: string
): Promise<string[]> {
  // Each person's own answer: outside the request, so neither the roles nor the
  // key of whoever posts count, and under their OWN team roles (0597). Who
  // holds one is one read for them all; what those hold is one more set of
  // reads for them all, and they are judged together, in every room: a role
  // that limits `channel` counts in an ordinary room as in a record's.
  return runOutsideRequestContext(async () => {
    const base = await correlatedAudience(database, channelId);
    // Branches 5 and 6 need a literal id, so the audience of a channel that
    // follows its object is completed per user through the SAME predicate
    // (`canUserSeeChannel`). Pods are small; this runs only for those.
    const [room] = await database
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.id, channelId),
          or(objectRoomWhere(), treatedAs("with_the_record"))
        )
      )
      .limit(1);
    const candidates = room
      ? (await database.select({ id: users.id }).from(users)).map((u) => u.id)
      : base;
    const roled = await seatedWithARole(database, candidates);
    const seen = new Set(base.filter((id) => !roled.has(id)));
    // A room that follows its record: the others are asked one by one.
    if (room) {
      for (const id of candidates) {
        if (seen.has(id) || roled.has(id)) continue;
        if (await canUserSeeChannel(database, channelId, id)) seen.add(id);
      }
    }
    for (const id of await readersUnderOwnRoles(database, channelId, [
      ...roled,
    ]))
      seen.add(id);
    return [...seen];
  });
}

/**
 * Of `channelIds`, those EVERYBODY in a space reads: what an automation may
 * take into what it writes there. Its own person reading a conversation is not
 * enough once somebody else reads the result (founder decision eff3f76e: a
 * conversation reaches a space only when it is shared with it).
 *
 * Everybody is the people of the space: its members, its owner and, when it is
 * open to the pod, whoever `podVisibleWorkspaceWhere` opens it to. With no
 * space, every reader of the pod and everybody in a project, guests too: such a
 * run may write on a record anybody shares. Agents are not counted, each reads
 * as its person.
 *
 * `knownReader` is the person already known to read them. Alone in the space,
 * they are everybody: no further read, and nothing is left out.
 */
export async function channelsEverybodyReads(
  database: SelectDb,
  channelIds: readonly string[],
  where: { workspaceId: string | null; knownReader: string }
): Promise<Set<string>> {
  const others = (await peopleOf(database, where.workspaceId)).filter(
    (id) => id !== where.knownReader
  );
  const ids = [...new Set(channelIds)];
  if (others.length === 0) return new Set(ids);
  const read = new Set<string>();
  for (const id of ids) {
    const audience = new Set(await listChannelAudienceUserIds(database, id));
    if (others.every((person) => audience.has(person))) read.add(id);
  }
  return read;
}

/**
 * The people who read what is written in a space, or in none. In a space,
 * people with a seat on one of its projects only are not among them. What an
 * automation run writes itself is kept in the space, with no project edge, and
 * no step may write one (`rejectExposureEdge`, @synap/api). Its session can be
 * filed in the project of a goal (`runFilingOfFlow`, @synap/jobs), which opens
 * it to nobody (`sessionReadableWhere`, @synap/api). A record the run ASKS to
 * make is filed in that project when a person approves the request
 * (`stampProjectMembership`, @synap/api): its members read it then, by that
 * person's yes.
 */
async function peopleOf(
  database: SelectDb,
  workspaceId: string | null
): Promise<string[]> {
  const one = { one: drizzleSql`1` };
  const reads = workspaceId
    ? or(
        exists(
          qb
            .select(one)
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                inArray(workspaceMembers.userId, membershipHolderIds(users.id))
              )
            )
        ),
        exists(
          qb
            .select(one)
            .from(workspaces)
            .where(
              and(
                eq(workspaces.id, workspaceId),
                or(ownsSpaceWhere(users.id), podVisibleWorkspaceWhere(users.id))
              )
            )
        )
      )
    : or(
        podReaderWhere(users.id),
        exists(
          qb
            .select(one)
            .from(projectMembers)
            .where(
              inArray(projectMembers.userId, membershipHolderIds(users.id))
            )
        )
      );
  const rows = await database
    .select({ id: users.id })
    .from(users)
    .where(and(ne(users.userType, "agent"), reads));
  return rows.map((r) => r.id);
}

async function correlatedAudience(
  database: SelectDb,
  channelId: string
): Promise<string[]> {
  const rows = await database
    .select({ id: users.id })
    .from(users)
    .where(
      exists(
        qb
          .select({ one: drizzleSql`1` })
          .from(channels)
          .where(
            and(eq(channels.id, channelId), channelVisibilityWhere(users.id))
          )
      )
    );
  return rows.map((r) => r.id);
}
