/**
 * THE links of a file held by the one door for outside media
 * (`hold-external-media.ts`): file --relation--> object through the governed
 * relations door, and a channel message's REFERENCED `channel_context_items`
 * row. One derivation for both moments a file can land:
 *
 *   - now (the file was created or reused): the door calls
 *     `applyHeldMediaLinks` as the actor;
 *   - on approval (the file create was PROPOSED): the door carries the asked
 *     links on the entity.create proposal (`heldMediaLinks`, validated by
 *     `heldMediaLinksSchema`), and the `entity/create` executor calls
 *     `applyHeldMediaLinksOnApproval` once the file exists, AS THE APPROVER
 *     (the same governed relations door; a channel row only for a channel the
 *     approver can read).
 *
 * An owner-only file is never linked to a channel (its members could not read
 * it): the link is refused, the file kept. Except to the conversation it
 * arrived in, when that keeps to whoever has it: the file is the owner's as the
 * conversation is. A link that cannot be made is a
 * `failed` link with its reason, never dropped.
 */

import { z } from "zod";
import {
  db,
  eq,
  entities,
  channelContextItems,
  ChannelContextObjectType,
  ChannelContextRelationshipType,
  keepsToWhoHasIt,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { HeldMediaLink } from "@synap-core/types/capability-media";
import type { Context } from "../../context.js";
import { canUserSeeChannel } from "../../utils/channel-visibility.js";

const logger = createLogger({ module: "media-intake" });

/** The governed `relations.create` input the door sends. */
export interface RelationCreateInput {
  sourceEntityId: string;
  targetEntityId: string;
  type: string;
  workspaceId?: string;
  metadata?: Record<string, unknown>;
}

/** The links a held file was asked for. */
export interface HeldMediaLinkRequest {
  /**
   * file --relation--> entity, through the governed relations door. A link's
   * own `metadata` (e.g. the document version a PDF was printed from) is
   * written on THAT edge, over the call's `{ origin, verb }`.
   */
  entities?: ReadonlyArray<{
    entityId: string;
    relation: string;
    metadata?: Record<string, string>;
  }>;
  /** The message the media arrived on (REFERENCED context item). */
  channel?: { channelId: string; messageId: string };
}

/**
 * The links a PROPOSED file carries on its entity.create proposal
 * (`data.data.heldMediaLinks`), applied by the `entity/create` executor on
 * approval. Small and closed: the asked edges, the space they were asked in,
 * and the edge metadata the door writes (`{ origin, verb? }`).
 */
export const heldMediaLinksSchema = z.object({
  /** The space the links were asked in (the door's call space); null = none. */
  workspaceId: z.string().uuid().nullable(),
  entities: z
    .array(
      z.object({
        entityId: z.string().uuid(),
        relation: z.string().min(1).max(200),
        /** This edge's own metadata (over the call's `metadata`). */
        metadata: z
          .record(z.string().max(64), z.string().max(200))
          .refine((m) => Object.keys(m).length <= 8)
          .optional(),
      })
    )
    .max(100)
    .optional(),
  channel: z
    .object({
      channelId: z.string().uuid(),
      messageId: z.string().uuid(),
    })
    .optional(),
  /** The edge metadata (`origin`, a capability's `verb`). */
  metadata: z.record(z.string(), z.string()).optional(),
});

export type HeldMediaLinksRecord = z.infer<typeof heldMediaLinksSchema>;

/** The refusal of a channel link for an owner-only file (the file is kept). */
export function ownerOnlyChannelRefusal(channelId: string): HeldMediaLink {
  return {
    target: channelId,
    relation: "channel",
    state: "failed",
    error:
      "an owner-only file is not linked to a channel: its members could not read it",
  };
}

function messageOf(err: unknown): string | undefined {
  return err instanceof Error ? err.message : undefined;
}

/**
 * Make every asked link of one file, in order. Never throws: a link that
 * cannot be made is a `failed` link with its reason. Applied on a reuse too
 * (idempotent: one edge per triple, one context row per message).
 */
export async function applyHeldMediaLinks(args: {
  fileEntityId: string;
  links: HeldMediaLinkRequest | undefined;
  /** The space the edges are asked in (sent as the relation's `workspaceId`). */
  workspaceId: string | null;
  /** The edge metadata (`origin`, a capability's `verb`). */
  metadata: Record<string, unknown>;
  ownerOnly: boolean;
  createRelation: (input: RelationCreateInput) => Promise<unknown>;
  linkChannel: (row: {
    channelId: string;
    messageId: string;
    fileEntityId: string;
  }) => Promise<void>;
}): Promise<HeldMediaLink[]> {
  const links: HeldMediaLink[] = [];
  for (const l of args.links?.entities ?? []) {
    try {
      const r = (await args.createRelation({
        sourceEntityId: args.fileEntityId,
        targetEntityId: l.entityId,
        type: l.relation,
        ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
        metadata: l.metadata
          ? { ...args.metadata, ...l.metadata }
          : args.metadata,
      })) as { id?: string; status?: string; proposalId?: string };
      links.push({
        target: l.entityId,
        relation: l.relation,
        state:
          r?.status === "proposed"
            ? "proposed"
            : r?.status === "exists"
              ? "exists"
              : "linked",
        ...(r?.id ? { relationId: r.id } : {}),
        ...(r?.proposalId ? { proposalId: r.proposalId } : {}),
      });
    } catch (err) {
      links.push({
        target: l.entityId,
        relation: l.relation,
        state: "failed",
        ...(messageOf(err) ? { error: messageOf(err) } : {}),
      });
    }
  }
  const channel = args.links?.channel;
  if (channel && args.ownerOnly) {
    // A channel's members must never hold a reference to a file only its
    // owner may read: the file stays held, the link is refused.
    links.push(ownerOnlyChannelRefusal(channel.channelId));
  } else if (channel) {
    try {
      await args.linkChannel({
        channelId: channel.channelId,
        messageId: channel.messageId,
        fileEntityId: args.fileEntityId,
      });
      links.push({
        target: channel.channelId,
        relation: "channel",
        state: "linked",
      });
    } catch (err) {
      links.push({
        target: channel.channelId,
        relation: "channel",
        state: "failed",
        ...(messageOf(err) ? { error: messageOf(err) } : {}),
      });
    }
  }
  return links;
}

/** Read the links a proposal carries; an unreadable record is said, never applied. */
export function readHeldMediaLinks(
  value: unknown,
  proposalId: string
): HeldMediaLinksRecord | null {
  if (value === undefined || value === null) return null;
  const parsed = heldMediaLinksSchema.safeParse(value);
  if (!parsed.success) {
    logger.warn(
      { proposalId, issues: parsed.error.issues.length },
      "media-intake: a proposed file's links are unreadable, none applied"
    );
    return null;
  }
  return parsed.data;
}

/** Test seams of the approval applier (default: the real doors). */
export interface ApprovalLinkDeps {
  database?: typeof db;
  createRelation?: (
    input: RelationCreateInput,
    approver: { userId: string; workspaceId: string | null }
  ) => Promise<unknown>;
}

/**
 * Apply a proposed file's links once its entity.create is approved, AS THE
 * APPROVER: every edge through the governed relations door (the approver's
 * own permission check, the same relation def resolution, never widened); the
 * channel row only for a channel the approver can read, and never for a file
 * that landed owner-only (no space, no home), but for its own conversation. Never throws; every link that
 * could not be made is logged (module `media-intake`, with the proposal and
 * the file) and returned `failed`.
 */
export async function applyHeldMediaLinksOnApproval(
  args: {
    proposalId: string;
    fileEntityId: string;
    approverUserId: string;
    /** The person the file is held for (the context row's owner). */
    ownerUserId: string;
    record: HeldMediaLinksRecord;
  },
  deps: ApprovalLinkDeps = {}
): Promise<HeldMediaLink[]> {
  const database = deps.database ?? db;
  const { record } = args;
  let links: HeldMediaLink[];
  try {
    // Where the file landed decides whether a channel may reference it.
    const [file] = await database
      .select({
        workspaceId: entities.workspaceId,
        homeWorkspaceId: entities.homeWorkspaceId,
      })
      .from(entities)
      .where(eq(entities.id, args.fileEntityId))
      .limit(1);
    const ownerOnly =
      !file?.workspaceId &&
      !file?.homeWorkspaceId &&
      !(
        record.channel &&
        (await keepsToWhoHasIt(database, record.channel.channelId))
      );
    const approver = {
      userId: args.approverUserId,
      workspaceId: record.workspaceId,
    };
    links = await applyHeldMediaLinks({
      fileEntityId: args.fileEntityId,
      links: record,
      workspaceId: record.workspaceId,
      metadata: {
        ...(record.metadata ?? {}),
        approvedProposalId: args.proposalId,
      },
      ownerOnly,
      createRelation: (input) =>
        (deps.createRelation ?? approverCreateRelation(database))(
          input,
          approver
        ),
      linkChannel: async (row) => {
        if (
          !(await canUserSeeChannel(
            database,
            row.channelId,
            args.approverUserId
          ))
        ) {
          throw new Error("the approver cannot read this channel");
        }
        await database
          .insert(channelContextItems)
          .values({
            channelId: row.channelId,
            objectType: ChannelContextObjectType.ENTITY,
            objectId: row.fileEntityId,
            relationshipType: ChannelContextRelationshipType.REFERENCED,
            sourceMessageId: row.messageId,
            userId: args.ownerUserId,
            workspaceId: record.workspaceId,
          })
          .onConflictDoNothing();
      },
    });
  } catch (err) {
    logger.error(
      { err, proposalId: args.proposalId, fileEntityId: args.fileEntityId },
      "media-intake: a proposed file's links could not be applied on approval"
    );
    return [];
  }
  for (const l of links) {
    if (l.state === "failed") {
      logger.warn(
        {
          proposalId: args.proposalId,
          fileEntityId: args.fileEntityId,
          target: l.target,
          relation: l.relation,
          error: l.error,
        },
        "media-intake: a proposed file's link was not made on approval"
      );
    }
  }
  logger.info(
    {
      proposalId: args.proposalId,
      fileEntityId: args.fileEntityId,
      links: links.map((l) => ({ relation: l.relation, state: l.state })),
    },
    "media-intake: a proposed file's links on approval"
  );
  return links;
}

/** The approver's governed relations caller (no acting agent: a person decided). */
function approverCreateRelation(database: typeof db) {
  return async (
    input: RelationCreateInput,
    approver: { userId: string; workspaceId: string | null }
  ) => {
    const { relationsRouter } = await import("../../routers/relations.js");
    const caller = relationsRouter.createCaller({
      db: database,
      authenticated: true as const,
      userId: approver.userId,
      workspaceId: approver.workspaceId ?? undefined,
    } as unknown as Context);
    return caller.create(input);
  };
}
