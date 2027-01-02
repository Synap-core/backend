/**
 * Where a space's AI posts are delivered (`settings.deliveryPreferences`), and
 * which outside channels a PERSON said they may go to.
 *
 * A delivery target outside the pod is `<provider>:<channel ref>`. When a
 * person sets one, or approves an agent's request to set one, the pod records
 * who (`settings.deliveryTargets[target] = { setBy, setAt }`, server-owned: no
 * settings save or template can plant it). An AI post to a recorded target
 * goes out; to any other it is a request the person decides, and the pod asks
 * ONCE whether that target is fine from now on (`allow_delivery_target`).
 *
 * This module applies and reads. Its callers gate first
 * (`checkPermissionOrPropose` on `workspace/update`, ADMIN floor: an agent
 * always files a request).
 */
import { z } from "zod";
import {
  db,
  getDb,
  eq,
  and,
  gte,
  ne,
  drizzleSql,
  eventRepository,
  getWorkspaceMembership,
  WorkspaceRepository,
} from "@synap/database";
import {
  channels,
  ChannelType,
  proposals,
  ProposalStatus,
  users,
  workspaces,
} from "@synap/database/schema";
import { readEvents } from "@synap/database/read-events";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { EXTERNAL_DISPATCH_SOURCE } from "../connectors/external-dispatch-constants.js";
import { keepRowAsRecorded } from "../routers/proposals/failure-classification.js";
import { createPendingProposal } from "../utils/permission-check.js";
import { DeliveryService } from "./DeliveryService.js";
import { writeSettingsOwing } from "./workspace-settings-fact.js";

const logger = createLogger({ module: "delivery-settings" });

/** `data.operation` of the request that sets the delivery rules. */
export const SET_DELIVERY_OPERATION = "set_delivery_preferences";
/** `data.operation` of the one-time question about a target. */
export const ALLOW_TARGET_OPERATION = "allow_delivery_target";

const SurfaceTargetSchema = z.object({
  kind: z.string(),
  provider: z.string().optional(),
  channelRef: z.string().optional(),
});

/** Domain → rule: `{ surfaces: (string | { kind, provider?, channelRef? })[] }`. */
export const DeliveryPreferencesSchema = z.record(
  z.string(),
  z.object({
    surfaces: z.array(z.union([z.string(), SurfaceTargetSchema])),
  })
);
export type DeliveryPreferencesInput = z.infer<
  typeof DeliveryPreferencesSchema
>;

export const deliveryTargetKey = (provider: string, channelRef: string) =>
  `${provider.toLowerCase()}:${channelRef}`;

/** The outside targets these rules name. */
export function outsideTargetsOf(prefs: DeliveryPreferencesInput): string[] {
  const keys = Object.values(prefs).flatMap((rule) =>
    rule.surfaces.flatMap((s) =>
      typeof s !== "string" &&
      s.kind === "external" &&
      s.provider &&
      s.channelRef
        ? [deliveryTargetKey(s.provider, s.channelRef)]
        : []
    )
  );
  return [...new Set(keys)];
}

/**
 * Merge the rules into the space's, per domain, and record `personId` on every
 * outside target they name. `personId` is null when no person decided.
 */
export async function applyDeliveryPreferences(args: {
  workspaceId: string;
  preferences: DeliveryPreferencesInput;
  personId: string | null;
  actorUserId: string;
}): Promise<Record<string, unknown>> {
  const { value: row } = await writeSettingsOwing({
    workspaceId: args.workspaceId,
    userId: args.actorUserId,
    changedKeys: ["deliveryPreferences", "deliveryTargets"],
    write: async (tx, events) => ({
      wrote: true,
      value: await new WorkspaceRepository(tx as never, events).mergeDelivery(
        args.workspaceId,
        {
          preferences: args.preferences,
          targets: args.personId ? outsideTargetsOf(args.preferences) : [],
          personId: args.personId,
        },
        args.actorUserId
      ),
    }),
  });
  return ((row.settings ?? {}) as Record<string, unknown>)
    .deliveryPreferences as Record<string, unknown>;
}

/** A person said this target is fine from now on. */
export async function allowDeliveryTarget(args: {
  workspaceId: string;
  target: string;
  personId: string;
}): Promise<void> {
  await writeSettingsOwing({
    workspaceId: args.workspaceId,
    userId: args.personId,
    changedKeys: ["deliveryTargets"],
    write: async (tx, events) => ({
      wrote: true,
      value: await new WorkspaceRepository(tx as never, events).mergeDelivery(
        args.workspaceId,
        { preferences: {}, targets: [args.target], personId: args.personId },
        args.personId
      ),
    }),
  });
}

/**
 * The person who still runs this space (owner or admin) and said this target
 * is fine. Anything else is null: no record, an agent, someone who left.
 */
export async function whoAllowedTarget(
  workspaceId: string,
  target: string
): Promise<string | null> {
  const [row] = await db
    .select({
      setBy: drizzleSql<
        string | null
      >`${workspaces.settings} -> 'deliveryTargets' -> ${target}::text ->> 'setBy'`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!row?.setBy) return null;
  const [person] = await db
    .select({ userType: users.userType })
    .from(users)
    .where(eq(users.id, row.setBy))
    .limit(1);
  if (person?.userType !== "human") return null;
  return (await runsSpace(workspaceId, row.setBy)) ? row.setBy : null;
}

/** Is this person an owner or admin of the space? */
async function runsSpace(
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const membership = await getWorkspaceMembership(db, workspaceId, userId);
  return membership?.role === "owner" || membership?.role === "admin";
}

/**
 * Only somebody who runs the space decides where its posts go. Anyone else's
 * yes is refused before anything is written, and the request stays open.
 */
export async function assertRunsSpace(
  workspaceId: string,
  userId: string
): Promise<void> {
  if (await runsSpace(workspaceId, userId)) return;
  throw keepRowAsRecorded(
    new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only an owner or admin of this space can decide where its posts go. Nothing was changed; the request is still waiting for one of them.",
    })
  );
}

/** What a request to set the rules says: the outside channels, by name. */
export async function describeDeliveryPreferences(
  prefs: DeliveryPreferencesInput
): Promise<string> {
  const labels = await Promise.all(
    outsideTargetsOf(prefs).map((key) => {
      const at = key.indexOf(":");
      return targetLabel(key.slice(0, at), key.slice(at + 1));
    })
  );
  return labels.length > 0
    ? `Send this space's AI posts outside the pod, to ${labels.join(", ")}, without asking each time`
    : "Change where this space's AI posts are delivered in the pod";
}

/** The name people know an outside channel by, with its tool. */
export async function targetLabel(
  provider: string,
  channelRef: string
): Promise<string> {
  const [row] = await db
    .select({ title: channels.title })
    .from(channels)
    .where(
      and(
        eq(channels.channelType, ChannelType.EXTERNAL),
        eq(channels.externalSource, provider),
        eq(channels.externalId, channelRef)
      )
    )
    .limit(1);
  return `${row?.title ?? channelRef} (${humanizeToken(provider)})`;
}

/**
 * Ask ONCE whether AI posts of this space may go to this target from now on.
 * Still waiting, or answered no: not again. An earlier yes that no longer
 * holds (that person does not run the space any more) is asked anew. Never
 * throws: the post itself is already a request.
 */
export async function askToAllowTargetOnce(args: {
  workspaceId: string;
  provider: string;
  channelRef: string;
  userId: string;
  agentUserId: string | null;
}): Promise<void> {
  const target = deliveryTargetKey(args.provider, args.channelRef);
  try {
    const [asked] = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, "workspace"),
          eq(proposals.targetId, args.workspaceId),
          ne(proposals.status, ProposalStatus.APPROVED),
          drizzleSql`${proposals.data} ->> 'operation' = ${ALLOW_TARGET_OPERATION}`,
          drizzleSql`${proposals.data} ->> 'target' = ${target}`
        )
      )
      .limit(1);
    if (asked) return;
    const summary = `Let AI posts of this space go to ${await targetLabel(
      args.provider,
      args.channelRef
    )} from now on, without asking each time`;
    await createPendingProposal({
      userId: args.userId,
      createdBy: args.userId,
      workspaceId: args.workspaceId,
      targetType: "workspace",
      targetId: args.workspaceId,
      proposalType: "update",
      data: {
        id: args.workspaceId,
        operation: ALLOW_TARGET_OPERATION,
        target,
        summary,
      },
      agentUserId: args.agentUserId ?? undefined,
      notificationDescription: summary,
    });
  } catch (err) {
    logger.warn(
      { err, workspaceId: args.workspaceId, target },
      "could not ask whether a delivery target is fine from now on"
    );
  }
}

/**
 * Tell the space's owner about the FIRST AI post that went to a target. Runs
 * after the post went out: never throws. It says where, not what: the words
 * are between the AI and the person it works for.
 */
export async function noticeFirstOutsidePost(args: {
  workspaceId: string;
  provider: string;
  channelRef: string;
}): Promise<void> {
  try {
    const ownerId = await new WorkspaceRepository(
      await getDb(),
      eventRepository
    ).claimFirstDeliveryPost(
      args.workspaceId,
      deliveryTargetKey(args.provider, args.channelRef)
    );
    if (!ownerId) return;
    const told = await DeliveryService.deliver({
      userId: ownerId,
      workspaceId: args.workspaceId,
      content: {
        sourceType: "ai_proactive",
        title: `First AI post to ${await targetLabel(args.provider, args.channelRef)}`,
        body: "An AI post of this space went there for the first time.",
      },
      surfaces: [
        { type: "notification", notificationType: "ai.proactive.insight" },
      ],
      enableRetry: false,
    });
    if (!told.success) throw new Error(told.deliveries[0]?.error);
  } catch (err) {
    logger.warn(
      { err, workspaceId: args.workspaceId },
      "first outside post: the owner could not be told"
    );
  }
}

/** One AI post of a space that left the pod, or asked to. */
export interface OutsidePost {
  postId: string;
  at: Date;
}

/**
 * The AI posts of this space for this person that went outside, or were filed
 * to, since `since`: what the hourly and daily limits count beside the feed.
 */
export async function outsidePostsSince(
  userId: string,
  workspaceId: string,
  since: Date
): Promise<OutsidePost[]> {
  const [sent, asked] = await Promise.all([
    readEvents({ since }, (ev) =>
      db
        .select({
          postId: drizzleSql<string>`${ev.c.data} ->> 'deliveryPostId'`,
          at: ev.c.timestamp,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.userId, userId),
            eq(ev.c.workspaceId, workspaceId),
            eq(ev.c.source, EXTERNAL_DISPATCH_SOURCE),
            drizzleSql`${ev.c.data} ->> 'deliveryPostId' IS NOT NULL`
          )
        )
    ),
    db
      .select({
        postId: drizzleSql<string>`${proposals.data} -> 'delivery' ->> 'postId'`,
        at: proposals.createdAt,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.proposalType, "messaging.external.send"),
          eq(proposals.workspaceId, workspaceId),
          eq(proposals.createdBy, userId),
          gte(proposals.createdAt, since),
          drizzleSql`${proposals.data} -> 'delivery' ->> 'postId' IS NOT NULL`
        )
      ),
  ]);
  return [...sent, ...asked];
}
