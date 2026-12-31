/**
 * What a person's TEAM ROLE answers for an INTERACTION (founder, 29 Dec 2026:
 * "viewer can only view, member can interact"): posting a message, commenting,
 * starting a session, answering a session's question. The same mechanism as
 * deleting a record (`record-delete-answer.ts`): the role's own answer, else
 * its base's default, read at the nearest place the person holds a seat.
 *
 * An interaction is allowed or not: anything but "goes ahead" refuses, since
 * no ask flow exists for it. No seat at the place (null) is allowed: reach
 * decides alone, as before. `personId` may be an agent's id: the answer is its
 * person's (`membershipHolderIds`), so an AI acting for a viewer is refused
 * too.
 *
 * Called at the PERSON doors only. System notices (a turn's end, a completed
 * session) post as role "system" / "assistant" through `postChannelMessage`
 * and are nobody's act: never gate that function itself.
 *
 * Each act is a LITERAL in a `roleAnswerOf` call: the tripwire
 * `answered-acts-have-a-check.test.ts` reads them.
 */
import {
  and,
  db,
  eq,
  isNull,
  projectIdsOfRecord,
  ne,
  roleAnswerOf,
  type TeamRoleAnswer,
} from "@synap/database";
import {
  channels,
  entities,
  focusSessions,
  projectTracks,
  views,
  ChannelMemberKind,
  channelMembers,
  ChannelType,
} from "@synap/database/schema";
import type { InteractionRoleAct } from "@synap-core/types/grants";
import { TRPCError } from "@trpc/server";

export interface InteractionPlace {
  workspaceId?: string | null;
  projectId?: string | null;
  projectIds?: readonly string[];
}

const WHAT_IT_MAY_NOT: Record<InteractionRoleAct, string> = {
  "message.post": "post messages",
  "comment.create": "comment",
  "session.start": "start sessions",
  "ask.answer": "answer questions",
};

/** What somebody whose role may not interact here is told. */
export function roleMayNotInteract(act: InteractionRoleAct): string {
  return `Your role may only view here: it may not ${WHAT_IT_MAY_NOT[act]}. The pod's owners and admins can change what your role may do in Permissions.`;
}

function askedAt(
  personId: string,
  act: InteractionRoleAct,
  place: InteractionPlace
): Promise<TeamRoleAnswer | null> {
  const at = {
    workspaceId: place.workspaceId ?? null,
    projectId: place.projectId ?? null,
    ...(place.projectIds ? { projectIds: [...place.projectIds] } : {}),
  };
  switch (act) {
    case "message.post":
      return roleAnswerOf(db, "message.post", personId, at);
    case "comment.create":
      return roleAnswerOf(db, "comment.create", personId, at);
    case "session.start":
      return roleAnswerOf(db, "session.start", personId, at);
    case "ask.answer":
      return roleAnswerOf(db, "ask.answer", personId, at);
  }
}

export async function assertRoleMayInteract(
  personId: string,
  act: InteractionRoleAct,
  place: InteractionPlace
): Promise<void> {
  const said = await askedAt(personId, act, place);
  if (said && said.answer !== "goes_ahead")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: roleMayNotInteract(act),
    });
}

/** A channel, as a post into it is judged. */
export type PostedChannel = Pick<
  typeof channels.$inferSelect,
  "id" | "userId" | "channelType" | "workspaceId" | "projectId"
>;

const PRIVATE_TYPES: readonly string[] = [
  ChannelType.THREAD,
  ChannelType.PERSONAL,
  ChannelType.SUB_THREAD,
];

/** A kind of conversation only its owner is in, until they seat somebody. */
export function isPrivateChannelType(type: string): boolean {
  return PRIVATE_TYPES.includes(type);
}

/**
 * A person's OWN conversation with their AI, which nobody else is in: talking
 * there is no post in the space it was opened from, whatever their role there.
 * One that seats another person is a room like any other.
 */
async function isOwnPrivateThread(
  personId: string,
  channel: PostedChannel
): Promise<boolean> {
  if (channel.userId !== personId || !isPrivateChannelType(channel.channelType))
    return false;
  const [other] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channel.id),
        ne(channelMembers.memberId, personId),
        eq(channelMembers.memberKind, ChannelMemberKind.HUMAN)
      )
    )
    .limit(1);
  return !other;
}

/** May they post into this channel (`message.post`, at its own place)? */
export async function assertRoleMayPostIn(
  personId: string,
  channel: PostedChannel
): Promise<void> {
  if (await isOwnPrivateThread(personId, channel)) return;
  await assertRoleMayInteract(personId, "message.post", channel);
}

/**
 * The projects an object belongs to: a record's, a document's (its records'),
 * a goal's own, a view's (one made in it, not one only shown to it). A role given on one of them answers for a comment there,
 * beside the one in the space.
 */
export async function projectsOfObject(object: {
  type: string;
  id: string;
}): Promise<string[]> {
  if (object.type === "track") {
    const [goal] = await db
      .select({ projectId: projectTracks.projectId })
      .from(projectTracks)
      .where(eq(projectTracks.id, object.id))
      .limit(1);
    return goal?.projectId ? [goal.projectId] : [];
  }
  if (object.type === "view") {
    const [view] = await db
      .select({ projectId: views.projectId, shownSince: views.exposedAt })
      .from(views)
      .where(eq(views.id, object.id))
      .limit(1);
    return view?.projectId && !view.shownSince ? [view.projectId] : [];
  }
  const records =
    object.type === "entity"
      ? [object.id]
      : object.type === "document"
        ? (
            await db
              .select({ id: entities.id })
              .from(entities)
              .where(
                and(
                  eq(entities.documentId, object.id),
                  isNull(entities.deletedAt)
                )
              )
          ).map((r) => r.id)
        : [];
  const projects = await Promise.all(
    records.map((id) => projectIdsOfRecord(db, id))
  );
  return [...new Set(projects.flat())];
}

/**
 * A message posted into a channel: asked at the channel's own place (its
 * space, and its project when the row carries one). A channel that is not
 * found is left to the door's own refusal.
 */
export async function assertRoleMayPostToChannel(
  personId: string,
  channelId: string
): Promise<void> {
  const [channel] = await db
    .select({
      id: channels.id,
      userId: channels.userId,
      channelType: channels.channelType,
      workspaceId: channels.workspaceId,
      projectId: channels.projectId,
    })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);
  if (!channel) return;
  await assertRoleMayPostIn(personId, channel);
}

/**
 * An answer to a session's question: asked at the session's own space and
 * project, as stored. A session that is not found is left to the door's own
 * refusal.
 */
export async function assertRoleMayAnswerSession(
  personId: string,
  sessionId: string
): Promise<void> {
  const [session] = await db
    .select({
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!session) return;
  await assertRoleMayInteract(personId, "ask.answer", session);
}
