/**
 * WHERE a `channel_message` step posts, in two halves: the PLAN (which room,
 * decided from the step's config and the run, with the scope checks) and the
 * OPEN (the room's id, created on first use by the ChannelRepository
 * resolvers). One derivation for the live step (`workers/steps/output.ts`)
 * and for a post an automation that asks first planned and its owner then
 * approved (`utils/asks-first-send.ts`): the approval posts where the plan
 * said, never somewhere it re-derived.
 *
 * Precedence (unchanged from the live step):
 *   (a) an explicit `config.channelId`, only when it is reachable from the
 *       run's own space and readable by the owner (else the step refuses);
 *   (b) `config.channelEntityRef`, an entity id: that entity's ONE object
 *       room, when the entity exists in the run's space (else it falls
 *       through);
 *   (c) `config.channelType`: `personal_thread`, `proactive` (the owner's
 *       feed), `subjectEntity` (the run's subject's room; it needs one);
 *   (d) otherwise the automation's own run channel.
 * Every room but (a) is a pod room by construction; only (a) can name a
 * channel that reaches outside.
 */
import {
  db,
  eq,
  and,
  or,
  isNull,
  entities,
  channels,
  ChannelRepository,
} from "@synap/database";
import { channelVisibilityWhere } from "@synap/database/channel-visibility";
import { entityInRunSpace } from "./run-space.js";

/** A planned destination: the room, by what it is, before it is opened. */
export type ChannelDestination =
  | { kind: "channel"; channelId: string }
  | { kind: "entity_room"; entityId: string }
  | { kind: "personal_thread" }
  | { kind: "proactive" }
  | { kind: "run_channel" };

/**
 * Throws unless `channelId` lives in the run's space (or is pod-wide) and the
 * owner may read it. A run in no space reaches pod-wide channels only. The
 * write twin of the `messages_query` read check.
 */
export async function assertChannelInRunScope(
  channelId: string,
  workspaceId: string | null,
  ownerId: string
): Promise<void> {
  const inScopeChannel = await db.query.channels.findFirst({
    where: and(
      eq(channels.id, channelId),
      workspaceId
        ? or(
            eq(channels.workspaceId, workspaceId),
            isNull(channels.workspaceId)
          )
        : isNull(channels.workspaceId),
      // And one the owner may read, as every channel write door asks.
      channelVisibilityWhere(ownerId)
    ),
    columns: { id: true },
  });
  if (!inScopeChannel) {
    throw new Error(
      `channel_message: channel ${channelId} is not reachable from ${
        workspaceId
          ? `workspace ${workspaceId}`
          : "this pod-wide automation (pod-wide automations may only target pod-wide channels; use channelEntityRef or channelType instead)"
      } — refusing to post. Re-select the destination channel on this automation.`
    );
  }
}

/** Does this entity exist, undeleted, where the run may see it? */
export async function entityInRunScope(
  entityId: string,
  workspaceId: string | null,
  ownerId: string
): Promise<boolean> {
  const [entityRow] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.id, entityId),
        entityInRunSpace(workspaceId, ownerId),
        isNull(entities.deletedAt)
      )
    )
    .limit(1);
  return Boolean(entityRow);
}

/**
 * The PLAN half: which room the step posts in. Runs the scope check of an
 * explicit channel (FAIL LOUD: a destination the author cannot reach is a
 * wiring fault, never silently redirected) and the existence check of an
 * entity reference (an unknown one falls through, never dangles a room).
 * Creates nothing.
 */
export async function planChannelDestination(opts: {
  /** The explicit channel, already read as a single reference (or absent). */
  channelId: string | undefined;
  channelEntityRef: unknown;
  channelType: unknown;
  workspaceId: string | null;
  ownerId: string;
  runSubjectEntityId?: string | null;
}): Promise<ChannelDestination> {
  const { channelId, workspaceId, ownerId } = opts;
  if (channelId) {
    await assertChannelInRunScope(channelId, workspaceId, ownerId);
    return { kind: "channel", channelId };
  }
  if (opts.channelEntityRef != null) {
    const entityId =
      typeof opts.channelEntityRef === "string"
        ? opts.channelEntityRef.trim()
        : "";
    if (entityId && (await entityInRunScope(entityId, workspaceId, ownerId))) {
      return { kind: "entity_room", entityId };
    }
    // else: an empty, unresolved or unknown ref falls through below.
  }
  if (opts.channelType === "personal_thread")
    return { kind: "personal_thread" };
  if (opts.channelType === "proactive") return { kind: "proactive" };
  if (opts.channelType === "subjectEntity") {
    if (!opts.runSubjectEntityId) {
      throw new Error(
        "channel_message channelType:'subjectEntity' requires the run to have a subjectEntityId"
      );
    }
    return { kind: "entity_room", entityId: opts.runSubjectEntityId };
  }
  return { kind: "run_channel" };
}

/**
 * The OPEN half: the room's id, created on first use through the canonical
 * race-safe resolvers. An entity room that cannot be opened lands in the
 * automation's run channel, as a targetless post does.
 */
export async function openChannelDestination(
  dest: ChannelDestination,
  opts: { workspaceId: string | null; ownerId: string; automationId: string }
): Promise<string> {
  const repo = new ChannelRepository(db);
  let channelId: string | undefined;
  switch (dest.kind) {
    case "channel":
      channelId = dest.channelId;
      break;
    case "entity_room":
      // The entity's ONE object room: a workspace run → that workspace's room
      // for the entity; a pod-wide run → the entity's shared room.
      channelId = (
        await repo.ensureObjectChannel({
          type: "entity",
          id: dest.entityId,
          workspaceId: opts.workspaceId,
        })
      )?.channel.id;
      break;
    case "personal_thread":
      channelId = (await repo.ensureUserPersonalChannel(opts.ownerId)).id;
      break;
    case "proactive":
      channelId = (await repo.ensureProactiveFeedChannel(opts.ownerId)).id;
      break;
    case "run_channel":
      break;
  }
  if (!channelId) {
    channelId = (
      await repo.ensureAutomationRunChannel(
        opts.automationId,
        opts.ownerId,
        opts.workspaceId
      )
    ).id;
  }
  if (!channelId) {
    // Unreachable for a real run — ensureAutomationRunChannel always resolves
    // or creates. Keep a clear error rather than posting to nowhere.
    throw new Error(
      "channel_message could not resolve a target channel (no channelId/channelEntityRef/channelType, and no automation run channel)"
    );
  }
  return channelId;
}
