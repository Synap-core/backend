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
 *   1. they OWN it (`channels.userId = me`), OR
 *   2. they are an explicit member (a `channel_members` row), OR
 *   3. it is a SHARED-type channel (external / agent_collab / group) that lives
 *      in a workspace the caller BELONGS to (member of, or owner of) — so a
 *      client channel mirrored into a workspace is visible to everyone who
 *      actually belongs to that workspace, WITHOUT exposing other users'
 *      private threads / personal channels. A conversation BOUND TO A PERSON
 *      is not a team channel even when it carries a workspace (every creator
 *      stamps one): branch 6 decides it, whatever its workspace, OR
 *   4. it is a SHARED-type channel with a NULL workspace — a "pod-wide-shared"
 *      channel (e.g. a Discord bridge inbound not pinned to any single
 *      workspace). A NULL-workspace SHARED channel is a genuine pod-wide global
 *      (team-visible), distinguished from a personal NULL-workspace channel
 *      purely by channelType — personal channels stay branch-1 owner-only.
 *      A PERSON'S CONVERSATION is not pod-wide (founder decision d7,
 *      2026-11-03, channels wave d00cd2ac): see branch 6.
 *   6. it is a PERSON'S CONVERSATION bound to its person (an EXTERNAL channel,
 *      `contextObjectType = 'entity'`), in a workspace or not, whose person the
 *      caller may READ — the channel follows its person, as for an app key
 *      (decision d3, `grant-read.ts` `channelFollowsEntityWhere`) and as an
 *      object room follows its object. It uses the SAME registered entity
 *      floor as branch 5, and it is carved OUT of branches 3 and 4: a member
 *      of the channel's workspace who cannot read the person does not see it.
 *      A space-less conversation bound to no person (a DM whose sender was not
 *      identified yet, `metadata.accountId`) is its owner's and its members'
 *      only. An EXTERNAL channel bound to no person keeps branch 3 (in a
 *      workspace) or 4 (space-less, neither person nor account: a Discord
 *      bridge, a team feed).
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
  isNotNull,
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
import { workspaceMembers, workspaces } from "../schema/workspaces.js";
import { users } from "../schema/users.js";
import { entities } from "../schema/entities.js";
import { documents } from "../schema/documents.js";
import { projectTracks } from "../schema/project-tracks.js";
import type { db as Db } from "../client-pg.js";
import { podGuestWhere, podSeatWhere } from "./pod-membership.js";
import { membershipHolderIds } from "./owner-person.js";

/** Shared-type channels that are visible to all members of their workspace. */
const SHARED_CHANNEL_TYPES = [
  ChannelType.EXTERNAL,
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

const objectRoomFloors = new Map<ObjectRoomType, ObjectRoomFloor>();

/** Register the read floor an object room of `type` follows (idempotent). */
export function registerObjectRoomFloor(
  type: ObjectRoomType,
  floor: ObjectRoomFloor
): void {
  objectRoomFloors.set(type, floor);
}

/** Is a floor registered for `type`? (Diagnostics + tests.) */
export function hasObjectRoomFloor(type: ObjectRoomType): boolean {
  return objectRoomFloors.has(type);
}

const OBJECT_ROOM_TABLES = {
  document: documents,
  entity: entities,
  track: projectTracks,
} satisfies Record<ObjectRoomType, unknown>;

/**
 * Which of `ids` `userId` may read, by the registered floor of `type`: a
 * person's own rule for a reader below the API (an automation run). No floor
 * registered in this process → none (fail closed).
 */
export async function readableObjectIds(
  database: Pick<typeof Db, "select">,
  type: ObjectRoomType,
  userId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  const floor = objectRoomFloors.get(type);
  if (!floor || ids.length === 0) return new Set();
  // Aliased: the floor queries the object's own table, which would otherwise
  // shadow the id it correlates to and admit every row.
  // Every table keys on a uuid `id`, the only column read here.
  const table = OBJECT_ROOM_TABLES[type] as typeof entities;
  const asked = alias(table, "asked");
  const rows = await database
    .select({ id: asked.id })
    .from(asked)
    .where(and(inArray(asked.id, [...ids]), floor(userId, asked.id)));
  return new Set(rows.map((r) => r.id));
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
 * Branch 5: an object room whose object the caller may read. Literal ids only
 * (see the audience note in the docblock); an unregistered type contributes
 * nothing (fail closed).
 */
function objectRoomBranch(userId: string | AnyColumn): SQL | undefined {
  if (typeof userId !== "string" || objectRoomFloors.size === 0) return;
  const arms = [...objectRoomFloors].map(([type, floor]) =>
    and(
      eq(channels.contextObjectType, type),
      floor(userId, channels.contextObjectId)
    )
  );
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
            eq(workspaces.ownerId, userId)
          )
        )
    )
  );
  return and(
    eq(channels.channelType, ChannelType.GROUP),
    or(...arms),
    or(drizzleSql`${lensOf()} IS NULL`, lensMember)
  );
}

/**
 * The row is a PERSON'S CONVERSATION (branch 6): an EXTERNAL channel bound to a
 * person or born of a connected messaging account. Never NULL (each arm is
 * coalesced), so `not()` of it is safe in branch 4.
 */
function personConversationWhere(): SQL {
  return and(
    eq(channels.channelType, ChannelType.EXTERNAL),
    drizzleSql`(coalesce(${channels.contextObjectType} = 'entity', false) or (${channels.metadata} ->> 'accountId') is not null)`
  )!;
}

/**
 * A person's conversation BOUND to its person (branch 6's rows), whatever its
 * workspace. Never NULL (coalesced), so `not()` of it is safe in branch 3.
 */
function personChannelWhere(): SQL {
  return and(
    eq(channels.channelType, ChannelType.EXTERNAL),
    drizzleSql`coalesce(${channels.contextObjectType} = 'entity', false)`
  )!;
}

/**
 * Branch 6: a person's conversation whose PERSON the caller may read, through
 * the registered entity floor (branch 5's). Literal ids only, like branch 5
 * (the audience is completed per user); no floor registered → nothing (fail
 * closed: owner and roster only).
 */
function personConversationBranch(userId: string | AnyColumn): SQL | undefined {
  if (typeof userId !== "string") return;
  const floor = objectRoomFloors.get("entity");
  if (!floor) return;
  return and(personChannelWhere(), floor(userId, channels.contextObjectId));
}

/**
 * NOT a session room. Gates the two broadcast branches (3, 4) so a session room
 * is reachable only through ownership or the roster.
 */
function notSessionRoom() {
  return or(
    isNull(channels.contextObjectType),
    ne(channels.contextObjectType, SESSION_ROOM_CONTEXT_TYPE)
  );
}

export function channelVisibilityWhere(userId: string | AnyColumn): SQL {
  // Workspace membership subquery — reused by branch 3.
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
      and(
        eq(workspaces.id, channels.workspaceId),
        eq(workspaces.ownerId, userId)
      )
    );

  const visible = or(
    // 1. Own it.
    eq(channels.userId, userId),
    // 2. Explicit member (recorded in channel_members).
    exists(
      qb
        .select({ one: drizzleSql`1` })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, channels.id),
            eq(channelMembers.memberId, userId)
          )
        )
    ),
    // 3. Shared-type channel in a workspace the caller belongs to (member OR
    //    owner — NOT pod-visible, which would leak channels to bystanders).
    and(
      inArray(channels.channelType, [...SHARED_CHANNEL_TYPES]),
      isNotNull(channels.workspaceId),
      notSessionRoom(),
      notObjectRoom(),
      // A person's conversation follows its person, not its space: branch 6.
      not(personChannelWhere()),
      or(exists(memberOfWs), exists(ownerOfWs))
    ),
    // 4. Pod-wide-shared: a SHARED-type channel with a NULL workspace. Wave-3
    //    lets a Discord inbound be created "pod-wide" (workspaceId = NULL); on a
    //    TEAM pod that must be team-visible, not owner-private. A NULL-workspace
    //    SHARED channel is a genuine pod-wide global — mirrors how
    //    `userVisibleWhere` treats a NULL workspace as visible to everyone. The
    //    channelType gate keeps personal NULL-workspace channels (branch 1)
    //    owner-only, so no personal thread leaks. Pod-level, so it asks for a
    //    seat like every pod-level read (`podSeatWhere`).
    and(
      isNull(channels.workspaceId),
      podSeatWhere(userId),
      inArray(channels.channelType, [...SHARED_CHANNEL_TYPES]),
      notSessionRoom(),
      notObjectRoom(),
      // A person's conversation is never pod-wide (decision d7): branch 6.
      not(personConversationWhere())
    ),
    // 5. An object room whose OBJECT the caller may read (see the docblock).
    objectRoomBranch(userId),
    // 6. A person's conversation whose PERSON the caller may read.
    personConversationBranch(userId)
  );
  // A GUEST (`podGuestWhere`: a guest project role, no pod participation) reads
  // NO channel through any branch. Guests were let in to read what an owner
  // shared; branch 4 alone would otherwise hand them every pod-wide Discord /
  // bridge / group channel, and this one predicate also gates message reads,
  // `sendMessage` and the realtime `channel:<id>` join.
  return and(visible, not(podGuestWhere(userId)))!;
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
    .where(and(eq(channels.id, channelId), channelVisibilityWhere(userId)))
    .limit(1);
  return rows.length > 0;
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
  const base = await correlatedAudience(database, channelId);
  // An object room's branch 5 needs a literal id, so it is completed per user
  // through the SAME predicate (`canUserSeeChannel`). Pods are small; this runs
  // only for object rooms.
  // Branches 5 and 6 take a literal id only: complete their audience per user.
  const [room] = await database
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId),
        or(objectRoomWhere(), personChannelWhere())
      )
    )
    .limit(1);
  if (!room) return base;
  const seen = new Set(base);
  const everyone = await database.select({ id: users.id }).from(users);
  for (const { id } of everyone) {
    if (seen.has(id)) continue;
    if (await canUserSeeChannel(database, channelId, id)) seen.add(id);
  }
  return [...seen];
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
